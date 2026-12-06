// nixon/test/support.test.js — play support bounce: deteksi support,
// evaluasi entry, filter kolam, config default. Dijalankan: npm test.
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { detectSupport, evaluateSupportEntry, closedCandles, changePct } from '../src/strategy.js';
import { DataFeed } from '../src/data.js';
import { buildCandles } from '../src/mock.js';

const cfg = loadConfig();
let n = 0;
function check(name, fn) {
  n += 1;
  fn();
  console.log(`  ok ${n}. ${name}`);
}

const FORMATION = [
  { minutes: 20, from: 34, to: 28 },
  { minutes: 15, from: 28, to: 34 },
  { minutes: 20, from: 34, to: 28 },
  { minutes: 15, from: 28, to: 33 },
  { minutes: 15, from: 33, to: 28.6 },
  { minutes: 3, from: 28.6, to: 28.9 },
];
const candles = buildCandles(FORMATION);
const nowMs = candles[candles.length - 1].t + 60_000;

check('detectSupport: lantai $28K disentuh 2x terdeteksi', () => {
  const sup = detectSupport(closedCandles(candles, nowMs), cfg);
  assert.ok(sup, 'support harus ada');
  assert.equal(sup.touches, 2);
  assert.ok(Math.abs(sup.level * 1e9 - 28000) < 500, `level ${sup.level * 1e9}`);
});

check('detectSupport: naik terus tanpa lantai -> null', () => {
  const c = buildCandles([{ minutes: 90, from: 22, to: 40 }]);
  assert.equal(detectSupport(c, cfg), null);
});

check('detectSupport: satu sentuhan saja -> null', () => {
  const c = buildCandles([
    { minutes: 20, from: 34, to: 28 },
    { minutes: 15, from: 28, to: 34 },
    { minutes: 20, from: 34, to: 30 },
  ]);
  assert.equal(detectSupport(c, cfg), null);
});

check('detectSupport: pantulan terlalu kecil (<8%) -> null', () => {
  const c = buildCandles([
    { minutes: 20, from: 30, to: 28 },
    { minutes: 15, from: 28, to: 29.5 },
    { minutes: 20, from: 29.5, to: 28 },
    { minutes: 15, from: 28, to: 29.5 },
    { minutes: 10, from: 29.5, to: 28.4 },
  ]);
  assert.equal(detectSupport(c, cfg), null);
});

check('entry: harga dekat support + candle pantulan -> ENTER', () => {
  const r = evaluateSupportEntry({ candles, venue: 'pumpfun' }, cfg, nowMs, { priceUsd: 28.9 / 1e6, marketCap: 28900 });
  assert.equal(r.enter, true, JSON.stringify(r.reasons));
  assert.ok(r.distPct >= 0 && r.distPct <= 4);
});

check('entry: harga jauh di atas support -> TIDAK enter (jangan kejar)', () => {
  const c = buildCandles([
    { minutes: 20, from: 34, to: 28 },
    { minutes: 15, from: 28, to: 34 },
    { minutes: 20, from: 34, to: 28 },
    { minutes: 15, from: 28, to: 38 },
    { minutes: 10, from: 38, to: 38 },
  ]);
  const t = c[c.length - 1].t + 60_000;
  const r = evaluateSupportEntry({ candles: c, venue: 'pumpswap' }, cfg, t, { priceUsd: 38 / 1e6, marketCap: 38000 });
  assert.equal(r.enter, false);
  assert.ok(r.reasons.some((x) => x.includes('di-atas-support')));
});

check('entry: MC di luar band venue -> TIDAK enter', () => {
  const r = evaluateSupportEntry({ candles, venue: 'pumpswap' }, cfg, nowMs, { priceUsd: 28.9 / 1e6, marketCap: 60000 });
  assert.equal(r.enter, false);
  assert.ok(r.reasons.some((x) => x.includes('mc-di-luar-band')));
});

check('entry: candle berjalan tidak dihitung (lookahead)', () => {
  // nowMs di tengah candle terakhir: candle pantulan belum tutup.
  const midMs = candles[candles.length - 1].t + 30_000;
  const closed = closedCandles(candles, midMs);
  assert.equal(closed.length, candles.length - 1);
});

check('changePct 5m: turun -10% -> -10', () => {
  const c = buildCandles([{ minutes: 10, from: 100, to: 100 }, { minutes: 5, from: 100, to: 90 }]);
  assert.ok(Math.abs(changePct(c, 5) + 10) < 0.01);
});

// --- checkFilter kolam play ---
const feed = new DataFeed(cfg);
function info(over = {}) {
  return {
    mint: 'x'.repeat(40) + 'pump', venue: 'pumpfun', isPump: true,
    mcUsd: 30000, ageHours: 48, priceUsd: 0.00003, poolAddress: 'pool',
    liquidityUsd: 0, volumeH1: 5000, ...over,
  };
}
check('filter A: bonding curve MC $15K -> lolos', () => {
  assert.equal(feed.checkFilter(info({ mcUsd: 15000 })).pass, true);
});
check('filter A: bonding curve MC $40K -> ditolak (di atas band A)', () => {
  assert.equal(feed.checkFilter(info({ mcUsd: 40000 })).pass, false);
});
check('filter B: PumpSwap MC $40K -> lolos', () => {
  assert.equal(feed.checkFilter(info({ venue: 'pumpswap', mcUsd: 40000 })).pass, true);
});
check('filter B: PumpSwap MC $15K -> ditolak (di bawah band B)', () => {
  assert.equal(feed.checkFilter(info({ venue: 'pumpswap', mcUsd: 15000 })).pass, false);
});
check('filter: umur 10 mnt (<30 mnt) -> ditolak', () => {
  assert.equal(feed.checkFilter(info({ ageHours: 0.17, mcUsd: 15000 })).pass, false);
});
check('filter: volume 1 jam kurang -> ditolak', () => {
  assert.equal(feed.checkFilter(info({ volumeH1: 50, mcUsd: 15000 })).pass, false);
});

// --- config default play sendiri ---
check('config: DRY_RUN default true, band A $10-30K + B $20-50K', () => {
  assert.equal(cfg.DRY_RUN, true);
  assert.equal(cfg.filter.bonding_mc_min_usd, 10000);
  assert.equal(cfg.filter.bonding_mc_max_usd, 30000);
  assert.equal(cfg.filter.pumpswap_mc_min_usd, 20000);
  assert.equal(cfg.filter.pumpswap_mc_max_usd, 50000);
});
check('config: exit RR — SL 12%, TP1 +20% separuh, TP2 +45%, time-stop 120 mnt', () => {
  assert.equal(cfg.exit.sl_pct, 12);
  assert.equal(cfg.exit.tp1_pct, 20);
  assert.equal(cfg.exit.tp1_fraction, 0.5);
  assert.equal(cfg.exit.tp2_pct, 45);
  assert.equal(cfg.exit.time_stop_min, 120);
});
check('config: size 0,1 SOL, re-entry maks 3x, support sentuhan min 2', () => {
  assert.equal(cfg.size.default_sol, 0.1);
  assert.equal(cfg.reentry.max_entries_per_mint, 3);
  assert.equal(cfg.support.min_touches, 2);
});

console.log(`SUPPORT TEST: ${n} check lolos.`);
