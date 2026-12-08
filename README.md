# nixon — screening dip token migrasi (ebook Nixon)

Bot **notifikasi kandidat** ke Telegram + Mini App. Bukan trading bot: tidak ada
entry/exit, tidak ada wallet, tidak ada kontrol trading. Fokus hanya filter
ebook *Panduan Degen Meme Solana* (Nixon), tanpa tambahan strategi lain.

## Filter (dari ebook)

**Dip token migrasi**
- Token pump.fun sudah migrasi (venue PumpSwap)
- MC $6K–$15K, umur 1–4 hari
- Volume masih ada (ambang operasional: volume 24 jam ≥ $500, di `config.json`)
- Meme/tema jelas, ada sosial/komunitas
- Aktivitas beli dari wallet asli, bukan hanya bot
- Distribusi wallet sehat
- Level pantau entry $20K / $10K / $6K (ditampilkan di laporan)

**Verifikasi**
- Proof post/sumber X, engagement organik, narasi fase awal–tengah,
  koin paling orisinal, komunitas bikin konten sendiri
- LP dipisah dari top holder; Top10 tanpa LP <20–25%;
  tidak ada wallet non-LP >5–10%; dev kecil + riwayat bersih
- Mint revoked, freeze revoked, LP burned/locked, bundle/sniper rendah
- Bubblemap tersebar, cluster terbesar kecil, tidak ada cluster fresh wallet
  satu sumber, dev tidak terhubung banyak holder besar

## Sumber verifikasi

1. **DexScreener** (gratis): discovery profiles/boosts + batch pair
   (MC, volume, tx beli/jual, umur pair, venue, link sosial). Registry
   persisten `data/registry.json`: token yang terlihat disimpan dan dicek
   ulang tiap siklus sampai umurnya masuk band 1–4 hari — discovery
   DexScreener didominasi token baru/hype, tanpa registry kandidat langka.
   Ditambah **GeckoTerminal pools PumpSwap** halaman 1-10 berotasi
   2 halaman/siklus (jeda 4 dtk + cache 30 mnt; halaman >10 kena 401 di
   tier gratis): halaman dalam memuat pool MC kecil umur 1-4 hari yang
   tidak muncul di boosts/profiles. Prefilter registry saja (umur <=6 hari,
   MC <=$200K); filter ebook tidak berubah. Log tiap siklus menampilkan
   funnel gagal filter per sebab (venue/mc/umur/volume/sosial).
2. **RugCheck API** (gratis, `api.rugcheck.xyz`): skor risiko, daftar risiko,
   LP locked %, saldo + riwayat token dev, top holder beserta owner
   (LP dikeluarkan dari Top10), insider networks, jumlah holder.
3. **RPC Solana publik**: mint/freeze authority, fallback Top10
   (`getTokenLargestAccounts` sering kena limit di RPC publik — RugCheck
   jadi sumber utama Top10), dan cluster sumber dana: untuk maks 3 kandidat
   teratas per siklus, maks 6 wallet top holder ditelusuri sumber dana SOL
   masuk pertamanya (`getSignaturesForAddress` + parse tx pertama),
   dikelompokkan per sumber sama, dihitung % supply cluster terbesar dan
   wallet fresh (aktivitas pertama <7 hari).
4. **Proxy narasi**: keberadaan akun X/website dari link DexScreener dicek
   lewat status HTTP publik (200 ada / 404 tidak ada), tanpa login,
   kredensial, atau scraping isi. Link X selalu disertakan di laporan
   agar user sekali klik untuk cek manual.

Semua panggilan berjeda dengan retry terbatas dan fallback endpoint;
gagal/limit → item berstatus "belum terverifikasi", tidak dikarang lolos.

## Skor pantau 1–10

Bobot total 10, hanya item otomatis/proxy:
MC 0,75 · umur 0,75 · volume 0,75 · sosial 0,5 · akun X ada 0,5 ·
aktivitas beli 0,75 · Top10 1,5 (penuh <20%, setengah 20–25%, bobot
dipotong setengah bila LP belum terpisah) · wallet terbesar 0,5 ·
dev kecil 0,5 · mint revoked 0,75 · freeze revoked 0,75 · LP locked 0,5 ·
skor RugCheck 1 (penuh ≤10, setengah 11–30) · cluster terbesar 0,5
(penuh <5% supply, setengah 5–10%). Item manual murni tidak
menambah/mengurangi skor. Kandidat dikirim bila skor ≥ `min_score`
(default 5).

## Cek rug 30 detik

Lima red flag, dihitung untuk tiap kandidat dan tampil di laporan
Telegram + Mini App:

1. Top holder pegang di bawah `rug_top_holder_min_sol` (2) SOL — proxy
   nilai posisi wallet non-LP terbesar = % supply × MC ÷ harga SOL
   (harga SOL dari priceUsd/priceNative DexScreener token itu).
