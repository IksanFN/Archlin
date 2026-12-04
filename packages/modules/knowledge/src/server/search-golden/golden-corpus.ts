import type { GoldenNote, GoldenQuery } from './golden-schema';

type NoteFields = Partial<Pick<GoldenNote, 'aliases' | 'summary' | 'whenToUse' | 'source' | 'properties'>> & { body: string };

const note = (id: string, space: GoldenNote['space'], type: GoldenNote['type'], title: string, fields: NoteFields): GoldenNote => ({
  id,
  space,
  type,
  title,
  ...fields,
});

const SERVICES = ['web', 'worker', 'database', 'backup', 'proxy', 'monitoring', 'email', 'dns'] as const;

// A long log whose one useful sentence sits in the last paragraph, to check that late chunks stay reachable.
const longLogBody = (): string => {
  const days = Array.from({ length: 400 }, (_, i) => {
    const n = i + 1;
    return `Hari ke-${n}: memindahkan layanan ${SERVICES[n % SERVICES.length]} ke rak baru dan mencatat suhu ruangan.`;
  });
  return [...days, 'Sertifikat lama disimpan di brankas kantor lantai dua.'].join('\n\n');
};

export const GOLDEN_NOTES: readonly GoldenNote[] = [
  note('g01', 'Kerja', 'runbook', 'Rollback Postgres 16 setelah migrasi gagal', {
    aliases: ['balikin database', 'restore db'],
    summary: 'Mengembalikan database Postgres 16 ke snapshot sebelum migrasi saat migrasi skema gagal.',
    whenToUse: 'Saat migrasi DB gagal di production',
    properties: { system: 'Postgres 16' },
    body: 'Hentikan aplikasi web dan worker. Pulihkan snapshot volume yang diambil sebelum migrasi, lalu jalankan pg_restore dengan opsi --clean. Verifikasi jumlah baris tabel utama sebelum menyalakan kembali layanan.',
  }),
  note('g02', 'Kerja', 'runbook', 'Deploy ke production', {
    aliases: ['rilis', 'naikin ke prod'],
    summary: 'Langkah merilis versi baru aplikasi ke server production.',
    whenToUse: 'Saat merilis versi baru',
    properties: { system: 'Aplikasi web' },
    body: 'Tag rilis di git, bangun image Docker, jalankan migrasi lewat container migrate, lalu ganti container web dan worker satu per satu. Pantau log selama sepuluh menit setelah rilis.',
  }),
  note('g03', 'Kerja', 'runbook', 'Rotasi sertifikat TLS wildcard', {
    aliases: ['perpanjang sertifikat', 'renew ssl'],
    summary: 'Mengganti sertifikat TLS wildcard sebelum kedaluwarsa.',
    whenToUse: 'Dua minggu sebelum sertifikat habis',
    properties: { system: 'Reverse proxy' },
    body: 'Buat CSR baru, ajukan ke penyedia sertifikat, pasang sertifikat dan rantai intermediate di reverse proxy, lalu reload tanpa downtime. Cek tanggal kedaluwarsa dengan openssl s_client.',
  }),
  note('g04', 'Kerja', 'runbook', 'Restart worker antrean yang macet', {
    aliases: ['queue stuck', 'job tidak jalan'],
    summary: 'Memulihkan worker pg-boss yang berhenti memproses job.',
    whenToUse: 'Saat antrean menumpuk lebih dari 15 menit',
    properties: { system: 'Worker' },
    body: 'Lihat log worker untuk error koneksi database. Jika worker hidup tetapi diam, restart container worker. Pastikan jumlah job pending turun setelah restart.',
  }),
  note('g05', 'Kerja', 'runbook', 'Menambah kapasitas disk VPS', {
    aliases: ['disk penuh', 'resize volume'],
    summary: 'Memperbesar volume disk server saat penyimpanan hampir habis.',
    whenToUse: 'Saat pemakaian disk di atas 85 persen',
    properties: { system: 'VPS' },
    body: 'Ambil snapshot, perbesar volume dari panel penyedia, lalu jalankan resize2fs pada partisi. Hapus image Docker lama dengan docker image prune.',
  }),
  note('g06', 'Kerja', 'runbook', 'Pemulihan backup terenkripsi age', {
    aliases: ['restore backup', 'dekripsi backup'],
    summary: 'Memulihkan seluruh server dari file backup yang dienkripsi dengan age.',
    whenToUse: 'Setelah server hilang atau rusak',
    properties: { system: 'Backup' },
    body: 'Salin file backup dan kunci privat age ke mesin baru. Dekripsi dengan age -d, pulihkan dump database dan arsip file, lalu jalankan aplikasi dan login dengan 2FA untuk memastikan.',
  }),
  note('g07', 'Kerja', 'runbook', 'Mengganti password database aplikasi', {
    aliases: ['rotasi kredensial db'],
    summary: 'Mengganti password role database aplikasi tanpa downtime panjang.',
    whenToUse: 'Saat kredensial bocor atau rotasi berkala',
    properties: { system: 'Postgres 16' },
    body: 'Ubah password role dengan ALTER ROLE, perbarui file .env, lalu restart web dan worker. Pastikan health check kembali ok.',
  }),
  note('g08', 'Kerja', 'runbook', 'Debug koneksi Tailscale terputus', {
    aliases: ['vpn putus', 'tailnet tidak bisa diakses'],
    summary: 'Memeriksa kenapa perangkat tidak bisa menjangkau server lewat Tailscale.',
    whenToUse: 'Saat aplikasi tidak bisa dibuka dari HP',
    properties: { system: 'Tailscale' },
    body: 'Jalankan tailscale status di server dan di perangkat. Periksa apakah kunci node kedaluwarsa dan apakah ACL mengizinkan perangkat itu. Login ulang dengan tailscale up bila perlu.',
  }),
  note('g09', 'Kerja', 'work_log', 'Catatan kerja: migrasi ke WireGuard', {
    summary: 'Rencana memindahkan VPN kantor dari OpenVPN ke WireGuard.',
    properties: { project: 'Infra' },
    body: 'Uji coba di dua laptop berjalan lancar. Throughput naik dua kali lipat. Tindak lanjut: buat konfigurasi untuk tim finance minggu depan.',
  }),
  note('g10', 'Kerja', 'work_log', 'Rapat retrospektif sprint 42', {
    summary: 'Hasil retrospektif sprint 42 tim aplikasi kasir.',
    properties: { project: 'Aplikasi kasir' },
    body: 'Yang berjalan baik: review kode lebih cepat. Yang perlu diperbaiki: estimasi tugas terlalu optimis. Aksi: batasi pekerjaan berjalan menjadi tiga per orang.',
  }),
  note('g11', 'Kerja', 'work_log', 'Insiden lambat checkout 3 November', {
    summary: 'Kronologi insiden halaman checkout lambat karena index database hilang.',
    properties: { project: 'Aplikasi kasir' },
    body: 'Latensi checkout naik sampai delapan detik. Penyebabnya index pada kolom order_id terhapus saat migrasi. Index dibuat ulang dengan CREATE INDEX CONCURRENTLY dan latensi kembali normal.',
  }),
  note('g12', 'Kerja', 'work_log', 'Evaluasi monitoring dengan Grafana', {
    summary: 'Perbandingan Grafana dan Uptime Kuma untuk memantau server.',
    properties: { project: 'Infra' },
    body: 'Grafana lebih lengkap untuk metrik, Uptime Kuma lebih sederhana untuk cek ketersediaan. Keputusan: pakai Uptime Kuma dulu, Grafana nanti saat metrik dibutuhkan.',
  }),
  note('g13', 'Kerja', 'work_log', 'Onboarding developer baru', {
    summary: 'Daftar langkah agar developer baru bisa mulai bekerja di hari pertama.',
    properties: { project: 'Tim' },
    body: 'Buat akun git dan Tailscale, bagikan akses repositori, jelaskan alur review kode, dan pasangkan dengan mentor selama dua minggu pertama.',
  }),
  note('g14', 'Kerja', 'reference', 'Cheatsheet perintah psql', {
    aliases: ['psql commands'],
    summary: 'Perintah psql yang sering dipakai untuk memeriksa database.',
    body: '\\dt menampilkan tabel, \\d nama_tabel menampilkan struktur, \\x mengaktifkan tampilan diperluas, dan EXPLAIN ANALYZE mengukur rencana query.',
  }),
  note('g15', 'Kerja', 'reference', 'Panduan menulis pesan commit', {
    aliases: ['commit message', 'conventional commits'],
    summary: 'Format pesan commit yang dipakai tim.',
    body: 'Gunakan awalan seperti feat, fix, chore, dan docs. Baris pertama paling banyak 72 karakter dan ditulis dalam bentuk perintah.',
  }),
  note('g16', 'Kerja', 'reference', 'Referensi HTTP status code', {
    aliases: ['kode status http'],
    summary: 'Arti kode status HTTP yang sering muncul.',
    body: '401 berarti belum login, 403 berarti tidak punya izin, 409 berarti konflik versi, 422 berarti input tidak valid, dan 429 berarti terlalu banyak permintaan.',
  }),
  note('g17', 'Kerja', 'reference', 'Pengaturan cron di Linux', {
    aliases: ['crontab', 'jadwal otomatis'],
    summary: 'Cara menulis jadwal crontab.',
    body: 'Lima kolom: menit, jam, tanggal, bulan, dan hari dalam minggu. Contoh 30 2 * * * menjalankan perintah setiap hari pukul 02.30.',
  }),
  note('g18', 'Kerja', 'reference', 'Docker compose: volume dan network', {
    aliases: ['docker volume'],
    summary: 'Catatan tentang volume dan network di docker compose.',
    body: 'Volume bernama bertahan saat container dibuat ulang. Network internal tanpa akses keluar dibuat dengan internal: true.',
  }),
  note('g19', 'Kerja', 'quick_note', 'Port Postgres dev 54329', {
    summary: 'Database development berjalan di port 54329 pada localhost.',
    body: 'Jangan pakai 5432 karena bentrok dengan instalasi lain.',
  }),
  note('g20', 'Kerja', 'quick_note', 'Ide: dashboard antrean job', {
    body: 'Tampilkan jumlah job gagal dan tombol coba lagi di halaman status sistem.',
  }),
  note('g21', 'Bisnis', 'business_info', 'Kontrak maintenance PT Sinar Data', {
    aliases: ['kontrak sinar data'],
    summary: 'Kontrak pemeliharaan server tahunan dengan PT Sinar Data.',
    whenToUse: 'Saat klien Sinar Data minta perpanjangan atau invoice',
    properties: { parties: 'PT Sinar Data', valid_until: '2027-03-31' },
    body: 'Nilai kontrak dibayar per kuartal. Termasuk pemantauan 24 jam dan dua kunjungan per tahun. Perpanjangan dibahas satu bulan sebelum berakhir.',
  }),
  note('g22', 'Bisnis', 'business_info', 'Perpanjang domain archlin.id', {
    aliases: ['renewal domain'],
    summary: 'Domain archlin.id harus diperpanjang setiap tahun lewat registrar.',
    whenToUse: 'Sebelum domain kedaluwarsa',
    properties: { valid_until: '2026-11-09' },
    body: 'Perpanjangan dilakukan di panel registrar dengan kartu kredit perusahaan. Aktifkan perpanjangan otomatis agar tidak terlewat.',
  }),
  note('g23', 'Bisnis', 'business_info', 'Tarif jasa konsultasi 2026', {
    aliases: ['harga jasa', 'rate card'],
    summary: 'Daftar tarif konsultasi dan pengembangan untuk klien baru.',
    whenToUse: 'Saat membuat penawaran harga',
    body: 'Konsultasi per jam, paket pengembangan per bulan, dan biaya dukungan darurat di luar jam kerja dihitung terpisah.',
  }),
  note('g24', 'Bisnis', 'business_info', 'Cara membuat invoice untuk klien', {
    aliases: ['tagihan', 'faktur'],
    summary: 'Prosedur membuat dan mengirim invoice bulanan.',
    whenToUse: 'Setiap awal bulan atau saat klien minta tagihan',
    body: 'Buat invoice dari template, cantumkan nomor kontrak, kirim sebagai PDF lewat email, dan catat tanggal jatuh tempo empat belas hari.',
  }),
  note('g25', 'Bisnis', 'business_info', 'Pajak PPN untuk jasa digital', {
    aliases: ['ppn', 'pajak pertambahan nilai'],
    summary: 'Catatan tentang PPN atas jasa yang ditagihkan ke klien.',
    body: 'PPN dihitung dari nilai jasa sebelum diskon. Faktur pajak dibuat setelah invoice diterbitkan.',
  }),
  note('g26', 'Bisnis', 'business_info', 'Kontak penting klien Sinar Data', {
    summary: 'Siapa yang dihubungi untuk urusan teknis dan tagihan di Sinar Data.',
    properties: { parties: 'Pak Rudi' },
    body: 'Urusan teknis ke Pak Rudi lewat grup WhatsApp. Urusan tagihan ke bagian keuangan lewat email resmi.',
  }),
  note('g27', 'Bisnis', 'business_info', 'Freeze rilis akhir tahun', {
    aliases: ['code freeze', 'larangan deploy'],
    summary: 'Tidak ada rilis ke production dari 20 Desember sampai 3 Januari.',
    whenToUse: 'Sebelum merencanakan rilis di bulan Desember',
    body: 'Hanya perbaikan darurat yang boleh dirilis selama freeze, dengan persetujuan pemilik produk.',
  }),
  note('g28', 'Bisnis', 'business_info', 'Penawaran proyek aplikasi kasir', {
    summary: 'Ringkasan penawaran pengembangan aplikasi kasir untuk Toko Makmur.',
    properties: { parties: 'Toko Makmur' },
    body: 'Ruang lingkup: pencatatan penjualan, stok, dan laporan harian. Estimasi tiga bulan dengan pembayaran bertahap.',
  }),
  note('g29', 'Bisnis', 'work_log', 'Meeting kickoff Toko Makmur', {
    summary: 'Catatan rapat awal dengan Toko Makmur.',
    properties: { project: 'Aplikasi kasir' },
    body: 'Klien minta fitur cetak struk dan laporan stok mingguan. Jadwal demo pertama disepakati akhir bulan.',
  }),
  note('g30', 'Bisnis', 'work_log', 'Evaluasi penyedia VPS', {
    summary: 'Perbandingan tiga penyedia VPS untuk server klien.',
    properties: { project: 'Infra' },
    body: 'Dibandingkan harga, lokasi data center di Jakarta, dan dukungan snapshot. Penyedia dengan enkripsi volume dipilih.',
  }),
  note('g31', 'Bisnis', 'reference', 'Template email penagihan', {
    aliases: ['email tagihan'],
    summary: 'Teks email sopan untuk mengingatkan pembayaran yang terlambat.',
    body: 'Sapa klien, sebutkan nomor invoice dan tanggal jatuh tempo, lampirkan invoice, dan tawarkan bantuan bila ada kendala pembayaran.',
  }),
  note('g32', 'Bisnis', 'reference', 'Checklist serah terima proyek', {
    summary: 'Hal yang harus diserahkan saat proyek selesai.',
    body: 'Dokumentasi instalasi, akses repositori, kredensial server yang sudah dirotasi, dan sesi pelatihan untuk tim klien.',
  }),
  note('g33', 'Pribadi', 'reference', 'Resep rendang daging sapi', {
    aliases: ['rendang'],
    summary: 'Resep rendang padang untuk acara keluarga.',
    body: 'Masak santan dengan bumbu halus, serai, dan daun jeruk sampai mengental. Masukkan daging dan aduk dengan api kecil selama tiga jam sampai bumbu meresap dan kering.',
  }),
  note('g34', 'Pribadi', 'quick_note', 'Jadwal servis mobil', {
    summary: 'Mobil diservis setiap 10.000 kilometer di bengkel resmi.',
    body: 'Servis terakhir ganti oli dan filter udara. Berikutnya cek rem dan aki.',
  }),
  note('g35', 'Pribadi', 'reference', 'Daftar buku yang ingin dibaca', {
    aliases: ['reading list'],
    summary: 'Buku yang ingin dibaca tahun ini.',
    body: 'Designing Data-Intensive Applications, The Pragmatic Programmer, dan Atomic Habits.',
  }),
  note('g36', 'Pribadi', 'work_log', 'Catatan olahraga lari pagi', {
    summary: 'Progres lari pagi tiga kali seminggu.',
    properties: { project: 'Kesehatan' },
    body: 'Minggu ini lari lima kilometer dalam tiga puluh dua menit. Target bulan depan di bawah tiga puluh menit.',
  }),
  note('g37', 'Pribadi', 'quick_note', 'Rencana liburan ke Yogyakarta', {
    aliases: ['liburan jogja'],
    summary: 'Rencana perjalanan keluarga ke Yogyakarta saat libur sekolah.',
    body: 'Kunjungi Candi Prambanan, Malioboro, dan pantai di Gunungkidul. Pesan penginapan dua bulan sebelumnya.',
  }),
  note('g38', 'Pribadi', 'reference', 'Cara merawat tanaman monstera', {
    summary: 'Tips menyiram dan memberi pupuk monstera.',
    body: 'Siram saat tanah bagian atas kering, letakkan di tempat terang tanpa sinar matahari langsung, dan beri pupuk sebulan sekali.',
  }),
  note('g39', 'Pribadi', 'quick_note', 'Password manager keluarga', {
    aliases: ['bitwarden'],
    summary: 'Semua akun keluarga disimpan di Bitwarden dengan organisasi bersama.',
    body: 'Akun utama memakai 2FA. Kode pemulihan disimpan di brankas fisik.',
  }),
  note('g40', 'Pribadi', 'business_info', 'Asuransi kesehatan keluarga', {
    aliases: ['bpjs', 'polis'],
    summary: 'Ringkasan polis asuransi kesehatan keluarga dan masa berlakunya.',
    properties: { valid_until: '2027-01-15' },
    body: 'Polis mencakup rawat inap dan rawat jalan. Klaim diajukan lewat aplikasi dengan foto kuitansi.',
  }),
  note('g41', 'Kerja', 'reference', 'Nginx rate limiting config', {
    aliases: ['limit_req'],
    summary: 'How to limit requests per IP in nginx.',
    body: 'Define a zone with limit_req_zone keyed by binary_remote_addr, then apply limit_req with a burst value inside the location block.',
  }),
  note('g42', 'Kerja', 'runbook', 'Kubernetes pod stuck in CrashLoopBackOff', {
    aliases: ['crashloop'],
    summary: 'Steps to investigate a pod that keeps restarting.',
    whenToUse: 'When a deployment never becomes ready',
    properties: { system: 'Kubernetes' },
    body: 'Run kubectl describe pod to read events, then kubectl logs --previous to see the last crash. Common causes are missing environment variables and failing liveness probes.',
  }),
  note('g43', 'Kerja', 'reference', 'Git: undo the last commit', {
    aliases: ['git reset'],
    summary: 'Ways to undo a commit that has not been pushed.',
    body: 'git reset --soft HEAD~1 keeps the changes staged; git reset --hard HEAD~1 discards them. Use git revert for commits that are already pushed.',
  }),
  note('g44', 'Kerja', 'reference', 'Redis memory eviction policy', {
    summary: 'Which eviction policy to choose when Redis runs out of memory.',
    body: 'allkeys-lru evicts the least recently used keys; volatile-ttl only evicts keys with an expiry. Set maxmemory so the server never swaps.',
  }),
  note('g45', 'Kerja', 'runbook', 'SSH hardening checklist', {
    aliases: ['amankan ssh'],
    summary: 'Settings that make SSH access safer on a new server.',
    whenToUse: 'Right after provisioning a server',
    properties: { system: 'Linux' },
    body: 'Disable password login, disable root login, allow only key based authentication, and change the default port if logs show brute force attempts.',
  }),
  note('g46', 'Kerja', 'runbook', 'Menyiapkan laptop kerja baru', {
    aliases: ['setup laptop'],
    summary: 'Instalasi alat kerja di laptop baru.',
    whenToUse: 'Saat mendapat laptop baru',
    properties: { system: 'Laptop' },
    body: 'Pasang Node.js versi LTS, pnpm, Docker Desktop, dan editor. Salin kunci SSH dari password manager dan uji akses ke git.',
  }),
  note('g47', 'Bisnis', 'business_info', 'Kebijakan cuti tim', {
    summary: 'Aturan pengajuan cuti untuk anggota tim.',
    body: 'Cuti diajukan paling lambat dua minggu sebelumnya. Maksimal dua orang cuti bersamaan agar layanan tetap berjalan.',
  }),
  note('g48', 'Kerja', 'runbook', 'Mengatasi email masuk spam', {
    aliases: ['email masuk spam', 'spf dkim'],
    summary: 'Memperbaiki email perusahaan yang masuk folder spam penerima.',
    whenToUse: 'Saat klien melapor email kita masuk spam',
    properties: { system: 'Email' },
    body: 'Periksa catatan SPF, DKIM, dan DMARC di DNS. Pastikan alamat pengirim sama dengan domain yang diautentikasi dan uji dengan layanan pemeriksa header.',
  }),
  note('g49', 'Bisnis', 'work_log', 'Catatan rapat budget 2027', {
    summary: 'Rencana anggaran tahun 2027 untuk server, lisensi, dan pelatihan.',
    properties: { project: 'Perusahaan' },
    body: 'Biaya server naik karena klien baru. Lisensi editor diganti versi tahunan. Anggaran pelatihan untuk dua sertifikasi.',
  }),
  note('g50', 'Kerja', 'runbook', 'Prosedur offboarding karyawan', {
    aliases: ['karyawan keluar'],
    summary: 'Langkah mencabut akses saat anggota tim berhenti.',
    whenToUse: 'Di hari terakhir karyawan',
    properties: { system: 'Akses' },
    body: 'Cabut akses git, Tailscale, dan password manager. Rotasi kredensial bersama yang pernah ia pegang dan arsipkan email kerjanya.',
  }),
  note('g51', 'Kerja', 'work_log', 'Log migrasi server lama', {
    summary: 'Catatan harian pemindahan rak server lama.',
    properties: { project: 'Infra' },
    body: longLogBody(),
  }),
];

