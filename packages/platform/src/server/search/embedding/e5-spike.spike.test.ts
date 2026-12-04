import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noopLogger } from '@archlin/testing/fakes';
import { describe, expect, it } from 'vitest';
import { createE5LocalEmbeddingProvider } from './e5-local';
import { parseModelManifest } from './manifest';

const DEFAULT_MODELS_DIR = fileURLToPath(new URL('../../../../../../models/cache', import.meta.url));
const MANIFEST_URL = new URL('../../../../../../models/multilingual-e5-small.json', import.meta.url);
const modelsDir = process.env.ARCHLIN_MODELS_DIR ?? DEFAULT_MODELS_DIR;
const outPath = process.env.SPIKE_OUT ?? 'test-results/e5-spike.json';

const SHORT_QUERIES = [
  'rollback postgres',
  'rotasi sertifikat TLS',
  'kontrak maintenance sinar data',
  'resep rendang',
  'CrashLoopBackOff',
  'freeze rilis',
  'cheatsheet psql',
  'migra wiregu',
  'onboard develop',
  'perpan doma',
  'retrospek sprint',
  'monste tanam',
  'penawar kasir',
  'offboard karyaw',
  'rollbak postgress',
  'sertifkat wildcrad',
  'kubernetis crashloop',
  'rendang dagin sapih',
  'tailscle terputus',
  'invioce klien',
  'monitring grafana',
  'cara naikin server ke production',
  'cara balikin db kalau migrasi gagal',
  'antrean job tidak diproses',
  'penyimpanan server hampir habis',
  'bagaimana menagih pembayaran klien yang telat',
  'email kantor dianggap spam oleh gmail',
  'mencabut akses orang yang resign',
  'how to restore an encrypted backup',
  'change the database password',
  'year end deployment freeze',
  'batasi jumlah request per IP',
  'new developer first day checklist',
  'membatalkan commit terakhir',
  'family health insurance policy',
  'naikin ke prod',
  'rate card',
  'dua minggu sebelum sertifikat habis',
  'saat klien minta tagihan',
  'liburan jogja',
  'setelah server hilang atau rusak',
  'bitwarden',
  'harga saham tesla hari ini',
  'lirik lagu kebangsaan jepang',
  'xqzv plorbt',
  'restore database backup',
  'ssh hardening',
  'redis eviction policy',
  'git reset soft',
  'jadwal servis mobil',
];

const PASSAGE_UNIT =
  'Periksa log layanan lalu catat hasilnya.';

interface GoldenNote {
  id: string;
  text: string;
}

const NOTES: GoldenNote[] = [
  {
    id: 'g01',
    text: 'Rollback Postgres 16 setelah migrasi gagal. Mengembalikan database Postgres 16 ke snapshot sebelum migrasi saat migrasi skema gagal. Hentikan aplikasi web dan worker. Pulihkan snapshot volume yang diambil sebelum migrasi, lalu jalankan pg_restore dengan opsi --clean. Verifikasi jumlah baris tabel utama sebelum menyalakan kembali layanan.',
  },
  {
    id: 'g02',
    text: 'Deploy ke production. Langkah merilis versi baru aplikasi ke server production. Tag rilis di git, bangun image Docker, jalankan migrasi lewat container migrate, lalu ganti container web dan worker satu per satu. Pantau log selama sepuluh menit setelah rilis.',
  },
  {
    id: 'g03',
    text: 'Rotasi sertifikat TLS wildcard. Mengganti sertifikat TLS wildcard sebelum kedaluwarsa. Buat CSR baru, ajukan ke penyedia sertifikat, pasang sertifikat dan rantai intermediate di reverse proxy, lalu reload tanpa downtime. Cek tanggal kedaluwarsa dengan openssl s_client.',
  },
  {
    id: 'g06',
    text: 'Pemulihan backup terenkripsi age. Memulihkan seluruh server dari file backup yang dienkripsi dengan age. Salin file backup dan kunci privat age ke mesin baru. Dekripsi dengan age -d, pulihkan dump database dan arsip file, lalu jalankan aplikasi dan login dengan 2FA untuk memastikan.',
  },
  {
    id: 'g13',
    text: 'Onboarding developer baru. Daftar langkah agar developer baru bisa mulai bekerja di hari pertama. Buat akun git dan Tailscale, bagikan akses repositori, jelaskan alur review kode, dan pasangkan dengan mentor selama dua minggu pertama.',
  },
  {
    id: 'g24',
    text: 'Cara membuat invoice untuk klien. Prosedur membuat dan mengirim invoice bulanan. Buat invoice dari template, cantumkan nomor kontrak, kirim sebagai PDF lewat email, dan catat tanggal jatuh tempo empat belas hari.',
  },
  {
    id: 'g27',
    text: 'Freeze rilis akhir tahun. Tidak ada rilis ke production dari 20 Desember sampai 3 Januari. Hanya perbaikan darurat yang boleh dirilis selama freeze, dengan persetujuan pemilik produk.',
  },
  {
    id: 'g31',
    text: 'Template email penagihan. Teks email sopan untuk mengingatkan pembayaran yang terlambat. Sapa klien, sebutkan nomor invoice dan tanggal jatuh tempo, lampirkan invoice, dan tawarkan bantuan bila ada kendala pembayaran.',
  },
  {
    id: 'g41',
    text: 'Nginx rate limiting config. How to limit requests per IP in nginx. Define a zone with limit_req_zone keyed by binary_remote_addr, then apply limit_req with a burst value inside the location block.',
  },
  {
    id: 'g48',
    text: 'Mengatasi email masuk spam. Memperbaiki email perusahaan yang masuk folder spam penerima. Periksa catatan SPF, DKIM, dan DMARC di DNS. Pastikan alamat pengirim sama dengan domain yang diautentikasi dan uji dengan layanan pemeriksa header.',
  },
];

