// Hugging Face GGUF discovery and download foundation for Roamies.
// Node 22+; no Ollama required for downloading. Inference integration is separate.
import { mkdir, writeFile, rename, stat, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';

const API = 'https://huggingface.co';
const clean = s => String(s).replace(/[^a-zA-Z0-9._-]/g, '_');
const getJson = async url => {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Hugging Face returned ${response.status}: ${url}`);
  return response.json();
};
export async function searchGGUF(query, limit = 20) {
  const url = new URL('/api/models', API);
  url.searchParams.set('search', query);
  url.searchParams.set('limit', String(Math.min(Math.max(limit, 1), 100)));
  url.searchParams.set('sort', 'downloads');
  url.searchParams.set('filter', 'gguf');
  const models = await getJson(url);
  return models.filter(m => !m.private && !m.gated && (m.tags ?? []).some(t => t.toLowerCase() === 'gguf' || t.toLowerCase() === 'library:gguf')).map(m => ({
    id: m.id, downloads: m.downloads ?? 0, likes: m.likes ?? 0
  }));
}
export async function listGGUF(repoId) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repoId)) throw new Error('Invalid repository ID');
  const info = await getJson(`${API}/api/models/${repoId}?blobs=true`);
  if (info.gated || info.private) throw new Error('Model requires access or authentication');
  return (info.siblings ?? []).filter(f => f.rfilename.toLowerCase().endsWith('.gguf'))
    .map(f => ({ filename: f.rfilename, size: f.size ?? null }));
}
export async function downloadGGUF({ repoId, filename, directory, onProgress = () => {} }) {
  const files = await listGGUF(repoId);
  if (!files.some(f => f.filename === filename)) throw new Error('File is not listed as a GGUF in this repository');
  const folder = resolve(directory, clean(repoId));
  await mkdir(folder, { recursive: true });
  const target = join(folder, basename(filename));
  const partial = target + '.partial';
  const url = `${API}/${repoId}/resolve/main/${filename.split('/').map(encodeURIComponent).join('/')}?download=true`;
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Download failed: HTTP ${response.status}`);
  const total = Number(response.headers.get('content-length')) || null;
  let received = 0;
  try {
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        onProgress({ received, total, percent: total ? Math.round(received / total * 100) : null });
        callback(null, chunk);
      }
    }), createWriteStream(partial));
    await rename(partial, target);
    const size = (await stat(target)).size;
    await writeFile(join(folder, 'model.json'), JSON.stringify({ repoId, filename, path: target, size }, null, 2));
    return { path: target, size };
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}
if (process.argv[1] && import.meta.url === new URL('file://' + resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'search') console.log(JSON.stringify(await searchGGUF(args.join(' ')), null, 2));
    else if (command === 'files') console.log(JSON.stringify(await listGGUF(args[0]), null, 2));
    else if (command === 'download') {
      const result = await downloadGGUF({ repoId: args[0], filename: args[1], directory: args[2] || './models',
        onProgress: p => process.stderr.write(`\rDownloaded ${(p.received / 1048576).toFixed(1)} MiB${p.percent == null ? '' : ' (' + p.percent + '%)'}`) });
      console.error('\nSaved:', result.path);
    } else {
      console.log('Usage: node huggingface-models.mjs search <query> | files <owner/repo> | download <owner/repo> <file.gguf> [directory]');
      process.exitCode = 1;
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
