# nixon — bot burst streaming (paper)

Sejak 2026-12-11 nixon adalah bot burst streaming. Play lama
(pullback pasca-migrasi + cooldown swing) dihapus dari jalur aktif atas
perintah user; modul lamanya stub kosong karena snapshot push tidak
bisa menghapus file. Data paper lama di VPS tidak dibaca lagi.

## Cara kerja
- WebSocket `logsSubscribe` pump.fun + PumpSwap, semua token real-time.
- Pump.fun: event trade didekode langsung dari log (tanpa fetch, tanpa 429).
- PumpSwap: `getTransaction` antrean LIFO, job basi >4 detik dibuang.
  RPC publik kena 429 di jalur ini; `HELIUS_API_KEY` di `.env` VPS
  (jangan lewat chat) menaikkan tangkapan PumpSwap.
- Deteksi burst buy jendela 15 detik, kalibrasi 4 ambang dari stream
  yang sama: longgar 5 trade/3 SOL/buy-share 0,8; sedang 8/6/0,9;
  ketat 10/8/0,9; ARC 10/12/1,0. Cooldown sinyal 120 detik per mint.
- Paper exit 33 dan 60 detik, size 1 SOL, biaya pulang-pergi 3%.
  Harga exit dari trade terakhir, bukan quote tereksekusi — label
  `fillModel` di log menyatakan itu. Exit basi ditandai, tidak dihitung.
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
Dashboard elegan mobile di port 8788: kalibrasi 4 ambang, sinyal live, WR/expectancy/trade-per-hari, kurva PnL paper kumulatif exit 33 detik, refresh 15 detik via `/api/state`. Label paper dan pengungkapan risiko tampil permanen; hasil paper bukan janji profit.
