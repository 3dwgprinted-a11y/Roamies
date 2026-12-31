import { mkdir, stat, rename, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { join, basename } from 'node:path';

const hub = 'https://huggingface.co';
const headers = token => token ? { Authorization: 'Bearer ' + token } : {};
const checked = async response => { if (!response.ok) throw Error('Hugging Face HTTP ' + response.status); return response; };
const repoPath = id => { if (!/^[\w.-]+\/[\w.-]+$/.test(id) || id.split('/').some(x => x === '.' || x === '..')) throw Error('Invalid model repository'); return id.split('/').map(encodeURIComponent).join('/'); };
export async function searchGGUF(query, token, signal) {
  const url = new URL(hub + '/api/models');
  url.search = new URLSearchParams({ search: String(query).slice(0,200), filter: 'gguf', sort: 'downloads', direction: '-1', limit: '30' });
  return (await checked(await fetch(url, { headers: headers(token), signal }))).json();
}
export async function modelFiles(id, token, signal) {
  const data = await (await checked(await fetch(hub + '/api/models/' + repoPath(id) + '?blobs=true', { headers: headers(token), signal }))).json();
  return (data.siblings || []).filter(x => /\.gguf$/i.test(x.rfilename)).map(x => ({ name: x.rfilename, bytes: x.size ?? x.lfs?.size ?? null }));
}
export async function downloadGGUF({ id, file, directory, token, signal, progress = () => {} }) {
  const repo = repoPath(id);
  if (!/^[\w.+-]+\.gguf$/i.test(file) || basename(file) !== file) throw Error('Select a single GGUF file');
  const folder = join(directory, ...id.split('/'));
  await mkdir(folder, { recursive: true });
  const target = join(folder, file), partial = target + '.part';
  const response = await checked(await fetch(hub + '/' + repo + '/resolve/main/' + encodeURIComponent(file), { headers: headers(token), signal }));
  const total = Number(response.headers.get('content-length')) || null;
  let received = 0;
  async function* chunks(source) { for await (const chunk of source) { received += chunk.length; progress({ received, total }); yield chunk; } }
  try {
    await pipeline(Readable.fromWeb(response.body), chunks, createWriteStream(partial, { flags: 'wx' }), { signal });
    if (total !== null && (await stat(partial)).size !== total) throw Error('Incomplete download');
    await rename(partial, target);
    return target;
  } catch (error) { await rm(partial, { force: true }); throw error; }
}
export function startLlama({ executable, model, projector, port = 17891, context = 16384, gpuLayers = 99 }) {
  const args = ['--host','127.0.0.1','--port',String(port),'--model',model,'--ctx-size',String(context),'--n-gpu-layers',String(gpuLayers),'--alias','roamgpt-local'];
  if (projector) args.push('--mmproj', projector);
  return spawn(executable, args, { shell: false, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
}
