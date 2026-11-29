# Loadstring Generator — deploy to Vercel

Project ini menggunakan desain dari HTML yang diberikan, dengan backend GitHub Gist. File `index.html` adalah frontend; `api/gist.js` adalah backend serverless untuk Vercel; `server.js` dapat digunakan untuk tes lokal dengan Node.js.

## Sebelum mulai
- Buat akun GitHub dan Vercel. Jika belum memenuhi syarat usia atau perlu bantuan, mintalah orang tua/wali membantu proses pembuatan akun.
- Jangan pernah mengirim GitHub token melalui chat atau memasukkannya ke `index.html`.

## Upload ke GitHub melalui browser HP/PC
1. Ekstrak ZIP ini terlebih dahulu.
2. Masuk ke GitHub dan buat repository baru bernama `loadstring-generator`.
3. Pilih **Public** atau **Private** (keduanya bisa dipakai Vercel), lalu buat repository.
4. Pada halaman repository, pilih **Add file → Upload files**.
5. Upload isi folder project: `index.html`, `package.json`, `server.js`, folder `api` beserta `gist.js`, dan `README.md`. Jangan hanya upload file ZIP.
6. Tekan **Commit changes**.

## Deploy ke Vercel
1. Masuk ke Vercel dan pilih **Add New → Project**.
2. Hubungkan akun GitHub jika diminta.
3. Import repository `loadstring-generator`.
4. Framework preset: **Other**. Root Directory: `./`.
5. Tambahkan Environment Variable bernama `GITHUB_TOKEN`, isinya token GitHub yang memiliki izin membuat Gist.
6. Deploy. Setelah deploy selesai, buka URL `.vercel.app`.
7. Jika token baru ditambahkan setelah deploy, lakukan Redeploy.

## Membuat token GitHub
1. Di GitHub buka Settings → Developer settings → Personal access tokens → Tokens (classic).
2. Generate new token (classic), beri nama misalnya `Loadstring Generator`.
3. Pilih scope `gist` saja untuk kebutuhan membuat Gist.
4. Generate token dan salin sekali. Masukkan langsung ke Vercel Environment Variables sebagai `GITHUB_TOKEN`.
5. Jangan membagikan token, jangan screenshot token, dan jangan menyimpannya di file frontend.

Gist dibuat sebagai private/unlisted. Siapa pun yang memiliki URL Raw tetap dapat mengaksesnya, jadi jangan unggah rahasia atau data pribadi.

## Tes lokal di komputer
1. Install Node.js 18 atau lebih baru.
2. Buka terminal di folder project dan jalankan `npm install`.
3. Set token pada terminal:
   - Windows PowerShell: `$env:GITHUB_TOKEN="TOKEN_KAMU"`
   - macOS/Linux: `export GITHUB_TOKEN="TOKEN_KAMU"`
4. Jalankan `npm start`, lalu buka `http://localhost:3000`.

## Batasan
Obfuscation `string.char(...)` hanya penyamaran sederhana, bukan enkripsi kuat. Dukungan `loadstring` dan `game:HttpGet` bergantung pada runtime tujuan; website tidak menjamin semua lingkungan mendukungnya. Gunakan hanya kode yang kamu miliki atau diizinkan untuk dibagikan.
