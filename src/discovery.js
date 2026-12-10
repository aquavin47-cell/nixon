// Discovery token migrasi PumpSwap segar:
// 1) GeckoTerminal new_pools (polling 1-2 menit, filter dex=pumpswap) —
//    token migrasi tertangkap menit-menit pertama, sebelum ATH episode.
// 2) DexScreener profiles/boosts + GeckoTerminal pools dex pumpswap
//    (rotasi halaman, jeda + cache anti-429) sebagai pelengkap.
// Hanya mint + pair yang diambil; keputusan play dari candle 5m.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseGeckoPools(data, now = Date.now()) {
  const out = [];
  for (const p of data?.data || []) {
    const a = p.attributes || {};
    const baseId = p.relationships?.base_token?.data?.id || '';
    const mint = baseId.startsWith('solana_') ? baseId.slice('solana_'.length) : null;
    if (!mint || mint === 'So11111111111111111111111111111111111111112') continue;
    const dexId = p.relationships?.dex?.data?.id || null;
    out.push({
      mint, pairAddress: a.address || null, name: a.name || '?',
      symbol: (a.name || '?').split(' / ')[0],
      dexId, venue: dexId,
      mcUsd: Number(a.market_cap_usd ?? a.fdv_usd ?? 0),
      priceUsd: a.base_token_price_usd ? Number(a.base_token_price_usd) : null,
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

// --- new_pools: sumber utama token migrasi sejak awal ---
// Endpoint berisi semua dex (pump-fun bonding, meteora, dll), 20 pool/
// halaman, urut terbaru. Pool PumpSwap = token baru migrasi.
// Beban API (diagnosis 2026-12-10, candle gagal 10/24): 6 halaman/
// poll tiap 150 dtk (dulu 10) — jendela pool-creation yang tercakup
// ~2 menit dari interval 2,5 menit, cukup karena watchlist cap 120
// sudah penuh dan sinyal median umur ~37 menit; panggilan hematnya
// dialihkan ke cek candle waiting/jendela 10-120 menit. Polling
// antar-siklus adalah SATU-SATUNYA penarik new_pools: discovery
// siklus memakai cacheOnly agar tidak menarik 6 halaman lagi.
// Pacing + backoff 429 global di gerbang src/gecko.js (discovery
// prioritas rendah, tidak menunggu backoff: poll berikut saja);
// backoff lokal persisten di pstate.newPools tetap sebagai rem kedua.
let newPoolsCache = null; // { at, pools: Map }
export async function discoverNewPools({ state, cfg = {}, fetchJson, sleepFn = sleep, now = Date.now(), cacheOnly = false }) {
  const pages = cfg.pullback_new_pools_pages ?? 6;
  const lookbackMs = (cfg.pullback_new_pools_lookback_min ?? 120) * 60000;
  const delayMs = cfg.pullback_new_pools_delay_ms ?? 0;
  const cacheMs = cfg.pullback_new_pools_cache_ms ?? 60000;
  state.newPools ||= { failures: 0, nextAllowedAt: 0, lastPollAt: 0 };
  const st = state.newPools;
  if (cacheOnly) {
    return { pools: newPoolsCache?.pools || new Map(), fetched: ['cache'], cached: true, youngestMin: youngestMin(newPoolsCache?.pools, now) };
  }
  if (now < (st.nextAllowedAt || 0)) {
    return { pools: newPoolsCache?.pools || new Map(), fetched: ['backoff'], backoff: true, youngestMin: youngestMin(newPoolsCache?.pools, now) };
  }
  if (newPoolsCache && now - newPoolsCache.at < cacheMs) {
    return { pools: newPoolsCache.pools, fetched: ['cache'], cached: true, youngestMin: youngestMin(newPoolsCache.pools, now) };
  }
  const pools = new Map();
  const fetched = [];
  for (let page = 1; page <= pages; page++) {
    try {
      const data = await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=${page}&include=dex,base_token`);
      const parsed = parseGeckoPools(data, now);
      for (const p of parsed) {
        if (p.dexId !== 'pumpswap') continue; // hanya migrasi
        if (!worthWatching(p, cfg)) continue;
        if (!pools.has(p.mint)) pools.set(p.mint, p); // dedupe antar halaman
      }
      fetched.push(String(page));
      // Seluruh halaman lebih tua dari lookback: berhenti, hemat kuota.
      const created = parsed.map((p) => p.pairCreatedAt).filter(Boolean);
      if (created.length && Math.max(...created) < now - lookbackMs) break;
    } catch (e) {
      const status = e.status ?? Number(String(e.message).match(/^(\d{3})\b/)?.[1]);
      if (status === 429) {
        st.failures = (st.failures || 0) + 1;
        const retryMs = e.retryAfterSec ? e.retryAfterSec * 1000 : null;
        const backoffMs = retryMs ?? Math.min(300000, 30000 * 2 ** (st.failures - 1));
        st.nextAllowedAt = now + backoffMs;
        fetched.push(`${page}(429, backoff ${Math.round(backoffMs / 1000)} dtk)`);
        console.log(`[nixon-pullback] discovery new_pools 429 halaman ${page}: backoff ${Math.round(backoffMs / 1000)} detik`);
        break; // jangan hantam lagi siklus ini
      }
      console.log(`[nixon-pullback] discovery new_pools halaman ${page} gagal: ${e.message}`);
      fetched.push(`${page}(gagal)`);
    }
    if (page < pages) await sleepFn(delayMs);
  }
  st.lastPollAt = now;
  if (fetched.some((f) => /^\d+$/.test(f))) {
    st.failures = 0; st.nextAllowedAt = 0;
    newPoolsCache = { at: now, pools };
  }
  return { pools, fetched, youngestMin: youngestMin(pools, now) };
}
function youngestMin(pools, now) {
  if (!pools?.size) return null;
  const ages = [...pools.values()].map((p) => p.pairCreatedAt).filter(Boolean);
  return ages.length ? Math.max(0, (now - Math.max(...ages)) / 60000) : null;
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
