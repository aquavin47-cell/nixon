// nixon/test/params.test.js — check validasi + simpan/muat override
// parameter strategi (dipakai submenu Ubah Strategi di Mini App).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PARAM_DEFS, getParamValue, validateParamsPatch, applyParamsPatch,
  saveParamsOverride, loadParamsOverride,
} from '../src/config.js';

let n = 0;
function check(name, fn) {
  n += 1;
  fn();
  console.log(`  ok ${n}. ${name}`);
}

const baseCfg = () => ({
  filter: { bonding_mc_min_usd: 10000, bonding_mc_max_usd: 30000, pumpswap_mc_min_usd: 20000, pumpswap_mc_max_usd: 50000, min_age_hours: 0.5 },
  support: { min_touches: 2, min_bounce_pct: 8, entry_max_above_pct: 4 },
  exit: { sl_pct: 12, tp1_pct: 20, tp2_pct: 45, trailing_pct: 15, time_stop_min: 120 },
  size: { default_sol: 0.1 },
  risk: { max_open_positions: 3 },
  reentry: { max_entries_per_mint: 3 },
  data: { screen_interval_min: 30 },
});

check('PARAM_DEFS memuat 17 parameter yang bisa diubah', () => {
  assert.equal(PARAM_DEFS.length, 17);
  assert.ok(PARAM_DEFS.every((d) => d.key && d.label && d.min != null && d.max != null));
  assert.equal(getParamValue(baseCfg(), 'exit.tp1_pct'), 20);
});

check('patch valid lolos', () => {
  const r = validateParamsPatch({ 'exit.tp1_pct': 25, 'exit.time_stop_min': 90 }, baseCfg());
  assert.equal(r.ok, true);
  assert.deepEqual(r.applied, { 'exit.tp1_pct': 25, 'exit.time_stop_min': 90 });
});

check('patch di luar batas ditolak', () => {
  const r = validateParamsPatch({ 'exit.tp1_pct': 500 }, baseCfg());
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /harus 5–200/);
});

check('parameter tidak dikenal + bukan angka ditolak', () => {
  const r1 = validateParamsPatch({ 'foo.bar': 1 }, baseCfg());
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(' '), /tidak dikenal/);
  const r2 = validateParamsPatch({ 'exit.time_stop_min': 'abc' }, baseCfg());
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join(' '), /bukan angka/);
  const r3 = validateParamsPatch('bukan-objek', baseCfg());
  assert.equal(r3.ok, false);
});

check('cek lintas-field: MC max harus > min, TP2 harus > TP1', () => {
  const r1 = validateParamsPatch({ 'filter.bonding_mc_min_usd': 40000, 'filter.bonding_mc_max_usd': 20000 }, baseCfg());
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(' '), /MC max bonding harus di atas MC min/);
  const r2 = validateParamsPatch({ 'exit.tp2_pct': 15 }, baseCfg());
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join(' '), /TP2 harus di atas TP1/);
});

check('applyParamsPatch memutasi cfg tanpa restart', () => {
  const cfg = baseCfg();
  const r = applyParamsPatch(cfg, { 'exit.tp1_pct': 30 });
  assert.equal(r.ok, true);
  assert.equal(cfg.exit.tp1_pct, 30);
});

check('save + load override round-trip di dir sementara', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nixon-params-'));
  const cfg = baseCfg();
  const s = saveParamsOverride(cfg, { 'exit.tp1_pct': 35, 'exit.time_stop_min': 180 }, dir);
  assert.equal(s.ok, true);
  assert.equal(cfg.exit.tp1_pct, 35);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'params.override.json'), 'utf8'));
  assert.equal(saved['exit.tp1_pct'], 35);
  assert.equal(saved['exit.time_stop_min'], 180);
  const cfg2 = baseCfg();
  const loaded = loadParamsOverride(cfg2, dir);
  assert.equal(loaded['exit.tp1_pct'], 35);
  assert.equal(cfg2.exit.tp1_pct, 35);
  assert.equal(cfg2.exit.time_stop_min, 180);
  fs.rmSync(dir, { recursive: true, force: true });
});

check('save patch tidak valid: cfg tidak berubah + file tidak ditulis', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nixon-params-'));
  const cfg = baseCfg();
  const s = saveParamsOverride(cfg, { 'exit.tp1_pct': 999 }, dir);
  assert.equal(s.ok, false);
  assert.equal(cfg.exit.tp1_pct, 20);
  assert.equal(fs.existsSync(path.join(dir, 'params.override.json')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`params test: ${n} check lolos`);
