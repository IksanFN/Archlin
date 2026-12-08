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

Stack berisi Postgres (tanpa port yang dibuka ke host), `migrate` (sekali jalan), `web` (hanya di `127.0.0.1`), `worker` (tanpa jalur keluar), dan `backup`. Layanan `backup` menolak start sebelum `BACKUP_AGE_RECIPIENT` terisi; langkahnya ada di bagian berikut. Cek kesehatan: `curl http://localhost:8080/health` menjawab `{"db":"ok","migrations":"ok"}`.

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

## Deploy ke VPS

Runbook untuk VPS Ubuntu 24.04 yang masih baru, dengan login `root`. Nilai yang hanya Anda ketahui ditulis sekali sebagai variabel shell, lalu semua perintah bisa disalin apa adanya.

```bash
# Di laptop (Git Bash)
VPS_IP=<ip-vps>
ARCHLIN_DOMAIN=<domain>

# Di server, setelah login sebagai ops
ARCHLIN_DOMAIN=<domain>
AGE_PUBLIC_KEY=<age1...>
```

User admin di server bernama `ops`, dan repo ada di `/opt/archlin`.

### 1. Gambaran singkat

- Caddy satu-satunya service yang membuka port (80 dan 443) dan mengambil sertifikat HTTPS sendiri. `web`, `worker`, dan Postgres tidak punya port di host.
- `web` dan `worker` tidak punya jalur ke internet.
- `web` membaca IP klien dari header yang ditulis Caddy (`ARCHLIN_TRUST_PROXY=1`, hanya di `docker/compose.prod.yml`).
- Override production dipakai otomatis oleh semua skrip di `docker/` begitu `ARCHLIN_DOMAIN` terisi di `.env` (`docker/compose-args.sh`).
- Jangan pasang proxy pihak ketiga yang mengakhiri TLS (misalnya CDN) di depan Caddy; itu bertentangan dengan keputusan D20.

### 2. Persiapan di laptop

1. SSH key khusus server:
   ```bash
   ssh-keygen -t ed25519 -C archlin-vps -f "$HOME/.ssh/archlin_vps"
   ```
2. Kunci backup production, dari folder repo, dengan cara yang sama seperti bagian Backup dan restore langkah 1. `[ -e ... ] ||` mencegah kunci yang sudah ada tertimpa:
   ```bash
   podman compose -f docker/compose.yml --env-file .env build backup
   [ -e "$USERPROFILE/archlin-prod-backup.agekey" ] || podman compose -f docker/compose.yml --env-file .env run --rm --no-deps --entrypoint age-keygen backup > "$USERPROFILE/archlin-prod-backup.agekey"
   grep '^# public key' "$USERPROFILE/archlin-prod-backup.agekey"
   ```
   Simpan file kunci itu di password manager. Nilai `age1...` dari baris terakhir menjadi `AGE_PUBLIC_KEY` di server.
3. Buat A record `ARCHLIN_DOMAIN` ke `VPS_IP`, lalu tunggu sampai `nslookup "$ARCHLIN_DOMAIN"` menjawab `VPS_IP`. Caddy gagal mengambil sertifikat bila DNS belum benar, dan Let's Encrypt membatasi percobaan yang gagal.

### 3. Hardening host

1. Sebagai `root` di server:
   ```bash
   adduser --gecos "" ops
   usermod -aG sudo ops
   install -d -m 700 -o ops -g ops /home/ops/.ssh
   ```
2. Dari laptop, pasang public key:
   ```bash
   ssh root@"$VPS_IP" "cat >> /home/ops/.ssh/authorized_keys && chown ops:ops /home/ops/.ssh/authorized_keys && chmod 600 /home/ops/.ssh/authorized_keys" < "$HOME/.ssh/archlin_vps.pub"
   ```
3. Buka sesi kedua: `ssh -i "$HOME/.ssh/archlin_vps" ops@"$VPS_IP"`, lalu `sudo -v`. **Jangan tutup sesi root** sampai langkah sshd selesai diuji.
4. Sebagai `ops`, ambil repo:
   ```bash
   sudo apt update && sudo apt install -y git
   sudo git clone https://github.com/IksanFN/Archlin.git /opt/archlin
   cd /opt/archlin
   ```
