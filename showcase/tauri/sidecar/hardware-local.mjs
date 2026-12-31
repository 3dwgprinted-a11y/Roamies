import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const MiB = 1024 * 1024;
export async function hardwareSnapshot() {
  const ram = { totalMiB: Math.floor(os.totalmem()/MiB), freeMiB: Math.floor(os.freemem()/MiB) };
  ram.usedMiB = ram.totalMiB - ram.freeMiB;
  let gpus = [];
  try {
    const { stdout } = await exec('nvidia-smi', ['--query-gpu=index,name,memory.total,memory.used,memory.free,utilization.gpu','--format=csv,noheader,nounits'], { timeout: 3000, windowsHide: true });
    gpus = stdout.trim().split(/\r?\n/).filter(Boolean).map(line => {
      const [index,name,total,used,free,util] = line.split(',').map(s => s.trim());
      const number = s => s && Number.isFinite(Number(s)) ? Number(s) : null;
      return { index: number(index), name, totalMiB: number(total), usedMiB: number(used), freeMiB: number(free), utilization: number(util) };
    });
  } catch { /* NVIDIA telemetry unavailable; do not invent values. */ }
  return { at: Date.now(), ram, gpus };
}
export function planModel({ modelBytes, layers, hardware, context = 16384, reserveMiB = 1536 }) {
  if (!Number.isFinite(modelBytes) || modelBytes <= 0 || !Number.isInteger(layers) || layers <= 0) throw Error('Model size and layer count required');
  const gpu = [...hardware.gpus].filter(g => Number.isFinite(g.freeMiB)).sort((a,b) => b.freeMiB-a.freeMiB)[0];
  const weightsMiB = modelBytes / MiB;
  const available = Math.max(0, (gpu?.freeMiB ?? 0) - reserveMiB);
  const gpuLayers = Math.min(layers, Math.floor(layers * available / weightsMiB));
  const cpuWeightsMiB = Math.ceil(weightsMiB * (1 - gpuLayers/layers));
  const ramBudget = Math.max(0, hardware.ram.freeMiB - 4096);
  return { gpuIndex: gpu?.index ?? null, gpuLayers, context, cpuWeightsMiB, estimatedFits: cpuWeightsMiB <= ramBudget, estimateOnly: true };
}
