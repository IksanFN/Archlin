import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

// The only connection the project makes to Hugging Face. Every file is checked against the pinned manifest before it
// is kept, so a changed upstream file can never end up in the models directory.
const rootDir = fileURLToPath(new URL('..', import.meta.url));
const targetDir = resolve(process.argv[2] ?? resolve(rootDir, 'models', 'cache'));
const manifest = JSON.parse(await readFile(resolve(rootDir, 'models', 'multilingual-e5-small.json'), 'utf8'));

const ALLOWED_EXTENSIONS = new Set(['.json', '.onnx']);

// Same rules as the manifest parser in the platform package: a manifest entry must never address a place outside the
// models directory, whatever the OS path syntax.
function isSafeRelativePath(path) {
  if (typeof path !== 'string' || path.length === 0) return false;
  if (path.startsWith('/') || path.startsWith('\\') || /^[A-Za-z]:/.test(path)) return false;
  if (path.includes('..') || path.includes('\\')) return false;
  return path.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function assertSafeManifest() {
  if (!isSafeRelativePath(manifest.repo)) throw new Error('manifest repo not allowed');
  for (const file of manifest.files) {
    if (!isSafeRelativePath(file.path) || !ALLOWED_EXTENSIONS.has(extname(file.path))) {
      throw new Error(`manifest path not allowed: ${file.path}`);
    }
  }
}

function destinationOf(file) {
  const repoDir = resolve(targetDir, manifest.repo);
  const destination = resolve(repoDir, file.path);
  const fromRepo = relative(repoDir, destination);
  if (fromRepo.startsWith('..') || isAbsolute(fromRepo)) throw new Error(`manifest path not allowed: ${file.path}`);
  return destination;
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

  // Unique per download so two concurrent runs never write into the same file.
  const partial = `${destination}.${process.pid}.${randomUUID()}.partial`;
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

let destinations;
try {
  assertSafeManifest();
  destinations = manifest.files.map(destinationOf);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

let failed = false;
for (const [index, file] of manifest.files.entries()) {
  const destination = destinations[index];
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
