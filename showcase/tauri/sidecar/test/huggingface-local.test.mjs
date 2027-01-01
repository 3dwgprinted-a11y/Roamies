import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { EventEmitter } from 'node:events';
import { searchGGUF, modelFiles, downloadGGUF, modelPath, contextSize, preferredGpuLayers, launchLocal } from '../huggingface-local.mjs';
import { ManagedChat, localMessages } from '../managed-chat.mjs';
import { agentEvents } from '../agentstream.mjs';

const repo = 'test/Qwen-GGUF', file = 'qwen-q4_k_m.gguf';
const bytes = Buffer.alloc(32); bytes.write('GGUF'); bytes.writeUInt32LE(3, 4);
const json = data => new Response(JSON.stringify(data));
const fakeInfo = () => ({ sha: 'a'.repeat(40), siblings: [
  { rfilename: file, size: bytes.length, lfs: { sha256: createHash('sha256').update(bytes).digest('hex') } },
  { rfilename: 'mmproj.gguf' }, { rfilename: 'split-00001-of-00002.gguf' }, { rfilename: 'evil/thing.gguf' }, { rfilename: 'weights.safetensors' },
] });
test('search filters GGUF catalogue and uses metadata to show only supported files', async () => {
  assert.deepEqual(await searchGGUF('Qwen', '', undefined, async url => {
    assert.equal(url.searchParams.get('filter'), 'gguf');
    assert.equal(url.searchParams.get('search'), 'Qwen');
    return json([{ id: repo }, { id: 'private/model', private: true }]);
  }), [{ id: repo, downloads: 0 }]);
  const files = await modelFiles(repo, '', undefined, async () => json(fakeInfo()));
  assert.deepEqual(files.map(f => [f.name,f.bytes]), [[file,32]]);
  assert.throws(() => modelPath('/tmp','../bad',file));
  assert.throws(() => modelPath('/tmp',repo,'../escape.gguf'));
  assert.throws(() => modelPath('/tmp','NUL/test',file));
});
test('download pins revision, verifies bytes and checksum, reuses valid model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roam-hf-'));
  try {
    let downloads = 0;
    const fetcher = async url => {
      if (url.includes('/api/models/')) return json(fakeInfo());
      assert.ok(url.includes('/resolve/' + 'a'.repeat(40) + '/'));
      downloads++;
      return new Response(bytes);
    };
    const args = { id: repo, file, directory, fetcher };
    const path = await downloadGGUF(args);
    assert.deepEqual(await readFile(path), bytes);
    assert.equal(await downloadGGUF(args), path);
    assert.equal(downloads, 1);
    await rm(path);
    await assert.rejects(downloadGGUF({ ...args, fetcher: async url => url.includes('/api/models/') ? json(fakeInfo()) : new Response(Buffer.alloc(32)) }), /checksum/);
    assert.deepEqual(await readdir(dirname(path)), []);
    await assert.rejects(downloadGGUF({ ...args, file: 'other.gguf' }), /not available/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('context is bounded and GPU choice is conservative', () => {
  assert.equal(contextSize(undefined, 200000), 4096);
  assert.equal(contextSize(400000, 262144), 200000);
  assert.equal(contextSize(0, 2048), 2048);
  assert.equal(contextSize('auto', 32000), 8192);
  assert.equal(preferredGpuLayers(3e9, { gpus: [{ freeMiB: 7000 }] }), 99);
  assert.equal(preferredGpuLayers(7e9, { gpus: [{ freeMiB: 7000 }] }), 0);
});
test('runtime checks exact alias and authenticated readiness before returning', async () => {
  const child = new EventEmitter(); child.exitCode = null; child.kill = () => { child.killed = true; };
  let options;
  const active = await launchLocal({ executable: 'unused', model: 'test.gguf', alias: 'unique', context: 4096, gpuLayers: 0, port: 17899,
    spawnModel: opts => { options = opts; return child; },
    fetcher: async (url, req) => {
      assert.equal(url,'http://127.0.0.1:17899/v1/models');
      assert.equal(req.headers.Authorization, 'Bearer ' + options.key);
      return json({ data: [{ id:'unique', meta:{ n_ctx_train:32768 } }] });
    } });
  assert.equal(active.maxContext, 32768);
  active.stop(); assert.equal(child.killed, true);
});
test('local assistant sends text only and streams replies through the existing event interface', async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" Justin"}}]}\n\n',
    'data: {"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
  ];
  let body;
  const chat = new ManagedChat({ baseUrl:'http://127.0.0.1:17899/v1', key:'local', alias:'test', context:4096,
    prior:[{ role:'tool', content:'private tool output' }, { role:'user', content:[{ type:'image', data:'private screenshot' }, { type:'text', text:'Earlier question' }] }],
    fetcher: async (url, req) => {
      assert.equal(url, 'http://127.0.0.1:17899/v1/chat/completions');
      body = JSON.parse(req.body);
      assert.equal(req.headers.Authorization, 'Bearer local');
      return new Response(new ReadableStream({ start(controller) { for (const c of chunks) controller.enqueue(new TextEncoder().encode(c)); controller.close(); } }));
    } });
  const events = [];
  for await (const event of agentEvents(chat.prompt('Say hello'))) events.push(event);
  assert.equal(events.filter(e => e.type === 'text_delta').map(e => e.text).join(''), 'Hello Justin');
  assert.equal(events.at(-1).usage.outputTokens, 2);
  assert.ok(!JSON.stringify(body).includes('private'));
  assert.ok(!body.tools);
  assert.equal(chat.getMessages().at(-1).content[0].text,'Hello Justin');
  assert.equal(localMessages([{ role:'user', content:'a'.repeat(10000) }],4096,'system').at(-1).content.length < 10000,true);
});
