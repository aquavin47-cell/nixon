// nixon/test/trigger.test.js — unit check matematika pemicu momentum + tier size +
// filter + config. Dijalankan: npm test (node test/trigger.test.js).
// Tanpa framework, tanpa network.
import assert from 'node:assert/strict';
import { closedCandles, changePct, volumeRatio, evaluateTrigger, chooseSizeTier, sizeForTier, positionReturnPct } from '../src/strategy.js';
import { loadConfig, validateLiveConfig } from '../src/config.js';
import { DataFeed } from '../src/data.js';
import { RiskManager } from '../src/risk.js';

const MIN = 60_000;
const T0 = Date.now() - 200 * MIN;

// Candle sintetis: close linear dari->ke, volume per menit tetap.
function candles(n, from, to, vol) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const c = from + ((to - from) * (i + 1)) / n;
    out.push({ t: T0 + i * MIN, o: c, h: c * 1.001, l: c * 0.999, c, v: vol });
  }
  return out;
}

// Gabungkan segmen lalu beri timestamp berurutan (helper candles() memulai
// ulang dari T0 di tiap segmen — tanpa ini closedCandles() salah hitung karena
// timestamp tumpang tindih).
function seq(arr) {
  return arr.map((c, i) => ({ ...c, t: T0 + i * MIN }));
}

let n = 0;
function check(name, fn) {
  n += 1;
  fn();
  console.log(`  ok ${n}. ${name}`);
}

const cfg = loadConfig();

// --- closedCandles (tanpa lookahead) ---
check('closedCandles: candle yang masih berjalan tidak dipakai', () => {
  const c = candles(10, 100, 100, 10);
  // nowMs = tepat saat candle ke-10 (indeks 9) dimulai -> candle itu belum tutup.
  const nowMs = T0 + 9 * MIN;
  assert.equal(closedCandles(c, nowMs).length, 9);
  // nowMs = 60 dtk kemudian -> candle ke-10 sudah tutup.
  assert.equal(closedCandles(c, nowMs + MIN).length, 10);
});

// --- changePct ---
check('changePct 5m: 100 -> 125 = +25%', () => {
  const c = [...candles(60, 100, 100, 10), ...candles(5, 100, 125, 10)];
  assert.equal(changePct(c, 5).toFixed(2), '25.00');
});
check('changePct 5m: candle kurang -> null', () => {
  assert.equal(changePct(candles(5, 100, 125, 10), 5), null);
});
check('changePct 1j: 100 -> 145 = +45%', () => {
  const c = [...candles(60, 100, 100, 10), ...candles(5, 100, 145, 10)];
  assert.equal(changePct(c, 60).toFixed(2), '45.00');
});
check('changePct 5m: turun -10% -> -10', () => {
  const c = [...candles(60, 100, 100, 10), ...candles(5, 100, 90, 10)];
  assert.equal(changePct(c, 5).toFixed(2), '-10.00');
});

// --- volumeRatio ---
check('volume ratio: baseline 10/mnt, recent 30/mnt = 3x', () => {
  const c = [...candles(60, 100, 100, 10), ...candles(15, 100, 125, 30)];
  assert.equal(volumeRatio(c, 15, 60).toFixed(2), '3.00');
});

