import assert from 'node:assert';
import { ema, rsi, checkTrigger, checkExit } from '../src/strategy.js';
const cfg = { rsi_min: 55, rsi_max: 70, volume_mult: 2, sl_pct: 15, tp_pct: 30, time_stop_min: 120 };
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

ok(Math.abs(ema([1, 1, 1], 9)[2] - 1) < 1e-9, 'ema konstan');
const up = Array.from({ length: 30 }, (_, i) => 100 + i);
ok(rsi(up)[29] > 90, 'rsi tren naik kuat tinggi');
const flat = Array.from({ length: 30 }, () => 100);
ok(rsi(flat)[29] === 50, 'rsi datar 50');

function series(triggerVol) {
  const candles = []; let p = 100;
  for (let i = 0; i < 45; i++) { const o = p; p *= i % 2 === 1 ? 0.995 : 1.006; candles.push({ o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p, v: 1000 }); }
  const prevHigh = candles[candles.length - 1].h;
  candles.push({ o: p, h: prevHigh * 1.03, l: p * 0.999, c: prevHigh * 1.025, v: triggerVol });
  return candles;
}
ok(checkTrigger(series(3500), cfg).fire, 'breakout volume besar terpicu');
ok(!checkTrigger(series(1200), cfg).fire, 'volume kecil tidak terpicu');
ok(!checkTrigger(series(3500).slice(0, 30), cfg).fire, 'candle kurang tidak terpicu');

const pos = { entryPrice: 100, openedAtMs: 0 };
ok(checkExit(pos, 84, 60000, cfg).reason === 'stop_loss', 'SL -15%');
ok(checkExit(pos, 131, 60000, cfg).reason === 'take_profit', 'TP +30%');
ok(checkExit(pos, 105, 121 * 60000, cfg).reason === 'time_stop', 'time stop 120mnt');
ok(!checkExit(pos, 105, 60000, cfg).exit, 'di tengah hold');
console.log(`strategy.test.js: ${n} PASS`);
