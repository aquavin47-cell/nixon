// nixon/src/strategy.js — fungsi MURNI (mudah diuji): filter, pemicu momentum,
// tier size, keputusan exit. Tidak ada I/O, tidak ada network, tidak ada trading.
//
// Play wallet choomr (167 trade): momentum intraday, time-stop keras 60 detik,
// TIDAK ada level TP/SL tetap, single exit 100%. Runner extension + fast exit
// adalah ASUMSI (kriteria wallet tidak teridentifikasi) — lihat config.json.
const MIN_MS = 60_000;

// Candle menit yang SUDAH TUTUP pada nowMs (tanpa lookahead): candle t tutup
// pada t + 60 detik. Candle yang masih berjalan TIDAK dipakai untuk entry.
export function closedCandles(candles, nowMs) {
  if (!Array.isArray(candles)) return [];
  return candles.filter((c) => c.t + MIN_MS <= nowMs);
}

// Perubahan harga % selama windowMin menit terakhir (close vs close window lalu).
// candles: array candle menit terurut (t naik). Butuh windowMin+1 candle.
// Positif = naik (momentum), negatif = turun.
export function changePct(candles, windowMin = 5) {
  if (!Array.isArray(candles) || candles.length < windowMin + 1) return null;
  const w = candles.slice(-(windowMin + 1));
  const ref = w[0].c;
  const now = w[w.length - 1].c;
  if (!(ref > 0) || !(now > 0)) return null;
  return ((now - ref) / ref) * 100;
}

// Rasio volume: total volume windowMin terakhir / rata-rata volume per windowMin
// selama avgWindowMin sebelumnya. >= 2 berarti volume ~2x rata-rata.
// Dipakai sebagai INFO (bukan gerbang entry) — wallet masuk dengan volume ~3x
// pace, tapi aturan volume bukan penentu yang teridentifikasi.
export function volumeRatio(candles, windowMin = 15, avgWindowMin = 60) {
  const need = windowMin + avgWindowMin;
  if (!Array.isArray(candles) || candles.length < windowMin + 1) return null;
  const recent = candles.slice(-windowMin);
  const recentVol = recent.reduce((s, c) => s + (c.v || 0), 0);
  const baselineCandles = candles.slice(-need, -windowMin);
  if (baselineCandles.length === 0) return null;
  const baseVolPerMin =
    baselineCandles.reduce((s, c) => s + (c.v || 0), 0) / baselineCandles.length;
  const baseVolWindow = baseVolPerMin * windowMin;
  if (!(baseVolWindow > 0)) return null;
  return recentVol / baseVolWindow;
}

// Evaluasi pemicu entry untuk satu token. HANYA candle yang sudah tutup.
// Dua jalur (profil entry wallet choomr, 139 buy terukur):
// - 'spike': naik 5 menit >= rise_pct_5m (lonjakan segar; median entry
//   bonding-curve wallet 5m +8%, 15m +30%).
// - 'trend': naik 1 jam >= trend_1h_pct DAN naik 5 menit >= trend_5m_min_pct
//   (masuk tren yang sudah jalan; median entry wallet 1j +31,5%, 5m +2,85%,
//   lot besar 1j +41,6% dengan 5m +0,64%). Jalur spike saja hanya menangkap
//   ~30% entry wallet; gabungan keduanya ~43% (recall in-sample).
// Kembalikan { enter, path, rise5m, rise15m, rise1h, volumeRatio, reasons }.
export function evaluateTrigger(token, cfg, nowMs = Date.now()) {
  const t = cfg.trigger;
  const closed = closedCandles(token.candles, nowMs);
  const rise5m = changePct(closed, t.rise_window_min);
  const rise15m = changePct(closed, 15);
  const rise1h = changePct(closed, 60);
  const vol = volumeRatio(closed, 15, 60);
  const reasons = [];
  let path = null;
  if (rise5m === null) {
    reasons.push('candle-kurang');
  } else if (rise5m >= t.rise_pct_5m - 1e-9) {
    path = 'spike';
  } else if (
    t.trend_1h_pct != null &&
    rise1h !== null &&
    rise1h >= t.trend_1h_pct - 1e-9 &&
    rise5m >= (t.trend_5m_min_pct ?? 0) - 1e-9
  ) {
    path = 'trend';
  } else {
    reasons.push(`spike-5m-${rise5m.toFixed(2)}%-kurang-dari-${t.rise_pct_5m}%`);
    reasons.push(
      rise1h === null
        ? 'tren-1j-candle-kurang'
        : `tren-1j-${rise1h.toFixed(2)}%-5m-${rise5m.toFixed(2)}%-tidak-memenuhi`,
    );
  }
  return { enter: path !== null, path, rise5m, rise15m, rise1h, volumeRatio: vol, reasons };
}