2. Satu wallet pegang di atas `rug_wallet_max_pct` (5)% supply.
3. Banyak wallet baru diisi barengan (bundle) — cluster fresh wallet satu
   sumber, atau jaringan insider RugCheck >10% supply.
4. Chart naik kayak tangga (setup) — candle 15m GeckoTerminal (kandidat
   saja, jeda antar panggilan): ≥12 candle, ≥80% hijau, koreksi close
   maks 2%, total naik ≥25%. Candle kurang/gagal/429 → belum terverifikasi.
5. Bubble map penuh wallet nyambung — cluster sumber-dana terbesar ≥10%.

Aturan: tiap red flag terkonfirmasi memotong skor 1,5 poin. Lebih dari
`rug_max_flags` (1) flag, alias ≥2, = **SKIP**: notifikasi Telegram tetap
dikirim dengan label SKIP dan daftar red flag-nya, kandidat tetap tampil
di Mini App berlabel SKIP, tapi paper trade TIDAK dibuka. Data tidak ada
→ status belum terverifikasi, tidak dihitung flag dan tidak dikarang bersih.

## Batas otomatisasi (jujur)

Proxy, bukan bukti: umur memakai umur pair PumpSwap (≈ sejak migrasi, token
bisa lebih tua); aktivitas beli memakai jumlah tx DexScreener; akun X ada
bukan proof post asli; insider RugCheck adalah proxy bundle/sniper;
cluster hanya dari maks 6 wallet top dan hanya wallet dengan <100 signature
yang sumber dana pertamanya bisa ditelusuri — wallet aktif/lama sumbernya
tidak diketahui, dan 0 sumber diketahui berarti cluster belum terverifikasi.
Akun pool hanya dikeluarkan dari Top10 bila teridentifikasi (owner = pair,
akun AMM dikenal, atau liquidity account market); bila tidak, laporan
menandai "LP belum terpisah" dan skor konservatif.

**Belum terverifikasi — cek manual**: meme/tema jelas, isi proof post X,
engagement organik, fase narasi, orisinalitas, konten komunitas, dan
bubblemap penuh. Riwayat dev bergantung ketersediaan data RugCheck
(`creatorTokens` bisa kosong).

## Cara jalan

```bash
cp .env.example .env   # isi TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID
npm test               # test offline + demo
npm run once           # satu siklus screening, laporan dicetak (tanpa Telegram)
npm start              # screening tiap 10 mnt + Mini App :8788
```

Tanpa `.env`, laporan dicetak ke log. Screening berkala 10 menit,
dedupe 24 jam per mint, maks 8 cek kandidat, 3 cek cluster, dan 5 laporan
per siklus (bisa diubah di `config.json`).

Mini App: `http://<host>:8788` — daftar kandidat terakhir + skor + checklist
+ status bot. Tanpa kontrol trading.

pm2:

```bash
pm2 start src/index.js --name nixon -- --nixon
pm2 save
```

Log berprefix `[nixon]`. Data runtime di `data/` (`seen.json`,
`candidates.json`, `registry.json`), tidak masuk git.

Skor dan laporan ini bahan pantau, bukan sinyal beli. Item ⚠️ wajib dicek
manual sebelum keputusan apa pun.

## Menu Telegram interaktif

Bot yang sama melayani menu interaktif (polling `getUpdates`, satu proses,
offset persisten di `data/telegram-offset.json` agar restart tidak memproses
ulang). Hanya chat `TELEGRAM_CHAT_ID` di `.env` yang dilayani; chat lain
diabaikan.

- `/start` atau `/menu` — sambutan + tombol inline:
  🔎 Cek CA · 📊 Status bot · 📈 Posisi paper · ❓ Bantuan
- Kirim CA langsung kapan pun, atau `/cek <CA>` — token dianalisis dengan
  pipeline yang sama dengan screening (filter ebook, checklist, RugCheck,
  cluster, narasi, candle tangga, cek rug 30 detik, skor 1–10, label SKIP
  bila ≥2 red flag). Token di luar band tetap dianalisis dan verdict-nya
  menandai bagian filter yang gagal.
- `/status`, `/posisi`, `/bantuan` — jalan pintas teks untuk menu yang sama.

Cek CA dioptimasi untuk interaktif: RugCheck, mint/freeze RPC, narasi, dan
candle jalan paralel; Top10 RPC hanya bila RugCheck tidak memberi Top10;
cluster wallet paralel; timeout 5–8 detik per panggilan eksternal; hasil
RugCheck/candle di-cache 5 menit per token. Timing per tahap dicatat di log
(`[nixon] cek CA ... timing: ...`). Uji manual: `node src/index.js --check <CA>`.

## Paper trading (mode uji DCA)

Kandidat yang lolos filter ebook, skor >= `min_score` (default 5), dan
bukan SKIP membuka **rencana DCA**: total 0,1 SOL, maks 3 rencana aktif,
modal paper 1 SOL. Tahap beli di level MC ebook: **$20.000 = 0,03 SOL,
$10.000 = 0,03 SOL, $6.000 = 0,04 SOL**. Tahap yang levelnya sudah
terlewati saat kandidat ditemukan langsung terisi pada MC aktual;
tahap berikutnya terisi saat MC menyentuh levelnya pada siklus
screening 10 menit.

