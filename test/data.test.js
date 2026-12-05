// nixon/test/data.test.js — unit check sumber candle CoinGecko vs GeckoTerminal.
// Tanpa framework, tanpa network: fetcher diganti stub yang merekam URL + header.
// Dijalankan: npm test (node test/data.test.js).
import assert from 'node:assert/strict';
import { DataFeed, normalizeCandles } from '../src/data.js';
import { loadConfig } from '../src/config.js';

// Stub fetcher: merekam tiap fetchJson, mengembalikan respons canned.
class StubFetcher {
  constructor() {
    this.calls = [];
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
      return { solana: { usd: 60 } };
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

await check('tanpa key: harga SOL tanpa header key', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(baseCfg, stub);
  assert.equal(await feed.getSolUsd(), 60);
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

await check('dengan key: harga SOL memakai header key', async () => {
  const stub = new StubFetcher();
  const feed = new DataFeed(cfgWithKey('TESTKEY123'), stub);
  assert.equal(await feed.getSolUsd(), 60);
  assert.equal(stub.calls[0].headers['x-cg-demo-api-key'], 'TESTKEY123');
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
