# nixon

Play **sendiri** (v2): **support bounce dua kolam** — (A) bonding curve pump.fun MC $10–30K + (B) PumpSwap MC $20–50K. Kerangka Lucidity Academy: pilih kolam MC + fokus playstyle (3.1), entry dekat support & cut loss saat support jebol (3.6), RR > WR + TP bertahap + disiplin (3.3).

Menggantikan seluruh kerangka v1 (replika momentum scalper wallet choomr) atas keputusan user 2026-12-06. Play ini **hipotesis belum teruji** — tidak ada data expectancy-nya. Validasi: dry run 100–200 posisi tertutup, analisis per kolam (venue), baru pertimbangkan live.

Catatan kolam (terverifikasi live 2026-12-06): dengan SOL ±$60 token pump.fun migrasi di MC ±$33K, jadi bonding curve MC $33–50K tidak ada. Discovery utama kolam A = pool pump.fun CoinGecko/GeckoTerminal (`dexes/pump-fun/pools`); trending umum isinya kebanyakan token migrasi (0 kandidat dari 79 screened sebelum discovery ini ditambah; sesudahnya 5 kandidat dari 90).

## Rules

| Tahap | Aturan |
|---|---|
| **Kolam** | A: pump.fun bonding curve, MC $10.000–$30.000. B: PumpSwap, MC $20.000–$50.000. Umur ≥ 30 menit, volume 1 jam ≥ $100. |
| **Support** | Lantai harga disentuh ≥ 2x (jarak ≥ 10 mnt, toleransi 3%) dan tiap sentuhan memantul ≥ 8%, dari candle menit tutup (lookback 120 mnt). |
| **Entry** | Harga kembali maks 4% di atas support + candle pantulan + tidak jatuh bebas (5 mnt > −8%). Tidak mengejar harga jauh di atas support. Size tetap **0,1 SOL**, maks 3 posisi, modal paper 1 SOL. |
| **Exit** | Cut loss: harga 3% di bawah support atau −12% dari entry. TP bertahap: +20% jual separuh (TP1), +45% jual sisa (TP2); setelah TP1 trailing stop −15% dari puncak. Time-stop 120 menit. RR ≈ 1:3. |
| **Re-entry** | Maks 3x per mint, cooldown 30 mnt, hanya setelah support terbentuk lagi. Tidak averaging down. |

Semua angka di `config.json`, bisa diubah dari Mini App (Ubah Strategi) tanpa restart.

## Cara menjalankan

```bash
npm install
npm start          # DRY_RUN (paper) — default
npm run demo       # smoke test skenario mock (tanpa network)
npm test           # unit check support/exit/data/RPC/Mini App/laporan/params + demo
```

Di VPS bot jalan di bawah pm2 (`pm2 restart nixon`, log `~/nixon.log`). Stop total = `pm2 stop nixon` (tombol Stop di Mini App hanya me-restart karena pm2 autorestart).

### Mode demo

9 skenario candle sintetis (langkah virtual 1 mnt): SUPWIN (entry → TP1 parsial → TP2), SUPBREAK (support jebol), SUPTIME (time-stop), SUPPS (kolam B PumpSwap → TP2), NOSUP + CHASE (tidak entry), YOUNG/BIGMC/BIGPS (ditolak filter).

## Data & hemat kredit

- **Harga pantau** kandidat + posisi: DexScreener batch (gratis). Exit dievaluasi dari harga ini tiap poll 60 dtk.
- **Candle menit** (deteksi support): CoinGecko On-chain API bila `COINGECKO_API_KEY` diisi (Demo gratis 10.000 kredit/bulan), atau GeckoTerminal keyless bila kosong (~10 req/mnt/IP bersama, rawan 429). Candle hanya diambil saat token masuk band, cache support basi > 60 mnt, atau harga mendekati support — bukan tiap menit.
- **Discovery** tiap 30 mnt: pool pump.fun (2 halaman) + trending (1 halaman) + DexScreener boosts/profiles (gratis) + `watchlist_mints` config. Registry mengakumulasi kandidat (prune 12 jam; posisi terbuka dilindungi).
- Harga SOL dari DexScreener, fallback CoinGecko.

Key diketik langsung di VPS `.env` / via Secure Vault — jangan kirim di chat, jangan commit `.env`.

## Mini App (dashboard, port 8788)

Tanpa login/auth — siapa pun yang tahu IP:port bisa melihat trade dan menekan Stop. Isi: status + hitung mundur screening + jam WIB, kalender PnL per tanggal WIB (PnL + jumlah posisi), strip posisi terbuka (support, TP1, PnL berjalan, hitung mundur time-stop), statistik per kolam/alasan exit/nomor entry, sub menu Riwayat Trade dan Ubah Strategi (17 parameter, berlaku langsung, tersimpan `data/params.override.json`).

## Telegram

Hanya **laporan pagi 07:00 WIB** (evaluasi 24 jam per kolam + saran perbaikan yang menyebut ukuran sampel) + error kritis + ringkasan harian 21:00. Notifikasi per-trade mati. Setup token/chat ID di `.env` VPS via @BotFather.

## Live — BELUM didukung

`DRY_RUN=false` saat ini **menolak semua entry**: jual parsial live (TP1 separuh) belum didukung `LiveBroker`, dan bonding curve belum punya tx builder. `LiveBroker` PumpSwap (SDK resmi, tanda tangan lokal, rolling RPC) ada di `src/execution.js` tapi belum pernah mengeksekusi transaksi nyata. Urutan menuju live: validasi dry run → bangun jual parsial + bonding curve builder → uji jumlah kecil. DRY_RUN hanya diubah user sendiri.

## File

```
nixon/
├── config.json           # SEMUA parameter play (DRY_RUN default true)
├── src/
│   ├── strategy.js       # fungsi murni: deteksi support, entry, exit bertahap
│   ├── data.js           # DexScreener + CoinGecko/GeckoTerminal + registry
│   ├── index.js          # loop utama + demo + Mini App
│   ├── execution.js      # PaperBroker (parsial) + LiveBroker PumpSwap (belum teruji)
│   ├── risk.js           # maks posisi, modal, tutup parsial
│   ├── morning.js        # laporan pagi WIB + saran
│   ├── config.js         # config + env + PARAM_DEFS Mini App
│   ├── mock.js           # skenario demo support
│   └── miniapp/          # dashboard port 8788
└── test/                 # support, data, exit, rpc, miniapp, morning, params, logger
```

Log & data: `data/trades.jsonl` (open/close, parsial ditandai `partial:true`, PnL posisi di `positionPnlSol`), `data/events.jsonl`, `data/state.json`. Demo menulis ke `data-demo/` terpisah.