Exit dari **rata-rata entry tertimbang** tahap terisi: TP1 +40% jual
separuh posisi terisi; sisa runner TP +200% atau keluar impas bila
harga kembali ke rata-rata setelah TP1 (lantai impas). Di antaranya:
**TP2 +100%** dari rata-rata menutup semua sisa, dan **trailing stop
-30% dari MC tertinggi setelah TP1** (peak dilacak persisten) menutup
sisa bila harga berbalik. **SL langsung aktif setiap buy dan menyesuaikan persen tahap
terakhir yang terisi**: tahap $20.000 SL -60%, tahap $10.000 SL -50%,
tahap $6.000 SL -25% dari MC isian tahap itu (isian persis level:
SL $8.000 → $5.000 → $4.500), sehingga tahap DCA berikut tercapai
sebelum SL pada penurunan bertahap. Lantai MC $6.000 lama tidak lagi
jadi SL dalam mode uji ini. Time-stop 4 hari dari tahap pertama. Fee simulasi 0,5% per sisi
tiap tahap dan exit masuk PnL.

Ini **mode uji** untuk menilai skema DCA + SL dari tahap terakhir.
Alternatif cadangan bila gagal net profit: tanpa SL persen selama DCA
berjalan, keluar hanya bila MC jebol di bawah $6.000 setelah tahap
terakhir terisi, atau time-stop 4 hari.

Rencana/posisi + kas persisten di `data/positions.json` (restart aman),
catatan tahap/exit di `data/trades.jsonl`. Notifikasi Telegram
berprefix `[nixon-paper]` tiap rencana, tahap terisi, dan exit.
Mini App menampilkan tahap terisi, rata-rata entry, trigger TP/SL
berikutnya, riwayat, dan statistik. Parameter di `config.json`
(`dca_enabled`, `dca_levels` (termasuk `sl_pct` per level), `tp1_pct`,
`tp2_pct`, `trailing_pct`, `runner_tp_pct`, `time_stop_days`, `fee_pct_per_side`,
`paper_max_positions`, `paper_capital_sol`). Paper saja — tidak ada
wallet, tidak ada uang asli.

## Akashi Zone (play terpisah)

Play kedua yang **dipisahkan penuh** dari play Kureen di atas: satu
proses, satu Telegram, satu Mini App, tapi modul (`src/akashi.js`),
data (`data/akashi-positions.json`, `data/akashi-trades.jsonl`,
`data/akashi-state.json`), kas paper (1 SOL sendiri), dan statistik
sendiri. Notifikasi berlabel `[nixon-akashi]`, terpisah dari
`[nixon-screen]`/`[nixon-paper]`. Mini App punya seksi Akashi sendiri;
menu status Telegram menampilkan ringkasan Akashi terpisah.

Universe screening: semua token registry nixon, lolos maupun tidak
lolos filter ebook. Setup (definisi operasional sama dengan backtest
Akashi): kapitulasi -70..-85% dari ATH candle 1m, rebound >=1,5x
trough membentuk ATH terbaru, retracement 40-55% di bawah ATH terbaru,
volume 5m > $2.000, volume candle di atas rata-rata 20, StochRSI
(14,14,3,3) K cross up D dengan K<20. Sebelum cek candle, universe
dipersempit ke volume 24j >= `akashi_min_volume_h24_usd` ($2.000;
token tanpa data volume tetap lewat, ditandai) dan diprioritaskan
token koreksi dalam (perubahan harga 24j <= -40% atau 6j <= -25%,
lalu koreksi sedang, lalu volume tertinggi) sebagai proxy dekat zona.
Separuh slot cek dipakai prioritas teratas tiap siklus, separuh lagi
rotasi atas sisanya. Candle 1m GeckoTerminal dicek maks
`akashi_max_candle_checks_per_cycle` (24) token/siklus dengan jeda
`akashi_candle_delay_ms` (2,5 dtk) dan cache 5 menit, anti-429.
Posisi terbuka dimonitor tiap siklus di luar rotasi. Log tiap siklus
menampilkan universe total -> tersaring -> dicek + estimasi waktu
satu putaran.

Paper Akashi: DCA mengecil 1/0,5/0,25 (total 0,1 SOL:
0,057/0,029/0,014) di 0/-15%/-30% dari entry pertama, TP +35% dari
rata-rata entry, CL -85% ATH (red line), time-stop 240 menit, fee
0,5%/sisi, maks 3 posisi. Parameter di `config.json` berprefix
`akashi_` (`akashi_enabled` untuk mematikan play ini tanpa menyentuh
play Kureen). Backtest awal (7 trade) hasilnya sekitar impas — play ini
paper-forward untuk mengumpulkan sampel, bukan bukti edge.
