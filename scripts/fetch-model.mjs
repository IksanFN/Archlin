import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

// The only connection the project makes to Hugging Face. Every file is checked against the pinned manifest before it
// is kept, so a changed upstream file can never end up in the models directory.
const rootDir = fileURLToPath(new URL('..', import.meta.url));
const targetDir = resolve(process.argv[2] ?? resolve(rootDir, 'models', 'cache'));
const manifest = JSON.parse(await readFile(resolve(rootDir, 'models', 'multilingual-e5-small.json'), 'utf8'));

const ALLOWED_EXTENSIONS = new Set(['.json', '.onnx']);

function assertSafePath(path) {
  const unsafe =
    path.includes('..') ||
    path.startsWith('/') ||
    path.startsWith('\\') ||
    !ALLOWED_EXTENSIONS.has(extname(path));
  if (unsafe) throw new Error(`manifest path not allowed: ${path}`);
}

async function hashFile(path) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

async function isVerified(path, file) {
  const info = await stat(path).catch(() => null);
  return info !== null && info.size === file.size && (await hashFile(path)) === file.sha256;
}

async function download(file, destination) {
  const url = `https://huggingface.co/${manifest.repo}/resolve/${manifest.revision}/${file.path}`;
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || response.body === null) throw new Error(`download failed for ${file.path}: HTTP ${response.status}`);

  const partial = `${destination}.partial`;
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  await mkdir(dirname(destination), { recursive: true });
  try {
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(partial));
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  if (size !== file.size || hash.digest('hex') !== file.sha256) {
    await rm(partial, { force: true });
    return false;
  }
  await rename(partial, destination);
  return true;
}

for (const file of manifest.files) assertSafePath(file.path);

let failed = false;
for (const file of manifest.files) {
  const destination = resolve(targetDir, manifest.repo, file.path);
  if (await isVerified(destination, file)) {
    console.log(`ok ${file.path}`);
  } else if (await download(file, destination)) {
    console.log(`downloaded ${file.path}`);
  } else {
    console.log(`mismatch ${file.path}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
