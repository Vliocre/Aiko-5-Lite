# Aiko 5 Lite

Bot WhatsApp dengan chat teks dan foto, memori SQLite, serta panel owner Flutter Android. Folder backend dan mobile dapat dipindahkan bersama atau dipasang terpisah.

## Backend di Ubuntu

Gunakan Node.js 22.13 atau lebih baru pada cabang 22, npm, Git, dan PM2. Jalankan sebagai pengguna situs di direktori backend. Jika modul SQLite perlu dikompilasi, pasang python3 dan build-essential di VPS.

```bash
cd backend
npm ci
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

Untuk menjalankan di terminal gunakan `npm start`. Untuk memulai PM2 setelah reboot, jalankan `pm2 startup` dan ikuti perintah yang dicetak PM2. Konfigurasi menggunakan satu proses, batas old-space V8 192 MB, dan ambang restart PM2 350 MB. Memori aktual bergantung pada grup dan ukuran media. FFmpeg dapat memakai memori tambahan sebagai proses anak.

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
