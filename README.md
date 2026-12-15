# Archlin Cortex

Platform pribadi self-hosted untuk satu pengguna: inti platform (akun, sesi, verifikasi dua langkah, outbox, worker) dan, di milestone berikutnya, modul Knowledge Base sebagai pengganti Docmost. Semua data tinggal di server sendiri: tanpa telemetri, tanpa CDN, tanpa API AI di cloud.

## Prasyarat (Windows)

- Node 24 (`.node-version`) dan pnpm 12.18.0 (`npm install -g pnpm@12.18.0`)
- Podman dengan mesin yang sedang berjalan (`podman machine start`), untuk database dev, test integrasi, E2E, dan stack lokal
- Penyedia compose untuk `podman compose`: di Podman Desktop buka Settings → Resources → Compose → Setup. Cek dengan `podman compose version`
- Git Bash untuk skrip `docker/*.sh` (nama folder `docker/` tetap, isinya dijalankan dengan Podman)
- Opsional: `gitleaks` (`winget install Gitleaks.Gitleaks`). Tanpa itu, hook pre-commit memakai image `ghcr.io/gitleaks/gitleaks` lewat Podman.

Setelah memasang Podman, buka ulang terminal dan editor agar perintah `podman` dikenali.

## Setup untuk pengembangan

```bash
pnpm install
pnpm hooks:install                 # pasang hook pre-commit pemindai secret
node scripts/generate-env.mjs      # membuat .env dan .env.migrate dengan secret baru; nilai tidak ditampilkan
pnpm db:up                         # Postgres dev di 127.0.0.1:54329
pnpm --filter @archlin/migrate build && pnpm --filter @archlin/migrate start
pnpm --filter @archlin/web dev     # http://localhost:3000
pnpm --filter @archlin/worker build && pnpm --filter @archlin/worker start   # di terminal lain
```

Kunjungan pertama ke aplikasi membuka halaman setup untuk membuat satu-satunya akun. Halaman itu meminta kode setup, yaitu nilai `ARCHLIN_SETUP_TOKEN` di `.env`. Tampilkan dengan:

```powershell
Select-String -Path .env -Pattern '^ARCHLIN_SETUP_TOKEN='
```

Hanya proses `apps/migrate` yang boleh memegang `MIGRATOR_DATABASE_URL`. Web dan worker menolak start bila variabel itu ada di lingkungannya.

## Perintah

Jalankan dari folder `cortex/`.

| Perintah | Fungsi |
|---|---|
| `pnpm verify` | Lint, typecheck, test unit, dan `pnpm audit --prod --audit-level high` |
| `pnpm lint` / `pnpm typecheck` | ESLint (termasuk aturan batas modul) dan TypeScript |
| `pnpm test:unit` | Test unit, tanpa Podman |
| `pnpm test:int` | Test integrasi dengan Testcontainers (`pgvector/pgvector:pg17`), butuh Podman |
| `pnpm test:e2e` | Build web dan migrate, buat ulang database `cortex_e2e`, jalankan Playwright (chromium, firefox, mobile) di port 3100. Pertama kali: `pnpm --filter @archlin/web exec playwright install chromium firefox` |
| `pnpm db:up` / `pnpm db:down` | Postgres dev |
| `pnpm stack:up` / `stack:down` / `stack:logs` | Stack lokal (lihat di bawah) |
| `pnpm hooks:install` | Mengarahkan Git ke `.githooks` |
| `bash docker/restore.sh <backup> <identity>` | Memulihkan backup |
| `bash docker/verify-restore.sh <identity> --confirm-destroy` | Uji backup dan restore ke volume kosong |

Tidak ada workflow CI di repo ini. Pemeriksaan dijalankan lokal dengan `pnpm verify`, lalu `pnpm test:int` dan `pnpm test:e2e` sebelum merge.

Di Windows, `exec` lewat API Podman (named pipe) tidak pernah menutup aliran output untuk klien Node, sehingga `container.exec()` dan cek port bawaan Testcontainers macet. Karena itu helper test menunggu health check saja dan menjalankan `psql` lewat `podman exec`. Pakai pola yang sama untuk test baru. `podman compose` tidak terdampak.

## Stack lokal

```bash
node scripts/generate-env.mjs
pnpm stack:up                       # http://localhost:8080
```

`stack:up` membangun ulang image hanya dari langkah yang berubah: model dan paket npm diunduh lagi hanya ketika manifest model atau `pnpm-lock.yaml` berubah, bukan ketika kode berubah. Stage build diberi tag `localhost/archlin-build:cache` (lewat service `build-cache`, yang tidak pernah dijalankan) supaya cache itu tetap ada, lalu image `<none>` sisa build lama yang berlabel `io.archlin.stack=cortex` dihapus otomatis. Image proyek lain tidak tersentuh.

