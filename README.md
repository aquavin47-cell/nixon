# nixon — play momentum (dry run)

Seluruh isi nixon diganti play momentum buy 2026-12-06 (sebelumnya support bounce).
Backtest awal resep ini: 36 trade, WR 41,7%, expectancy +2,81%/trade
(sampel kecil, bias survivorship — dry run ini validasinya).

Aturan: token MC $5.000-50.000, TF1m EMA9>EMA21 menanjak, harga di atas EMA9,
RSI 55-70, volume candle >=2x rata-rata 20, candle hijau tutup dekat high
menembus high candle sebelumnya. Exit SL -15%, TP +30% (RR 1:2), time-stop
120 menit. Size 0,1 SOL, maks 3 posisi, modal paper 1 SOL, cooldown 30 menit,
biaya simulasi 1% round-trip.

Data GeckoTerminal gratis (discovery tiap 10 menit, candle 1 menit) — tanpa
kredit CoinGecko. Mini App port 8788 (kalender PnL, riwayat, Ubah Strategi
berlaku langsung). Telegram: entry/exit + laporan pagi 07:00 WIB.
Live tidak didukung; dry_run=false membuat bot menolak jalan.
Hanya user yang mengubah parameter/mode.
