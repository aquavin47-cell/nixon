# nixon

Replika play wallet `choomrEHAFg4t1iTytnzHsLnA4rmgTCXqbabMsocusx` — **momentum scalper 60-detik, dua venue (PumpSwap + bonding curve)**. Disusun dari analisis on-chain wallet itu (352 signature, 167 trade, 78 mint, 2026-12-06).

Proyek ini **terpisah** dari bot lain. Play ini dua venue; live v1 hanya PumpSwap.

## Rules (ringkas — detail penuh di `../scripts/data/choom_playbook.md` §6)

| Tahap | Aturan |
|---|---|
| **Filter** | PumpSwap AMM + pump.fun bonding curve. Umur token ≥ 15 menit (hard floor; median observasi 31,8 jam). Token pump (mint `...pump`): MC $5.500–$48.000 (core $5.500–$30.000). Non-pump: tanpa batas MC keras. TIDAK ADA filter keamanan holder. |
| **Pemicu entry** | Momentum intraday — candle 5 menit naik **≥ 20%**, dihitung HANYA dari candle menit yang sudah tutup (tanpa lookahead). |
| **Ukuran** | Dua tier (diskalakan 5x dari wallet 0,5/1,0 SOL, rasio 2x dipertahankan): standar **0,1 SOL**, besar **0,2 SOL** saat naik 1 jam ≥ 40%. |
| **Re-entry** | Boleh, maks **9x per mint**; tiap entry ditandai nomor #n. |
| **Exit** | **Time-stop keras 60 detik** — jual 100% sekali jalan, apa pun hasilnya. TIDAK ada TP/SL tetap. Runner (ASUMSI): bila PnL ≥ +15% di 60 detik, perpanjang ke time-stop kedua 600 detik. Fast exit (ASUMSI): bila PnL ≥ +40% dalam 30 detik pertama, exit segera. |

**Batas jujur:** trigger momentum saja over-fire **~10x** (presisi terbaik 10,4%, recall 43,1%) — momentum itu perlu tapi TIDAK cukup; wallet ini pasti punya kondisi tambahan yang belum teridentifikasi. Bot v1 akan **over-trade** vs wallet asli. Backtest bersifat in-sample; wallet baru 29 jam (z 3,83 — signifikan, tapi satu regime).

## Cara menjalankan

```bash
npm install
npm start          # DRY_RUN (paper) — default
npm run demo       # smoke test skenario mock (tanpa network)
npm test           # unit check pemicu + exit + RPC + Mini App + demo
```

Konfigurasi: edit `config.json` (semua parameter di sana). `DRY_RUN` default `true` (paper).

### Mode DRY RUN (saat ini)

- **Modal paper: 1 SOL, entry standar 0,1 SOL / besar 0,2 SOL.** Total posisi terbuka tidak boleh melebihi modal 1 SOL (dicek di `RiskManager.canOpenWithSize`).
- **Catatan jujur: tier besar menyumbang hampir semua PnL wallet (+9,39 dari +10,26 SOL).** Bila tier besar jarang terpicu di dry run, performa bisa jauh di bawah wallet. Sebaliknya bila tier besar terpicu terus, itu sinyal korelasi 1-jam bekerja.
- **PnL paper bersifat OPTIMISTIS vs realisasi wallet:** 37,8% lot wallet menunjukkan return candle berlawanan tanda dengan return terealisasi — fill beli wallet berada di dekat puncak intra-menit dari spike momentum, sehingga close candle meremehkan harga beli sebenarnya. Paper memakai close candle + slippage 0,5% — tetap akan melebih-lebihkan PnL vs fill nyata.

### Mode demo

`NIXON_DEMO=1 node src/index.js` — menjalankan 7 skenario candle sintetis (jam virtual 30 detik, tanpa network):

| Skenario | Harapan |
|---|---|
| MOMTS | entry lalu exit **time_stop** 60 dtk (size 0,1) |
| RUNNER | entry, +18% di 60 dtk → diperpanjang → exit **time_stop** 600 dtk |
| FASTEXIT | entry lalu exit **fast_exit** (lonjak +45% di menit pertama) |
| BIGTIER | entry size **besar 0,2 SOL** (naik 1j +45%) lalu **time_stop** |
| YOUNG | ditolak filter (umur 10 mnt) |
| BIGMC | ditolak filter (token pump MC $60.000) |
| SMALLPUMP | tidak entry (naik 5m cuma +10%) |