Stack berisi Postgres (tanpa port yang dibuka ke host), `migrate` (sekali jalan), `web` (hanya di `127.0.0.1`), `worker` (tanpa jalur keluar langsung), `egress` (satu-satunya jalan notifikasi keluar, lihat [Notifikasi](#notifikasi)), dan `backup`. Layanan `backup` menolak start sebelum `BACKUP_AGE_RECIPIENT` terisi; langkahnya ada di bagian berikut. Cek kesehatan: `curl http://localhost:8080/health` menjawab `{"db":"ok","migrations":"ok"}`.

Di server Linux, Podman tidak punya daemon yang menyalakan ulang container setelah reboot. Aktifkan `sudo systemctl enable podman-restart.service` agar kebijakan `restart: unless-stopped` berlaku sejak boot (untuk Podman rootful; rootless belum diuji).

## Backup dan restore

Backup harian jam 02:00 (`BACKUP_TZ`) disimpan 14 hari di volume `backups` sebagai `archlin-<waktu>.tar.age`: dump database, file unggahan, dan manifest dengan checksum, dienkripsi dengan kunci publik `age`. Kunci privatnya tidak pernah ada di server.

1. Buat pasangan kunci sekali saja, di luar repo:
   ```bash
   podman compose -f docker/compose.yml --env-file .env build backup
   podman compose -f docker/compose.yml --env-file .env run --rm --no-deps --entrypoint age-keygen backup > "$USERPROFILE/archlin-backup.agekey"
   ```
2. Salin baris `# public key: age1...` ke `BACKUP_AGE_RECIPIENT` di `.env`, lalu `pnpm stack:up`.
3. **Simpan kunci privat (`archlin-backup.agekey`) dan `TOTP_ENC_KEY` di luar server**, misalnya di password manager. Tanpa kunci privat backup tidak bisa dibuka. Tanpa `TOTP_ENC_KEY` rahasia TOTP di dalam backup tidak bisa dibaca, sehingga login dengan 2FA gagal setelah restore.
4. Restore: `bash docker/restore.sh <file-backup> <file-identity>`. Skrip menghentikan web, worker, dan backup, memeriksa checksum sebelum menyentuh database, memulihkan database dan file, lalu menyalakan semuanya lagi. Backup yang rusak atau dimanipulasi ditolak dan database lama tetap utuh.
5. Verifikasi berkala: `bash docker/verify-restore.sh "$USERPROFILE/archlin-backup.agekey" --confirm-destroy`. Skrip ini **menghapus** volume `archlin_pgdata` dan `archlin_files` lalu memulihkannya dari backup baru, jadi jalankan hanya di stack lokal. Setelah selesai, uji login dengan TOTP secara manual.

## Lampiran dan backup

- Lampiran disimpan di volume `files` sebagai blob yang tidak pernah diubah: `blobs/<owner>/<aa>/<sha256>`. Nama file adalah hash isinya, jadi file yang sama di dua halaman memakai satu blob.
- Pembersih (GC) menghapus blob hanya setelah tidak dirujuk selama 24 jam sejak ditandai. Karena itu backup yang selesai kurang dari 24 jam selalu memuat setiap blob yang dirujuk dump-nya. File staging (`.staging`) tidak ikut backup; worker membersihkan yang tertinggal setelah 24 jam.
- `verify-restore.sh` membandingkan jumlah dan daftar hash blob sebelum dan sesudah restore, lalu menjalankan `check-blobs.sh` yang menghitung ulang hash setiap file di volume dan memastikan setiap blob yang dikenal database ada. File yatim dari unggahan yang batal (belum disapu worker) ikut diperiksa hash-nya, tetapi tidak dianggap gagal.
- Backup tetap jalan bila ada unggahan atau GC saat `tar` membaca volume: blob tidak pernah diubah di tempat, jadi status 1 dari `tar` (file muncul, berubah, atau hilang di tengah) diterima; status 2 ke atas menggagalkan backup.
- Ekstraksi teks PDF dan DOCX berjalan di proses anak dengan batas heap 512 MB dan timeout 60 detik. Memori native proses itu tidak dibatasi oleh flag heap. Bila perlu batas keras, beri container `worker` `mem_limit` di `docker/compose.yml` (opsional, spec 13.5). Risiko ini belum ditutup.
- Ekstraksi memerlukan hasil build worker (`pnpm --filter @archlin/worker build`) karena proses anaknya adalah `dist/extract-child.mjs`; image `worker` sudah memuatnya.

## Model pencarian makna

Pencarian makna memakai model `multilingual-e5-small` yang dijalankan lokal. Jalankan `node scripts/fetch-model.mjs` sekali setelah clone: skrip mengunduh sekitar 135 MB ke `models/cache/`, memeriksa ukuran dan sha256 setiap berkas terhadap `models/multilingual-e5-small.json`, dan melewati berkas yang sudah benar. Ini satu-satunya koneksi ke Hugging Face, dan tidak ada data pengguna yang dikirim.

- `ARCHLIN_MODELS_DIR` (path absolut, diisi `generate-env.mjs`) wajib selama `ARCHLIN_EMBEDDING=e5`, yang merupakan nilai bawaan.
- `ARCHLIN_EMBEDDING=off` menjalankan aplikasi tanpa model; pencarian makna mati dan tidak ada direktori model yang diperlukan.
- `pnpm test:e2e` dan `pnpm test:search` butuh model ini di `models/cache/`. `pnpm test:search` menjalankan test pencarian dan spike model, termasuk golden set kualitas.
- Image `web` dan `worker` memuat model di `/app/models` (`ARCHLIN_MODELS_DIR=/app/models`, `ARCHLIN_EMBEDDING=e5`). Model diunduh dan diverifikasi saat build lewat `scripts/fetch-model.mjs`, tidak disalin dari mesin host, dan tidak ada unduhan saat container berjalan (`allowRemoteModels` mati). Build gagal bila ukuran atau sha256 sebuah berkas tidak cocok. Image `worker` juga membawa `node_modules` hasil `pnpm deploy` untuk runtime transformers dan binding native.
- Ukuran image (diukur dengan `podman image ls`): `web` 475 MB, `worker` 751 MB (termasuk `node_modules` native sekitar 397 MB), `migrate` 241 MB. Model di dalam image sekitar 130 MB.
- Untuk server dengan RAM kecil, set `ARCHLIN_EMBEDDING: "off"` pada `web` dan `worker` di `docker/compose.yml` (spec 14.2). Pencarian kata kunci tetap jalan.
- Alamat `/search?q=...` tersimpan di riwayat browser (R08), sedangkan server tidak mencatat isi kueri.

## Status sistem

Halaman Status sistem menampilkan kondisi worker (detak jantung), model embedding di web dan worker, antrean job dan indeks pencarian, serta waktu backup terakhir. Backup mencatat hasilnya ke tabel `backup_runs`, jadi "Backup terakhir" terisi setelah backup pertama selesai. Halaman ini hanya memuat hitungan dan status; judul catatan hanya muncul untuk job yang gagal, isi catatan tidak pernah.

## Capture dari Android

Share dari aplikasi lain (WhatsApp, browser) masuk ke Inbox lewat Web Share Target, yang di Android hanya ada di Chrome dan Edge (spec N8).

1. Jalankan web hasil build: `pnpm --filter @archlin/web build` lalu `pnpm --filter @archlin/web start` (port 3000), dengan worker di terminal lain. Stack lokal (`pnpm stack:up`, port 8080) juga bisa dipakai.
2. Buka lewat HTTPS tailnet di mesin yang sama: `tailscale serve --bg 3000` (atau `8080` untuk stack). Service worker butuh HTTPS, jadi alamat `http://<ip-lan>` tidak cukup. Untuk build dev, isi juga `ARCHLIN_PUBLIC_ORIGIN` di `.env` dengan `https://<mesin>.<tailnet>.ts.net` lalu jalankan ulang web.
3. Di HP yang ada di tailnet yang sama, buka alamat itu di Chrome, masuk, lalu pilih "Instal aplikasi" atau "Tambahkan ke layar utama" dari menu Chrome.
4. Di WhatsApp tahan pesan, pilih Bagikan, lalu Archlin. Konfirmasinya menulis "Tersimpan di Inbox" dan lama simpan; isi Sumber bila perlu.

## Antrean di perangkat

- Share selalu disimpan dulu di IndexedDB perangkat dan baru dihapus setelah server menjawab. Yang belum terkirim tampil sebagai "Disimpan di perangkat" dan dikirim saat jaringan kembali, saat aplikasi dibuka, atau lewat "Coba kirim sekarang". Pengiriman ulang tidak membuat item ganda.
- Perangkat termasuk batas kepercayaan. Mencabut sesi tidak menghapus antrean di HP yang hilang. Keluar dari aplikasi memberi tahu jumlah tangkapan yang belum terkirim dan menghapusnya hanya setelah dikonfirmasi.
- Item di tab Dibuang dihapus permanen setelah 30 hari, bersama kunci idempotensinya: kiriman ulang sesudah itu membuat item baru.

## Capture API

Skrip atau Shortcut menambah tangkapan lewat `POST /api/capture`. Buat token di Pengaturan, Token API (minta konfirmasi password); token tampil sekali, hanya bisa menambah tangkapan, dan bisa dicabut. Maksimal 20 token aktif.

```bash
curl -X POST https://<host>/api/capture \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"text":"Backup selesai","sourceLabel":"Skrip server"}'

curl -X POST https://<host>/api/capture \
  -H "Authorization: Bearer <token>" \
  -F "text=Struk belanja" -F "files=@foto.jpg"
```

Field: `text`, `url` (hanya http atau https), `sourceLabel` (maksimal 120 karakter), `clientCaptureId` (UUID, opsional), dan `files` pada multipart. Batas: 1 MB per permintaan JSON, 20 MB per permintaan multipart, 5 file (gambar, PDF, teks, atau DOCX), 100.000 karakter teks, 60 permintaan per menit per token. Kiriman ulang dengan `clientCaptureId` yang sama mengganti label dengan `sourceLabel` yang dikirim; tanpa `sourceLabel`, label tersimpan dipertahankan.

| Kode | Arti |
|---|---|
| `201` | Item dibuat, `{"id": "..."}` |
| `200` | `clientCaptureId` yang sama dengan isi yang sama sudah tersimpan |
| `401` | Token salah atau sudah dicabut |
| `403` | Token tanpa izin `capture:write`, atau permintaan tanpa header `Authorization: Bearer` (ditolak pemeriksaan CSRF; tulis `Bearer` persis seperti itu) |
| `409` | `clientCaptureId` yang sama dipakai untuk isi yang berbeda |
| `413` | Permintaan melewati batas ukuran (JSON 1 MB, multipart 20 MB) |
| `415` | Jenis konten atau jenis file tidak diterima |
| `422` | Isi kosong, lebih dari 5 file, teks terlalu panjang, atau input tidak valid |
| `429` | Terlalu banyak permintaan; tunggu sesuai header `Retry-After` |

Di iPhone, Shortcut dengan aksi "Get Contents of URL" ke `/api/capture` menggantikan share target yang belum ada di iOS.

## Pintasan

Catat cepat dibuka dengan `Ctrl+Alt+N` (Windows dan Linux) atau `⌘⌥N` (macOS), juga lewat field di sidebar dan tombol mengambang di HP. `Ctrl+Shift+N` tidak ditampilkan karena Chrome memakainya untuk jendela Incognito.

## Notifikasi

Ada tiga jenis notifikasi: digest pagi (jumlah per bagian, tautan ke Hari ini), pengingat berjam ("1 catatan menunggu", tautan `/n/<id>`), dan peringatan login dari perangkat baru (Web Push saja). Tidak ada yang memuat judul atau isi catatan. Web hanya mencatat keputusan kirim di database; `worker` yang mengirim.

Jam digest, lewati akhir pekan, jam tenang, perangkat, dan email diatur di Pengaturan, Notifikasi. Digest dan pengingat yang jatuh di jam tenang ditunda sampai jam tenang selesai; tes dan peringatan login tidak ditunda.

### Web Push

- `node scripts/generate-env.mjs` membuat `VAPID_PUBLIC_KEY` dan `VAPID_PRIVATE_KEY` sekali dan tidak pernah menggantinya. `web` hanya mendapat kunci publik; kunci privat hanya ada di `worker`.
- `VAPID_SUBJECT` diisi `mailto:archlin@localhost` oleh skrip. Di server ganti dengan `https://<domain>` atau `mailto:` yang nyata; Apple menolak alamat localhost.
- Ketiga nilai itu diisi bersama. Bila hanya sebagian, `worker` menolak start; bila kosong semua, Web Push mati.
- Mengganti pasangan kunci membuat setiap perangkat harus mematikan lalu mengaktifkan notifikasi lagi.
- Di Android, penghemat baterai dapat menahan push. Digest tetap terlihat di Hari ini; bila push sering telat, matikan optimasi baterai untuk browser.

### Email (opsional)

Di env `worker`:

- `SMTP_HOST`, `SMTP_FROM`, dan `ARCHLIN_PUBLIC_ORIGIN` (dipakai untuk tautan di email) diisi bersama.
- `SMTP_SECURE=1` berarti TLS sejak awal (port bawaan 465); `0` atau kosong berarti STARTTLS (port bawaan 587), dan STARTTLS diwajibkan bila memakai login.
- `SMTP_USER` dan `SMTP_PASS` diisi berdua atau tidak sama sekali. `SMTP_PORT` hanya bila berbeda dari bawaan.

Setelah itu nyalakan "Kirim digest lewat email" dan isi alamat di Pengaturan, Notifikasi. Email berisi digest dan pengingat berjam, hanya jumlah dan tautan. "Kirim tes" hanya menguji Web Push, jadi email baru terlihat pada digest berikutnya. Di stack lokal `docker/compose.yml` mengisi `ARCHLIN_PUBLIC_ORIGIN` milik `worker` dengan `http://localhost:8080`; di server ganti dengan alamat publik, kalau tidak tautan di email menunjuk ke localhost.

### Jalur keluar worker

`worker` hanya ada di jaringan `internal`. Jalan keluarnya adalah service `egress` (image worker, `node dist/egress-proxy.mjs`), proxy `CONNECT` yang hanya menerima:

- host `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com`, subdomain `notify.windows.com`, dan `SMTP_HOST`;
- port 443, 465, atau 587;
- alamat hasil DNS yang publik (privat, loopback, link-local, ULA, dan CGNAT ditolak).

Karena itu server SMTP harus ada di alamat publik dan salah satu port tersebut. Di pengembangan tanpa compose `ARCHLIN_EGRESS_PROXY` kosong, jadi worker mengirim langsung.

### Jaminan pengiriman

- Digest diputuskan sekali per tanggal lokal, dan tidak dibuat lagi dalam 12 jam setelah digest sebelumnya (pergantian zona waktu). Hari tanpa item tidak mengirim apa pun.
- Tiap perangkat punya status kirim sendiri. Kiriman yang gagal diulang sampai tiga kali (jeda 1, 5, dan 15 menit). Pengingat berjam yang terlewat saat worker mati dikirim begitu worker hidup lagi.
- Bila hasil kirim tidak pasti (worker mati di tengah kirim), Web Push boleh dikirim ulang dan perangkat menggabungkannya lewat `Topic` dan `tag` yang sama. Email tidak pernah dikirim ulang; statusnya dicatat `unknown`.

### Memeriksa digest 14 hari

Buka psql di container database (di server rootful: tambahkan `sudo`):

```bash
podman exec -it archlin-postgres-1 psql -U postgres -d cortex
```

```sql
select i.item_key, d.channel, d.target_id, d.status, d.sent_at
from public.notification_intents i
join public.delivery_log d on d.owner_id = i.owner_id and d.item_key = i.item_key
where i.kind = 'digest' and i.created_at > now() - interval '14 days'
order by i.item_key, d.channel, d.target_id;
```

Lulus bila ada tepat satu `item_key` per tanggal (kecuali akhir pekan yang dilewati dan hari tanpa item) dan satu baris `sent` per perangkat untuk tiap `item_key`.

## Keamanan dan privasi

- Isi catatan, kueri pencarian, dan embedding tidak keluar dari server; tidak ada telemetri dan tidak ada CDN. Log tidak mencatat isi catatan.
- Sesi memakai cookie `__Host-archlin_session`, CSP tetap tanpa `unsafe-eval`, dan CSRF diperiksa untuk setiap server function.
- Aplikasi berjalan sebagai role `cortex_app` (tanpa DDL) dengan RLS aktif. Migrasi memakai `cortex_migrator`, backup memakai `cortex_backup`.
- Service worker menolak share yang dikirim halaman dari situs lain. Halaman yang menyembunyikan referrer (`referrerpolicy="no-referrer"`) tidak bisa dibedakan dari share Android, jadi selama Anda masuk, situs mana pun yang Anda buka di browser itu bisa menambah item ke Inbox. Server membatasinya 30 share per menit per sesi. Risiko ini belum ditutup; item asing cukup dibuang dari Inbox.
- Jangan memasang proxy pihak ketiga yang mengakhiri TLS di depan aplikasi: itu bertentangan dengan keputusan D20 di spec.
- File `.env`, `.env.migrate`, dan kunci privat backup tidak pernah masuk Git. Hook pre-commit dan `gitleaks git --redact --config .gitleaks.toml` memindai secret; kredensial lokal yang sengaja ada di repo (database sekali pakai di `127.0.0.1`) dikecualikan di `.gitleaks.toml`.

## Status M0

Selesai: workspace dan batas modul, skema identitas dengan RLS, autentikasi (password, TOTP, kode cadangan, sesi), UI inti (setup, login, Hari ini, Profil & keamanan), outbox dan worker pg-boss, image container dan stack lokal, backup terenkripsi dengan restore terverifikasi.

Ditunda ke tahap deploy: akses lewat Tailscale, Caddy dan HTTPS, firewall egress untuk host.