// Tier ukuran posisi: 'large' bila tren 1-jam kuat (naik 1 jam >= ambang),
// 'standard' bila tidak. Observasi wallet: lot besar masuk di momentum 1-jam
// median +41,6% vs lot kecil +28,3% — korelasi, BUKAN kausalitas terbukti.
// Candle kurang -> 'standard'.
export function chooseSizeTier(token, cfg, nowMs = Date.now()) {
  const closed = closedCandles(token.candles, nowMs);
  const rise1h = changePct(closed, 60);
  if (rise1h !== null && rise1h >= cfg.size.large_1h_rise_pct - 1e-9) return 'large';
  return 'standard';
}

// Ukuran SOL untuk satu tier, dijepit ke [min, max] dan ke saldo paper yang ada.
export function sizeForTier(tier, cfg, availableSol) {
  const s = cfg.size;
  let n = tier === 'large' ? s.large_sol : s.default_sol;
  if (!Number.isFinite(n) || n <= 0) n = s.default_sol;
  n = Math.max(s.min_sol, Math.min(s.max_sol, n));
  if (Number.isFinite(availableSol)) n = Math.min(n, availableSol);
  return n;
}

// Nomor entry berikutnya untuk satu mint (re-entry; wallet maks 9x per mint).
// counts: Map mint -> jumlah entry yang sudah terjadi.
export function nextEntryNo(counts, mint) {
  const n = (counts.get(mint) || 0) + 1;
  counts.set(mint, n);
  return n;
}

// Return % posisi dari harga entry ke harga saat ini.
export function positionReturnPct(entryPrice, price) {
  if (!(entryPrice > 0) || !(price > 0)) return null;
  return ((price - entryPrice) / entryPrice) * 100;
}

// Apakah posisi ini layak diperpanjang jadi runner saat time-stop 60 detik?
// ASUMSI: di 60 detik bila PnL >= ambang (default +15%) perpanjang hold ke
// time-stop kedua 600 detik. Kriteria runner wallet tidak teridentifikasi.
export function shouldExtendRunner(position, candle, nowMs, cfg) {
  const e = cfg.exit;
  const entry = position.entryPriceUsd ?? position.entryPrice;
  if (!(entry > 0)) return false;
  if (position.extended) return false;
  if (nowMs - position.openedAtMs < e.time_stop_s * 1000) return false;
  const pnl = positionReturnPct(entry, candle.c);
  return pnl !== null && pnl >= e.runner_min_pnl_pct - 1e-9;
}

// Keputusan exit untuk satu posisi terbuka. candle = candle menit TERBARU
// (boleh candle yang masih berjalan — exit boleh bereaksi ke high/low intra-menit).
// position: { entryPriceUsd, openedAtMs, extended }.
// Kembalikan { reason: 'fast_exit' | 'time_stop', price } atau null.
// - fast_exit: PnL >= ambang (default +40%) tercapai lewat HIGH candle dalam
//   30 detik pertama; harga fill dipakai = level +40% (konservatif).
// - time_stop: umur >= batas (60 dtk, atau 600 dtk bila extended); harga = close.
// - TIDAK ada TP/SL tetap (observasi wallet).
// - Perpanjangan runner TIDAK diputuskan di sini (lihat shouldExtendRunner);
//   bila posisi belum extended dan umur >= 60 dtk, kembalikan time_stop dan
//   biarkan pemanggil mengecek shouldExtendRunner DULU.
export function evaluateExit(position, candle, nowMs, cfg) {
  const e = cfg.exit;
  const entry = position.entryPriceUsd ?? position.entryPrice;
  if (!(entry > 0)) return null;
  const ageMs = nowMs - position.openedAtMs;
  // Fast exit: lonjakan langsung dalam 30 detik pertama.
  if (ageMs <= e.fast_exit_window_s * 1000) {
    const fastPrice = entry * (1 + e.fast_exit_pct / 100);
    if (candle.h >= fastPrice) return { reason: 'fast_exit', price: fastPrice };
  }
  const limitMs = (position.extended ? e.runner_time_stop_s : e.time_stop_s) * 1000;
  if (ageMs >= limitMs) {
    return { reason: 'time_stop', price: candle.c };
  }
  return null;
}
