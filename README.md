# nixon — play ala choomr (paper)

Bot burst streaming token lama PumpSwap, **paper dipaksa di kode**
(live dimatikan untuk play ini sampai validasi lintas jam lolos;
`DRY_RUN=false` di .env tidak menghidupkan live).
Keputusan user 2026-12-13: "build samakan" choomr, hemat RPC.
Play fresh awal5/bundle gate sebelumnya digantikan total; angka
sesi lama (+2,42% malam, -0,25% pagi exit 18) tidak sebanding.

## Aturan choomr60
- Universe: PumpSwap saja (sudah migrasi), MC 15-150 SOL (jauh di
  bawah MC migrasi, jadi token yang sudah turun/berumur, bukan
  fresh launch; choomr entry MC median ~$11,7K, umur median ~31 jam).
  Pool yang baru migrasi teramati sesi ini dikecualikan 6 jam.
- Trigger ledakan aktivitas 60 detik: >=10 trade, buyer unik >=4,
  buy share >=0,6, net buy >=1 SOL, momentum jendela <=35%
  (tidak kejar spike), konfirmasi 1 buy berlanjut dalam 3 detik.
  Dasar: trigger choomr adalah aktivitas, bukan momentum harga
  (31% buy saat harga 15m turun tetap +4,0%); ambang aktivitas
  dari uji prinsip 60dtk (tc>=10, buyer unik>=4, buy share>=0,60)
  yang hasilnya sendiri belum terbukti profit (uji n=5: -2,88%).
- **Exit mekanis 60 detik** utama/order (choomr hold 60-62 dtk,
  88% exit), 30/90 hanya pembanding paper. Tanpa TP/SL.
- Cooldown 600 detik per pool. Size paper 0,1 SOL, biaya model
  3% pulang-pergi, maks 3 posisi (efektif 2 oleh exposure vs
  batas rugi), maks 50 trade/hari, batas rugi harian 0,2 SOL,
  target profit +1 SOL, cooldown 5 rugi beruntun, kill switch.
- Filter order: RugCheck hanya untuk kandidat burst (prefetch
  saat burst mendekati ambang), unverified ditolak, hard-reject
  rugged/dev/top10/largest/insider/authority/score/top3/fee
  tetap menolak. Sinyal paper book tetap diukur walau order
  ditolak filter (filterCompare exit 60).
- Conviction label kuat/biasa dicatat per sinyal (kuat: >=15
  trade, >=6 buyer unik, net >=3 SOL/60dtk) meniru sinyal sizing
  choomr, belum mengubah size.

## Hemat RPC (syarat user)
Stream PumpSwap terukur smoke lokal 2026-12-13: 6.111 notifikasi
/19 MB dalam 20 detik. Lewat Helius logsSubscribe (20 kredit/MB)
itu ±65 ribu kredit/jam, 1 juta kredit free habis ±15 jam.
Karena itu:
1. Stream utama RPC publik gratis, Helius hanya failover bila
   publik diam; `CHOOMR_STREAM_HELIUS=1` memaksa Helius (boros).
2. Subscribe hanya program PumpSwap (pump.fun mati total),
   commitment confirmed (processed duplikat ~2x).
3. Trade didekode dari log, tanpa getTransaction per trade.
4. Track per-pool; mint hanya di-resolve batch
   getMultipleAccounts saat pool jadi kandidat burst, RugCheck
   hanya kandidat yang sama.
5. Byte WS + estimasi kredit Helius tampil di Mini App/report.
Risiko jujur: RPC publik bisa throttle/drop notifikasi sehingga
burst terlewat; itu harga hemat kredit dan harus terlihat dari
notifikasi/detik + sinyal yang tertangkap, bukan diasumsikan sama
dengan feed Helius choomr.

## Validasi
Choomr +2,61%/trade (7.946 trade/47 hari, 1 hari negatif) adalah
hasil wallet dia dengan precision entry dia, bukan janji bot ini.
Replikasi polling/candle sebelumnya 0 s.d. +2%/trade. Lolos
validasi paper: expectancy exit 60 >+1% sesudah biaya 3%, jalur
order positif, stale <20%, bertahan tiga sesi beda jam dan tanpa
3 trade terbaik. Di bawah itu tetap paper.

## Jalan
```
npm test
npm run smoke
pm2 restart nixon --update-env
```
Mini App port 8788: saldo paper, PnL sejak restart, trade sejak
restart; detail expectancy exit 30/60/90, trigger, filter, dan
hemat RPC di lipatan.

## Riwayat jalur live (dormant, tidak aktif di play ini)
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
