import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const svgPath = resolve(root, 'resources/logo.svg');
const svg = await readFile(svgPath);

async function png(size, outPath) {
  await mkdir(dirname(outPath), { recursive: true });
  await sharp(svg, { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toFile(outPath);
  return readFile(outPath);
}

await mkdir(resolve(root, 'build'), { recursive: true });
await mkdir(resolve(root, 'resources/icons'), { recursive: true });

const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const pngs = {};
for (const size of sizes) {
  pngs[size] = await png(size, resolve(root, 'resources/icons', `icon-${size}.png`));
}
await copyFile(resolve(root, 'resources/icons/icon-512.png'), resolve(root, 'build/icon.png'));
await copyFile(resolve(root, 'resources/icons/icon-32.png'), resolve(root, 'resources/tray.png'));

const ico = await pngToIco([pngs[16], pngs[24], pngs[32], pngs[48], pngs[64], pngs[128], pngs[256]]);
await writeFile(resolve(root, 'build/icon.ico'), ico);

try {
  const mod = await import('png2icons');
  const png2icons = mod.default ?? mod;
  if (typeof png2icons.createICNS === 'function') {
    const icns = png2icons.createICNS(pngs[512], png2icons.BICUBIC, 0);
    if (icns) await writeFile(resolve(root, 'build/icon.icns'), icns);
  }
} catch (err) {
  console.warn('ICNS generation skipped:', err?.message ?? err);
}

await copyFile(svgPath, resolve(root, 'resources/icons/logo.svg'));
console.log('Icons generated.');
