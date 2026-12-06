// nixon/test/data.test.js — unit check sumber candle CoinGecko vs GeckoTerminal,
// harga SOL via DexScreener (hemat kredit) + pre-filter m5.
// Tanpa framework, tanpa network: fetcher diganti stub yang merekam URL + header.
// Dijalankan: npm test (node test/data.test.js).
import assert from 'node:assert/strict';
import { DataFeed, TokenRegistry, normalizeCandles, prefilterClassify, pickPair, WSOL_MINT } from '../src/data.js';
import { loadConfig } from '../src/config.js';

// Stub fetcher: merekam tiap fetchJson, mengembalikan respons canned.
class StubFetcher {
  constructor({ dexEmpty = false } = {}) {
    this.calls = [];
    this.dexEmpty = dexEmpty;
  }

  async fetchJson(url, label, headers = {}) {
    this.calls.push({ url, label, headers });
    if (url.includes('/ohlcv/')) {
      return { data: { attributes: { ohlcv_list: [[1700000000, 1, 1.1, 0.9, 1.05, 100]] } } };
    }
    if (url.includes('trending_pools')) {
      return { data: [{ id: 'solana_pool1' }] };
    }
    if (url.includes('simple/price')) {
      return { solana: { usd: 61 } };
    }
    if (url.includes('token-boosts')) {
      return [
        { chainId: 'solana', tokenAddress: 'BOOSTMINT' },
        { chainId: 'ethereum', tokenAddress: 'BUKANMINT' },
      ];
    }
    if (url.includes('token-profiles')) {
      return [{ chainId: 'solana', tokenAddress: 'PROFILEMINT' }];
    }
    if (url.includes('/tokens/v1/solana/')) {
      if (this.dexEmpty) return [];
      // Batch DexScreener: array pair. WSOL untuk harga SOL; HOTMINT/COLDMINT
      // untuk pre-filter (HOTMINT punya dua pair — yang cocok poolAddress
      // harus menang walau likuiditasnya lebih kecil). TRENDMINT: m5 kecil
      // tapi h1 kuat (calon jalur trend).
      return [
        { dexId: 'orca', pairAddress: 'wsolpool', baseToken: { address: WSOL_MINT }, priceUsd: '60', liquidity: { usd: 1000 } },
        { dexId: 'raydium', pairAddress: 'wsolpool2', baseToken: { address: WSOL_MINT }, priceUsd: '59', liquidity: { usd: 500 } },
        { dexId: 'pumpswap', pairAddress: 'hotpool', baseToken: { address: 'HOTMINT' }, priceUsd: '0.001', priceChange: { m5: 18.5, h1: 40 }, marketCap: 20000, liquidity: { usd: 100 } },
        { dexId: 'raydium', pairAddress: 'hotpool-lain', baseToken: { address: 'HOTMINT' }, priceUsd: '0.001', priceChange: { m5: 1, h1: 2 }, marketCap: 20000, liquidity: { usd: 99999 } },
        { dexId: 'pumpfun', pairAddress: 'coldpool', baseToken: { address: 'COLDMINT' }, priceUsd: '0.002', priceChange: { m5: 2.5, h1: 5 }, marketCap: 15000, liquidity: { usd: 100 } },
        { dexId: 'pumpswap', pairAddress: 'trendpool', baseToken: { address: 'TRENDMINT' }, priceUsd: '0.004', priceChange: { m5: 1.5, h1: 35 }, marketCap: 30000, liquidity: { usd: 100 } },
        { dexId: 'pumpfun', pairAddress: 'nodatapool', baseToken: { address: 'NODATAMINT' }, priceUsd: '0.003', liquidity: { usd: 100 } },
      ];
    }
    return {};
  }
}

let n = 0;
function check(name, fn) {
  n += 1;
  const r = fn();
  if (r && typeof r.then === 'function') return r.then(() => console.log(`  ok ${n}. ${name}`));
  console.log(`  ok ${n}. ${name}`);
}

const baseCfg = loadConfig();
baseCfg.data.coingecko_api_key = '';

function cfgWithKey(key) {
  const c = JSON.parse(JSON.stringify(baseCfg));
  c.data.coingecko_api_key = key;
  return c;
}

