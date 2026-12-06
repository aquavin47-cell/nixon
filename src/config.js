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
  { key: 'filter.bonding_mc_min_usd', label: 'Bonding curve MC min (USD)', min: 1000, max: 100000, step: 1000 },
  { key: 'filter.bonding_mc_max_usd', label: 'Bonding curve MC max (USD)', min: 5000, max: 200000, step: 1000 },
  { key: 'filter.pumpswap_mc_min_usd', label: 'PumpSwap MC min (USD)', min: 1000, max: 200000, step: 1000 },
  { key: 'filter.pumpswap_mc_max_usd', label: 'PumpSwap MC max (USD)', min: 5000, max: 500000, step: 1000 },
  { key: 'filter.min_age_hours', label: 'Umur min (jam)', min: 0, max: 168, step: 0.25 },
  { key: 'support.min_touches', label: 'Support: sentuhan min', min: 2, max: 6, step: 1 },
  { key: 'support.min_bounce_pct', label: 'Support: pantulan min (%)', min: 2, max: 50, step: 1 },
  { key: 'support.entry_max_above_pct', label: 'Entry maks di atas support (%)', min: 0, max: 20, step: 0.5 },
  { key: 'exit.sl_pct', label: 'Cut loss (%)', min: 3, max: 50, step: 1 },
  { key: 'exit.tp1_pct', label: 'TP1 jual separuh (%)', min: 5, max: 200, step: 1 },
  { key: 'exit.tp2_pct', label: 'TP2 jual sisa (%)', min: 10, max: 500, step: 1 },
  { key: 'exit.trailing_pct', label: 'Trailing setelah TP1 (%)', min: 3, max: 50, step: 1 },
  { key: 'exit.time_stop_min', label: 'Time-stop (mnt)', min: 10, max: 1440, step: 5 },
  { key: 'size.default_sol', label: 'Size per trade (SOL)', min: 0.01, max: 1, step: 0.01 },
  { key: 'risk.max_open_positions', label: 'Max posisi terbuka', min: 1, max: 10, step: 1 },
  { key: 'reentry.max_entries_per_mint', label: 'Re-entry maks / mint', min: 1, max: 20, step: 1 },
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
    for (const venue of ['bonding', 'pumpswap']) {
      const minUsd = applied[`filter.${venue}_mc_min_usd`] ?? getParamValue(cfg, `filter.${venue}_mc_min_usd`);
      const maxUsd = applied[`filter.${venue}_mc_max_usd`] ?? getParamValue(cfg, `filter.${venue}_mc_max_usd`);
      if (Number.isFinite(minUsd) && Number.isFinite(maxUsd) && maxUsd <= minUsd) {
        errors.push(`MC max ${venue} harus di atas MC min`);
      }
    }
    const tp1 = applied['exit.tp1_pct'] ?? getParamValue(cfg, 'exit.tp1_pct');
    const tp2 = applied['exit.tp2_pct'] ?? getParamValue(cfg, 'exit.tp2_pct');
    if (Number.isFinite(tp1) && Number.isFinite(tp2) && tp2 <= tp1) {
      errors.push('TP2 harus di atas TP1');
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