// --- evaluateTrigger (momentum; hanya candle tutup) ---
function triggerToken(riseTo, vol = 30) {
  const c = seq([...candles(60, 100, 100, 10), ...candles(5, 100, riseTo, vol)]);
  return { candles: c, nowMs: T0 + 65 * MIN };
}
check('trigger: naik 5m +25% -> ENTER', () => {
  const { candles: c, nowMs } = triggerToken(125);
  const r = evaluateTrigger({ candles: c }, cfg, nowMs);
  assert.equal(r.enter, true);
  assert.equal(r.rise5m.toFixed(2), '25.00');
});
check('trigger: naik 5m +10% -> TIDAK enter', () => {
  const { candles: c, nowMs } = triggerToken(110);
  assert.equal(evaluateTrigger({ candles: c }, cfg, nowMs).enter, false);
});
check('trigger: naik tepat +20% (batas) -> ENTER', () => {
  const { candles: c, nowMs } = triggerToken(120);
  assert.equal(evaluateTrigger({ candles: c }, cfg, nowMs).enter, true);
});
check('trigger: candle berjalan tidak dihitung (lookahead)', () => {
  // nowMs = saat candle naik ke-4 baru saja tutup (candle ke-5 masih berjalan):
  // 5 menit terakhir yang tertutup hanya +15% (3 dari 5 menit naik sudah
  // tutup penuh) -> belum enter, meski candle berjalan sudah +20%.
  const c = seq([...candles(60, 100, 100, 10), ...candles(5, 100, 125, 30)]);
  const r = evaluateTrigger({ candles: c }, cfg, T0 + 63 * MIN);
  assert.equal(r.rise5m.toFixed(2), '15.00');
  assert.equal(r.enter, false);
});
check('trigger: candle kurang -> TIDAK enter', () => {
  const c = candles(5, 100, 125, 30);
  assert.equal(evaluateTrigger({ candles: c }, cfg, T0 + 6 * MIN).enter, false);
});
check('trigger spike: jalur spike terlabeli', () => {
  const { candles: c, nowMs } = triggerToken(125);
  assert.equal(evaluateTrigger({ candles: c }, cfg, nowMs).path, 'spike');
});
check('trigger tren: 1j +31% & 5m +1,5% -> ENTER jalur trend', () => {
  const c = seq([...candles(60, 100, 130, 10), ...candles(5, 130, 132, 30)]);
  const r = evaluateTrigger({ candles: c }, cfg, T0 + 65 * MIN);
  assert.equal(r.enter, true);
  assert.equal(r.path, 'trend');
  assert.ok(r.rise1h >= 25 && r.rise5m >= 0 && r.rise5m < 20);
});
check('trigger tren: 1j kuat tapi 5m merah -> TIDAK enter', () => {
  const c = seq([...candles(60, 100, 135, 10), ...candles(5, 135, 130, 30)]);
  const r = evaluateTrigger({ candles: c }, cfg, T0 + 65 * MIN);
  assert.equal(r.enter, false);
  assert.ok(r.rise1h >= 25 && r.rise5m < 0);
});

// --- chooseSizeTier ---
check('tier: naik 1j +45% -> large', () => {
  const c = seq([...candles(60, 100, 100, 10), ...candles(5, 100, 145, 30)]);
  assert.equal(chooseSizeTier({ candles: c }, cfg, T0 + 65 * MIN), 'large');
});
check('tier: naik 1j +28% -> standard', () => {
  const c = seq([...candles(60, 100, 100, 10), ...candles(5, 100, 128, 30)]);
  assert.equal(chooseSizeTier({ candles: c }, cfg, T0 + 65 * MIN), 'standard');
});
check('tier: candle 1j kurang -> standard', () => {
  const c = seq([...candles(20, 100, 100, 10), ...candles(5, 100, 145, 30)]);
  assert.equal(chooseSizeTier({ candles: c }, cfg, T0 + 25 * MIN), 'standard');
});
check('sizeForTier: large 0,2 / standard 0,1, dijepit saldo', () => {
  assert.equal(sizeForTier('large', cfg, 100), 0.2);
  assert.equal(sizeForTier('standard', cfg, 100), 0.1);
  assert.equal(sizeForTier('large', cfg, 0.15), 0.15);
});
check('positionReturnPct: 100 -> 118 = +18%', () => {
  assert.equal(positionReturnPct(100, 118), 18);
});

// --- checkFilter (DexScreener info) ---
const feed = new DataFeed(cfg);
function info(over = {}) {
  return { mint: 'x'.repeat(40) + 'pump', mcUsd: 12000, ageHours: 48, isPump: true, priceUsd: 1, poolAddress: 'pool', ...over };
}
check('filter: token pump MC $12.000 umur 48j -> lolos', () => {
  assert.equal(feed.checkFilter(info()).pass, true);
});
check('filter: token pump MC $60.000 -> ditolak', () => {
  assert.equal(feed.checkFilter(info({ mcUsd: 60000 })).pass, false);
});
check('filter: token pump MC $4.000 -> ditolak', () => {
  assert.equal(feed.checkFilter(info({ mcUsd: 4000 })).pass, false);
});
check('filter: non-pump tanpa batas MC keras (MC $500.000 lolos)', () => {
  assert.equal(feed.checkFilter(info({ isPump: false, mint: 'y'.repeat(44), mcUsd: 500000 })).pass, true);
});
check('filter: umur 10 mnt (< 15 mnt) -> ditolak', () => {
  assert.equal(feed.checkFilter(info({ ageHours: 0.17 })).pass, false);
});
check('filter: umur tepat 15 mnt -> lolos', () => {
  assert.equal(feed.checkFilter(info({ ageHours: 0.25 })).pass, true);
});
check('filter: harga 0 -> ditolak', () => {
  assert.equal(feed.checkFilter(info({ priceUsd: 0 })).pass, false);
});

