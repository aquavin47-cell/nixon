import assert from 'node:assert';
import { parseGeckoPools, geckoWorthRegistry, filterFailures, funnelLog, discoverGecko } from '../src/discovery.js';

const cfg = { mc_min_usd: 6000, mc_max_usd: 15000, age_min_days: 1, age_max_days: 4, min_volume_h24_usd: 500, gecko_pages_per_cycle: 2, gecko_max_page: 10, gecko_delay_ms: 0 };
let n = 0; const ok = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

const now = Date.parse('2026-12-08T00:00:00Z');
const pool = (mint, mc, ageDays, vol) => ({
  attributes: { address: 'Pair' + mint, name: mint + ' / SOL', fdv_usd: String(mc), market_cap_usd: null, pool_created_at: new Date(now - ageDays * 86400e3).toISOString(), volume_usd: { h24: String(vol) } },
  relationships: { base_token: { data: { id: 'solana_' + mint } } },
});

ok('parse pool gecko: mint, MC, umur, volume', () => {
  const [p] = parseGeckoPools({ data: [pool('PinuMintpump', 11000, 1.5, 67000)] }, now);
  assert.equal(p.mint, 'PinuMintpump'); assert.equal(p.mcUsd, 11000);
  assert.ok(Math.abs(p.ageDays - 1.5) < 0.01); assert.equal(p.volumeH24Usd, 67000);
});
ok('prefilter registry: buang umur >6 hari dan MC >200K', () => {
  assert.equal(geckoWorthRegistry({ ageDays: 1.5, mcUsd: 11000 }), true);
  assert.equal(geckoWorthRegistry({ ageDays: 30, mcUsd: 11000 }), false);
  assert.equal(geckoWorthRegistry({ ageDays: 2, mcUsd: 900000 }), false);
  assert.equal(geckoWorthRegistry({ ageDays: null, mcUsd: 11000 }), false);
});
ok('sebab gagal filter per token', () => {
  const good = { venue: 'pumpswap', mcUsd: 11000, ageDays: 1.5, volumeH24Usd: 67000, links: [{ type: 'twitter', url: 'https://x.com/pinu' }] };
  assert.deepEqual(filterFailures(good, cfg), []);
  assert.deepEqual(filterFailures({ ...good, venue: 'pumpfun', mcUsd: 900, ageDays: 0.2, volumeH24Usd: 10, links: [] }, cfg),
    ['venue', 'mc', 'umur', 'volume', 'sosial']);
});
ok('funnel menghitung per sebab', () => {
  const good = { venue: 'pumpswap', mcUsd: 11000, ageDays: 1.5, volumeH24Usd: 67000, links: [{ type: 'telegram', url: 'https://t.me/x' }] };
  const bad = { ...good, mcUsd: 50000, ageDays: 0.5 };
  const f = funnelLog([good, bad], cfg);
  assert.equal(f.pass, 1); assert.equal(f.counts.mc, 1); assert.equal(f.counts.umur, 1); assert.equal(f.counts.venue, 0);
});
ok('rotasi halaman gecko + prefilter', async () => {
  const pages = { 9: { data: [pool('Aaaapump', 11000, 1.5, 67000), pool('Oldpump', 11000, 30, 67000)] }, 10: { data: [pool('Bbbbpump', 9000, 2, 1000)] } };
  const fetchJson = async (url) => pages[Number(url.split('page=')[1])];
  const r = await discoverGecko({ state: { nextGeckoPage: 9 }, cfg, fetchJson });
  assert.deepEqual([...r.mints.keys()].sort(), ['Aaaapump', 'Bbbbpump']);
  assert.equal(r.nextGeckoPage, 1); // wrap setelah halaman 10
});
console.log(`discovery test: ${n} check lolos`);
