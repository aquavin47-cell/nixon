// nixon/src/config.js — load config.json + override dari env.
// DRY_RUN default TRUE (paper). Live hanya jalan bila user sendiri mengubah
// DRY_RUN=false DAN wallet key + RPC tersedia (validasi ada di index.js).
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = join(ROOT, 'config.json');
const PARAMS_OVERRIDE_PATH = join(ROOT, 'data', 'params.override.json');

// Parameter strategi yang bisa diubah dari Mini App (submenu Ubah Strategi).
// Disimpan di data/params.override.json (di-gitignore — tidak pernah masuk
// repo, jadi git pull tidak konflik). Berlaku langsung tanpa restart.
export const PARAM_DEFS = [
  { key: 'trigger.rise_pct_5m', label: 'Trigger spike 5 mnt (%)', min: 5, max: 100, step: 1 },
  { key: 'trigger.trend_1h_pct', label: 'Trigger tren 1 jam (%)', min: 0, max: 200, step: 5 },
  { key: 'trigger.trend_5m_min_pct', label: 'Trigger tren: 5 mnt min (%)', min: -20, max: 20, step: 1 },
  { key: 'size.large_1h_rise_pct', label: 'Tier besar: naik 1 jam (%)', min: 10, max: 200, step: 1 },
  { key: 'size.default_sol', label: 'Size standar (SOL)', min: 0.01, max: 1, step: 0.01 },
  { key: 'size.large_sol', label: 'Size besar (SOL)', min: 0.01, max: 1, step: 0.01 },
  { key: 'exit.time_stop_s', label: 'Time-stop (dtk)', min: 10, max: 600, step: 1 },
  { key: 'exit.runner_min_pnl_pct', label: 'Runner: ambang PnL (%)', min: 5, max: 100, step: 1 },
  { key: 'exit.runner_time_stop_s', label: 'Runner: time-stop (dtk)', min: 60, max: 1800, step: 1 },
  { key: 'exit.fast_exit_pct', label: 'Fast exit (%)', min: 10, max: 200, step: 1 },
  { key: 'exit.fast_exit_window_s', label: 'Fast exit: jendela (dtk)', min: 10, max: 120, step: 1 },
  { key: 'risk.max_open_positions', label: 'Max posisi terbuka', min: 1, max: 10, step: 1 },
  { key: 'reentry.max_entries_per_mint', label: 'Re-entry maks / mint', min: 1, max: 20, step: 1 },
  { key: 'filter.mc_pump_min_usd', label: 'MC pump min (USD)', min: 1000, max: 100000, step: 100 },
  { key: 'filter.mc_pump_max_usd', label: 'MC pump max (USD)', min: 5000, max: 500000, step: 100 },
  { key: 'filter.min_age_hours', label: 'Umur min (jam)', min: 0, max: 168, step: 0.25 },
  { key: 'data.prefilter_m5_pct', label: 'Hemat kredit: saring m5 (%)', min: 0, max: 50, step: 1 },
  { key: 'data.screen_interval_min', label: 'Screening tiap (mnt)', min: 5, max: 240, step: 5 },
];

export function getParamValue(cfg, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), cfg);
}

function setParamValue(cfg, key, value) {
  const ks = key.split('.');
  let o = cfg;
  for (let i = 0; i < ks.length - 1; i++) {
    if (o[ks[i]] == null) o[ks[i]] = {};
    o = o[ks[i]];
  }
  o[ks[ks.length - 1]] = value;
}

// Validasi patch {key: value} terhadap PARAM_DEFS. cfg dipakai untuk cek
// lintas-field (MC max harus di atas MC min). Mengembalikan {ok, errors, applied}.
export function validateParamsPatch(patch, cfg) {
  const errors = [];
  const applied = {};
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, errors: ['patch harus objek'], applied };
  }
  for (const [key, raw] of Object.entries(patch)) {
    const def = PARAM_DEFS.find((d) => d.key === key);
    if (!def) { errors.push(`${key}: parameter tidak dikenal`); continue; }
    const v = Number(raw);
    if (!Number.isFinite(v)) { errors.push(`${def.label}: bukan angka`); continue; }
    if (v < def.min || v > def.max) { errors.push(`${def.label}: harus ${def.min}–${def.max}`); continue; }
    applied[key] = v;
  }
  if (cfg) {
    const minUsd = applied['filter.mc_pump_min_usd'] ?? getParamValue(cfg, 'filter.mc_pump_min_usd');
    const maxUsd = applied['filter.mc_pump_max_usd'] ?? getParamValue(cfg, 'filter.mc_pump_max_usd');
    if (Number.isFinite(minUsd) && Number.isFinite(maxUsd) && maxUsd <= minUsd) {
      errors.push('MC pump max harus di atas MC pump min');
    }
    const sizeStd = applied['size.default_sol'] ?? getParamValue(cfg, 'size.default_sol');
    const sizeLarge = applied['size.large_sol'] ?? getParamValue(cfg, 'size.large_sol');
    if (Number.isFinite(sizeStd) && Number.isFinite(sizeLarge) && sizeLarge < sizeStd) {
      errors.push('Size besar tidak boleh lebih kecil dari size standar');
    }
  }
  return { ok: errors.length === 0, errors, applied };
}

