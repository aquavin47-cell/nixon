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
- **Exit utama/order 18 detik** (keputusan user 2026-12-13;
  sebelumnya exit 20 detik dari data sesi eliminasi: +1,04% vs
  33s +0,56%, 60s −0,15%). Exit **30/60** hanya pembanding paper.
  Tabel trigger/bundle/filter dinilai pada exit utama 18 detik dan
  mengikuti filter terbaru (unverified ditolak paper & live sama).
- **Bundle block-0 >10% syarat utama** (keputusan user
  2026-12-13): sinyal hanya diterbitkan bila bundle detik pertama
  terukur >10% supply; ≤10% dan tidak terukur (create tidak
  teramati) ditolak sebelum paper book/order, terhitung di kartu
  tier Mini App (`bundleGate`) + log `signal_rejected_bundle`.
  Dasar: sesi 6,51 jam exit 18 n=1.244 expectancy −0,25%, bundle
  >10% +0,42% n=715 vs ≤10% −2,34% n=139, tidak terukur −0,73%
  n=390; arah sama sesi eliminasi (>10% +1,21% vs ≤10% −2,56%).
  Populasi sinyal berubah — sesi sesudah gate tidak sebanding
  langsung, dan frekuensi sinyal/order akan turun tajam (token
  lama yang create-nya sebelum sesi tidak pernah lolos).
- **Filter RugCheck pra-hitung/cache, tidak memblokir entry**:
  mint dekat sinyal (umur teramati ≥30 dtk + aktivitas burst, band
  MC 30–300 SOL; pending konfirmasi prioritas tertinggi) di-prefetch
  di latar — antrean prioritas 300, konkurensi 6, timeout 4 dtk
  (latensi RugCheck terukur 0,9–1,6 dtk), TTL cache lengkap 60 dtk
  + refresh-ahead 40 dtk, belum terindeks 8 dtk, gagal 5 dtk,
  jeda 15 dtk bila 429. Keputusan entry sinkron dari cache pada
  harga sinyal. **Unverified ditolak** (keputusan user
  2026-12-13: "tolak unverified, saring semua sampah dan
  buang", membalik koreksi sebelumnya yang menerima unverified):
  cache miss / RugCheck belum terindeks / field hilang = tidak
  order di paper DAN live sama persis, sama seperti hard-reject
  filter (rugged/dev/top10/largest/insider/authority aktif/
  score/top3/fee) dan risk/kill/balance gate. `pass` filter
  hanya bila data lengkap bersih. Kandidat tertolak tetap dinilai
  shadow filterCompare (bucket `ditolak_unverified`) supaya
  biaya saringan terukur. Konsekuensi jujur: frekuensi order
  turun mengikuti cakupan cache bersih prefetch; token fresh
  yang belum terindeks RugCheck tidak akan dibeli walau sinyal
  burst-nya lolos.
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
sinyal, tabel trigger/bundle/filter exit 18) tetap di lipatan.
Stream logsSubscribe pump.fun decode log (tanpa fetch per trade);
PumpSwap decode log opsional default mati (`BURST_PUMPSWAP_LOG=1`).
RPC satu sumber untuk stream + eksekusi + claim rent
(`src/rpc-endpoints.js`): `SOLANA_RPC_URL` (URL Helius lengkap dari
dashboard, https atau wss) > `SOLANA_RPC_URLS` > `HELIUS_API_KEY` >
publik/PublicNode failover. Log startup/connect menampilkan endpoint
terredaksi (`helius (https://mainnet.helius-rpc.com/?api-key=***)`);
key tidak pernah dilog. Fix 2026-12-13: stream sebelumnya hanya
membaca `HELIUS_API_KEY` sehingga `SOLANA_RPC_URL` di .env tidak
dipakai stream dan log tetap "endpoint publik".

## Live (dormant, hanya user yang flip)
Paper adalah default mutlak. Live hanya bila user sendiri mengeset
di .env VPS: `DRY_RUN=false` DAN `LIVE_CONFIRM=SAYA_PAHAM_RISIKO_LIVE`
DAN `SOLANA_PRIVATE_KEY=...` (jangan pernah lewat chat), lalu
restart. Eksekusi PumpPortal trade-local/Jupiter ditandatangani
lokal. Cache filter miss di live = unverified ditolak sama
seperti paper, tidak ada buy terkirim.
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
catatan ditutup berlabel alreadyEmpty (buy belum terkonfirmasi
ditahan hanya sampai `buyUnconfirmedMaxWaitSec` 120 dtk: lewat
blockhash expiry, signature tidak terlihat chain + saldo token 0
= buy expired dan posisi ditutup, saldo >0 = buy mendarat dan
sell diulang — tidak tertahan selamanya); saldo >0 dijual
amount UI eksak dari saldo (bukan "100%"), pool sell `auto`
(token bisa sudah migrasi PumpSwap), slippage sell naik tiap
retry (15/25/40/60/90%), dan total percobaan sell dibatasi
(`sellMaxTotalAttempts` 25) lalu ditandai sellExhausted untuk
close manual — tidak retry tiap 5 detik selamanya.
Percepat buy/sell 2026-12-13 (delay terukur di log `timing` +
`buyDelayMs`/`sellDelayMs` dan rata-rata `execTimingAvgMs` di
state): poll konfirmasi 200ms di awal (melonggar sesudah 4 dtk),
buy hanya menunggu konfirmasi 3 dtk dan sell 6 dtk lalu status
diputuskan timer cek ulang 0,7/1 dtk di latar (bukan sweep 5 dtk,
bukan blokir 20 dtk), jam exit dari waktu kirim buy, delta SOL
buy diambil di latar, baseline saldo pra-buy dibaca paralel
dengan build tx, saldo sell dibaca 2 dtk sebelum deadline
(prefetch basi/nol ditolak, baca segar), `skipPreflight` +
kirim tx identik paralel ke endpoint kedua (signature sama,
anti-dobel utuh: timeout tetap dicek statusnya dulu, tidak
pernah kirim ulang membabi buta), retry sell 400ms backoff.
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

