// nixon/test/data.test.js — unit check sumber candle CoinGecko vs GeckoTerminal,
// harga SOL via DexScreener (hemat kredit) + pre-filter m5.
// Tanpa framework, tanpa network: fetcher diganti stub yang merekam URL + header.
// Dijalankan: npm test (node test/data.test.js).
import assert from 'node:assert/strict';
import { DataFeed, normalizeCandles, prefilterHot, pickPair, WSOL_MINT } from '../src/data.js';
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
    if (url.includes('/tokens/v1/solana/')) {
      if (this.dexEmpty) return [];
      // Batch DexScreener: array pair. WSOL untuk harga SOL; HOTMINT/COLDMINT
      // untuk pre-filter (HOTMINT punya dua pair — yang cocok poolAddress
      // harus menang walau likuiditasnya lebih kecil).
      return [
        { dexId: 'orca', pairAddress: 'wsolpool', baseToken: { address: WSOL_MINT }, priceUsd: '60', liquidity: { usd: 1000 } },
        { dexId: 'raydium', pairAddress: 'wsolpool2', baseToken: { address: WSOL_MINT }, priceUsd: '59', liquidity: { usd: 500 } },
        { dexId: 'pumpswap', pairAddress: 'hotpool', baseToken: { address: 'HOTMINT' }, priceUsd: '0.001', priceChange: { m5: 18.5 }, liquidity: { usd: 100 } },
        { dexId: 'raydium', pairAddress: 'hotpool-lain', baseToken: { address: 'HOTMINT' }, priceUsd: '0.001', priceChange: { m5: 1 }, liquidity: { usd: 99999 } },
        { dexId: 'pumpfun', pairAddress: 'coldpool', baseToken: { address: 'COLDMINT' }, priceUsd: '0.002', priceChange: { m5: 2.5 }, liquidity: { usd: 100 } },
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
check('prefilterHot: m5 di atas ambang -> panas, di bawah -> dingin', () => {
  assert.equal(prefilterHot(18.5, 12), true);
  assert.equal(prefilterHot(12, 12), true);
  assert.equal(prefilterHot(2.5, 12), false);
  assert.equal(prefilterHot(-5, 12), false);
});

check('prefilterHot: data hilang/tidak valid -> dingin (hemat kredit)', () => {
  assert.equal(prefilterHot(null, 12), false);
  assert.equal(prefilterHot(undefined, 12), false);
  assert.equal(prefilterHot(NaN, 12), false);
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

await check('getPrefilterM5: batch DexScreener -> peta m5 per mint', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(baseCfg, stub);
  const m5 = await feed.getPrefilterM5([
    { mint: 'HOTMINT', poolAddress: 'hotpool' },
    { mint: 'COLDMINT', poolAddress: 'coldpool' },
    { mint: 'NODATAMINT', poolAddress: 'nodatapool' },
    { mint: 'HILANGMINT', poolAddress: 'hilangpool' },
  ]);
  assert.equal(m5.get('HOTMINT'), 18.5);
  assert.equal(m5.get('COLDMINT'), 2.5);
  assert.equal(m5.get('NODATAMINT'), null);
  assert.equal(m5.get('HILANGMINT'), null);
  assert.equal(stub.calls.length, 1);
  assert.ok(stub.calls[0].url.includes('/tokens/v1/solana/HOTMINT,COLDMINT,NODATAMINT,HILANGMINT'));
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
