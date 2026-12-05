// Run by hand after the mark changes; the PNG files it writes are committed.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const icons = new URL('../public/icons/', import.meta.url);
const targets = [
  { source: 'logo.svg', size: 192, file: 'icon-192.png' },
  { source: 'logo.svg', size: 512, file: 'icon-512.png' },
  { source: 'logo-maskable.svg', size: 512, file: 'icon-maskable-512.png' },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const { source, size, file } of targets) {
    const svg = await readFile(new URL(source, icons), 'utf8');
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await page.screenshot({ path: fileURLToPath(new URL(file, icons)), clip: { x: 0, y: 0, width: size, height: size } });
    console.log(`wrote ${file}`);
  }
} finally {
  await browser.close();
}
