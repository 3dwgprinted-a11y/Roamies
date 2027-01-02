// User-initiated Hugging Face downloads and a private llama.cpp server. No remote code execution or Ollama.
import { mkdir, stat, rename, rm, open, statfs } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform, Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const hub = 'https://huggingface.co';
const headers = token => token ? { Authorization: 'Bearer ' + token } : {};
const checked = async response => { if (!response.ok) throw Error('Hugging Face HTTP ' + response.status); return response; };
const segment = s => typeof s === 'string' && /^[\w.-]+$/.test(s) && !s.startsWith('.') && !s.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s);
const repoPath = id => {
  if (typeof id !== 'string' || id.split('/').length !== 2 || !id.split('/').every(segment)) throw Error('Invalid model repository');
  return id.split('/').map(encodeURIComponent).join('/');
};
export const supportedFile = name => typeof name === 'string' && /^[\w.+-]+\.gguf$/i.test(name)
  && segment(name.replaceAll('+', '_')) && !/mmproj|projector|-\d{5}-of-\d{5}\.gguf$/i.test(name);
export const modelKey = (id, file) => createHash('sha256').update(id + '\0' + file).digest('hex').slice(0, 24);
export const modelPath = (directory, id, file) => {
  repoPath(id);
  if (!supportedFile(file)) throw Error('Choose a single-file GGUF chat model (not a vision projector or split shard).');
  return join(directory, ...id.split('/'), file);
};
function candidate(name) {
  return supportedFile(name) && !/(?:^|[._+-])(?:adapter|lora|tokenizer|vocab|imatrix|draft|mtp|vision|audio|projector|mmproj|embedding|reranker|part\d+)(?:[._+-]|$)/i.test(name);
}
// Inspect the beginning only. Large tokenizer tables follow the architecture fields.
const probeSize = 65536;
function standalone(b, size, metadata = null) {
  if (b.length < 24 || b.toString('ascii',0,4) !== 'GGUF' || ![2,3].includes(b.readUInt32LE(4))) return false;
  const tensors = Number(b.readBigUInt64LE(8));
  if (!tensors || tensors * 32 > size) return false;
  let pos = 24;
  const number = n => { const v = n === 8 ? Number(b.readBigUInt64LE(pos)) : b.readUIntLE(pos,n); pos += n; return v; };
  const str = () => { const n = number(8); if (n > b.length-pos) throw RangeError(); pos += n; return b.toString('utf8',pos-n,pos); };
  let arch, blocks = 0;
  try {
    for (let i=0, count=Number(b.readBigUInt64LE(16)); i<count; i++) {
      const key = str(), type = number(4);
      if (type === 9) {
        if (key.startsWith('tokenizer.')) break;
        const element = number(4), count = number(8);
        if (element === 8) { for (let j=0;j<count;j++) str(); }
        else {
          const width = [1,1,2,2,4,4,4,1,0,0,8,8,8][element];
          if (!width) return false;
          pos += count * width;
        }
        continue;
      }
      const value = type === 8 ? str() : number([1,1,2,2,4,4,4,1,0,0,8,8,8][type]);
      if (key === 'general.type' && value !== 'model') return false;
      if (key === 'general.architecture') arch = value;
      if (key === 'split.count' && value !== 1 || key === 'split.no' && value !== 0) return false;
      if (key.endsWith('.block_count') && (!arch || key === arch + '.block_count')) blocks = value;
    }
  } catch { return false; }
  if (metadata) metadata.blocks = blocks;
  return typeof arch === 'string' && !/clip|bert|projector|vision|audio|vocab|draft|mtp/i.test(arch)
    && blocks > 0 && tensors >= blocks * 2;
}