5. sshd. Perintah `sshd -T` harus mencetak tiga baris bernilai `no`:
   ```bash
   sudo install -m 644 docker/host/sshd-00-archlin.conf /etc/ssh/sshd_config.d/00-archlin.conf
   sudo install -d -m 755 /run/sshd
   sudo sshd -t
   sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) '
   sudo systemctl restart ssh
   ```
   Uji dari laptop. Keduanya harus ditolak dengan `Permission denied (publickey)`:
   ```bash
   ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password ops@"$VPS_IP"
   ssh -o PubkeyAuthentication=no root@"$VPS_IP"
   ```
6. Firewall. Bila panel VPS punya cloud firewall, pasang aturan yang sama di sana.
   ```bash
   sudo ufw default deny incoming
   sudo ufw default allow outgoing
   sudo ufw limit 22/tcp
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw allow from 10.89.0.0/16 to 10.89.0.0/16 port 53 comment 'Podman container DNS (aardvark-dns)'
   sudo ufw route allow proto tcp from any to 10.89.0.0/16 port 80,443 comment 'Caddy published ports (netavark DNAT)'
   sudo ufw enable
   sudo ufw status verbose
   ```
   Dua aturan terakhir dibutuhkan Podman 4.9 (netavark 1.4), yang tidak menambah aturan izin untuk keduanya:
   - Port 53: container saling menemukan lewat nama. aardvark-dns mendengarkan di gateway setiap network Podman (`10.89.x.1`), dan `deny incoming` membuang query-nya.
   - `route allow`: koneksi dari internet ke port 80 dan 443 diteruskan (DNAT) ke container Caddy lewat chain `FORWARD`, yang policy ufw-nya `DROP`. Tanpa aturan ini Let's Encrypt gagal memvalidasi domain (`Timeout during connect`).

   Port publik tetap 22, 80, dan 443.
7. Update otomatis. `apt-config dump` harus menampilkan `"1"`, `"true"`, `"04:00"`, dan `"false"`:
   ```bash
   sudo apt install -y unattended-upgrades
   sudo install -m 644 docker/host/52archlin-unattended-upgrades /etc/apt/apt.conf.d/52archlin-unattended-upgrades
   apt-config dump | grep -E 'APT::Periodic::Unattended-Upgrade|Unattended-Upgrade::Automatic-Reboot'
   ```
   Bila baris `APT::Periodic::Unattended-Upgrade` tidak ada: `sudo dpkg-reconfigure -f noninteractive unattended-upgrades`.
8. Jam. TOTP bergantung pada jam server, jadi `timedatectl` harus menunjukkan `System clock synchronized: yes`:
   ```bash
   sudo timedatectl set-timezone Asia/Jakarta
   timedatectl
   ```
9. Batas log journald:
   ```bash
   sudo install -d /etc/systemd/journald.conf.d
   sudo install -m 644 docker/host/journald-archlin.conf /etc/systemd/journald.conf.d/archlin.conf
   sudo systemctl restart systemd-journald
   ```
10. Swap, hanya bila `swapon --show` kosong:
    ```bash
    sudo fallocate -l 2G /swapfile
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile
    sudo swapon /swapfile
    echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
    ```

### 4. Podman dan gerbang verifikasi

1. Pasang dan catat versinya (yang diuji: Podman 4.9.3 dengan backend `netavark`):
   ```bash
   sudo apt install -y podman netavark aardvark-dns docker-compose-v2 jq
   sudo systemctl enable --now podman.socket
   podman --version
   sudo podman info --format '{{.Host.NetworkBackend}}'
   sudo podman compose version
   ```
2. Gerbang. Log harus `{"nameResolves":true,"internetReachable":false}`, dan perintah terakhir harus mencetak `reachable`:
   ```bash
   sudo podman compose -f docker/host/gate.compose.yml up -d --wait
   sudo podman logs archlin-gate-probe-once-1
   sudo podman compose -f docker/host/gate.compose.yml down
   sudo podman run --rm docker.io/library/caddy:2.11.9 wget -q -T 5 -O /dev/null https://example.com && echo reachable
   ```
   **Bila ada yang tidak sesuai, berhenti.** Versi Podman atau compose diputuskan ulang, tidak ditambal. `nameResolves:false` biasanya berarti aturan ufw port 53 di subbagian 3 belum ada.

   Podman 4.9 memecah setiap argumen healthcheck bentuk `CMD` di spasi. Healthcheck baru di file compose memakai `CMD-SHELL` atau `CMD` tanpa spasi di dalam argumennya.

