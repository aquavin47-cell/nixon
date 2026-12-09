# nixon — pullback pasca-migrasi (satu play)

Bot paper-forward satu play saja. Play Kureen (dip ebook) dan Akashi Zone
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
   `new_pools` terfilter dex `pumpswap` (10 halaman/poll, berhenti
   paginasi bila halaman sudah >120 menit, polling tiap 150 detik
   di antara siklus candle + tiap siklus; 429 = backoff eksponensial/
   `retry_after`, state di `pullback-state.json`) agar token migrasi
   dipantau sejak menit pertama, dan DexScreener profiles/boosts.
   Rotasi GeckoTerminal pools `pumpswap` dimatikan di config
   (`pullback_gecko_pages_per_cycle: 0`) untuk menghemat kuota Gecko
   bagi new_pools 10 halaman + cek candle. Log discovery menyebut
   sumber + umur token termuda.
   Watchlist persisten
   token PumpSwap umur ≤6 jam (dihitung dari waktu buat pair, bukan
   terakhir terlihat), maks 120 termuda.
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
   rasio up/down-volume kumulatif sejak pullback −25% > 0,8 (mode tunggu:
   candle pertama di zona yang rasionya lolos). Rasio >1,2 dicatat di
   entry/exit/statistik untuk validasi lanjutan. Episode batal bila harga
   melewati ATH beku atau low tembus −80% sebelum sinyal. Sinyal lampau
   tidak dikejar; 1 trade per token per episode.
5. Paper: kas 1 SOL, size 0,1 SOL, maks 3 posisi, TP +40%, SL −25%,
   time-stop 12 jam, fee simulasi 0,5%/sisi. Candle dicek maks
   24 token/siklus dari watchlist 120: token fase `invalid`/`passed`
   keluar dari cek selamanya (episode selesai), lalu `waiting`, lalu
   umur 15–120 menit rotasi cek terlama, lalu newborn <15 menit, lalu
   sisanya. (Diagnosis semalam 2026-12-09/10: watchlist 120 termuda
   1 menit, waiting hanya 2–3, 0 sinyal — slot habis untuk episode
   selesai dan newborn yang episodenya belum terbentuk.)
   Log siklus mencatat terpantau/dicek/waiting+umurnya/segar dicek/
   rentang umur dicek, plus baris funnel: hitungan fase watchlist,
   passed baru, expired, candle gagal, durasi siklus. Jeda
   2,5 detik, cache per batas 5 menit. `athMcUsd` aproksimasi
   `entryMcUsd × (ath/entryPrice)` dicatat di log entry+exit; statistik
   band ATH MC ≤$200K vs >$200K tampil di Mini App.

## Antarmuka

- Telegram label `[nixon-pullback]` (sinyal/entry/exit), menu cek CA
  (keadaan episode), status, posisi paper. Hanya chat ID di `.env`.
  Polling `getUpdates` gagal: log menampilkan sebab jaringan (mis.
  `fetch failed (ECONNRESET)`) + nomor kegagalan beruntun, backoff
  eksponensial 5→60 detik (409: 30 detik, 429: ikut `retry_after`),
  dan baris "polling pulih" saat sukses lagi.
- Mini App port 8788: ekuitas, statistik, posisi, riwayat, validasi >1,2.
- Data: `data/pullback-watch.json`, `data/pullback-positions.json`,
  `data/pullback-trades.jsonl`, `data/pullback-state.json`.

## Jalan

```
npm test
node src/index.js --once    # smoke satu siklus, dry print
node src/index.js --check <CA>
pm2 restart nixon           # di VPS sesudah git pull
```

Paper saja: tidak ada wallet, tidak ada uang asli, bukan sinyal beli.
