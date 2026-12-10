# nixon — pullback pasca-migrasi + cooldown swing (dua play paper terpisah)

Bot paper-forward dua play terpisah (kas, statistik, journal, label
Telegram, file data sendiri-sendiri): pullback pasca-migrasi dan
cooldown swing. Play Kureen (dip ebook) dan Akashi Zone
dihapus total 2026-12-09 atas perintah user; file modul lama tinggal stub
kosong karena snapshot push tidak bisa menghapus file, dan tidak diimpor
maupun dijalankan. Data lama di `data/` (positions/candidates/akashi-*)
tidak lagi dibaca.

## Play

Token migrasi PumpSwap segar naik ke ATH episode pertama, lalu pullback.
Spesifikasi terpilih anti-overfit dari backtest 153 token (sel dipilih dari
data latih saja; expectancy semua +11,38%, uji +8,26%, WR 56%, n=25 —
caveat survivorship, bukan ekspektasi live):

1. Discovery tiga sumber digabung + dedupe mint: GeckoTerminal
   `new_pools` terfilter dex `pumpswap` (6 halaman/poll, berhenti
   paginasi bila halaman sudah >120 menit, polling tiap 150 detik
   di antara siklus candle saja — discovery siklus memakai cache,
   tidak menarik halaman lagi) agar token migrasi dipantau sejak
   menit pertama, dan DexScreener profiles/boosts.
   Rotasi GeckoTerminal pools `pumpswap` dimatikan di config
   (`pullback_gecko_pages_per_cycle: 0`) untuk menghemat kuota Gecko.
   Semua panggilan Gecko (candle + discovery) lewat gerbang global
   `src/gecko.js`: antrean prioritas candle di atas discovery, pacing
   minimum 5 detik antar dispatch (`pullback_gecko_min_gap_ms`), dan
   backoff 429 global (`retry_after`/eksponensial) yang menahan semua
   panggilan Gecko; discovery tidak menunggu backoff (poll berikut),
   candle menunggu maks 15 detik. Log discovery menyebut sumber +
   umur token termuda.
   Watchlist persisten universe TERFILTER token PumpSwap umur ≤6 jam
   (dihitung dari waktu buat pair, bukan terakhir terlihat), maks 60:
   admission MC ≥$20K pada umur ≥10 menit dinilai dari MC refresh
   (discovery/enrich DexScreener terbaru), token <10 menit provisional
   (tidak ditolak dini; menyeberang 10 menit wajib refresh MC dulu —
   pending tidak dicek candle dan tidak dibuang dari MC basi).
   Sekali admitted tetap admitted walau MC koreksi turun. Cap 60
   melindungi waiting/mendekati-zona dari eviksi, terminal
   (invalid/passed) terbuang duluan. Label universe terfilter +
   hitungan admitted/provisional tampil di log siklus, log new_pools,
   dan Mini App. Ini filter cakupan, bukan parameter strategi.
2. Loop cepat sejajar batas candle 5 menit (+20 detik) agar entry segera
   sesudah close — entry telat 10 menit membunuh edge di backtest.
   Cek candle jalan SEBELUM discovery siklus itu (watchlist persisten +
   polling new_pools antar-siklus sudah memuat token segar); discovery
   mengisi siklus berikut. Harga/MC segar diambil hanya saat sinyal.
   Loop exit-watch terpisah 45 detik (config `pullback_exit_watch_sec`,
   dibatasi 30–60) khusus posisi terbuka maks 3: satu batch DexScreener
   per putaran, `monitorPositions` yang sama, mutasi buku paper antre
   satu-satu dengan entry `runOnce` agar tidak tabrakan tulis.
3. ATH episode pertama dibekukan saat pullback ≥25% (low ≤75% ATH).
4. Sinyal: close candle 5m masuk zona −40 s.d. −60% dari ATH beku DAN
   rasio up/down-volume kumulatif sejak pullback −25% > 0,5 (config, mode tunggu:
   candle pertama di zona yang rasionya lolos). Rasio >1,2 dicatat di
   entry/exit/statistik untuk validasi lanjutan. Episode batal bila harga
   melewati ATH beku atau low tembus −80% sebelum sinyal. Sinyal lampau
   tidak dikejar; 1 trade per token per episode.