### 5. Repo, `.env`, dan folder backup

Semua dari `/opt/archlin`.

1. Clone membawa `master`. Untuk menguji branch lain sebelum merge, checkout dulu: `sudo git checkout --detach origin/<branch>`.
2. Buat `.env` dengan secret baru. Skrip hanya mencetak nama kunci:
   ```bash
   sudo podman run --rm -v /opt/archlin:/w -w /w docker.io/library/node:24-slim node scripts/generate-env.mjs /w
   sudo rm .env.migrate
   sudo chown root:root .env
   sudo chmod 600 .env
   ```
3. Isi domain dan kunci backup. **Jangan edit `.env` di Windows lalu menyalinnya ke server.**
   ```bash
   echo "ARCHLIN_DOMAIN=$ARCHLIN_DOMAIN" | sudo tee -a .env > /dev/null
   sudo sed -i "s|^BACKUP_AGE_RECIPIENT=.*|BACKUP_AGE_RECIPIENT=$AGE_PUBLIC_KEY|" .env
   ```
4. Folder backup. Service `backup` menulis sebagai user `postgres` di image-nya; perintah pertama harus mencetak `uid=999(postgres)`. Bila angkanya lain, pakai angka itu sebagai pengganti `999`:
   ```bash
   sudo podman run --rm --entrypoint id docker.io/pgvector/pgvector:pg17 postgres
   sudo groupadd --system archlin-backup
   sudo usermod -aG archlin-backup ops
   sudo install -d -m 2750 -o 999 -g archlin-backup /srv/archlin/backups
   ```
   Logout lalu login lagi supaya grup baru berlaku.
5. Cek merge compose. Harus mencetak `true`:
   ```bash
   sudo bash docker/stack.sh config --format json | jq -e '.services.web.ports == null and (.services.web.networks | keys) == ["internal","proxy"]'
   ```

### 6. Deploy pertama dan akun

1. Deploy. Tanpa argumen, `deploy.sh` memakai `origin/master`; untuk branch lain, tambahkan `origin/<branch>`:
   ```bash
   sudo bash docker/deploy.sh
   ```
   Berhasil bila baris terakhir `Deploy selesai: <sha> sehat di https://<domain>`.
2. Nyalakan unit boot. `--now` menandai unit aktif; tanpa itu `ExecStop` tidak jalan saat shutdown, dan Postgres tidak dimatikan dengan bersih:
   ```bash
   sudo install -m 644 docker/systemd/archlin.service /etc/systemd/system/archlin.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now archlin.service
   ```
3. Baca token setup di terminal Anda sendiri, lalu buka `https://<domain>/setup`, buat akun, dan aktifkan TOTP:
   ```bash
   sudo grep '^ARCHLIN_SETUP_TOKEN=' .env
   ```
4. Hapus token dan nyalakan ulang `web`. **Jangan jalankan `generate-env.mjs` lagi**: skrip itu menambahkan token baru.
   ```bash
   sudo sed -i '/^ARCHLIN_SETUP_TOKEN=/d' .env
   sudo bash docker/stack.sh up -d
   ```
5. Backup pertama, lalu pastikan `ops` bisa membacanya tanpa `sudo`:
   ```bash
   sudo bash docker/stack.sh exec -T backup backup.sh
   ls -l /srv/archlin/backups
   ```

### 7. Update

```bash
sudo bash /opt/archlin/docker/deploy.sh
```

Tambahkan commit atau `origin/<branch>` sebagai argumen untuk versi lain. Skrip membuat backup dulu, build selagi stack lama melayani, lalu mengganti stack (beberapa puluh detik tidak bisa diakses) dan memeriksa `/health` dari luar. Bila gagal sebelum stack diganti, checkout dikembalikan dan stack lama tetap berjalan.

