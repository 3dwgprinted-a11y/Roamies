import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { EventEmitter } from 'node:events';
import { validGGUF, searchGGUF, modelFiles, downloadGGUF, modelPath, contextSize, preferredGpuLayers, launchLocal } from '../huggingface-local.mjs';
import { ManagedChat, localMessages } from '../managed-chat.mjs';
import { agentEvents } from '../agentstream.mjs';

const repo = 'test/Qwen-GGUF', file = 'qwen-q4_k_m.gguf';
function sample(type='model', split=1) {
  const u32 = n => { const b=Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = n => Buffer.concat([u32(n),u32(0)]);
  const str = s => Buffer.concat([u64(s.length),Buffer.from(s)]);
  return Buffer.concat([Buffer.from('GGUF'),u32(3),u64(12),u64(4),
    str('general.type'),u32(8),str(type),str('general.architecture'),u32(8),str('qwen'),
    str('qwen.block_count'),u32(4),u32(4),str('split.count'),u32(4),u32(split),Buffer.alloc(512)]);
}
const bytes = sample();
const range = (b,size=b.length) => new Response(b,{status:206,headers:{'Content-Range':'bytes 0-'+(b.length-1)+'/'+size}});
const json = data => new Response(JSON.stringify(data));
const fakeInfo = () => ({ sha: 'a'.repeat(40), siblings: [
  { rfilename: file, size: bytes.length, lfs: { sha256: createHash('sha256').update(bytes).digest('hex') } },
  { rfilename: 'mmproj.gguf' }, { rfilename: 'split-00001-of-00002.gguf' }, { rfilename: 'evil/thing.gguf' }, { rfilename: 'weights.safetensors' },
] });
test('search filters GGUF catalogue and uses metadata to show only supported files', async () => {
  assert.deepEqual(await searchGGUF('Qwen', '', undefined, async url => {
    assert.equal(url.searchParams.get('filter'), 'gguf');
    assert.equal(url.searchParams.get('search'), 'Qwen');
    return json([{ id: repo }, {id:'test/helper', siblings:[{rfilename:'adapter.gguf'}]}, { id: 'private/model', private: true }]);
  }), [{ id: repo, downloads: 0 }]);
  const files = await modelFiles(repo, '', undefined, async url => url.includes('/api/models/') ? json(fakeInfo()) : range(bytes));
  assert.deepEqual(files.map(f => [f.name,f.bytes]), [[file,bytes.length]]);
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
    await assert.rejects(downloadGGUF({ ...args, fetcher: async url => url.includes('/api/models/') ? json(fakeInfo()) : new Response(Buffer.alloc(bytes.length)) }), /checksum/);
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
  assert.equal(preferredGpuLayers(7e9, { gpus: [{ freeMiB: 7000 }] }, 32), 23);
  assert.equal(preferredGpuLayers(7e9, { gpus: [] }, 32), 0);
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

test('Qwen list drops helpers, disguised shards and size mismatches',async()=>{
  const cases = [
    ['Qwen4-35B-A3B-Q4.gguf',sample(),34200000000],
    ['Qwen4-35B-A3B-small.gguf',sample(),110000000],
    ['helper.gguf', sample('adapter'),110000000],
    ['small.gguf',Buffer.alloc(128),123456],
    ['partial.gguf',sample('model',2),5000000000],
    ['wrong.gguf',sample(),1000000000]
  ];
  const files = await modelFiles(repo,'',undefined,async url=>{
    if(url.includes('/api/models/')) return json({siblings:cases.map(([rfilename,,size])=>({rfilename,size}))});
    const [name,b,size]=cases.find(([n])=>url.endsWith(n));
    return range(b,name==='wrong.gguf'?size-1:size);
  });
  assert.deepEqual(files.map(f=>[f.name,f.bytes]),[[cases[0][0],34200000000]]);
});
test('missing, size mismatch and invalid header give different messages',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'gguf-'));
  try {
    const p=join(dir,'file.gguf');
    await assert.rejects(validGGUF(p,null,true),/missing/);
    await (await import('node:fs/promises')).writeFile(p,Buffer.alloc(32));
    await assert.rejects(validGGUF(p,100,true),/size changed/);
    await assert.rejects(validGGUF(p,32,true),/Unsupported/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
