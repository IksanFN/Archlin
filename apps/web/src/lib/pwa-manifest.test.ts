import { readFileSync } from 'node:fs';
import { isAcceptedCaptureMime } from '@archlin/platform/server';
import { ARCHLIN_MARK } from '@archlin/ui/lib/archlin-mark';
import { describe, expect, it } from 'vitest';
import { messages } from '../i18n/id';

interface Manifest {
  name: string;
  short_name: string;
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; purpose: string }[];
  share_target: { action: string; method: string; enctype: string; params: { files: { name: string; accept: string[] }[] } };
}

const publicFile = (path: string) => readFileSync(new URL(`../../public${path}`, import.meta.url));
const manifest = () => JSON.parse(publicFile('/manifest.webmanifest').toString('utf8')) as Manifest;
// The IHDR chunk puts width and height right after the signature and the chunk header.
const pngSize = (path: string) => {
  const bytes = publicFile(path);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};
const pathsIn = (path: string) => [...publicFile(path).toString('utf8').matchAll(/\sd="([^"]+)"/g)].map((match) => match[1]);

describe('PWA manifest and icons', () => {
  it('installs as a standalone app named like the product, with a short launcher label', () => {
    expect(manifest()).toMatchObject({
      name: messages.productName,
      short_name: messages.appName,
      start_url: '/',
      scope: '/',
      display: 'standalone',
    });
  });

  it('ships icons with the sizes they declare and one maskable icon', () => {
    const { icons } = manifest();
    for (const icon of icons) expect(pngSize(icon.src)).toEqual(icon.sizes.split('x').map(Number));
    expect(icons.filter((icon) => icon.purpose === 'maskable')).toHaveLength(1);
  });

  it('shares into the capture route with an accept list the server agrees with', () => {
    const { share_target: target } = manifest();
    expect(target).toMatchObject({ action: '/capture/share', method: 'POST', enctype: 'multipart/form-data' });
    const accept = target.params.files[0]?.accept ?? [];
    expect(accept).not.toHaveLength(0);
    for (const type of accept) expect(isAcceptedCaptureMime(type === 'image/*' ? 'image/png' : type)).toBe(true);
  });

  it('uses the dark background token for the splash colors', () => {
    const tokens = readFileSync(new URL('../../../../packages/ui/src/styles/tokens.css', import.meta.url), 'utf8');
    expect(tokens).toContain(`--grok-color-bg: ${manifest().background_color};`);
    expect(manifest().theme_color).toBe(manifest().background_color);
  });

  it('draws the same mark in the sidebar, the icon files and the favicon', () => {
    for (const file of ['/icons/logo.svg', '/icons/logo-maskable.svg', '/favicon.svg']) {
      expect(pathsIn(file)).toEqual([...ARCHLIN_MARK.paths]);
    }
  });
});
