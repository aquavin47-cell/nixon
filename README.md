# nixon — bot burst streaming (paper default, live dormant)

Sejak 2026-12-11 nixon adalah bot burst streaming. Play lama
(pullback pasca-migrasi + cooldown swing) dihapus dari jalur aktif atas
perintah user; modul lamanya stub kosong karena snapshot push tidak
bisa menghapus file. Data paper lama di VPS tidak dibaca lagi.

## Cara kerja
- WebSocket `logsSubscribe` pump.fun saja secara default (decode log, CPU ringan), semua token bonding curve real-time.
- Pump.fun: event trade didekode langsung dari log (tanpa fetch, tanpa 429).
- PumpSwap fetch opsional, default mati: aktifkan `BURST_PUMPSWAP_FETCH=1`
  di `.env` VPS (atau `burst_pumpswap_fetch: true` di config; env menang).
  Bila aktif, `getTransaction` antrean LIFO terbatas (maks 100 antrean,
  4 in-flight, job basi >2 detik dibuang; config di-clamp). RPC publik
  kena 429 di jalur ini; `HELIUS_API_KEY` menaikkan tangkapannya.
  Sinyal/hari mode default adalah batas bawah (bonding curve saja).
- Hanya tier `awal5` yang tersisa; longgar/sedang/ketat/ARC/
  ketat-umur dihapus dari kode 2026-12-12 atas pilihan user
  sesudah kalah di sesi 2,48 jam (awal5 +1,53% n=820). Modul play
  lama di repo stub kosong (snapshot push tidak bisa menghapus
  file). Cooldown sinyal 120 detik per mint.
- Tier `awal5` (config `burst_early_tier`, dipromosikan 2026-12-12
  jadi tier live-readiness menggantikan ketat sesudah sesi 2,48 jam
  expectancy exit33 +1,53% n=820): entry
  awal jendela 5 detik (>=3 trade, net buy >=1,5 SOL, buy-share >=0,8,
  momentum jendela <=15% sampai harga konfirmasi — dipromosikan dari
  shadow 2026-12-12 atas pilihan user sesudah sesi 2,55 jam: shadow
  momentum +0,18% n=466 vs utama lama -1,51% n=582, spike tertolak
  -8,28% n=116; ±SE ~1,1% jadi belum signifikan, tetap paper;
  spike >15% ditolak sebelum sinyal/order dan terhitung
  `rejectedMomentum` di kalibrasi/Mini App) sebelum burst penuh
  15 detik, filter umur teramati >=60 detik sejak
  pertama terlihat di stream sesi ini (bukan launch baru; batas bawah
  umur token) dan MC 30-300 SOL (harga x suplai 1 miliar). Dicatat
  terkontrol di kalibrasi/Mini App (kandidat, tertolak umur/MC, sinyal,
  WR/expectancy exit 20 shadow/33/60 + varian TP/SL) kandidat order simulasi live-readiness, paper default.
- Anti-stale: sinyal semua tier hanya diterbitkan bila aktivitas
  berlanjut sesudah trigger — minimal 2 trade tambahan dalam 3 detik
  (config `burst_continuation`), minimal 1 buy dan net buy lanjutan
  tidak negatif. Entry memakai harga trade konfirmasi; kandidat tanpa
  lanjutan tertolak dan terhitung `rejectedNoContinuation`.
- Paper exit 20 detik (shadow pembanding saja, ditambah 2026-12-12
  atas persetujuan user sesudah sesi pagi expectancy negatif;
  exit order/live tetap 33 detik), 33 dan 60 detik, size 0,1 SOL,
  biaya pulang-pergi 3%. Statistik exit yang sudah tertutup tampil
  walau posisi paper belum selesai semua horizon, jadi angka 20
  detik terbaca di detik ke-20. Mini App menampilkan baris Exit 20s
  (shadow) + kolom WR/Exp/PnL 20s di ringkasan.
