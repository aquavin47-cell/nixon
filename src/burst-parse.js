// Parsing trade dari log + getTransaction jsonParsed.
// Log hanya untuk klasifikasi cepat Buy/Sell; mint/jumlah/harga dari delta saldo.
export const PUMP_FUN = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_SWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export const WSOL = 'So11111111111111111111111111111111111111112';

// Default pump.fun saja (decode log, tanpa fetch) supaya CPU ringan.
// PumpSwap fetch hanya bila env BURST_PUMPSWAP_FETCH=1/true/yes/on
// atau config burst_pumpswap_fetch=true; env menang atas config.
export function pumpswapFetchEnabled(env = {}, cfg = {}) {
  const v = env.BURST_PUMPSWAP_FETCH;
  if (v !== undefined && v !== '') return /^(1|true|yes|on)$/i.test(String(v).trim());
  return cfg.burst_pumpswap_fetch === true;
}

// Batas antrean fetch PumpSwap, di-clamp supaya config longgar tidak
// membengkakkan CPU/memori VPS kecil.
export function queueLimits(cfg = {}) {
  const clamp = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : d));
  return {
    maxInFlight: clamp(cfg.burst_max_in_flight, 4, 1, 8),
    maxQueue: clamp(cfg.burst_max_queue, 100, 10, 200),
    staleMs: clamp(cfg.burst_fetch_stale_ms, 2000, 500, 4000),
  };
}

export function classifyLogs(logs = []) {
  const text = logs.join('\n');
  if (/Instruction:\s*Buy/.test(text)) return 'buy';
  if (/Instruction:\s*Sell/.test(text)) return 'sell';
  return null;
}

export function parseTrade(tx, hintSide) {
  if (!tx?.meta || tx.meta.err) return null;
  const keys = tx.transaction.message.accountKeys.map(k => k.pubkey || k);
  const pre = new Map(), post = new Map();
  for (const b of tx.meta.preTokenBalances || []) pre.set(`${b.owner}|${b.mint}`, b);
  for (const b of tx.meta.postTokenBalances || []) post.set(`${b.owner}|${b.mint}`, b);
  let best = null;
  for (const key of new Set([...pre.keys(), ...post.keys()])) {
    const [owner, mint] = key.split('|');
    if (mint === WSOL) continue;
    const a = Number(pre.get(key)?.uiTokenAmount?.uiAmount || 0);
    const b = Number(post.get(key)?.uiTokenAmount?.uiAmount || 0);
    const delta = b - a;
    if (!delta) continue;
    if (!best || Math.abs(delta) > Math.abs(best.tokenDelta)) best = { owner, mint, tokenDelta: delta };
  }
  if (!best) return null;
  const idx = keys.indexOf(best.owner);
  let solDelta = idx >= 0 ? ((tx.meta.postBalances[idx] - tx.meta.preBalances[idx]) / 1e9) : 0;
  // WSOL delta pemilik yang sama lebih akurat bila ada (PumpSwap).
  const wPre = Number(pre.get(`${best.owner}|${WSOL}`)?.uiTokenAmount?.uiAmount || 0);
  const wPost = Number(post.get(`${best.owner}|${WSOL}`)?.uiTokenAmount?.uiAmount || 0);
  if (wPre || wPost) solDelta = wPost - wPre;
  const side = best.tokenDelta > 0 ? 'buy' : 'sell';
  if (hintSide && side !== hintSide) { /* delta saldo yang menang */ }
  const sol = Math.abs(solDelta);
  const tokens = Math.abs(best.tokenDelta);
  if (!sol || !tokens) return null;
  return {
    mint: best.mint, owner: best.owner, side, sol, tokens,
    priceSol: sol / tokens, slot: tx.slot,
    blockTime: tx.blockTime ? tx.blockTime * 1000 : null,
    signature: tx.transaction.signatures?.[0] || null,
  };
}
