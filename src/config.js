// Parameter play momentum yang bisa diubah dari Mini App (Ubah Strategi).
export const PARAM_DEFS = [
  { key: 'mc_min_usd', label: 'MC min (USD)', min: 1000, max: 100000, step: 1000 },
  { key: 'mc_max_usd', label: 'MC max (USD)', min: 5000, max: 500000, step: 1000 },
  { key: 'rsi_min', label: 'RSI min', min: 30, max: 80, step: 1 },
  { key: 'rsi_max', label: 'RSI max', min: 40, max: 95, step: 1 },
  { key: 'volume_mult', label: 'Volume minimal (x rata-rata)', min: 1, max: 10, step: 0.5 },
  { key: 'sl_pct', label: 'Stop loss (%)', min: 3, max: 50, step: 1 },
  { key: 'tp_pct', label: 'Take profit (%)', min: 5, max: 200, step: 1 },
  { key: 'time_stop_min', label: 'Time stop (menit)', min: 5, max: 1440, step: 5 },
  { key: 'size_sol', label: 'Size per trade (SOL)', min: 0.01, max: 1, step: 0.01 },
  { key: 'max_positions', label: 'Maks posisi terbuka', min: 1, max: 10, step: 1 },
  { key: 'screen_interval_min', label: 'Interval screening (menit)', min: 1, max: 120, step: 1 },
];
export function getParamValue(cfg, key) { return cfg?.[key]; }
export function validateParamsPatch(patch, cfg) {
  const errors = [], applied = {};
  for (const [key, raw] of Object.entries(patch || {})) {
    const def = PARAM_DEFS.find((d) => d.key === key);
    if (!def) { errors.push(`${key}: parameter tidak dikenal`); continue; }
    const v = Number(raw);
    if (!Number.isFinite(v)) { errors.push(`${def.label}: bukan angka`); continue; }
    if (v < def.min || v > def.max) { errors.push(`${def.label}: harus ${def.min}-${def.max}`); continue; }
    applied[key] = v;
  }
  const mcMin = applied.mc_min_usd ?? cfg.mc_min_usd, mcMax = applied.mc_max_usd ?? cfg.mc_max_usd;
  if (mcMax <= mcMin) errors.push('MC max harus di atas MC min');
  const rsiMin = applied.rsi_min ?? cfg.rsi_min, rsiMax = applied.rsi_max ?? cfg.rsi_max;
  if (rsiMax <= rsiMin) errors.push('RSI max harus di atas RSI min');
  return { ok: errors.length === 0, errors, applied };
}
export function applyParamsPatch(cfg, patch) {
  const v = validateParamsPatch(patch, cfg);
  if (!v.ok) return v;
  Object.assign(cfg, v.applied);
  return v;
}