5. Paper: kas 1 SOL, size 0,1 SOL, maks 3 posisi, TP +40%, SL −25%,
   time-stop 12 jam, fee simulasi 0,5%/sisi. Candle dicek maks
   18 token/siklus dari watchlist terfilter maks 60: token fase `invalid`/`passed`
   keluar dari cek selamanya (episode selesai), lalu `waiting` yang
   close terakhirnya di zona, lalu token berkedalaman −25 s.d. −40%
   (mendekati zona, dari `coverage.depthPct` yang disimpan tiap cek),
   lalu `waiting` sisanya, lalu umur 10–120 menit rotasi cek terlama,
   lalu sisanya; newborn <10 menit tidak dicek kecuali sudah
   mendekati zona (candle pool-nya sering kosong). (Diagnosis semalam 2026-12-09/10: watchlist 120 termuda
   1 menit, waiting hanya 2–3, 0 sinyal — slot habis untuk episode
   selesai dan newborn yang episodenya belum terbentuk. Beban API
   2026-12-10: candle gagal 10/24 persisten karena burst candle +
   new_pools tumpang tindih dan retry 429; cek dipangkas 24→18,
   retry dihapus, pacing/backoff global di gerbang Gecko — 18 cek
   sukses lebih baik dari 24 dengan 10 gagal.)
   Log siklus mencatat terpantau + label universe/admitted/provisional/dicek/waiting+umurnya/segar dicek/
   rentang umur dicek, plus baris funnel: hitungan fase watchlist,
   passed baru, expired, admission ditolak, candle gagal/dilewati, durasi siklus.
   Cache candle (sukses dan gagal) per batas 5 menit, limit 96
   candle; gagal 429 tidak menggeser rotasi dan menghentikan sisa
   cek siklus itu. `athMcUsd` aproksimasi
   `entryMcUsd × (ath/entryPrice)` dicatat di log entry+exit; statistik
   band ATH MC ≤$200K vs >$200K tampil di Mini App.

## Play ke-2: cooldown swing (terpisah)

Dari artikel KITAB DEGEN V2026 (cooldown 50-70% + komunitas hidup),
diuji 2026-12-10 di 35 token candle 1h: sel terpilih train n=8
exp +22,87%, test n=5 exp +15,0%, semua n=13 exp +19,84% — kandidat,
BUKAN bukti edge (n kecil, survivorship berat, holder diproksi
volume). Paper-forward terpisah tanpa mengganggu pullback:

1. Aturan persis sel uji (`cooldown_*` di config, jangan diubah
   tanpa keputusan user): candle 1h, umur pool >=24 jam saat sinyal,
   ATH = high tertinggi sebelum candle sinyal dan ATH itu >=12 jam
   sebelum sinyal, close -50..-70% dari ATH, sideways 24 jam
   (range high/low <=100%), volume 24 jam >=$20K, entry segera
   sesudah close (proksi open candle berikut), TP +100%, SL -40%,
   time-stop 120 jam, fee 0,5%/sisi, size 0,1 SOL, maks 3 posisi,
   kas paper sendiri 1 SOL, 1 trade per episode ATH.
2. Scan berkala hemat API: sejajar batas jam +3 menit (scan pertama
   1 menit sesudah start), discovery rotasi 2 halaman/scan
   selang-seling dex pumpswap/raydium/meteora halaman 1-5 urut
   volume 24j, prefilter umur 1-60 hari + volume pool >=$20K,
   watchlist persisten maks 40, cek candle 1h maks 40/scan lewat
   gerbang Gecko yang sama (prioritas di bawah candle pullback,
   cache per batas jam). Monitor exit tiap 15 menit satu batch
   DexScreener. Sinyal hanya candle tutup terakhir, umur close
   maks 65 menit; sinyal lampau tidak dikejar.
