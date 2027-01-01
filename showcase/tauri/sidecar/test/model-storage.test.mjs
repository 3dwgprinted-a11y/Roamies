import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { importModel, entryPath, pickModelPath } from '../model-storage.mjs';
import { modelKey, downloadGGUF, modelPath } from '../huggingface-local.mjs';
import { checkModelStorage, SAFE } from '../safety.mjs';
function sample(type='model', split=1) {
  const u32 = n => { const b=Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = n => Buffer.concat([u32(n),u32(0)]);
  const str = s => Buffer.concat([u64(s.length),Buffer.from(s)]);
  return Buffer.concat([Buffer.from('GGUF'),u32(3),u64(12),u64(4),
    str('general.type'),u32(8),str(type),str('general.architecture'),u32(8),str('qwen'),
    str('qwen.block_count'),u32(4),u32(4),str('split.count'),u32(4),u32(split),Buffer.alloc(512)]);
}
const gguf = sample();
test('import references a user model in place without copying', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'roam-import-'));
  try {
    const file = path.join(dir, 'My Qwen.gguf'); await writeFile(file, gguf);
    const entry = await importModel(file);
    assert.equal(entry.bytes, gguf.length); assert.equal(entryPath(entry, '/unused'), entry.localPath);
    assert.deepEqual(await readFile(file), gguf);
    assert.throws(() => entryPath({ ...entry, key: 'bad' }, dir));
    const bad = path.join(dir, 'bad.gguf'); await writeFile(bad, 'not a GGUF');
    await assert.rejects(importModel(bad), /not a supported GGUF/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('old and new downloaded entries keep their original folder', () => {
  const root = path.resolve('old'), chosen = path.resolve('new');
  const repo = 'Qwen/example', file = 'qwen.gguf', key = modelKey(repo,file);
  assert.equal(entryPath({ key, repo, file }, root), modelPath(root, repo, file));
  assert.equal(entryPath({ key, repo, file, directory: chosen }, root), modelPath(chosen, repo, file));
  assert.throws(() => entryPath({ key, repo, file, directory: 'relative' }, root));
});
test('file picker treats selected path as data and handles cancellation', async () => {
  const selected = path.resolve('My model.gguf');
  assert.equal(await pickModelPath('file', path.resolve('models'), { platform: 'win32', runner: async (cmd,args,opts) => {
    assert.equal(cmd, 'powershell.exe');
    assert.ok(args.includes('-STA'));
    assert.ok(args.at(-1).includes('OpenFileDialog'));
    assert.equal(opts.env.ROAMGPT_PICK_KIND, 'file');
    return {stdout: JSON.stringify(selected)};
  }}), selected);
  assert.equal(await pickModelPath('folder','', { platform:'win32', runner:async()=>({stdout:'null'}) }), null);
});
test('user-picked model directory can be on another drive but not protected folders', () => {
  assert.equal(checkModelStorage('D:/Models','C:/Users/Justin').level, SAFE);
  assert.notEqual(checkModelStorage('C:/Windows/System32','C:/Users/Justin').level, SAFE);
  assert.notEqual(checkModelStorage('C:/Users/Justin/.ssh','C:/Users/Justin').level, SAFE);
});
test('download reports initial and completed byte counts, speed and ETA', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'roam-progress-'));
  try {
    const reports = [];
    const model = await downloadGGUF({ id:'Qwen/example', file:'qwen.gguf', directory, progress:p=>reports.push(p),
      fetcher:async url=>url.includes('/api/models/') ? Response.json({ sha:'a'.repeat(40), siblings:[{ rfilename:'qwen.gguf', size:gguf.length }] }) : new Response(gguf) });
    assert.deepEqual(await readFile(model), gguf);
    assert.equal(reports[0].received, 0);
    assert.equal(reports.at(-1).received, gguf.length);
    assert.equal(reports.at(-1).total, gguf.length);
    assert.equal(reports.at(-1).eta, 0);
    assert.ok(reports.at(-1).speed > 0);
  } finally { await rm(directory,{ recursive:true, force:true }); }
});
