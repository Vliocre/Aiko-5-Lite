# Aiko 5 Lite

Bot WhatsApp dengan chat teks dan foto, memori SQLite, serta panel owner Flutter Android. Folder backend dan mobile dapat dipindahkan bersama atau dipasang terpisah.

## Backend di Ubuntu

Gunakan Node.js 22.13 atau lebih baru pada cabang 22, npm, Git, dan PM2. Jalankan sebagai pengguna situs di direktori backend. Jika modul SQLite perlu dikompilasi, pasang python3 dan build-essential di VPS.

```bash
cd backend
npm ci
npm run setup:media
npm run build
npm test
cp .env.example .env
chmod 600 .env
openssl rand -hex 32
```

Masukkan hasil perintah terakhir ke BOT_API_KEY. Isi OWNER_NUMBER dengan nomor WhatsApp owner termasuk kode negara. Isi DEEPSEEK_API_KEY untuk chat teks. Untuk foto, isi VISION_API_KEY, VISION_BASE_URL, dan VISION_MODEL dengan endpoint yang kompatibel dengan OpenAI Chat Completions dan model yang menerima gambar. Jika memakai kunci DeepSeek untuk foto, tentukan DEEPSEEK_VISION_MODEL yang tersedia untuk akun tersebut.

```bash
pm2 start ecosystem.config.cjs
pm2 save
```

Untuk menjalankan di terminal gunakan `npm start`. Untuk memulai PM2 setelah reboot, jalankan `pm2 startup` dan ikuti perintah yang dicetak PM2. Konfigurasi menggunakan satu proses, batas old-space V8 192 MB, dan ambang restart PM2 350 MB. Memori aktual bergantung pada grup dan ukuran media. FFmpeg dapat memakai memori tambahan sebagai proses anak. Konversi video/GIF ke stiker, termasuk `.sa`, berjalan di worker terpisah agar frame animasi tidak menaikkan RSS proses bot hingga memicu restart PM2. Worker dibersihkan setelah selesai, gagal, atau dibatalkan; satu pekerjaan dibatasi tiga menit. Memori worker tetap menambah pemakaian RAM VPS sementara selama konversi.

## Nginx dan CloudPanel