- Hemat RAM (config `burst_memory`): cleanup tiap 30 detik membuang
  state mint selesai screening/sepi >180 detik (jendela+cooldown
  sudah lewat), cap 4.000 mint terlacak per tier (evict terlama),
  `firstSeen` hanya disimpan tier berfilter umur dan dibuang sesudah
  30 menit sepi, posisi paper selesai dibatasi 2.000 per tier —
  sisanya diarsipkan jadi agregat ringkas (statistik kumulatif,
  median, dan kurva maks 300 titik tetap utuh; median fresh sesudah
  arsip didekati dari posisi tersimpan), payload features dibuang,
  stream live mint sepi >10 menit dan cache RugCheck kedaluwarsa
  dibuang, set mint unik dibatasi 10.000 (uniqueMints aproksimasi
  sesudah cap). RSS/heap dilaporkan di `/api/state` (`memory`) dan
  log cleanup.
  Tidak ada TP/SL utama (time-exit); varian TP/SL shadow
  (tp10/sl10, tp20/sl10, tp30/sl15, tp20/sl20, tp50/sl20, maks tahan 60 detik)
  dinilai dari stream yang sama untuk keputusan berbasis data.
  Harga exit dari trade terakhir, bukan quote tereksekusi — label
  `fillModel` di log menyatakan itu. Bila tidak ada trade sesudah
  deadline, exit memakai harga trade terakhir yang diketahui;
  harga tua dilabeli `stale` dan dilaporkan terpisah, PnL tetap
  dihitung (bukan null).
- Telegram label `[nixon-burst]` untuk error/kesiapan; sinyal awal5
  frekuensinya tinggi, cukup log + Mini App (anti spam).
- Mini App port 8788: kartu tier awal5, refresh 15 detik, `/api/state`.
- Log: `data/burst-signals.jsonl`, laporan kalibrasi tiap 10 menit
  `data/burst-calib.jsonl` (sinyal, ekstrapolasi/hari, WR, expectancy).

## Adaptasi repo Rikitan (2026-12-12, paper)
Dibaca v0idum/pump-swap-sdk, pump-fun/pump-public-docs, dan
chainstacklabs/pumpclaw; instruksi install repo tidak diikuti, tanpa
dependensi baru. Yang diambil ke `src/pumpswap.js`:
- Decoder BuyEvent/SellEvent PumpSwap dari log (layout IDL pump_amm +
  tests/swap_math.rs SDK): pool/user/reserves/fee bps/virtual quote
  reserves. Event tidak membawa base_mint, jadi mint diresolve cache
  pool->mint dari CreatePoolEvent atau fetch akun Pool sekali per pool
  — bukan getTransaction per trade (429 di RPC publik). Aktif hanya
  bila `BURST_PUMPSWAP_LOG=1` di .env VPS (config
  `burst_pumpswap_log_decode`, default mati, universe awal5 tidak
  berubah). Ini persiapan universe token lama ala choomr; logsSubscribe
  standar Helius free cukup, enhanced WebSocket tidak dibutuhkan.
  Statistik `pumpswapDecoded/pumpswapUnknownPool/poolCacheSize` di
  laporan kalibrasi + `/api/state`.
- Math quote constant-product PumpSwap dengan fee per komponen
  dibulatkan ke atas (lp/protocol/creator/cashback/buyback, total
  tiered 30-125 bps), effective quote reserves = vault +
  virtual_quote_reserves (i128 bisa negatif), MC lamports =
  supply x effective_quote / base_reserve. Bonding curve: virtual
  token awal 1,073 miliar, virtual SOL 30, MC awal ~27,96 SOL,
  progres curve = fraksi real token terjual, Global fee 100 bps
  (creator fee tiered terpisah).
- Pola dry-run pumpclaw: preview quote/fee/slippage (`dryRunPreview`)
  dicatat di log `order_open` paper sebelum order dianggap jalan;
  hanya log, tidak mengubah filter/risk/keputusan. Tanpa reserves
  pool preview memakai harga spot dan dilabeli jujur.

## Jalan
```
npm test
npm run smoke
pm2 restart nixon --update-env
```
Paper default. Live dormant, hanya user yang flip (lihat bawah).