const query = (q: string, category: GoldenQuery['category'], split: GoldenQuery['split'], target: string): GoldenQuery => ({
  q,
  category,
  split,
  target,
});

export const GOLDEN_QUERIES: readonly GoldenQuery[] = [
  query('rollback postgres', 'exact', 'tuning', 'g01'),
  query('rotasi sertifikat TLS', 'exact', 'tuning', 'g03'),
  query('kontrak maintenance sinar data', 'exact', 'tuning', 'g21'),
  query('resep rendang', 'exact', 'tuning', 'g33'),
  query('CrashLoopBackOff', 'exact', 'heldout', 'g42'),
  query('freeze rilis', 'exact', 'heldout', 'g27'),
  query('cheatsheet psql', 'exact', 'heldout', 'g14'),
  query('migra wiregu', 'partial', 'tuning', 'g09'),
  query('onboard develop', 'partial', 'tuning', 'g13'),
  query('perpan doma', 'partial', 'tuning', 'g22'),
  query('retrospek sprint', 'partial', 'tuning', 'g10'),
  query('monste tanam', 'partial', 'heldout', 'g38'),
  query('penawar kasir', 'partial', 'heldout', 'g28'),
  query('offboard karyaw', 'partial', 'heldout', 'g50'),
  query('rollbak postgress', 'typo', 'tuning', 'g01'),
  query('sertifkat wildcrad', 'typo', 'tuning', 'g03'),
  query('kubernetis crashloop', 'typo', 'tuning', 'g42'),
  query('rendang dagin sapih', 'typo', 'tuning', 'g33'),
  query('tailscle terputus', 'typo', 'heldout', 'g08'),
  query('invioce klien', 'typo', 'heldout', 'g24'),
  query('monitring grafana', 'typo', 'heldout', 'g12'),
  query('cara naikin server ke production', 'synonym', 'tuning', 'g02'),
  query('cara balikin db kalau migrasi gagal', 'synonym', 'tuning', 'g01'),
  query('balikin db', 'synonym', 'tuning', 'g01'),
  query('antrean job tidak diproses', 'synonym', 'tuning', 'g04'),
  query('penyimpanan server hampir habis', 'synonym', 'tuning', 'g05'),
  query('bagaimana menagih pembayaran klien yang telat', 'synonym', 'heldout', 'g31'),
  query('email kantor dianggap spam oleh gmail', 'synonym', 'heldout', 'g48'),
  query('mencabut akses orang yang resign', 'synonym', 'heldout', 'g50'),
  query('how to restore an encrypted backup', 'cross_language', 'tuning', 'g06'),
  query('change the database password', 'cross_language', 'tuning', 'g07'),
  query('year end deployment freeze', 'cross_language', 'tuning', 'g27'),
  query('batasi jumlah request per IP', 'cross_language', 'tuning', 'g41'),
  query('new developer first day checklist', 'cross_language', 'heldout', 'g13'),
  query('membatalkan commit terakhir', 'cross_language', 'heldout', 'g43'),
  query('family health insurance policy', 'cross_language', 'heldout', 'g40'),
  query('naikin ke prod', 'context', 'tuning', 'g02'),
  query('rate card', 'context', 'tuning', 'g23'),
  query('dua minggu sebelum sertifikat habis', 'context', 'tuning', 'g03'),
  query('saat klien minta tagihan', 'context', 'tuning', 'g24'),
  query('liburan jogja', 'context', 'heldout', 'g37'),
  query('setelah server hilang atau rusak', 'context', 'heldout', 'g06'),
  query('bitwarden', 'context', 'heldout', 'g39'),
];

