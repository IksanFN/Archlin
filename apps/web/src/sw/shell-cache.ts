export const SHELL_CACHE = 'archlin-shell-v1';

export function isShellStylesheet(path: string): boolean {
  return /^\/assets\/[\w.-]+\.css$/.test(path);
}

export function isShellAsset(path: string): boolean {
  return /^\/assets\/[\w.-]+\.(?:css|woff2?)$/.test(path);
}

export function fontUrls(css: string): string[] {
  const found = [...css.matchAll(/url\(\s*["']?(\/assets\/[\w.-]+\.woff2?)["']?\s*\)/g)].flatMap((match) => match[1] ?? []);
  return [...new Set(found)];
}

// Only built styles and fonts are ever stored: HTML and API answers must not outlive a session (K1).
export async function cacheShell(storage: CacheStorage, fetcher: typeof fetch, stylesheet: string): Promise<void> {
  const cache = await storage.open(SHELL_CACHE);
  if ((await cache.match(stylesheet)) !== undefined) return;
  const response = await fetcher(stylesheet);
  if (!response.ok) throw new Error('The stylesheet could not be fetched');
  const fonts = fontUrls(await response.clone().text());
  await cache.addAll(fonts);
  // Stored last, so its presence means the fonts are there too.
  await cache.put(stylesheet, response);
  const keep = new Set([stylesheet, ...fonts]);
  for (const request of await cache.keys()) {
    if (!keep.has(new URL(request.url).pathname)) await cache.delete(request);
  }
}