// --- normalizeCandles (bentuk respons sama di kedua sumber) ---
check('normalizeCandles: 1 candle -> t dalam ms, diurutkan', () => {
  const out = normalizeCandles([[1700000060, 2, 2, 2, 2, 5], [1700000000, 1, 1, 1, 1, 10]]);
  assert.equal(out.length, 2);
  assert.equal(out[0].t, 1700000000000);
  assert.equal(out[1].c, 2);
});

// --- tanpa key: GeckoTerminal keyless, tanpa header ---
await check('tanpa key: candle lewat geckoterminal, tanpa header key', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(baseCfg, stub);
  const candles = await feed.getMinuteCandles('pool12345678', 5);
  assert.equal(candles.length, 1);
  assert.ok(stub.calls[0].url.startsWith('https://api.geckoterminal.com/api/v2/networks/solana/pools/pool12345678/ohlcv/minute'));
  assert.equal(stub.calls[0].headers['x-cg-demo-api-key'], undefined);
  assert.equal(feed.onchainSource().startsWith('geckoterminal'), true);
});

await check('tanpa key: trending lewat geckoterminal', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(baseCfg, stub);
  const pools = await feed.getTrendingPools();
  assert.equal(pools.length, 1);
  assert.ok(stub.calls[0].url.startsWith('https://api.geckoterminal.com/api/v2/networks/solana/trending_pools'));
});

await check('tanpa key: harga SOL via DexScreener (gratis), tanpa header key', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(baseCfg, stub);
  assert.equal(await feed.getSolUsd(), 60);
  assert.ok(stub.calls[0].url.includes('dexscreener.com/tokens/v1/solana/'));
  assert.equal(stub.calls[0].headers['x-cg-demo-api-key'], undefined);
});

// --- dengan key: CoinGecko On-chain API + header ---
await check('dengan key: candle lewat api.coingecko.com/api/v3/onchain + header', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(cfgWithKey('TESTKEY123'), stub);
  const candles = await feed.getMinuteCandles('pool12345678', 5);
  assert.equal(candles.length, 1);
  assert.ok(stub.calls[0].url.startsWith('https://api.coingecko.com/api/v3/onchain/networks/solana/pools/pool12345678/ohlcv/minute'));
  assert.equal(stub.calls[0].headers['x-cg-demo-api-key'], 'TESTKEY123');
  assert.ok(feed.onchainSource().startsWith('coingecko-onchain'));
});

await check('dengan key: trending lewat onchain + header', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(cfgWithKey('TESTKEY123'), stub);
  const pools = await feed.getTrendingPools();
  assert.equal(pools.length, 1);
  assert.ok(stub.calls[0].url.startsWith('https://api.coingecko.com/api/v3/onchain/networks/solana/trending_pools'));
  assert.equal(stub.calls[0].headers['x-cg-demo-api-key'], 'TESTKEY123');
});

await check('dengan key: harga SOL tetap via DexScreener (hemat kredit, tanpa header)', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(cfgWithKey('TESTKEY123'), stub);
  assert.equal(await feed.getSolUsd(), 60);
  assert.ok(stub.calls[0].url.includes('dexscreener.com/tokens/v1/solana/'));
  assert.equal(stub.calls[0].headers['x-cg-demo-api-key'], undefined);
});

await check('harga SOL: DexScreener kosong -> fallback CoinGecko simple/price + header', async () => {
  const stub = new StubFetcher({ dexEmpty: true });
  const feed = new DataFeed(cfgWithKey('TESTKEY123'), stub);
  assert.equal(await feed.getSolUsd(), 61);
  const cg = stub.calls.find((c) => c.url.includes('simple/price'));
  assert.ok(cg, 'fallback CoinGecko tidak dipanggil');
  assert.equal(cg.headers['x-cg-demo-api-key'], 'TESTKEY123');
});

// --- pre-filter hemat kredit ---
check('prefilterClassify: m5 tinggi -> spike, h1 kuat m5 hijau -> trend', () => {
  assert.equal(prefilterClassify({ m5: 18.5, h1: 40 }, baseCfg), 'spike');
  assert.equal(prefilterClassify({ m5: 12, h1: 0 }, baseCfg), 'spike');
  assert.equal(prefilterClassify({ m5: 1.5, h1: 35 }, baseCfg), 'trend');
  assert.equal(prefilterClassify({ m5: 0, h1: 25 }, baseCfg), 'trend');
});

