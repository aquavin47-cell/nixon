# nixon — versi tes eliminasi (paper)

Bot burst streaming pump.fun, **paper default, live dormant**.
Versi ini menggantikan semua play/data lama di repo (2026-12-12):
modul lama dikosongkan jadi stub karena snapshot push tidak bisa
menghapus file. Yang tersisa hanya versi tes ini.

## Aturan tes (eliminasi data sesi 2026-12-12, 4,71 jam, n=1.048)
- Trigger awal5: jendela 5 detik ≥3 trade, net buy ≥1,5 SOL,
  buy share ≥0,8, momentum ≤15%, **buyer unik ≥3** (syarat utama;
  data: +1,08% n=914 vs <3 −3,00% n=133), umur teramati ≥60 detik,
  MC 30–300 SOL, konfirmasi aktivitas berlanjut 2 trade/3 detik.
- **Exit utama/order 20 detik** (data: +1,04% vs 33s +0,56%,
  60s −0,15%). Exit 33/60 hanya pembanding paper.
- **Bundle block-0 tidak ditolak**, hanya label pembanding
  (data terbalik: >10% supply +1,21% n=413 vs ≤10% −2,56% n=112).
- **Filter RugCheck pra-hitung/cache, tidak memblokir entry**:
  mint aktif band MC 30–300 SOL di-prefetch di latar (antrean +
  konkurensi dibatasi), keputusan entry sinkron dari cache pada
  harga sinyal. Cache miss: paper jalan berlabel unverified,
  live tetap fail-closed ditolak. Alasan: gap harga sinyal →
  keputusan filter −2,68pp membuat jalur order negatif.
- Paper size 0,1 SOL, biaya model 3% pulang-pergi, maks 3 posisi,
  maks 50 trade/hari, batas rugi harian 0,2 SOL, target profit
  harian +1 SOL, cooldown sesudah 5 rugi beruntun, kill switch.
- Estimasi kombinasi dari agregat sesi itu ±+1,55%/trade level
  sinyal — **belum validasi, bukan janji profit**. Validasi tetap:
  expectancy bersih stabil >+1%, tiga sesi beda jam, ±500 sinyal,
  jalur order tidak negatif.

## Jalan
```
npm test
npm run smoke
pm2 restart nixon --update-env
```
Mini App port 8788, angka utama sederhana: saldo, PnL hari ini,
trade hari ini. Mode paper saldo = saldo paper order; mode LIVE
saldo = saldo SOL wallet on-chain (getBalance RPC, sinkron ±10 dtk
+ sesudah order, badge LIVE). Detail performa (expectancy/PnL
sinyal, tabel trigger/bundle/filter exit 20) tetap di lipatan.
Stream logsSubscribe pump.fun decode log (tanpa fetch per trade);
PumpSwap decode log opsional default mati (`BURST_PUMPSWAP_LOG=1`).

## Live (dormant, hanya user yang flip)
Paper adalah default mutlak. Live hanya bila user sendiri mengeset
di .env VPS: `DRY_RUN=false` DAN `LIVE_CONFIRM=SAYA_PAHAM_RISIKO_LIVE`
DAN `SOLANA_PRIVATE_KEY=...` (jangan pernah lewat chat), lalu
restart. Eksekusi PumpPortal trade-local/Jupiter ditandatangani
lokal. Cache filter miss di live = ditolak (fail-closed).
