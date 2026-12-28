import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';

const source = await readFile('resources/logo.svg');
const icons = await Promise.all(
  [16, 24, 32, 48, 64, 128, 256, 512].map(async (size) => {
    const image = await sharp(source, { density: 384 }).resize(size).ensureAlpha().png().toBuffer();
    if ([32, 128, 512].includes(size))
      await writeFile('src-tauri/icons/' + (size === 512 ? 'icon' : size + 'x' + size) + '.png', image);
    return image;
  }),
);
await writeFile('src-tauri/icons/icon.ico', await pngToIco(icons.slice(0, -1)));