check('prefilterClassify: dingin / data hilang -> null (hemat kredit)', () => {
  assert.equal(prefilterClassify({ m5: 2.5, h1: 5 }, baseCfg), null);
  assert.equal(prefilterClassify({ m5: -3, h1: 40 }, baseCfg), null);
  assert.equal(prefilterClassify({ m5: null, h1: null }, baseCfg), null);
  assert.equal(prefilterClassify(null, baseCfg), null);
});

check('pickPair: pairAddress pool candle menang atas likuiditas', () => {
  const pairs = [
    { dexId: 'raydium', pairAddress: 'lain', liquidity: { usd: 99999 } },
    { dexId: 'pumpswap', pairAddress: 'poolku', liquidity: { usd: 10 } },
  ];
  assert.equal(pickPair(pairs, 'poolku').pairAddress, 'poolku');
  assert.equal(pickPair(pairs, 'tidak-ada').dexId, 'pumpswap');
  assert.equal(pickPair([], 'poolku'), null);
});

await check('getPrefilterData: batch DexScreener -> peta m5/h1/MC per mint', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(baseCfg, stub);
  const data = await feed.getPrefilterData([
    { mint: 'HOTMINT', poolAddress: 'hotpool' },
    { mint: 'COLDMINT', poolAddress: 'coldpool' },
    { mint: 'TRENDMINT', poolAddress: 'trendpool' },
    { mint: 'NODATAMINT', poolAddress: 'nodatapool' },
    { mint: 'HILANGMINT', poolAddress: 'hilangpool' },
  ]);
  assert.equal(data.get('HOTMINT').m5, 18.5);
  assert.equal(data.get('HOTMINT').marketCap, 20000);
  assert.equal(data.get('COLDMINT').m5, 2.5);
  assert.equal(data.get('TRENDMINT').h1, 35);
  assert.equal(data.get('NODATAMINT').m5, null);
  assert.equal(data.get('HILANGMINT').m5, null);
  assert.equal(stub.calls.length, 1);
  assert.ok(stub.calls[0].url.includes('/tokens/v1/solana/HOTMINT,COLDMINT,TRENDMINT,NODATAMINT,HILANGMINT'));
});

await check('discovery DexScreener: boosts + profiles, hanya Solana', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(baseCfg, stub);
  const mints = await feed.getDiscoveryMints();
  assert.deepEqual(mints, ['BOOSTMINT', 'PROFILEMINT']);
});

await check('trending halaman 2: parameter page diteruskan', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(cfgWithKey('TESTKEY123'), stub);
  await feed.getTrendingPools(2);
  assert.ok(stub.calls[0].url.includes('trending_pools?page=2'));
});

check('registry prune: token basi dibuang, berposisi dilindungi', () => {
  const reg = new TokenRegistry();
  reg.upsert({ mint: 'SEGAR', symbol: 'SEGAR' });
  reg.upsert({ mint: 'BASI', symbol: 'BASI' });
  reg.upsert({ mint: 'POSISI', symbol: 'POSISI' });
  const old = Date.now() - 13 * 3600 * 1000;
  reg.get('BASI').lastSeenAt = old;
  reg.get('POSISI').lastSeenAt = old;
  reg.prune(new Set(['POSISI']));
  assert.ok(reg.get('SEGAR'));
  assert.equal(reg.get('BASI'), undefined);
  assert.ok(reg.get('POSISI'));
});

// --- config: key dibaca dari env COINGECKO_API_KEY ---
check('config: COINGECKO_API_KEY dari env masuk ke cfg.data', () => {
  process.env.COINGECKO_API_KEY = 'ENVKEY999';
  const c = loadConfig();
  assert.equal(c.data.coingecko_api_key, 'ENVKEY999');
  delete process.env.COINGECKO_API_KEY;
  assert.equal(loadConfig().data.coingecko_api_key, '');
});

console.log(`\nDATA TEST: ${n} check lolos.`);
