// Run separately on the Windows beta runner with the installed llama-server binary.
// The test model is cached only on the runner; it is not included in the installer.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchGGUF, modelFiles, downloadGGUF, launchLocal } from '../huggingface-local.mjs';
import { ManagedChat } from '../managed-chat.mjs';

const executable = process.argv[2];
if (!executable) throw Error('Pass the installed llama-server executable.');
const directory = await mkdtemp(join(tmpdir(), 'roamgpt-qwen-smoke-'));
const signal = AbortSignal.timeout(12 * 60_000);
let runtime;
try {
  const repo = 'Qwen/Qwen2.5-0.5B-Instruct-GGUF';
  const matches = await searchGGUF('Qwen2.5-0.5B-Instruct-GGUF', undefined, signal);
  if (!matches.length) throw Error('Hugging Face search returned no Qwen models.');
  const files = await modelFiles(repo, undefined, signal);
  const candidate = files.find(f => /q4_k_m\.gguf$/i.test(f.name));
  if (!candidate) throw Error('The Qwen smoke-test repository does not list Q4_K_M.');
  console.log('Downloading ' + candidate.name);
  const model = await downloadGGUF({ id: repo, file: candidate.name, directory, signal });
  runtime = await launchLocal({ executable, model, alias: 'qwen-smoke', context: 4096, gpuLayers: 0, signal });
  const chat = new ManagedChat({ ...runtime, alias: 'qwen-smoke', context: 4096 });
  chat.setSignal(signal);
  let answer = '';
  for await (const event of chat.prompt('Reply with a brief friendly greeting.')) if (event.type === 'text_delta') answer += event.text;
  if (!answer.trim()) throw Error('Qwen did not produce a text reply.');
  console.log('Qwen responded through the bundled runtime:', answer.slice(0, 150));
} finally {
  if (runtime) {
    runtime.stop();
    if (runtime.child.exitCode == null) await Promise.race([
      new Promise(resolve => runtime.child.once('exit', resolve)),
      new Promise(resolve => setTimeout(resolve, 5000)),
    ]);
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