### 8. Rollback

Rollback tidak otomatis. Periksa dulu apakah ada migrasi baru:

```bash
sudo git -C /opt/archlin diff --name-only <sha-lama> HEAD -- '**/migrations/**'
```

- Tanpa hasil: `sudo bash docker/deploy.sh <sha-lama>`.
- Ada hasil: migrasi hanya maju, jadi restore dulu backup sebelum deploy (subbagian 9), lalu `sudo bash docker/deploy.sh <sha-lama>`.

### 9. Restore di server

`/dev/shm` ada di RAM, jadi kunci privat tidak pernah menyentuh disk server.

```bash
# Di laptop
scp "$USERPROFILE/archlin-prod-backup.agekey" ops@"$VPS_IP":/dev/shm/archlin.agekey

# Di server, dari /opt/archlin
sudo bash docker/restore.sh /srv/archlin/backups/<file> /dev/shm/archlin.agekey
shred -u /dev/shm/archlin.agekey
```

### 10. Tarik backup ke laptop dan latihan pemulihan

- Seminggu sekali, dari folder repo di laptop:
  ```bash
  bash scripts/pull-backups.sh ops@"$VPS_IP" "$USERPROFILE/archlin-backups"
  ```
- Latihan pemulihan, sekali setelah seminggu ada data sungguhan, lalu bulanan. **Latihan ini mengganti data stack lokal.**
  ```bash
  bash docker/restore.sh "$USERPROFILE/archlin-backups/<file>" "$USERPROFILE/archlin-prod-backup.agekey"
  curl -fsS http://localhost:8080/health
  ```
  Login dengan TOTP hanya berhasil bila `TOTP_ENC_KEY` di `.env` laptop sama dengan di server.

### 11. Operasional

```bash
sudo bash docker/stack.sh ps
sudo bash docker/stack.sh logs -f web worker
sudo podman stats --no-stream
sudo journalctl CONTAINER_NAME=archlin-web-1 --since today | grep -E 'search strategy degraded|related strategy degraded'
```

Setelah `ufw reload` atau `ufw enable`, bila situs tidak terjangkau: `sudo podman network reload --all`.

## Keamanan dan privasi

- Isi catatan, kueri pencarian, dan embedding tidak keluar dari server; tidak ada telemetri dan tidak ada CDN. Log tidak mencatat isi catatan.
- Sesi memakai cookie `__Host-archlin_session`, CSP tetap tanpa `unsafe-eval`, dan CSRF diperiksa untuk setiap server function.
- Aplikasi berjalan sebagai role `cortex_app` (tanpa DDL) dengan RLS aktif. Migrasi memakai `cortex_migrator`, backup memakai `cortex_backup`.
- Service worker menolak share yang dikirim halaman dari situs lain. Halaman yang menyembunyikan referrer (`referrerpolicy="no-referrer"`) tidak bisa dibedakan dari share Android, jadi selama Anda masuk, situs mana pun yang Anda buka di browser itu bisa menambah item ke Inbox. Server membatasinya 30 share per menit per sesi. Risiko ini belum ditutup; item asing cukup dibuang dari Inbox.
- Jangan memasang proxy pihak ketiga yang mengakhiri TLS di depan aplikasi: itu bertentangan dengan keputusan D20 di spec.
- File `.env`, `.env.migrate`, dan kunci privat backup tidak pernah masuk Git. Hook pre-commit dan `gitleaks git --redact --config .gitleaks.toml` memindai secret; kredensial lokal yang sengaja ada di repo (database sekali pakai di `127.0.0.1`) dikecualikan di `.gitleaks.toml`.

## Status M0

Selesai: workspace dan batas modul, skema identitas dengan RLS, autentikasi (password, TOTP, kode cadangan, sesi), UI inti (setup, login, Hari ini, Profil & keamanan), outbox dan worker pg-boss, image container dan stack lokal, backup terenkripsi dengan restore terverifikasi.

Deploy ke VPS dengan Caddy dan HTTPS: lihat bagian Deploy ke VPS. Tailscale tidak dipakai; web dan worker tidak punya jalur ke internet, jadi firewall egress di host tidak diperlukan.