async function probe(id, revision, file, token, signal, fetcher) {
  const url = hub + '/' + repoPath(id) + '/resolve/' + revision + '/' + encodeURIComponent(file.name);
  const res = await fetcher(url, {headers:{...headers(token), Range:'bytes=0-' + (probeSize-1)}, signal});
  try {
    const range = /^bytes 0-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') || '');
    if (res.status !== 206 || !range || +range[1] >= probeSize) throw Error('Cannot verify model header. Retry the file list.');
    const size = +range[2];
    if (!Number.isSafeInteger(size) || (file.bytes != null && file.bytes !== size)) return null;
    // Even one bit per advertised parameter is more than a helper file can hold.
    const label = /(?:^|[-_])(\d+(?:\.\d+)?)B(?:[-_.]|$)/i;
    const params = label.exec(file.name) || label.exec(id.split('/')[1]);
    if (params && size < Number(params[1]) * 1e9 / 8) return null;
    const data = Buffer.alloc(+range[1]+1);
    let offset = 0;
    for await (const chunk of res.body) {
      if (offset + chunk.length > data.length) return null;
      data.set(chunk,offset); offset += chunk.length;
    }
    return offset === data.length && standalone(data,size) ? {...file,bytes:size} : null;
  } finally { if (res.body && !res.body.locked) await res.body.cancel().catch(()=>{}); }
}
export async function searchGGUF(query, token, signal, fetcher = fetch) {
  const url = new URL(hub + '/api/models');
  url.search = new URLSearchParams({ search: String(query ?? '').trim().slice(0,200), filter: 'gguf', sort: 'downloads', direction: '-1', limit: '60' });
  for (const field of ['siblings','downloads','private','gated']) url.searchParams.append('expand', field);
  const list = await (await checked(await fetcher(url, { headers: headers(token), signal }))).json();
  return list.filter(m => m.id && (!m.siblings || m.siblings.some(x => candidate(x.rfilename))) && (!m.private || token) && (!m.gated || token)).map(m => ({ id: m.id, downloads: m.downloads ?? 0 }));
}
async function modelInfo(id, token, signal, fetcher) {
  const data = await (await checked(await fetcher(hub + '/api/models/' + repoPath(id) + '?blobs=true', { headers: headers(token), signal }))).json();
  return { revision: /^[a-f0-9]{40}$/i.test(data.sha) ? data.sha : 'main',
    files: (data.siblings || []).filter(x => candidate(x.rfilename)).map(x => ({ name: x.rfilename, bytes: x.lfs?.size ?? x.size ?? null, sha256: x.lfs?.sha256 ?? null })) };
}
export async function modelFiles(id, token, signal, fetcher = fetch) {
  const {files,revision} = await modelInfo(id, token, signal, fetcher);
  const results = [];
  let next = 0, failure;
  async function worker() {
    while (next < files.length) {
      signal?.throwIfAborted();
      const i = next++;
      try { results[i] = await probe(id, revision, files[i], token, signal, fetcher); }
      catch (e) { failure = e; }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,files.length)}, worker));
  const verified = results.filter(Boolean);
  if (!verified.length && failure) throw failure;
  return verified;
}
export async function validGGUF(file, bytes = null, explain = false, metadata = null) {
  const fail = message => { if (explain) throw Error(message); return false; };
  let fd;
  try {
    const info = await stat(file);
    if (!info.isFile()) return fail('The saved model path is not a file.');
    if (bytes != null && info.size !== bytes) return fail('Model size changed. Expected ' + bytes + ' bytes, found ' + info.size + '. Re-import or download again.');
    fd = await open(file, 'r');
    const b = Buffer.alloc(probeSize);
    const {bytesRead} = await fd.read(b,0,b.length,0);
    return standalone(b.subarray(0,bytesRead),info.size,metadata) || fail('Unsupported GGUF. Choose a standalone model with weights.');
  } catch (e) {
    if (explain && !e.code) throw e;
    return fail(e.code === 'ENOENT' ? 'Model file missing. Check its folder or download again.' : 'Cannot read model file. Check drive access and permissions.');
  } finally { await fd?.close(); }
}
export async function downloadGGUF({ id, file, directory, token, signal, progress = () => {}, fetcher = fetch }) {
  const target = modelPath(directory, id, file);
  const metaSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000);
  const { revision, files } = await modelInfo(id, token, metaSignal, fetcher);
  const selected = files.find(f => f.name === file);
  if (!selected) throw Error('That GGUF file is not available in this repository.');
  if (selected.bytes != null && await validGGUF(target, selected.bytes)) { progress({ received: selected.bytes, total: selected.bytes, speed: 0, eta: 0 }); return target; }
  await mkdir(dirname(target), { recursive: true });
  if (selected.bytes != null) {
    const disk = await statfs(dirname(target));
    if (disk.bavail * disk.bsize < selected.bytes) throw Error('Not enough disk space for this model.');
  }
  const partial = target + '.' + randomBytes(8).toString('hex') + '.part';
  progress({ received: 0, total: selected.bytes, speed: 0, eta: null });
  const response = await checked(await fetcher(hub + '/' + repoPath(id) + '/resolve/' + revision + '/' + encodeURIComponent(file), { headers: headers(token), signal }));
  const total = selected.bytes ?? (Number(response.headers.get('content-length')) || null);
  let received = 0, at = 0;
  const started = Date.now();
  const report = () => {
    const speed = received * 1000 / Math.max(1, Date.now() - started);
    progress({ received, total, speed, eta: total && speed ? Math.max(0, (total - received) / speed) : null });
  };
  const hash = createHash('sha256');
  const meter = new Transform({ transform(chunk, _, cb) {
    received += chunk.length; hash.update(chunk);
    if (Date.now() - at >= 250) { at = Date.now(); report(); }
    cb(null, chunk);
  } });
  try {
    if (!response.body) throw Error('Model download returned no data.');
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(partial, { flags: 'wx' }), { signal });
    if (total != null && received !== total) throw Error('Incomplete download.');
    if (selected.sha256 && hash.digest('hex').toLowerCase() !== selected.sha256.toLowerCase()) throw Error('Model checksum failed.');
    if (!await validGGUF(partial, total)) throw Error('Downloaded file is not a supported GGUF.');
    await rename(partial, target);
    progress({ received, total: total ?? received, speed: received * 1000 / Math.max(1, Date.now() - started), eta: 0 });
    return target;
  } catch (error) { await rm(partial, { force: true }); throw error; }
}
export function contextSize(requested, maximum = 4096) {
  const max = Math.max(512, Math.min(200000, Math.floor(Number(maximum) || 4096)));
  const min = Math.min(4096, max);
  const auto = requested === 'auto';
  const value = auto ? Math.min(max, 8192) : Number(requested ?? min);
  return Math.max(min, Math.min(max, Number.isFinite(value) ? Math.round(value) : min));
}
export function preferredGpuLayers(bytes, hardware, blocks = 0) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const free = Math.max(0, ...(hardware?.gpus ?? []).map(g => Number(g.freeMiB) || 0));
  const budget = Math.max(0, free * 1048576 - 2 * 1073741824);
  if (budget > bytes) return 99;
  return Math.max(0, Math.min(blocks, Math.floor(blocks * budget / bytes)));
}
async function freePort() {
  const s = createServer();
  return new Promise((resolve, reject) => {
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(err => err ? reject(err) : resolve(port)); });
  });
}
export function startLlama({ executable, model, port, key, alias, context = 4096, gpuLayers = 0 }) {
  const args = ['--host', '127.0.0.1', '--port', String(port), '--model', model, '--ctx-size', String(context),
    '--n-gpu-layers', String(gpuLayers), '--parallel', '1', '--alias', alias, '--api-key', key];
  return spawn(executable, args, { shell: false, cwd: dirname(executable), windowsHide: true, stdio: ['ignore','ignore','pipe'] });
}
export async function launchLocal({ executable, model, alias, context, gpuLayers, signal, spawnModel = startLlama, fetcher = fetch, port: chosenPort, timeoutMs = 180000 }) {
  const port = chosenPort ?? await freePort(), key = randomBytes(24).toString('hex');
  const child = spawnModel({ executable, model, port, key, alias, context, gpuLayers });
  let failure = '', stderr = '';
  child.on('error', e => { failure = e.message; });
  child.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-1500); });
  const baseUrl = 'http://127.0.0.1:' + port + '/v1';
  const stop = () => { try { child.kill(); } catch {} };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      signal?.throwIfAborted();
      if (failure || child.exitCode != null || child.signalCode) throw Error(failure || 'Local engine exited: ' + stderr.trim().slice(-500));
      try {
        const res = await fetcher(baseUrl + '/models', { headers: headers(key), signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          const data = (await res.json()).data?.find(m => m.id === alias);
          if (data) return { child, key, baseUrl, maxContext: Number(data.meta?.n_ctx_train) || null, stop };
        }
      } catch {}
      await sleep(500, undefined, { signal });
    }
    throw Error('Local engine did not become ready. Try a smaller GGUF.');
  } catch (e) { stop(); throw e; } finally { signal?.removeEventListener('abort', stop); }
}
