// Discovery tambahan + diagnosis funnel filter.
// GeckoTerminal pools dex pumpswap: halaman 1-10 (gratis; >10 kena 401),
// urutan reserve — halaman dalam memuat pool MC kecil sekelas band ebook
// yang tidak muncul di boosts/profiles DexScreener. Rotasi 2 halaman per
// siklus + jeda + cache agar tidak 429 (terukur: 5 halaman @1,5dtk = 429).
import { socialsOf } from './screen.js';

export function parseGeckoPools(data, now = Date.now()) {
  const out = [];
  for (const p of data?.data || []) {
    const a = p.attributes || {};
    const baseId = p.relationships?.base_token?.data?.id || '';
    const mint = baseId.startsWith('solana_') ? baseId.slice('solana_'.length) : null;
    if (!mint || mint === 'So11111111111111111111111111111111111111112') continue;
    const mcUsd = Number(a.market_cap_usd ?? a.fdv_usd ?? 0);
    const ageDays = a.pool_created_at ? (now - Date.parse(a.pool_created_at)) / 86400e3 : null;
    out.push({
      mint, pairAddress: a.address || null, name: a.name || '?',
      mcUsd, ageDays, volumeH24Usd: Number(a.volume_usd?.h24 ?? 0),
    });
  }
  return out;
}

// Prefilter longgar sebelum masuk registry (BUKAN filter ebook): buang pool
// yang mustahil masuk band dalam masa registry 6 hari — umur >6 hari atau
// MC >$200K (dip ke $15K dari sana bukan setup ebook). Sisanya dicek ulang
// tiap siklus oleh filter ebook yang tidak berubah.
export function geckoWorthRegistry(pool) {
  if (pool.ageDays == null || pool.ageDays > 6) return false;
  if (!(pool.mcUsd > 0) || pool.mcUsd > 200000) return false;
  return true;
}

// Sebab gagal filter ebook per token (untuk log funnel).
export function filterFailures(t, cfg) {
  const fails = [];
  if (t.venue !== 'pumpswap') fails.push('venue');
  if (!(t.mcUsd >= cfg.mc_min_usd && t.mcUsd <= cfg.mc_max_usd)) fails.push('mc');
  if (t.ageDays == null || t.ageDays < cfg.age_min_days || t.ageDays > cfg.age_max_days) fails.push('umur');
  if (!(t.volumeH24Usd >= cfg.min_volume_h24_usd)) fails.push('volume');
  const s = socialsOf(t);
  if (!s.x && !s.telegram && !s.website) fails.push('sosial');
  return fails;
}

export function funnelLog(tokens, cfg) {
  const counts = { venue: 0, mc: 0, umur: 0, volume: 0, sosial: 0 };
  let pass = 0;
  for (const t of tokens) {
    const fails = filterFailures(t, cfg);
    if (!fails.length) pass++;
    for (const f of fails) counts[f]++;
  }
  return { pass, counts };
}

const cache = new Map(); // page -> { at, mints }
const CACHE_MS = 30 * 60e3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Ambil `pagesPerCycle` halaman berikutnya (rotasi persisten via state
// yang dikembalikan), kembalikan mint yang layak registry.
export async function discoverGecko({ state, cfg, fetchJson }) {
  const maxPage = cfg.gecko_max_page ?? 10;
  const perCycle = cfg.gecko_pages_per_cycle ?? 2;
  const delayMs = cfg.gecko_delay_ms ?? 4000;
  let page = state?.nextGeckoPage || 1;
  const mints = new Map();
  const fetched = [];
  for (let i = 0; i < perCycle; i++) {
    const hit = cache.get(page);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      for (const m of hit.mints) mints.set(m, { description: '', links: [] });
      fetched.push(`${page}(cache)`);
    } else {
      try {
        const data = await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/dexes/pumpswap/pools?page=${page}`);
        const worthy = parseGeckoPools(data).filter(geckoWorthRegistry).map((p) => p.mint);
        cache.set(page, { at: Date.now(), mints: worthy });
        for (const m of worthy) mints.set(m, { description: '', links: [] });
        fetched.push(String(page));
      } catch (e) {
        console.log(`[nixon] discovery gecko halaman ${page} gagal: ${e.message}`);
        fetched.push(`${page}(gagal)`);
      }
      if (i < perCycle - 1) await sleep(delayMs);
    }
    page = page >= maxPage ? 1 : page + 1;
  }
  return { mints, nextGeckoPage: page, fetched };
}
