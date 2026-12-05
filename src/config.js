// nixon/src/config.js — load config.json + override dari env.
// DRY_RUN default TRUE (paper). Live hanya jalan bila user sendiri mengubah
// DRY_RUN=false DAN wallet key + RPC tersedia (validasi ada di index.js).
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = join(ROOT, 'config.json');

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
