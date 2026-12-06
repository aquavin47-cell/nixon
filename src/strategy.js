// nixon/src/strategy.js — fungsi MURNI play SENDIRI nixon v2:
// SUPPORT BOUNCE dua kolam: bonding curve MC $10-30K + PumpSwap MC $20-50K.
// Kerangka: Lucidity Academy 3.1 (pilih kolam MC, evaluasi dalam playstyle
// itu) + 3.6 (entry dekat support, cut loss saat support jebol) + 3.3
// (RR > WR, TP bertahap, disiplin). Menggantikan seluruh kerangka choomr
// (momentum scalper 60 detik) atas keputusan user 2026-12-06.
// Play ini hipotesis belum teruji — parameter di config.json, validasi
// dry run 100-200 trade. Tidak ada I/O di file ini.
const MIN_MS = 60_000;

// Candle menit yang SUDAH TUTUP pada nowMs (tanpa lookahead).
export function closedCandles(candles, nowMs) {
  if (!Array.isArray(candles)) return [];
  return candles.filter((c) => c.t + MIN_MS <= nowMs);
}

// Perubahan harga % selama windowMin menit terakhir (close vs close window lalu).
export function changePct(candles, windowMin = 5) {
  if (!Array.isArray(candles) || candles.length < windowMin + 1) return null;
  const w = candles.slice(-(windowMin + 1));
  const ref = w[0].c;
  const now = w[w.length - 1].c;
  if (!(ref > 0) || !(now > 0)) return null;
  return ((now - ref) / ref) * 100;
}

// Return % posisi dari harga entry ke harga saat ini.
export function positionReturnPct(entryPrice, price) {
  if (!(entryPrice > 0) || !(price > 0)) return null;
  return ((price - entryPrice) / entryPrice) * 100;
}

// Nomor entry berikutnya untuk satu mint (re-entry maks 3x, config reentry).
export function nextEntryNo(counts, mint) {
  const n = (counts.get(mint) || 0) + 1;
  counts.set(mint, n);
  return n;
}

// Deteksi support dari candle tutup: lantai harga yang disentuh >= min_touches
// kali (jarak antar sentuhan >= min_touch_gap_min, low dalam toleransi
// touch_tolerance_pct) dan memantul >= min_bounce_pct di antara sentuhan.
// Sentuhan dicari dari swing low (low terendah dalam jendela +-2 candle),
// mengecualikan 3 candle terakhir (pendekatan harga saat ini bukan sentuhan
// historis). Kembalikan { level, touches, lastTouchAt } untuk support
// TERKUAT (sentuhan terbanyak; seri -> level tertinggi di bawah harga kini),
// atau null bila tidak ada yang memenuhi syarat.
export function detectSupport(candles, cfg) {
  const s = cfg.support;
  if (!Array.isArray(candles) || candles.length < s.min_candles) return null;
  const win = candles.slice(-s.lookback_min);
  if (win.length < s.min_candles) return null;
  // Swing low historis (kecuali 10 candle terakhir — pendekatan harga saat
  // ini ke support bukan sentuhan historis, dan pantulan setelahnya belum
  // terjadi).
  const lows = [];
  for (let i = 2; i < win.length - 10; i++) {
    const l = win[i].l;
    if (!(l > 0)) continue;
    let isLow = true;
    for (let j = i - 2; j <= i + 2; j++) {
      if (j !== i && win[j].l < l) { isLow = false; break; }
    }
    if (isLow) lows.push({ t: win[i].t, l, idx: i });
  }
  if (!lows.length) return null;
  // Cluster low yang berdekatan levelnya (dalam toleransi % dari low pertama).
  const clusters = [];
  for (const low of lows) {
    const cl = clusters.find(
      (c) => Math.abs(low.l - c.level) / c.level * 100 <= s.touch_tolerance_pct,
    );
    if (cl) cl.members.push(low);
    else clusters.push({ level: low.l, members: [low] });
  }
  const priceNow = win[win.length - 1].c;
  let best = null;
  for (const cl of clusters) {
    // Sentuhan = episode terpisah >= min_touch_gap_min.
    const touches = [];
    for (const m of cl.members) {
      if (!touches.length || m.t - touches[touches.length - 1].t >= s.min_touch_gap_min * MIN_MS) {
        touches.push(m);
      }
    }
    if (touches.length < s.min_touches) continue;
    const level = touches.reduce((sum, m) => sum + m.l, 0) / touches.length;
    // Pantulan di antara sentuhan berurutan: high tertinggi di antaranya
    // harus >= level * (1 + min_bounce_pct). Semua pasangan harus lolos —
    // lantai yang tidak pernah memantulkan harga bukan support.
    let bounced = true;
    for (let k = 0; k + 1 < touches.length; k++) {
      const from = touches[k].idx;
      const to = touches[k + 1].idx;
      let hi = 0;
      for (let i = from; i <= to; i++) hi = Math.max(hi, win[i].h);
      if (hi < level * (1 + s.min_bounce_pct / 100)) { bounced = false; break; }
    }
    if (!bounced) continue;
    // Setelah sentuhan terakhir harga harus pernah menjauh (pantulan) —
    // kalau harga masih menempel di lantai sejak sentuhan terakhir, ini
    // bukan "kembali ke support" melainkan token yang sedang sekarat di dasar.
    const lastTouch = touches[touches.length - 1];
    let hiAfter = 0;
    for (let i = lastTouch.idx; i < win.length; i++) hiAfter = Math.max(hiAfter, win[i].h);
    if (hiAfter < level * (1 + s.min_bounce_pct / 100)) continue;
    const cand = { level, touches: touches.length, lastTouchAt: lastTouch.t };
    if (
      !best ||
      cand.touches > best.touches ||
      (cand.touches === best.touches && cand.level > best.level && cand.level <= priceNow)
    ) {
      best = cand;
    }
  }
  return best;
}

