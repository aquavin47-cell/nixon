// Resep momentum buy TF1m: EMA9/21 menanjak, RSI 55-70, volume >=2x rata-rata 20,
// candle hijau tutup dekat high menembus high candle sebelumnya.
export function ema(xs, n) {
  const k = 2 / (n + 1); const out = [xs[0]];
  for (let i = 1; i < xs.length; i++) out.push(xs[i] * k + out[i - 1] * (1 - k));
  return out;
}
export function rsi(closes, n = 14) {
  const out = new Array(closes.length).fill(50);
  let gains = 0, losses = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= n) { gains += g / n; losses += l / n; }
    else { gains = (gains * (n - 1) + g) / n; losses = (losses * (n - 1) + l) / n; }
    if (i >= n) out[i] = losses === 0 ? (gains === 0 ? 50 : 100) : 100 - 100 / (1 + gains / losses);
  }
  return out;
}
// candles: [{o,h,l,c,v}] lama -> baru, candle terakhir = baru tutup
export function checkTrigger(candles, cfg) {
  if (candles.length < 41) return { fire: false, reason: 'candle kurang' };
  const closes = candles.map((x) => x.c);
  const e9 = ema(closes, 9), e21 = ema(closes, 21), rs = rsi(closes);
  const i = candles.length - 1, cur = candles[i], prev = candles[i - 1];
  const avgV = candles.slice(i - 20, i).reduce((s, x) => s + x.v, 0) / 20;
  const rng = cur.h - cur.l;
  const checks = {
    hijau: cur.c > cur.o,
    breakout: cur.c > prev.h,
    tutupKuat: rng > 0 && cur.c >= cur.l + 0.75 * rng,
    emaNaik: cur.c > e9[i] && e9[i] > e21[i] && e9[i] > e9[i - 1],
    rsiZona: rs[i] >= cfg.rsi_min && rs[i] <= cfg.rsi_max,
    volumeLedak: avgV > 0 && cur.v >= cfg.volume_mult * avgV,
  };
  const fire = Object.values(checks).every(Boolean);
  return { fire, checks, rsi: rs[i], ema9: e9[i], ema21: e21[i], volumeRatio: avgV > 0 ? cur.v / avgV : 0 };
}
export function checkExit(pos, price, nowMs, cfg) {
  const pnlPct = (price / pos.entryPrice - 1) * 100;
  if (pnlPct <= -cfg.sl_pct) return { exit: true, reason: 'stop_loss', pnlPct };
  if (pnlPct >= cfg.tp_pct) return { exit: true, reason: 'take_profit', pnlPct };
  if (nowMs - pos.openedAtMs >= cfg.time_stop_min * 60000) return { exit: true, reason: 'time_stop', pnlPct };
  return { exit: false, pnlPct };
}
