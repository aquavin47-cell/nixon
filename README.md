# nixon — bot burst streaming (paper)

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
- Deteksi burst buy jendela 15 detik, kalibrasi 4 ambang dari stream
  yang sama: longgar 5 trade/3 SOL/buy-share 0,8; sedang 8/6/0,9;
  ketat 10/8/0,9; ARC 10/12/1,0. Cooldown sinyal 120 detik per mint.
- Tier kelima SHADOW `awal5-shadow` (config `burst_early_tier`): entry
  awal jendela 5 detik (>=3 trade, net buy >=1,5 SOL, buy-share >=0,8)
  sebelum burst penuh 15 detik, filter umur teramati >=60 detik sejak
  pertama terlihat di stream sesi ini (bukan launch baru; batas bawah
  umur token) dan MC 30-300 SOL (harga x suplai 1 miliar). Dicatat
  terkontrol di kalibrasi/Mini App (kandidat, tertolak umur/MC, sinyal,
  WR/expectancy exit 33/60 + varian TP/SL) untuk dibandingkan dgn 4
  tier lama; tanpa notifikasi Telegram, bukan aturan live.
- Paper exit 33 dan 60 detik, size 0,1 SOL, biaya pulang-pergi 3%.
  Tidak ada TP/SL utama (time-exit); varian TP/SL shadow
  (tp10/sl10, tp20/sl10, tp30/sl15, tp20/sl20, tp50/sl20, maks tahan 60 detik)
  dinilai dari stream yang sama untuk keputusan berbasis data.
  Harga exit dari trade terakhir, bukan quote tereksekusi — label
  `fillModel` di log menyatakan itu. Bila tidak ada trade sesudah
  deadline, exit memakai harga trade terakhir yang diketahui;
  harga tua dilabeli `stale` dan dilaporkan terpisah, PnL tetap
  dihitung (bukan null).
- Telegram label `[nixon-burst]` hanya sinyal ketat + ARC (anti spam).
- Mini App port 8788: tabel kalibrasi, refresh 15 detik, `/api/state`.
- Log: `data/burst-signals.jsonl`, laporan kalibrasi tiap 10 menit
  `data/burst-calib.jsonl` (sinyal, ekstrapolasi/hari, WR, expectancy).

## Jalan
```
npm test
npm run smoke
pm2 restart nixon --update-env
```
Paper saja, tanpa wallet, bukan live trading.


## Mini App investor
Dashboard elegan mobile di port 8788: kalibrasi 4 ambang + tier shadow awal5, sinyal live, WR/expectancy/trade-per-hari, kurva PnL paper kumulatif exit 33 detik, refresh 15 detik via `/api/state`. Label paper dan pengungkapan risiko tampil permanen; hasil paper bukan janji profit.
