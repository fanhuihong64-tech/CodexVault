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

// The Windows shell caches icons by path. Use a new path on every upgrade.
const configFile = 'src-tauri/tauri.conf.json';
const config = JSON.parse(await readFile(configFile, 'utf8'));
const target = 'icons/CodexVault-' + config.version + '.ico';
if (config.bundle.resources['icons/icon.ico'] !== target) {
  config.bundle.resources['icons/icon.ico'] = target;
  await writeFile(configFile, JSON.stringify(config, null, 2) + '\n');
}
