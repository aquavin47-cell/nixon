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
  trigger: { rise_pct_5m: 20 },
  size: { default_sol: 0.1, large_sol: 0.2, large_1h_rise_pct: 40 },
  exit: { time_stop_s: 60, runner_min_pnl_pct: 15, runner_time_stop_s: 600, fast_exit_pct: 40, fast_exit_window_s: 30 },
  risk: { max_open_positions: 3 },
  reentry: { max_entries_per_mint: 9 },
  filter: { mc_pump_min_usd: 5500, mc_pump_max_usd: 48000, min_age_hours: 0.25 },
});

check('PARAM_DEFS memuat 14 parameter yang bisa diubah', () => {
  assert.equal(PARAM_DEFS.length, 14);
  assert.ok(PARAM_DEFS.every((d) => d.key && d.label && d.min != null && d.max != null));
  assert.equal(getParamValue(baseCfg(), 'trigger.rise_pct_5m'), 20);
});

check('patch valid lolos', () => {
  const r = validateParamsPatch({ 'trigger.rise_pct_5m': 25, 'exit.time_stop_s': 90 }, baseCfg());
  assert.equal(r.ok, true);
  assert.deepEqual(r.applied, { 'trigger.rise_pct_5m': 25, 'exit.time_stop_s': 90 });
});

check('patch di luar batas ditolak', () => {
  const r = validateParamsPatch({ 'trigger.rise_pct_5m': 500 }, baseCfg());
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /harus 5–100/);
});

check('parameter tidak dikenal + bukan angka ditolak', () => {
  const r1 = validateParamsPatch({ 'foo.bar': 1 }, baseCfg());
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(' '), /tidak dikenal/);
  const r2 = validateParamsPatch({ 'exit.time_stop_s': 'abc' }, baseCfg());
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join(' '), /bukan angka/);
  const r3 = validateParamsPatch('bukan-objek', baseCfg());
  assert.equal(r3.ok, false);
});

check('cek lintas-field: MC max harus > min, size besar >= standar', () => {
  const r1 = validateParamsPatch({ 'filter.mc_pump_min_usd': 50000, 'filter.mc_pump_max_usd': 40000 }, baseCfg());
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join(' '), /MC pump max harus di atas MC pump min/);
  const r2 = validateParamsPatch({ 'size.large_sol': 0.05 }, baseCfg());
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join(' '), /Size besar tidak boleh lebih kecil/);
});

check('applyParamsPatch memutasi cfg tanpa restart', () => {
  const cfg = baseCfg();
  const r = applyParamsPatch(cfg, { 'trigger.rise_pct_5m': 30 });
  assert.equal(r.ok, true);
  assert.equal(cfg.trigger.rise_pct_5m, 30);
});

check('save + load override round-trip di dir sementara', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nixon-params-'));
  const cfg = baseCfg();
  const s = saveParamsOverride(cfg, { 'trigger.rise_pct_5m': 35, 'exit.time_stop_s': 120 }, dir);
  assert.equal(s.ok, true);
  assert.equal(cfg.trigger.rise_pct_5m, 35);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'params.override.json'), 'utf8'));
  assert.equal(saved['trigger.rise_pct_5m'], 35);
  assert.equal(saved['exit.time_stop_s'], 120);
  const cfg2 = baseCfg();
  const loaded = loadParamsOverride(cfg2, dir);
  assert.equal(loaded['trigger.rise_pct_5m'], 35);
  assert.equal(cfg2.trigger.rise_pct_5m, 35);
  assert.equal(cfg2.exit.time_stop_s, 120);
  fs.rmSync(dir, { recursive: true, force: true });
});

check('save patch tidak valid: cfg tidak berubah + file tidak ditulis', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nixon-params-'));
  const cfg = baseCfg();
  const s = saveParamsOverride(cfg, { 'trigger.rise_pct_5m': 999 }, dir);
  assert.equal(s.ok, false);
  assert.equal(cfg.trigger.rise_pct_5m, 20);
  assert.equal(fs.existsSync(path.join(dir, 'params.override.json')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`params test: ${n} check lolos`);