## Mini App (dashboard pantau trade)

Dashboard web buat memantau trade dari HP — ikut jalan bersama bot (port default **8788**, bisa diubah di `config.json` → `miniapp.port` atau env `NIXON_MINIAPP_PORT`).

**Cara akses:** buka di browser HP `http://<IP-VPS>:8788` (IP VPS dari `curl ifconfig.me` di VPS). Bila browser timeout padahal bot jalan, buka dulu port **8788** (inbound TCP) di firewall/security group cloud provider.

**Isi dashboard** (auto-refresh tiap 5 detik, tanpa reload halaman):
- Status: mode paper/live, modal paper, PnL hari ini + PnL total, Win/Lose, win rate, expectancy, trade tertutup, **hitung mundur "Screening berikutnya"** (MM:SS) + **Jam WIB** live (Asia/Jakarta)
- Posisi Terbuka: simbol, venue, waktu entry, MC entry, size + tier, harga/MC saat ini, PnL berjalan, lama hold + **hitung mundur time-stop** (60 dtk / 600 dtk runner)
- Statistik: PnL per venue (PumpSwap vs bonding curve), per tier (standar vs besar), per nomor entry (#1/#2/#3+)
- **Sub menu "Riwayat Trade"** (tertutup, ketuk untuk buka): per kartu Entry + Close (tanggal, jam, MC), hold + alasan exit (time_stop / fast_exit), PnL, size, tier, entry #n, venue — semua jam dalam WIB
- **Sub menu "Ubah Strategi"** (tertutup, ketuk untuk buka): ubah parameter strategi dari hasil evaluasi laporan pagi — trigger, tier besar, size, time-stop, runner, fast exit, max posisi, re-entry, MC pump, umur min. **Berlaku langsung tanpa restart** dan tersimpan di `data/params.override.json` (tidak ikut ke repo, jadi `git pull` tidak konflik). Nilai di luar batas ditolak dengan pesan error.
- Tombol **Stop Bot** (merah, dengan konfirmasi — menutup posisi paper dulu lalu mematikan bot)

**PERINGATAN KEAMANAN:** dashboard ini **tanpa login/auth** — siapa pun yang tahu IP:port bisa melihat trade dan menekan Stop. Jangan bagikan alamatnya dan jangan biarkan port 8788 terbuka permanen. Bila bot gagal bind port (mis. port sudah dipakai), bot tetap jalan — hanya dashboard yang tidak tampil (cek log `[miniapp]`).

Background dashboard memakai gambar patung malaikat (dari user) dengan overlay gelap semi-transparan supaya teks tetap terbaca. Gambar itu di-embed sebagai data URI base64 di `src/miniapp/index.html` (sumbernya `public/bg.jpg`, file lokal saja — tidak ikut ke repo karena GitHub snapshot hanya menerima file teks).

## Data (API key opsional — disarankan)

- **Screening:** DexScreener (gratis, tanpa key) — pair PumpSwap (diutamakan) atau pump.fun bonding curve, umur token, MC.
- **Candle menit + trending:** CoinGecko On-chain API bila `COINGECKO_API_KEY` diisi di `.env` (Demo key gratis, 100 req/mnt, header `x-cg-demo-api-key`), atau GeckoTerminal keyless bila kosong (~10 req/mnt per IP bersama — rawan HTTP 429, terbukti di VPS 2026-12-06: TROLL gagal 5x karena dipoll terakhir saat budget IP habis). Pace ~2,2 detik antar request, backoff saat 429. Baris startup `[nixon] data feed: ...` menunjukkan sumber yang aktif.
- Harga SOL: CoinGecko (gratis; memakai Demo key yang sama bila diisi), fallback bila gagal.

Cara dapat Demo key (gratis, tanpa kartu): akun di coingecko.com → On-chain DEX API → paket Demo. Key diketik langsung di VPS / via Secure Vault — jangan kirim di chat, jangan commit `.env`.

Screening discovery v1 memakai trending pools (sumber di atas) + `watchlist_mints` di config — aproksimasi; watcher token baru yang khusus adalah pekerjaan lanjutan.

## Live trading (PumpSwap SDK — PumpSwap SAJA)

Live **ADA** di v1 (`src/execution.js` → `LiveBroker`) tapi **BELUM TERUJI** — user wajib memvalidasi sendiri di VPS dengan jumlah kecil sebelum dipakai. Live HANYA jalan bila user pribadi mengubah `DRY_RUN=false` di config DAN mengisi `.env`:

```bash
cp .env.example .env   # lalu isi di VPS — JANGAN commit .env, JANGAN kirim isinya di chat
SOLANA_RPC_URL=...              # wajib untuk live (atau SOLANA_RPC_URLS, lihat bawah)
BOT_WALLET_PRIVATE_KEY=...      # wallet bot DEDIKASI (base58 64-byte atau array JSON)
```

- **Live hanya PumpSwap.** Entry bonding curve di mode live **DITOLAK bot** dengan pesan jelas — live bonding curve butuh program-tx builder terpisah (belum dibangun di v1).
- Eksekusi via SDK resmi `@pump-fun/pump-swap-sdk` (program `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`): instruksi buy/sell dibangun SDK, ditandatangani **lokal** dengan wallet bot, dikirim via RPC.

### Rolling RPC

Live memakai **daftar RPC yang berotasi otomatis** (`src/rpc.js` → `RollingConnection`):

- Urutan precedence: `SOLANA_RPC_URLS` (env, comma-separated) menang sebagai daftar → `SOLANA_RPC_URL` tunggal dicoba **pertama**, lalu default di belakangnya → `config rpc.urls` → default `["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"]`.
- Saat pengiriman transaksi / baca state gagal (timeout, 429, koneksi putus): rotasi **sekali** ke URL berikut (round-robin) dan coba ulang; tiap URL dicoba sekali sebelum menyerah; bila semua gagal, error menyebut semua URL yang dicoba. Backoff antar rotasi 1 dtk → 2 dtk → 4 dtk (maks 30 dtk), reset saat sukses. Setiap rotasi di-log (`[rpc] pindah: <prev> -> <next> (alasan: ...)`).
- Pengaman: bila gagal **setelah** signature didapat (konfirmasi), transaksi **tidak** dikirim ulang — lempar error langsung (tx mungkin sudah terkirim). Caveat: timeout kirim itu ambigu (tx bisa saja sudah diterima RPC pertama) — retry setelah timeout secara teori bisa double-send; cek saldo/posisi setelah error semacam itu.
- Proteksi slippage: `live_slippage_pct` (default 2%) → maxQuote (buy) / minQuote (sell) dihitung SDK.
- Fee PumpSwap 0,25%/side (LP 20 bps + protocol 5 bps) diperhitungkan.
- **Validasi start:** bila RPC URL atau wallet key tidak ada / tidak valid → bot **MENOLAK start live** dengan pesan jelas (exit code 2), bukan crash.
- Private key **TIDAK PERNAH** di-log atau ditulis ke file log. Yang tampil hanya public key wallet.
- Saat stop (Ctrl+C): posisi **paper** ditutup otomatis; posisi **live dibiarkan terbuka** dan tercatat di `data/state.json` — user yang mengelola sendiri.

### Keterbatasan granularitas live (jujur)

- Poll candle 60 detik → **time-stop 60 detik di mode live efektif tertembak pada 60–120 detik** setelah entry (tergantung fase poll). Wallet aslinya keluar di 60–62 detik.
- **Fast exit (+40% dalam 30 detik) hanya tertembak bila sebuah poll mendarat dalam 30 detik setelah entry.** Bila ingin fast exit andal, poll perlu dipercepat (pekerjaan lanjutan) atau feed diganti stream per-trade.
- **V1 bisa re-entry segera** setelah time-stop bila jendela 5 menit masih menunjukkan ≥ +20% (tidak ada cooldown). Wallet aslinya punya jeda antar-buy median 7,4 menit — kemungkinan ada kondisi tambahan yang mencegah re-entry langsung; belum teridentifikasi.

## Notifikasi Telegram

Opsional. Bila `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` tidak diset, notifikasi fallback ke console (bot tetap jalan, tidak crash).

**Telegram HANYA untuk laporan pagi + error kritis — notifikasi per-trade (ENTRY/EXIT/RUNNER) MATI secara default** (`config.json` → `notify.on_entry/on_exit/on_runner: false`). Yang dikirim:
- **Laporan pagi** (sekali sehari, jam **07:00 WIB** — `notify.morning_report_hour_wib`, matikan via `on_morning_report: false`): evaluasi 24 jam terakhir — trade, win rate, expectancy, PnL, per venue/tier/entry#, exit, runner, entry yang terpicu vs ditolak, feed error, watchlist — plus **saran perbaikan terhadap perubahan market** (mis. win rate turun → pertimbangkan menaikkan trigger 5 mnt; runner merugikan → naikkan ambang; tier besar kalah → naikkan ambang 1 jam). Saran selalu menyebut ukuran sampel dan bersifat bahan evaluasi, bukan perintah. Parameter diubah dari Mini App → submenu Ubah Strategi.
- **ERROR KRITIS** (feed mati, transaksi live gagal).
- **Ringkasan PnL harian** (sekali sehari, jam 21 — `notify.daily_summary_hour_local`).

Tanpa spam per-tick. Bila bot mati saat jam 07:00, laporan hari itu tidak terkirim (tidak ada pengiriman susulan).

Setup (dilakukan user sendiri):

1. Buka **@BotFather** di Telegram → `/newbot` → salin token.
2. Kirim satu pesan apa saja ke bot baru itu.
3. Buka `https://api.telegram.org/bot<TOKEN>/getUpdates` → baca `chat.id`.
4. Isi `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID` di `.env` **di VPS** (atau via Secure Vault). Token **JANGAN** pernah ditulis di chat atau di file repo.

## File

```
nixon/
├── package.json          # start: node src/index.js; demo; test
├── config.json           # SEMUA parameter rules (DRY_RUN default true)
├── .env.example          # template .env (RPC, wallet key, Telegram)
├── README.md
├── src/
│   ├── config.js         # load config + env (NIXON_*) + validasi live
│   ├── rpc.js            # resolveRpcUrls + RollingConnection (rotasi RPC live)
│   ├── data.js           # DexScreener + CoinGecko On-chain / GeckoTerminal + registry (pace + backoff)
│   ├── strategy.js       # fungsi murni: momentum, tier size, exit 60d/600d/fast-exit
│   ├── execution.js      # PaperBroker (fee per venue) + LiveBroker (PumpSwap SDK)
│   ├── risk.js           # max posisi, modal paper, PnL harian, batas modal terbuka
│   ├── logger.js         # JSONL trades/events + state.json
│   ├── notify.js         # Telegram (fallback console bila tak dikonfigurasi)
│   ├── morning.js        # laporan pagi: evaluasi 24 jam + saran perbaikan (WIB)
│   ├── config.js         # load config + override env + param override (PARAM_DEFS)
│   ├── mock.js           # candle sintetis untuk demo (langkah 30 dtk)
│   ├── miniapp/
│   │   ├── server.js     # HTTP dashboard (port 8788) + API /api/state /api/trades /api/stop
│   │   └── index.html    # satu halaman: status, posisi, riwayat, statistik, parameter, Stop
│   └── index.js          # loop utama + graceful shutdown + mode demo + Mini App
├── public/
│   └── bg.jpg            # sumber gambar background (lokal saja, di-embed ke index.html)
└── test/
    ├── trigger.test.js   # unit check momentum/tier/filter/config/live-guard/risk
    ├── exit.test.js      # unit check fast exit/time-stop/runner/re-entry/paper
    ├── rpc.test.js       # unit check resolveRpcUrls + rotasi RPC (endpoint mati)
    └── miniapp.test.js   # check endpoint dashboard (/, /api/state, /api/trades, /api/stop) + background embed
```

Log & data: `data/trades.jsonl`, `data/events.jsonl`, `data/state.json` (di-ignore git).

## Yang BELUM diimplementasikan / butuh validasi user

- **Live BELUM teruji** — kode live ada dan terstruktur benar, tapi belum pernah mengeksekusi transaksi nyata. Validasi di VPS dengan jumlah kecil dulu.
- **Live bonding curve belum ada** — butuh program-tx builder terpisah (pump.fun program). V1 menolak entry bonding curve di mode live.
- Kondisi tambahan entry (penyebab over-fire ~10x) belum teridentifikasi.
- Kriteria "runner" (mana yang dibiarkan ke 600 dtk) belum teridentifikasi — v1 memakai ambang PnL +15% di 60 detik (ASUMSI).
- Pemicu fast-exit wallet belum teridentifikasi — v1 memakai ambang PnL +40% dalam 30 detik (ASUMSI).
- Kausalitas sizing (apakah lot besar menyebabkan hasil lebih baik, atau sekadar cerminan tren 1-jam kuat) belum terbukti.
- Max posisi bersamaan = 3 adalah asumsi — kalibrasi sebelum live.
- Tidak ada cooldown re-entry di v1 (lihat keterbatasan di atas).
