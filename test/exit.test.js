// nixon/test/exit.test.js — keputusan exit play support: support jebol,
// cut loss, TP1 parsial, TP2, trailing, time-stop. Dijalankan: npm test.
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { evaluateSupportExit, positionReturnPct } from '../src/strategy.js';
import { RiskManager } from '../src/risk.js';

const cfg = loadConfig();
let n = 0;
function check(name, fn) {
  n += 1;
  fn();
  console.log(`  ok ${n}. ${name}`);
}

const T0 = Date.now();
// Entry di MC $28,9K, support $28K.
function pos(over = {}) {
  return {
    entryPriceUsd: 28.9 / 1e6,
    supportPrice: 28 / 1e6,
    openedAtMs: T0,
    tp1Done: false,
    peakPriceUsd: 28.9 / 1e6,
    ...over,
  };
}
const at = (mcK, min = 10) => evaluateSupportExit(pos(), mcK / 1e6, T0 + min * 60_000, cfg);

check('harga datar dekat entry -> tidak exit', () => {
  assert.equal(at(29.5), null);
});

check('support jebol (-3% di bawah support) -> close support_break', () => {
  const r = at(27.1); // 28 * 0.97 = 27,16
  assert.equal(r.reason, 'support_break');
  assert.equal(r.action, 'close');
});

check('cut loss -12% -> close stop_loss (support jauh di bawah)', () => {
  const p = pos({ supportPrice: 20 / 1e6 });
  const r = evaluateSupportExit(p, 25.4 / 1e6, T0 + 600_000, cfg); // -12,1%
  assert.equal(r.reason, 'stop_loss');
});

check('TP1 +20% -> partial separuh', () => {
  const r = at(34.7); // +20,1%
  assert.equal(r.reason, 'take_profit_1');
  assert.equal(r.action, 'partial');
  assert.equal(r.fraction, 0.5);
});

check('setelah TP1, +45% -> close take_profit_2', () => {
  const p = pos({ tp1Done: true, peakPriceUsd: 42 / 1e6 });
  const r = evaluateSupportExit(p, 42 / 1e6, T0 + 1_800_000, cfg);
  assert.equal(r.reason, 'take_profit_2');
  assert.equal(r.action, 'close');
});

check('setelah TP1, turun -15% dari puncak -> trailing_stop', () => {
  const p = pos({ tp1Done: true, peakPriceUsd: 40 / 1e6 });
  const r = evaluateSupportExit(p, 33.9 / 1e6, T0 + 1_800_000, cfg); // -15,25% dari 40
  assert.equal(r.reason, 'trailing_stop');
});

check('sebelum TP1 tidak ada trailing (turun dari puncak kecil tetap hold)', () => {
  const p = pos({ tp1Done: false, peakPriceUsd: 33 / 1e6 });
  assert.equal(evaluateSupportExit(p, 28.5 / 1e6, T0 + 600_000, cfg), null);
});

check('time-stop 120 mnt -> close time_stop', () => {
  const r = evaluateSupportExit(pos(), 29 / 1e6, T0 + 121 * 60_000, cfg);
  assert.equal(r.reason, 'time_stop');
});

check('cut loss menang atas time-stop bila dua-duanya kena', () => {
  const r = evaluateSupportExit(pos(), 27 / 1e6, T0 + 121 * 60_000, cfg);
  assert.equal(r.reason, 'support_break');
});

check('positionReturnPct: 100 -> 118 = +18%', () => {
  assert.equal(positionReturnPct(100, 118), 18);
});

check('risk: maks 3 posisi terbuka', () => {
  const r = new RiskManager(cfg);
  r.onOpen(0.1); r.onOpen(0.1); r.onOpen(0.1);
  assert.equal(r.canOpen(), false);
});

check('risk: tutup parsial mengembalikan modal, posisi tetap terbuka', () => {
  const r = new RiskManager(cfg);
  r.onOpen(0.1);
  r.onPartialClose(0.01, 0.05);
  assert.equal(r.openCount, 1);
  assert.ok(Math.abs(r.openCapitalSol - 0.05) < 1e-9);
  assert.ok(Math.abs(r.capitalSol - 1.01) < 1e-9);
  r.onClose(0.02, 0.05);
  assert.equal(r.openCount, 0);
  assert.ok(Math.abs(r.capitalSol - 1.03) < 1e-9);
});

console.log(`EXIT TEST: ${n} check lolos.`);