## Audit tuntas 2026-12-13 (live + Mini App + filter + risk)
Perbaikan operasional, konsep/parameter strategi tidak berubah:
- Demo/smoke dipaksa paper walau .env live (tidak bisa trade uang
  nyata dari perintah tes).
- Semua event trade dalam satu tx diparse (sebelumnya hanya event
  pertama; bundle multi-buy undercount) — ini mengubah populasi
  pengukuran sinyal/bundle, sampel sesudah versi ini tidak persis
  sebanding dengan sesi sebelumnya.
- WebSocket: rotasi endpoint hanya bila koneksi nol notifikasi
  (endpoint sehat reconnect ke endpoint sama), error handler
  per-pesan, watchdog hanya menutup socket yang bisu.
- Log append tidak bisa menjatuhkan bot; rotasi >50MB.
- Buy gagal on-chain tetap terhitung trade harian (fee terbakar)
  dan masuk PnL harian + daftar close; buy expired PnL persis 0.
- RugCheck: data insider/authority yang hilang = unverified
  dan ditolak paper & live sama (keputusan user 2026-12-13),
  bukan lolos diam-diam; authority aktif tetap hard-reject;
  top holder diurutkan.
- Mini App: state publik di-allowlist (tanpa record order mentah,
  risk.cfg, URL RPC, potongan error key), routing 404/405,
  rate-limit + cache state 1 dtk, header CSP/nosniff, escaping
  HTML, status posisi macet + harga stale + PnL model dilabeli,
  label periode jujur (paper sejak restart, live harian WIB,
  realized kumulatif), PnL SOL 4 desimal, poll timeout + banner
  data basi, snapshot sesi kosong tidak menimpa sesi sebelumnya.
- Rent claim: akun frozen dilewati, konfirmasi on-chain ditunggu
  sebelum rent dilaporkan kembali.
Sisa risiko: Mini App tetap publik tanpa auth (akses user dari HP
via IP) — saldo/posisi terlihat siapa pun yang tahu IP:port;
bind lokal/token butuh keputusan user. Risk harian memakai PnL
realized saja (unrealized posisi terbuka belum dihitung).
- Audit anak live/filter (2026-12-13) juga diperbaiki: intent buy
  dipersist sebelum execute (crash in-flight tidak yatim), buy/sell
  ambigu ber-signature jadi unconfirmed bukan dibuang, baseline
  saldo pra-buy (sell hanya delta posisi), gate saldo fail-closed
  + agregat exposure, validasi debit tx pihak ketiga sebelum
  tanda tangan + signature slot signer, state korup/mismatch =
  halt entry, persist gagal blokir entry, sell timeout terhitung
  attempt, slippage hanya naik sesudah gagal on-chain, PnL model
  alreadyEmpty positif tidak dikreditkan ke risk, jam exit dari
  fill live, kill dicek ulang sebelum buy, RPC failover rotasi,
  lockfile single-instance, SIGTERM persist, watchdog WS periodik.
- Filter: top3/fee proksi jendela 30 menit (bukan kumulatif sesi,
  agregat pseudo-buyer dihapus), cakupan holder/creator/rugged/
  NaN = unverified, cache lengkap = semua field filter (TTL 30
  dtk, refresh 20 dtk), prioritas sinyal menembus backoff + slot
  cadangan, job prefetch basi dibuang, backoff global RugCheck.
- Sinyal: konfirmasi cek ulang MC + metrik inti burst, cooldown
  120 dtk hanya sinyal diterima (ditolak = 15 dtk), buyer unik
  union trigger+konfirmasi, momentum maks jendela/dari trigger.
  Ini mengubah populasi sinyal lagi (frekuensi bisa naik karena
  cooldown tidak tertelan kandidat gagal).
- Risk: worst-case exposure terbuka ikut batas rugi harian
  (size 0,1 + batas 0,2 = maks 2 posisi bersamaan efektif).
