// Model storage is only exposed to the user-operated Models settings, not to the agent's tools.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { modelKey, modelPath, validGGUF } from './huggingface-local.mjs';
import { checkRead, SAFE } from './safety.mjs';
import os from 'node:os';

const run = promisify(execFile);
const PICKER = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.Opacity = 0
try {
  $owner.Show()
  if ($env:ROAMGPT_PICK_KIND -eq 'folder') {
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = 'Choose a folder for RoamGPT model downloads'
    $dialog.ShowNewFolderButton = $true
    if (Test-Path -LiteralPath $env:ROAMGPT_PICK_DIR -PathType Container) { $dialog.SelectedPath = $env:ROAMGPT_PICK_DIR }
  } else {
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.Title = 'Browse local GGUF models'
    $dialog.Filter = 'GGUF models (*.gguf)|*.gguf'
    $dialog.CheckFileExists = $true
    $dialog.Multiselect = $false
    if (Test-Path -LiteralPath $env:ROAMGPT_PICK_DIR -PathType Container) { $dialog.InitialDirectory = $env:ROAMGPT_PICK_DIR }
  }
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    $value = if ($env:ROAMGPT_PICK_KIND -eq 'folder') { $dialog.SelectedPath } else { $dialog.FileName }
    [Console]::WriteLine(($value | ConvertTo-Json -Compress))
  } else { [Console]::WriteLine('null') }
} finally {
  if ($dialog) { $dialog.Dispose() }
  $owner.Dispose()
}
`;
export async function pickModelPath(kind, directory, { platform = process.platform, runner = run } = {}) {
  if (!['folder', 'file'].includes(kind)) throw Error('Invalid file picker request.');
  if (platform !== 'win32') throw Error('The native model picker is available in the Windows beta.');
  // The script is fixed. Paths are passed only as data via the environment and never evaluated as code.
  const { stdout } = await runner('powershell.exe', ['-NoProfile', '-STA', '-Command', PICKER], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, ROAMGPT_PICK_KIND: kind, ROAMGPT_PICK_DIR: directory },
  });
  const selected = JSON.parse(stdout.trim());
  if (selected === null) return null;
  if (typeof selected !== 'string' || !path.isAbsolute(selected)) throw Error('The picker returned an invalid path.');
  return selected;
}
export async function importModel(selected, { home = os.homedir() } = {}) {
  if (!path.isAbsolute(selected) || !/\.gguf$/i.test(selected) || /mmproj|projector|-\d{5}-of-\d{5}\.gguf$/i.test(path.basename(selected))) {
    throw Error('Choose a single-file GGUF chat model, not a projector or split shard.');
  }
  const file = await realpath(selected);
  const access = checkRead(file, home);
  if (access.level !== SAFE) throw Error(access.reason);
  const info = await stat(file);
  if (!info.isFile() || !await validGGUF(file)) throw Error('This file is not a supported GGUF model.');
  return { key: modelKey('local-import', process.platform === 'win32' ? file.toLowerCase() : file),
    repo: 'Local file', file: path.basename(file), localPath: file, bytes: info.size, context: 4096, maxContext: 4096 };
}
export function entryPath(entry, defaultDirectory) {
  if (entry.localPath) {
    if (typeof entry.localPath !== 'string' || !path.isAbsolute(entry.localPath) ||
        !/\.gguf$/i.test(entry.localPath) || entry.file !== path.basename(entry.localPath) ||
        entry.key !== modelKey('local-import', process.platform === 'win32' ? entry.localPath.toLowerCase() : entry.localPath)) throw Error('Invalid imported model path.');
    return entry.localPath;
  }
  if (entry.key !== modelKey(entry.repo, entry.file)) throw Error('Invalid downloaded model.');
  const root = entry.directory || defaultDirectory;
  if (!path.isAbsolute(root)) throw Error('Invalid model storage folder.');
  return modelPath(root, entry.repo, entry.file);
}