Buat situs reverse proxy dengan sertifikat HTTPS untuk domain aplikasi. Teruskan ke 127.0.0.1:3105 dan sesuaikan bagian location di vhost TLS seperti di bawah. Biarkan backend berada di luar document root publik. Pertahankan direktif sertifikat dan ACME bawaan CloudPanel.

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:3105;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 180s;
    client_max_body_size 8m;
}
```

Periksa dengan `nginx -t` sebelum memuat ulang Nginx. Semua rute menggunakan Authorization Bearer, termasuk handshake WSS pada /api/ws. Database aiko.db, direktori auth_info_baileys, dan stiker kustom di assets/daget-sticker.webp harus berada pada penyimpanan persisten milik pengguna situs. Untuk backup berkas SQLite secara langsung, hentikan proses dahulu. Opsi OWNER_STATUS_ENABLED menyediakan sesi kedua untuk perintah status pribadi owner. QR sesi kedua tersedia melalui log PM2 untuk owner.

## Android

```bash
cd mobile
flutter pub get
flutter analyze
flutter test
flutter build apk --debug
```

Pasang build/app/outputs/flutter-apk/app-debug.apk untuk pengujian. Buka Aiko 5 Lite, isi URL HTTPS situs dan token owner, lalu pilih **Hubungkan dan simpan**. Aplikasi memverifikasi token sebelum menyimpan pengaturan di SharedPreferences. Untuk distribusi publik, konfigurasikan signing key Android release milik Anda.

Di tab Bot, pindai QR dari menu Perangkat tertaut WhatsApp, atau minta kode pairing setelah QR muncul. Tab Daget memakai sesi dan klaim yang sama dengan perintah .daget. Tab Catatan menyimpan anggaran dan transaksi owner serta mengirim pengingat melalui WhatsApp. Reset chat menghapus riwayat percakapan aplikasi. Memori personal yang digunakan lintas percakapan tetap tersimpan.

## Deploy otomatis dari lokal

Workflow `.github/workflows/deploy-backend.yml` memeriksa build dan tes backend di Linux. Push perubahan backend ke main akan menjalankan deployment melalui SSH sebagai user aiko. Pull request hanya menjalankan verifikasi. Workflow dapat dijalankan ulang melalui Actions ? Deploy backend ? Run workflow pada branch main.

Siapkan public key SSH khusus pada `/home/aiko/.ssh/authorized_keys`, lalu simpan private key pasangannya sebagai repository secret `VPS_SSH_KEY` melalui Settings ? Secrets and variables ? Actions. Private key tidak disimpan dalam repository. Workflow awal akan melewati deployment jika secret belum diisi.

Target SSH adalah `aiko@191.222.34.110` dan folder `/home/aiko/Aiko-5-Lite`. Host key server dipasang di `.github/known_hosts`. Jika IP atau host key server berubah, sesuaikan konfigurasi itu setelah memverifikasi identitas server.

VPS memerlukan Git, Node 22, PM2, tar, dan flock. Repository VPS harus berada pada main, bersih dari perubahan berkas tracked, serta memiliki backend/.env, dist, dan node_modules dari instalasi pertama. User aiko harus bisa mengambil kode dari origin tanpa prompt. Repo private memerlukan autentikasi Git tersendiri pada VPS.

Deployment menyiapkan dependensi dan build dalam folder sementara sebelum me-restart bot. Artefak runtime sebelumnya dipulihkan jika restart atau pemeriksaan API gagal. Source Git tetap menunjuk commit deployment, sehingga kegagalan harus diperiksa lewat log Actions sebelum perubahan berikutnya. Database, sesi WhatsApp, dan konfigurasi runtime tetap berada pada folder backend di VPS. Hindari menyalakan PM2 watch selama deployment.

## Perintah media tambahan

| Perintah | Penggunaan |
| --- | --- |
| `.igm <link Instagram>` | Ambil MP3 dari video/reel, termasuk video dalam carousel. |
| `.mp3` | Balas video atau dokumen video untuk mengubahnya menjadi MP3. |
| `.rvo` | Balas pesan sekali lihat untuk mengirim ulang media yang masih bisa diunduh bot. |
| `.yt <link>` / `.ytm <link>` | Video / MP3 YouTube. |
| `.pin <link>` | Gambar atau video Pinterest. |
| `.fb <link>` / `.fbm <link>` | Video / MP3 Facebook. |

Gunakan tautan publik, satu tautan per perintah. Batas unduhan baru 128 MB; MP3 di atas 16 MB dan video di atas 48 MB dikirim sebagai dokumen. Kuota media grup berlaku dan `.cancel` membatalkan proses. Media yang sudah tidak tersedia, memerlukan login, atau ditolak platform bisa gagal diunduh.

`npm run setup:media` memasang yt-dlp versi 2026.12.06 dari rilis resminya dengan verifikasi SHA-256 ke `backend/tools/` (diabaikan Git). Mendukung Windows x64 dan Ubuntu Linux x64/arm64. FFmpeg dan Node 22 yang sudah ada digunakan untuk konversi dan ekstraksi YouTube. Jika memakai instalasi sendiri, isi `YT_DLP_PATH` dengan path absolut. Deployment otomatis ikut memasang dan memulihkan folder tools bersama runtime jika gagal. Versi yt-dlp dikunci di `backend/scripts/setup-media.cjs`; perbarui versi tersebut ketika situs sumber mengubah formatnya.

Untuk `.rvo`, bot menyimpan descriptor unduhan pesan asli di RAM maksimal 10 menit / 256 pesan, tanpa mengunduh media otomatis. Ini mengatasi kutipan WhatsApp yang tidak menyertakan mediaKey. Setelah restart, pesan lama perlu dikirim ulang; pesan yang kunci medianya tidak pernah diterima bot tetap tidak bisa diunduh.

## Uji Android companion untuk view-once

Baileys dikunci pada 6.7.24. Script postinstall `scripts/setup-wa-android.cjs` menerapkan perubahan handshake dari upstream PR https://github.com/WhiskeySockets/Baileys/pull/2201: platform ANDROID, tanpa webInfo, serta device props ANDROID_PHONE. Pemetaan platform pada pairing dengan nomor telepon juga menggunakan ANDROID_PHONE. Patch memeriksa versi dan pola sumber sebelum menulis, serta aman dijalankan ulang. Ini mode eksperimental; dukungan media sekali lihat tetap harus diuji dari perangkat pengirim.

Sesi utama default `WA_DEVICE_MODE=web` memakai `auth_info_baileys/`. Siapkan sesi uji dengan `npm run build` lalu `npm run pair:android -- --code` di backend. Script memakai direktori `auth_info_baileys_android/` yang terpisah. Kode pairing (untuk nomor bot dari sesi web) tersedia di `data/android-pair/status.json`; QR cadangan tersedia di `data/android-pair/qr.png`. Berkas ini privat dan tidak masuk Git. Pairing berhenti setelah berhasil atau lima menit. Sesi uji tidak memasang router dan tidak membalas chat.

Sesudah status `connected`, ubah `.env` menjadi `WA_DEVICE_MODE=android` lalu restart PM2. Status API menyertakan deviceMode. Jika uji gagal, set kembali `WA_DEVICE_MODE=web` dan restart; direktori sesi web tetap tersedia. Jangan menjalankan proses pairing bersamaan dengan bot utama yang sudah memakai direktori auth Android yang sama. Jangan logout sesi web selama pengujian Android.
