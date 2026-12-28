import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
const manifest = await readFile('src-tauri/Cargo.toml', 'utf8');
assert.equal(version, config.version);
assert.equal(version, manifest.match(/^version = "(.+)"$/m)?.[1]);
assert.equal(process.arch, 'x64');
assert.equal(process.platform, 'win32');
const release = 'src-tauri/target/release/';
const files = [
  ['codex-vault.exe', 'Portable'],
  ['bundle/nsis/CodexVault_' + version + '_x64-setup.exe', 'Setup'],
];
await mkdir('dist', { recursive: true });
const sums = [];
for (const [file, kind] of files) {
  const name = 'CodexVault-Tauri-' + kind + '-' + version + '-x64.exe';
  const out = 'dist/' + name;
  const exe = await readFile(release + file);
  assert.equal(exe.subarray(0, 2).toString(), 'MZ');
  assert.ok(exe.length > 1_000_000);
  if (kind === 'Portable') assert.equal(exe.readUInt16LE(exe.readUInt32LE(60) + 4), 0x8664);
  await copyFile(release + file, out);
  assert.ok((await readFile(out)).equals(exe));
  sums.push(createHash('sha256').update(exe).digest('hex') + '  ' + name);
}
await writeFile('dist/CodexVault-Tauri-' + version + '-SHA256SUMS.txt', sums.join('\n') + '\n');
console.log(sums.join('\n'));