// Terapkan patch ke cfg (mutasi in-place — bot langsung memakai nilai baru
// tanpa restart). Mengembalikan hasil validasi.
export function applyParamsPatch(cfg, patch) {
  const v = validateParamsPatch(patch, cfg);
  if (!v.ok) return v;
  for (const [k, val] of Object.entries(v.applied)) setParamValue(cfg, k, val);
  return v;
}

// Muat override tersimpan ke cfg. Dipanggil loadConfig() setelah env.
export function loadParamsOverride(cfg, dataDir = join(ROOT, 'data')) {
  const p = join(dataDir, 'params.override.json');
  if (!existsSync(p)) return {};
  try {
    const patch = JSON.parse(readFileSync(p, 'utf8'));
    return applyParamsPatch(cfg, patch).applied;
  } catch {
    return {};
  }
}

// Simpan patch: validasi + mutasi cfg + tulis file override (atomik).
export function saveParamsOverride(cfg, patch, dataDir = join(ROOT, 'data')) {
  const v = validateParamsPatch(patch, cfg);
  if (!v.ok) return v;
  for (const [k, val] of Object.entries(v.applied)) setParamValue(cfg, k, val);
  mkdirSync(dataDir, { recursive: true });
  const p = join(dataDir, 'params.override.json');
  let existing = {};
  try {
    if (existsSync(p)) existing = JSON.parse(readFileSync(p, 'utf8'));
  } catch { /* file rusak -> tulis ulang */ }
  const merged = { ...existing, ...v.applied };
  const tmp = p + '.tmp';
  writeFileSync(tmp, JSON.stringify(merged, null, 2));
  renameSync(tmp, p);
  return { ok: true, errors: [], applied: v.applied };
}

// .env dibaca manual (tanpa dependensi dotenv): baris KEY=VALUE, abaikan komentar.
export function loadEnvFile(path = join(ROOT, '.env')) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!(k in process.env)) process.env[k] = v;
    out[k] = v;
  }
  return out;
}

export function loadConfig() {
  const cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));

  // Override env (dipakai user/VPS tanpa mengedit config.json).
  if (process.env.NIXON_DRY_RUN !== undefined) {
    cfg.DRY_RUN = ['1', 'true', 'yes'].includes(String(process.env.NIXON_DRY_RUN).toLowerCase());
  }
  if (process.env.NIXON_MAX_POSITIONS) {
    const n = parseInt(process.env.NIXON_MAX_POSITIONS, 10);
    if (Number.isFinite(n) && n > 0) cfg.risk.max_open_positions = n;
  }
  if (process.env.NIXON_SIZE_SOL) {
    const n = parseFloat(process.env.NIXON_SIZE_SOL);
    if (Number.isFinite(n) && n > 0) cfg.size.default_sol = n;
  }
  if (process.env.NIXON_SIZE_LARGE_SOL) {
    const n = parseFloat(process.env.NIXON_SIZE_LARGE_SOL);
    if (Number.isFinite(n) && n > 0) cfg.size.large_sol = n;
  }
  if (process.env.NIXON_MINIAPP_PORT) {
    const n = parseInt(process.env.NIXON_MINIAPP_PORT, 10);
    if (Number.isFinite(n) && n > 0) {
      cfg.miniapp = cfg.miniapp || {};
      cfg.miniapp.port = n;
    }
  }
  // CoinGecko Demo key (opsional, dari .env): bila diisi, candle + trending
  // diambil lewat CoinGecko On-chain API (100 req/mnt) bukan GeckoTerminal
  // keyless (~10 req/mnt per IP bersama). Key TIDAK PERNAH ditulis di config.json.
  cfg.data.coingecko_api_key = (process.env.COINGECKO_API_KEY || '').trim();
  // Override parameter dari Mini App (data/params.override.json) — diterapkan
  // terakhir supaya save terbaru dari dashboard selalu menang.
  loadParamsOverride(cfg);
  return cfg;
}

export function env(name, fallback = '') {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

// Validasi mode live SEBELUM bot jalan. Mengembalikan { ok, errors[] }.
// Dipanggil index.js; bila tidak ok -> bot MENOLAK start live (exit dengan pesan jelas).
export function validateLiveConfig(cfg) {
  const errors = [];
  if (cfg.DRY_RUN !== false) return { ok: true, errors };
  if (!env('SOLANA_RPC_URL') && !env('SOLANA_RPC_URLS')) {
    errors.push('SOLANA_RPC_URL atau SOLANA_RPC_URLS tidak diset di .env — live butuh RPC Solana.');
  }
  if (!env('BOT_WALLET_PRIVATE_KEY')) {
    errors.push('BOT_WALLET_PRIVATE_KEY tidak diset di .env — live butuh wallet bot.');
  }
  return { ok: errors.length === 0, errors };
}

export const ROOT_DIR = ROOT;