## Mini App investor
Dashboard ramah investor berwarna cerah (latar krem terang, hero
gradasi indigo-ungu-teal, kartu putih aksen warna bergilir, tabel
header navy) di port 8788: tier awal5, sinyal live,
WR/expectancy/trade-per-hari, kurva PnL paper kumulatif exit 33
detik, saldo paper order (modal acuan 0,5 SOL config
`burst_live.paperStartBalanceSol` + PnL order tertutup sesi ini,
hanya order lolos filter + risk — bukan PnL semua sinyal, bukan
saldo wallet, reset tiap restart), daftar posisi terbuka (umur,
sisa exit, unrealized sesudah biaya model) + 10 trade close
terakhir, perbandingan filter shadow, refresh 15 detik via
`/api/state`. Badge kuning PAPER TRADING — bukan live, bukan janji
profit dan pengungkapan risiko tampil permanen; hasil paper bukan
janji profit. Snapshot state ditulis berkala ke
`data/miniapp-state.json` dan dibaca saat startup: sesudah restart
pertama Mini App langsung menampilkan status feed (notifikasi/trade
terparse/trade terakhir) + ringkasan sesi sebelumnya berlabel jelas
(tidak dicampur statistik sesi berjalan), bukan kosong menunggu
restart kedua; menit pertama sinyal memang kosong karena gerbang
umur teramati >=60 detik. Server Mini App mencoba lagi bila port
8788 masih dipegang proses lama (EADDRINUSE saat pm2 restart),
klien memuat data segera lalu tiap 15 detik dan mencoba lagi tiap
3 detik bila gagal.

## Kesiapan live (sekali jalan, dormant)
Semua kebutuhan live sudah terpasang supaya tidak test ulang, tapi
**paper adalah default mutlak**. Mesin order (`src/live.js`) menilai
sinyal tier terpilih (config `burst_live.tier`, default `awal5`) saja:
- Filter gratis sebelum order: RugCheck publik tanpa key (holders
  dilonggarkan untuk token fresh: di bawah 30 terindeks = unverified,
  bukan hard-reject; top10/largest hanya dinilai bila holders >=30
  terindeks, top10 di luar pool <=30%, terbesar <=10%, dev <=1%, insider
  <=10%, mint/freeze authority renounced, score <=50, tidak rugged)
  + proksi stream jujur: bundler = konsentrasi top3 buyer <=0,6
  (bundler % ala GMGN tidak tersedia gratis), fee = volume teramati
  x 1,25% platform, rasio fee/MC >=0,002. Data tidak tersedia =
  `unverified`: paper boleh jalan berlabel, live ditolak (fail-closed).
  Enrichment async cache 60 detik, timeout 1,5 detik, tidak memblokir
  stream; delay keputusan tercatat di log.
- Risk guard: size 0,1 SOL (maks 0,25), maks 3 posisi, 1 posisi/mint,
  maks 50 trade/hari, batas rugi harian 0,2 SOL (hari WIB; modal acuan 0,5 SOL),
  target profit harian +1 SOL (PnL harian >= +1 SOL = berhenti entry hari itu;
  posisi terbuka tetap exit normal), cooldown 30 menit sesudah 5 rugi beruntun.
- Kill switch: `NIXON_KILL_SWITCH=1` di .env ATAU file `data/KILL`
  di VPS — memblokir entry baru, exit tetap jalan.
- Eksekusi: PumpPortal `trade-local` (default, pool pump, fee 0,5%)
  atau Jupiter (`burst_live.execution.route: "jupiter"`). Transaksi
  dibangun pihak ketiga, ditandatangani LOKAL, dikirim RPC sendiri
  (`SOLANA_RPC_URL` / Helius / publik). Private key hanya dari env
  `SOLANA_PRIVATE_KEY` (base58/JSON array) yang diisi user sendiri di
  .env VPS — jangan pernah lewat chat, tidak pernah dilog.
- Exit mekanis 33 detik (config `exitSec`; TP/SL opsional null).
- Perbandingan filter (shadow paper): SETIAP kandidat awal5 dinilai
  hasil paper exit 33 detik dari harga saat keputusan filter, lolos
  maupun ditolak (termasuk lolos tapi tidak order karena risk),
  sesudah biaya model 3%, size 0,1 SOL. Agregat expectancy/WR/PnL/
  stale per kelompok (semua, lolos bersih/unverified, ditolak, order
  dibuka, lolos tidak order) dan per alasan penolakan/unverified/risk
  tampil di Mini App + `/api/state` bagian `live.filterCompare` dan
  laporan kalibrasi; kandidat beralasan ganda dihitung di tiap alasan
  (tumpang tindih). Hemat RAM: hanya pending shadow terbatas
  (maks 500, tertua dibuang terhitung `dropped`) + agregat angka di
  memori, tanpa riwayat per kandidat; detail tiap kandidat ditulis
  ke log disk sebagai event `filter_compare_exit` di
  `data/burst-live.jsonl`. Tujuannya mengukur filter mana membuang
  pemenang sebelum mengubah ambang apa pun.