const PAIRS: { query: string; target: string }[] = [
  { query: 'cara balikin db kalau migrasi gagal', target: 'g01' },
  { query: 'cara naikin server ke production', target: 'g02' },
  { query: 'dua minggu sebelum sertifikat habis', target: 'g03' },
  { query: 'how to restore an encrypted backup', target: 'g06' },
  { query: 'new developer first day checklist', target: 'g13' },
  { query: 'saat klien minta tagihan', target: 'g24' },
  { query: 'year end deployment freeze', target: 'g27' },
  { query: 'bagaimana menagih pembayaran klien yang telat', target: 'g31' },
  { query: 'batasi jumlah request per IP', target: 'g41' },
  { query: 'email kantor dianggap spam oleh gmail', target: 'g48' },
];

function rssMb(): number {
  return process.memoryUsage().rss / (1024 * 1024);
}

function percentile(sorted: readonly number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? Number.NaN;
}

function summarize(samples: readonly number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[sorted.length - 1] ?? Number.NaN,
  };
}

async function timeMs(run: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await run();
  return performance.now() - start;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return sum;
}

describe('e5 spike', () => {
  it('measures load, memory, latency and similarity spread', async () => {
    const manifest = parseModelManifest(JSON.parse(await readFile(MANIFEST_URL, 'utf8')));
    const provider = createE5LocalEmbeddingProvider({ modelsDir, manifest, logger: noopLogger });

    const rssBeforeMb = rssMb();
    const loadMs = await timeMs(() => provider.warmUp());
    const rssAfterLoadMb = rssMb();
    expect(provider.status()).toBe('ready');
    expect(provider.dimensions).toBe(384);

    for (let i = 0; i < 10; i += 1) {
      await provider.embedQuery(SHORT_QUERIES[i] ?? 'warm');
    }
    const querySamples: number[] = [];
    for (const query of SHORT_QUERIES) {
      querySamples.push(await timeMs(() => provider.embedQuery(query)));
    }

    // A numeric prefix keeps passages distinct while the token count stays in the 380-400 band.
    let body = PASSAGE_UNIT;
    const passageFor = (n: number) => `${n}. ${body}`;
    while (provider.countTokens(passageFor(29)) < 380) {
      body = `${body} ${PASSAGE_UNIT}`;
    }
    const tokenCounts = Array.from({ length: 30 }, (_, i) => provider.countTokens(passageFor(i)));
    const tokensPerPassage = { min: Math.min(...tokenCounts), max: Math.max(...tokenCounts) };

    const passageSamples: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      passageSamples.push(await timeMs(() => provider.embedPassages([passageFor(i)])));
    }

    const batch = Array.from({ length: 16 }, (_, i) => passageFor(i));
    const batchSamples: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      batchSamples.push(await timeMs(() => provider.embedPassages(batch)));
    }
    const rssAfterWorkMb = rssMb();

    const noteVectors = await provider.embedPassages(NOTES.map((note) => note.text));
    const pairs = [];
    for (const pair of PAIRS) {
      const queryVector = await provider.embedQuery(pair.query);
      let targetCos = Number.NaN;
      let bestOtherCos = -Infinity;
      NOTES.forEach((note, index) => {
        const cos = cosine(queryVector, noteVectors[index] ?? []);
        if (note.id === pair.target) {
          targetCos = cos;
        } else if (cos > bestOtherCos) {
          bestOtherCos = cos;
        }
      });
      pairs.push({ query: pair.query, target: pair.target, targetCos, bestOtherCos });
    }
    const quality = {
      pairs,
      marginMin: Math.min(...pairs.map((p) => p.targetCos - p.bestOtherCos)),
      targetCosMin: Math.min(...pairs.map((p) => p.targetCos)),
      otherCosMax: Math.max(...pairs.map((p) => p.bestOtherCos)),
    };

    const result = {
      machine: {
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model ?? 'unknown',
        totalMemGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
        node: process.version,
      },
      loadMs,
      rssBeforeMb,
      rssAfterLoadMb,
      rssAfterWorkMb,
      queryMs: summarize(querySamples),
      passageMs: summarize(passageSamples),
      batch16Ms: { p50: summarize(batchSamples).p50, p95: summarize(batchSamples).p95 },
      tokensPerPassage,
      quality,
    };

    console.table({
      loadMs,
      rssBeforeMb,
      rssAfterLoadMb,
      rssAfterWorkMb,
      queryP50: result.queryMs.p50,
      queryP95: result.queryMs.p95,
      queryMax: result.queryMs.max,
      passageP50: result.passageMs.p50,
      passageP95: result.passageMs.p95,
      passageMax: result.passageMs.max,
      batch16P50: result.batch16Ms.p50,
      batch16P95: result.batch16Ms.p95,
      tokensMin: tokensPerPassage.min,
      tokensMax: tokensPerPassage.max,
      targetCosMin: quality.targetCosMin,
      otherCosMax: quality.otherCosMax,
      marginMin: quality.marginMin,
    });
    console.table(pairs);

    const resolvedOut = resolve(outPath);
    await mkdir(dirname(resolvedOut), { recursive: true });
    await writeFile(resolvedOut, `${JSON.stringify(result, null, 2)}\n`);
  });
});
