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
  mint dekat sinyal (umur teramati ≥30 dtk + aktivitas burst, band
  MC 30–300 SOL; pending konfirmasi prioritas tertinggi) di-prefetch
  di latar — antrean prioritas 300, konkurensi 6, timeout 4 dtk
  (latensi RugCheck terukur 0,9–1,6 dtk), TTL cache lengkap 60 dtk
  + refresh-ahead 40 dtk, belum terindeks 8 dtk, gagal 5 dtk,
  jeda 15 dtk bila 429. Keputusan entry sinkron dari cache pada
  harga sinyal. Cache miss: paper jalan berlabel unverified,
  live tetap fail-closed ditolak (tidak dilonggarkan). Alasan:
  gap harga sinyal → keputusan filter −2,68pp membuat jalur order
  negatif; antrean FIFO semua buy membuat mint sinyal tenggelam
  dan live ditolak `unverified_live_fail_closed`.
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
Exit live: sell wajib terkirim — retry backoff
(`sellRetryAttempts`/`sellRetryDelayMs`), dan catatan posisi tidak
ditutup sebelum ada signature sell. Semua retry gagal = posisi tetap
terbuka berlabel exitPending (log `sell_failed_position_kept_open`),
sweep mencoba lagi berkala; tidak ada lagi `order_exit` order:null.
Audit jalur live 2026-12-13: buy/sell menunggu konfirmasi on-chain
(`getSignatureStatuses`; tx gagal = error, bukan posisi/order
sukses), signature diketahui lokal sebelum kirim sehingga respons
RPC hilang tidak memicu kirim ulang dobel, sell timeout dicek
statusnya dulu sebelum retry, PnL/risk memakai delta SOL wallet
nyata buy+sell bila terbaca (model harga stream hanya fallback),
slot risk direservasi sinkron sebelum buy (race paralel tertutup),
posisi live + risk harian dipersist ke `data/live-state.json`
(restart memulihkan posisi lewat deadline sebagai exitPending dan
cap harian tidak reset), exit timer tepat deadline, notifikasi
stream duplikat didedupe, `.env` menang atas env proses lama.
Fix sell 0x1786 (SellZeroAmount) 2026-12-13: sell membaca saldo
token nyata dulu — saldo 0 berhenti tanpa kirim tx amount 0 dan
catatan ditutup berlabel alreadyEmpty (kecuali buy belum
terkonfirmasi: posisi ditahan, buy dicek dulu); saldo >0 dijual
amount UI eksak dari saldo (bukan "100%"), pool sell `auto`
(token bisa sudah migrasi PumpSwap), slippage sell naik tiap
retry (15/25/40/60/90%), dan total percobaan sell dibatasi
(`sellMaxTotalAttempts` 25) lalu ditandai sellExhausted untuk
close manual — tidak retry tiap 5 detik selamanya.
Sisa risiko jujur: sell menjual seluruh saldo mint itu di wallet
(termasuk sisa lama bila ada), dan PnL delta nyata
memasukkan rent akun token yang baru kembali sesudah claim manual.

## Claim manual rent (terpisah, tidak otomatis)
Sesudah sell, akun token kosong menyimpan rent ±0,002 SOL. Claim
manual saja, transaksi closeAccount terpisah — tidak digabung sell:
```
node scripts/reclaim-rent.js          # dry-run: daftar akun kosong
node scripts/reclaim-rent.js --yes    # kirim closeAccount
node scripts/reclaim-rent.js --mint <CA> --yes   # satu mint saja
```
Hanya akun saldo 0 (Token + Token-2022); saldo >0 tidak disentuh.
Key dibaca dari .env VPS, tidak pernah dilog.