// Evaluasi entry support bounce. token.candles = candle menit (yang berjalan
// disaring di sini). pair = data DexScreener terakhir {priceUsd, marketCap}
// untuk band MC (boleh null -> MC dari harga candle x 1e9).
// Syarat: support ada, MC support & MC kini di band filter, harga kini
// 0..entry_max_above_pct di atas support, candle tutup terakhir pantulan
// (hijau atau naik dari candle sebelumnya), tidak jatuh bebas (5m > -8%).
// Band MC per venue (dua kolam satu play).
export function mcBandForVenue(venue, cfg) {
  const f = cfg.filter;
  return venue === 'pumpswap'
    ? { min: f.pumpswap_mc_min_usd, max: f.pumpswap_mc_max_usd }
    : { min: f.bonding_mc_min_usd, max: f.bonding_mc_max_usd };
}

export function evaluateSupportEntry(token, cfg, nowMs = Date.now(), pair = null) {
  const f = mcBandForVenue(token.venue, cfg);
  const s = cfg.support;
  const closed = closedCandles(token.candles, nowMs);
  const reasons = [];
  const support = detectSupport(closed, cfg);
  if (!support) {
    return { enter: false, support: null, reasons: ['support-tidak-ada'] };
  }
  const last = closed[closed.length - 1];
  const price = last.c;
  const supportMcUsd = support.level * 1e9;
  const mcUsd = pair?.marketCap > 0 ? pair.marketCap : price * 1e9;
  const distPct = ((price - support.level) / support.level) * 100;
  if (supportMcUsd < f.min || supportMcUsd > f.max) {
    reasons.push(`mc-support-di-luar-band-${Math.round(supportMcUsd)}`);
  }
  if (mcUsd < f.min || mcUsd > f.max) {
    reasons.push(`mc-di-luar-band-${Math.round(mcUsd)}`);
  }
  if (distPct < 0) reasons.push('harga-di-bawah-support');
  else if (distPct > s.entry_max_above_pct) reasons.push(`harga-${distPct.toFixed(1)}pct-di-atas-support`);
  const prev = closed[closed.length - 2];
  const bounceCandle = last.c > last.o || (prev && last.c > prev.c);
  if (!bounceCandle) reasons.push('belum-ada-candle-pantulan');
  const chg5m = changePct(closed, 5);
  if (chg5m !== null && chg5m <= -8) reasons.push(`jatuh-bebas-5m-${chg5m.toFixed(1)}pct`);
  return {
    enter: reasons.length === 0,
    support,
    supportMcUsd,
    mcUsd,
    distPct,
    priceUsd: price,
    reasons,
  };
}

// Keputusan exit posisi support pada harga saat ini (DexScreener / candle).
// position: { entryPriceUsd, supportPrice, openedAtMs, tp1Done, peakPriceUsd }
// Urutan: cut loss dulu (support jebol / SL %), lalu TP2, trailing, time-stop,
// terakhir TP1 parsial. Kembalikan { action:'close'|'partial', reason, fraction }
// atau null. Pemanggil memperbarui peakPriceUsd sebelum memanggil.
export function evaluateSupportExit(position, priceUsd, nowMs, cfg) {
  const e = cfg.exit;
  const entry = position.entryPriceUsd;
  if (!(entry > 0) || !(priceUsd > 0)) return null;
  const pnlPct = positionReturnPct(entry, priceUsd);
  if (position.supportPrice > 0 && priceUsd <= position.supportPrice * (1 - e.support_break_pct / 100)) {
    return { action: 'close', reason: 'support_break', fraction: 1, pnlPct };
  }
  if (pnlPct <= -e.sl_pct) {
    return { action: 'close', reason: 'stop_loss', fraction: 1, pnlPct };
  }
  if (position.tp1Done && pnlPct >= e.tp2_pct) {
    return { action: 'close', reason: 'take_profit_2', fraction: 1, pnlPct };
  }
  if (
    position.tp1Done &&
    position.peakPriceUsd > 0 &&
    priceUsd <= position.peakPriceUsd * (1 - e.trailing_pct / 100)
  ) {
    return { action: 'close', reason: 'trailing_stop', fraction: 1, pnlPct };
  }
  if (nowMs - position.openedAtMs >= e.time_stop_min * MIN_MS) {
    return { action: 'close', reason: 'time_stop', fraction: 1, pnlPct };
  }
  if (!position.tp1Done && pnlPct >= e.tp1_pct) {
    return { action: 'partial', reason: 'take_profit_1', fraction: e.tp1_fraction, pnlPct };
  }
  return null;
}