3. Journal tesis otomatis: sebelum entry dibukukan, tesis 4 syarat
   (apa/kenapa/pembatal/kapan cut) ditulis ke
   `data/cooldown-journal.jsonl`; exit menambah baris outcome +
   penilaian. Guard harga entry/exit yang sama dengan pullback.
4. Antarmuka: label Telegram `[nixon-cooldown]`, seksi cooldown
   terpisah di status/posisi Telegram dan Mini App.
   Data: `data/cooldown-watch.json`, `data/cooldown-positions.json`,
   `data/cooldown-trades.jsonl`, `data/cooldown-state.json`,
   `data/cooldown-journal.jsonl`.

## Guard kewarasan data + repair paper

Insiden 2026-12-10 trade #4 Snowball: sinyal candle sah, tapi quote
live DexScreener saat entry rusak skala (price 1,498e-10, MC $0,15
vs close sinyal ~9,8e-5 / MC tersirat ~$97,8K), exit di harga skala
normal terbaca PnL +101.424 SOL. Sebab: harga live dipakai tanpa
validasi terhadap candle sinyal dan pair live tidak dicocokkan ke
pool candle. Perbaikan (operasional, parameter strategi tidak
berubah):

- Pair live DexScreener dicocokkan ke `pairAddress` pool candle
  (entry) / pool posisi (exit); pair cocok selalu menang.
- Guard entry (`validateEntryQuote`): tolak bila MC < $1.000
  (`pullback_entry_min_mc_usd`), harga live menyimpang >2x dari
  close candle sinyal (`pullback_entry_price_tolerance_mult`), atau
  MC tidak konsisten `athMcUsd × (1-depth)` dalam toleransi sama.
  Sinyal dilewati + notifikasi ENTRY DITOLAK, kas tidak disentuh.
- Guard exit (`validateExitQuote`): lonjakan >10x harga entry
  (`pullback_exit_max_jump_mult`) dalam satu cek ditahan satu
  putaran exit-watch; diterima hanya bila cek berikut
  mengonfirmasi harga sekelas (dalam 20%).
- Repair trade rusak: `node src/repair-paper.js --position <id>
  --reason "..."` dry-run; tambah `--apply` sesudah `pm2 stop
  nixon`. Event `correction` di-append ke
  `data/pullback-trades.jsonl` (riwayat mentah entry/exit tidak
  dihapus), kas dibalik persis `-pnlSol` exit, statistik/Mini App
  mengecualikan posisi terinvalidasi, backup file posisi dibuat,
  dan repair kedua untuk posisi sama ditolak.

## Antarmuka

- Telegram label `[nixon-pullback]` dan `[nixon-cooldown]`
  (sinyal/entry/exit tiap play), menu cek CA (keadaan episode
  pullback), status + posisi paper kedua play. Hanya chat ID di `.env`.
  Polling `getUpdates` gagal: log menampilkan sebab jaringan (mis.
  `fetch failed (ECONNRESET)`) + nomor kegagalan beruntun, backoff
  eksponensial 5→60 detik (409: 30 detik, 429: ikut `retry_after`),
  dan baris "polling pulih" saat sukses lagi.
- Mini App port 8788: ekuitas, statistik, posisi, riwayat kedua play
  (seksi cooldown terpisah + journal tesis), validasi >1,2 pullback.
- Data: `data/pullback-watch.json`, `data/pullback-positions.json`,
  `data/pullback-trades.jsonl`, `data/pullback-state.json`.

## Jalan

```
npm test
node src/index.js --once    # smoke satu siklus pullback, dry print
node src/index.js --cooldown-once  # smoke satu scan cooldown, dry print
node src/index.js --check <CA>
pm2 restart nixon           # di VPS sesudah git pull
```

Paper saja: tidak ada wallet, tidak ada uang asli, bukan sinyal beli.