export const NEUTRAL_SENTENCES: readonly string[] = [
  'Pagi ini hujan turun sebentar lalu cerah kembali.',
  'Jalanan menuju pasar ramai seperti biasa.',
  'Kopi tubruk di warung depan terasa lebih pahit.',
  'Sore hari dipakai untuk membereskan rak buku.',
  'Kucing tetangga tidur di teras sepanjang siang.',
  'Angin bertiup kencang menjelang magrib.',
  'Listrik sempat padam selama lima menit.',
  'Tukang sayur datang lebih awal dari kemarin.',
  'Anak-anak bermain layang-layang di lapangan.',
  'Langit malam penuh bintang tanpa awan.',
  'Air galon diganti setelah makan siang.',
  'Lampu taman dinyalakan pukul enam.',
  'Tetangga sedang mengecat pagar rumahnya.',
  'Suara azan terdengar jelas dari masjid dekat rumah.',
  'Cucian dijemur sebelum matahari terik.',
  'Ada kiriman paket berisi alat tulis.',
  'Burung gereja berkumpul di atap dapur.',
  'Taman kota dipenuhi pejalan kaki di akhir pekan.',
  'Kereta komuter datang tepat waktu pagi ini.',
  'Pohon mangga di halaman mulai berbunga.',
  'Toko roti di ujung jalan buka lebih lambat.',
  'Hujan deras membuat selokan meluap sedikit.',
  'Pak RT mengumumkan kerja bakti hari Minggu.',
  'Teh manis hangat menemani obrolan sore.',
  'Lantai rumah dipel setelah debu menumpuk.',
  'Pedagang bakso lewat dengan bunyi mangkuk.',
  'Jam dinding di ruang tamu berhenti berdetak.',
  'Bunga melati di pot depan mulai harum.',
  'Matahari terbenam berwarna jingga di barat.',
  'Sandal jepit baru dibeli di toko kelontong.',
];

// Filler that must never answer a golden query; fixed strides pick the sentences so the set is reproducible.
export function distractorNotes(count: number): GoldenNote[] {
  const sentence = (index: number): string => NEUTRAL_SENTENCES[index % NEUTRAL_SENTENCES.length] ?? '';
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return {
      id: `d${String(n).padStart(3, '0')}`,
      space: 'Pribadi',
      type: 'quick_note',
      title: `Catatan harian ${n}`,
      body: [sentence(n * 7), sentence(n * 11 + 3), sentence(n * 13 + 5)].join(' '),
    };
  });
}