- Log: `data/burst-live.jsonl` (kandidat, filter reject, risk reject,
  order, exit, error, filter_compare_exit) + status di Mini App
  `/api/state` bagian `live`.
- Flip live HANYA oleh user di .env VPS: `DRY_RUN=false` DAN
  `LIVE_CONFIRM=SAYA_PAHAM_RISIKO_LIVE` DAN `SOLANA_PRIVATE_KEY=...`,
  lalu restart. Tanpa dua kunci itu semua order simulasi paper.
  PnL log tetap model harga stream, bukan fill aktual.

## Mini App responsif
Mobile seperti semula; desktop >=1024px: lebar 1440px, KPI 4 kolom,
kartu tier lega, tabel besar; >=1600px tier 5 kolom sejajar.

## Momentum utama + shadow buyer unik awal5 (2026-12-12)
Atas persetujuan user sesudah sesi pagi expectancy negatif (entry
sering membeli puncak burst): dua syarat calon trigger awalnya
dibandingkan sebagai shadow. Sesudah sesi 2,55 jam (momentum
+0,18% n=466 vs utama lama -1,51% n=582, spike -8,28% n=116,
belum signifikan) user mempromosikan momentum jendela 5 detik
<=15% jadi syarat trigger UTAMA awal5 (config
`burst_early_tier.maxMomentumPct`): spike >15% ditolak sebelum
sinyal/order, terhitung `rejectedMomentum`. Buyer unik >=3 tetap
shadow pembanding saja. Kelompok tabel: utama (semua sinyal awal5,
kini semuanya momentum <=15%), momentum <=15% (utama), spike >15%
(tidak akan terisi dari sinyal baru), shadow buyer unik >=3,
buyer unik <3, dan utama+buyer unik. Momentum =
harga trade pertama -> harga konfirmasi entry di jendela 5 detik.
Dinilai exit 33 detik sesudah biaya model 3%, size 0,1 SOL; agregat
sinyal/n/WR/expectancy/±SE/PnL/stale tampil di Mini App (Detail
performa), `/api/state` tier `triggerCompare`, dan laporan
kalibrasi. Kelompok tumpang tindih — bandingkan expectancy vs utama.
Hemat RAM: agregat angka saja per kelompok (SE dari sumSq), tanpa
riwayat per sinyal. Ambang di config `burst_trigger_shadow`.

## Shadow bundle block-0 ala trench.bot (2026-12-12)
Atas persetujuan user dari daftar tool zettelkastten: cek bundle
block-0 ditambah sebagai SHADOW filter saja, order utama/filter/risk
tidak berubah. CreateEvent pump.fun didekode dari log stream yang
sama (discriminator + layout terverifikasi sampel live 2026-12-12),
lalu persen supply yang dibeli dalam 1 detik pertama sesudah
notifikasi create diterima dihitung per mint (`src/bundle.js`),
termasuk buy awal di tx create yang sama. Notifikasi logsSubscribe
commitment processed terbukti bisa duplikat (~2x di sampel live),
jadi trade jendela bundle didedupe per signature. Sinyal awal5
dilabeli hasil ukurnya (juga tertulis di log `burst-signals.jsonl`)
dan dibandingkan expectancy exit 33 detik sesudah biaya model 3%:
shadow lolos bundle <=10% supply, shadow ditolak >10%, bundle
ekstrem >20% (subset ditolak), dan bundle tidak terukur. Ambang
10% pilihan asisten dari distribusi sampel live 28 create
(median 0,65%, p90 ~10,25%, >20% hanya 2), bukan ambang resmi
trench.bot; config `burst_bundle_shadow`. Token yang create-nya
tidak teramati (dibuat sebelum sesi, stream putus, token lama
PumpSwap) masuk tidak terukur dengan coverage terukur dilaporkan,
tidak dianggap lolos/ditolak. Jendela dari waktu terima notifikasi,
bukan slot on-chain persis: buy yang tiba sebelum notifikasi create
tidak terhitung, angka adalah batas bawah. Tabel tampil di Mini App
(Detail performa), `/api/state` tier `bundleCompare` + `bundle`
(tracker), dan laporan kalibrasi. Hasil ukur disimpan maks 2 jam /
10.000 mint (hemat RAM).
