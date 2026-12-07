// Candle 15m GeckoTerminal untuk cek chart tangga — hanya kandidat yang
// lolos filter (maks 8/siklus), jeda antar panggilan, hormati 429:
// sekali retry setelah jeda, gagal -> null (status belum, bukan bersih).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cache = new Map(); // pair -> { at, value }, TTL 5 menit
const CACHE_MS = 5 * 60e3;

export async function fetchCandles15m(pairAddress) {
  if (!pairAddress) return null;
  const hit = cache.get(pairAddress);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/ohlcv/minute?aggregate=15&limit=48`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
      if (r.status === 429) { await sleep(3000); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      const rows = d?.data?.attributes?.ohlcv_list || [];
      // GeckoTerminal: baru -> lama, [ts, o, h, l, c, v]. Balik lama -> baru.
      const value = rows.slice().reverse().map(([ts, o, h, l, c, v]) => ({ ts, o, h, l, c, v }));
      cache.set(pairAddress, { at: Date.now(), value });
      return value;
    } catch (e) {
      if (attempt === 1) { console.log(`[nixon] candle gagal ${String(pairAddress).slice(0, 8)}: ${e.message}`); return null; }
      await sleep(1500);
    }
  }
  return null;
}
