// Discovery token migrasi PumpSwap segar: DexScreener profiles/boosts +
// GeckoTerminal pools dex pumpswap (rotasi halaman, jeda + cache anti-429).
// Hanya mint + pair yang diambil; keputusan play dari candle 5m.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseGeckoPools(data, now = Date.now()) {
  const out = [];
  for (const p of data?.data || []) {
    const a = p.attributes || {};
    const baseId = p.relationships?.base_token?.data?.id || '';
    const mint = baseId.startsWith('solana_') ? baseId.slice('solana_'.length) : null;
    if (!mint || mint === 'So11111111111111111111111111111111111111112') continue;
    out.push({
      mint, pairAddress: a.address || null, name: a.name || '?',
      mcUsd: Number(a.market_cap_usd ?? a.fdv_usd ?? 0),
      pairCreatedAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
      ageDays: a.pool_created_at ? (now - Date.parse(a.pool_created_at)) / 86400e3 : null,
      volumeH24Usd: Number(a.volume_usd?.h24 ?? 0),
    });
  }
  return out;
}

// Layak dipantau: pool PumpSwap segar (episode pullback terjadi jam-jam
// pertama sesudah migrasi). Bukan filter entry — entry dari candle.
export function worthWatching(pool, cfg = {}) {
  const maxAgeH = cfg.pullback_max_age_hours ?? 6;
  if (pool.ageDays == null || pool.ageDays * 24 > maxAgeH) return false;
  if (!(pool.mcUsd > 0)) return false;
  return true;
}

const cache = new Map();
const CACHE_MS = 30 * 60e3;
export async function discoverGecko({ state, cfg, fetchJson }) {
  const maxPage = cfg.pullback_gecko_max_page ?? 10;
  const perCycle = cfg.pullback_gecko_pages_per_cycle ?? 2;
  const delayMs = cfg.pullback_gecko_delay_ms ?? 4000;
  let page = state?.nextGeckoPage || 1;
  const pools = new Map();
  const fetched = [];
  for (let i = 0; i < perCycle; i++) {
    const hit = cache.get(page);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      for (const p of hit.pools) pools.set(p.mint, p);
      fetched.push(`${page}(cache)`);
    } else {
      try {
        const data = await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/dexes/pumpswap/pools?page=${page}`);
        const worthy = parseGeckoPools(data).filter((p) => worthWatching(p, cfg));
        cache.set(page, { at: Date.now(), pools: worthy });
        for (const p of worthy) pools.set(p.mint, p);
        fetched.push(String(page));
      } catch (e) {
        console.log(`[nixon-pullback] discovery gecko halaman ${page} gagal: ${e.message}`);
        fetched.push(`${page}(gagal)`);
      }
      if (i < perCycle - 1) await sleep(delayMs);
    }
    page = page >= maxPage ? 1 : page + 1;
  }
  return { pools, nextGeckoPage: page, fetched };
}