// --- RiskManager: batas modal terbuka ---
check('risk: modal terbuka tidak boleh melebihi modal awal (1 SOL)', () => {
  const cfgBig = { ...cfg, risk: { ...cfg.risk, max_open_positions: 10 } };
  const r = new RiskManager(cfgBig);
  assert.equal(r.startCapitalSol, 1);
  assert.equal(r.canOpenWithSize(0.2), true);
  for (let i = 0; i < 5; i++) r.onOpen(0.2);
  assert.equal(r.openCapitalSol.toFixed(2), '1.00');
  assert.equal(r.canOpenWithSize(0.1), false);
  r.onClose(0, 0.2);
  assert.equal(r.canOpenWithSize(0.2), true);
});

// --- config & live guard ---
check('config: DRY_RUN default true', () => {
  assert.equal(loadConfig().DRY_RUN, true);
});
check('config: modal paper 1 SOL, size standar 0,1 / besar 0,2 / maks 1', () => {
  const c = loadConfig();
  assert.equal(c.risk.paper_capital_sol, 1);
  assert.equal(c.size.default_sol, 0.1);
  assert.equal(c.size.large_sol, 0.2);
  assert.equal(c.size.max_sol, 1);
});
check('config: time-stop 60d / runner 600d / fast-exit +40% dalam 30d', () => {
  const c = loadConfig();
  assert.equal(c.exit.time_stop_s, 60);
  assert.equal(c.exit.runner_time_stop_s, 600);
  assert.equal(c.exit.runner_min_pnl_pct, 15);
  assert.equal(c.exit.fast_exit_pct, 40);
  assert.equal(c.exit.fast_exit_window_s, 30);
});
check('config: trigger naik 5m >= 20%, filter umur >= 0,25j, MC pump $5.500-48.000', () => {
  const c = loadConfig();
  assert.equal(c.trigger.rise_pct_5m, 20);
  assert.equal(c.trigger.rise_window_min, 5);
  assert.equal(c.filter.min_age_hours, 0.25);
  assert.equal(c.filter.mc_pump_min_usd, 5500);
  assert.equal(c.filter.mc_pump_max_usd, 48000);
});
check('config: re-entry maks 9x per mint', () => {
  assert.equal(loadConfig().reentry.max_entries_per_mint, 9);
});
check('live guard: DRY_RUN=false tanpa RPC/key -> ditolak (ok=false)', () => {
  const savedRpc = process.env.SOLANA_RPC_URL;
  const savedRpcs = process.env.SOLANA_RPC_URLS;
  const savedKey = process.env.BOT_WALLET_PRIVATE_KEY;
  delete process.env.SOLANA_RPC_URL;
  delete process.env.SOLANA_RPC_URLS;
  delete process.env.BOT_WALLET_PRIVATE_KEY;
  const v = validateLiveConfig({ ...cfg, DRY_RUN: false });
  assert.equal(v.ok, false);
  assert.ok(v.errors.length >= 2);
  if (savedRpc !== undefined) process.env.SOLANA_RPC_URL = savedRpc;
  if (savedRpcs !== undefined) process.env.SOLANA_RPC_URLS = savedRpcs;
  if (savedKey !== undefined) process.env.BOT_WALLET_PRIVATE_KEY = savedKey;
});
check('live guard: DRY_RUN=true -> lolos tanpa key', () => {
  assert.equal(validateLiveConfig({ ...cfg, DRY_RUN: true }).ok, true);
});

console.log(`\nTRIGGER TEST: ${n} check lolos.`);
