// nixon/src/data.js — feed data: DexScreener (screening + pre-filter +
// harga SOL, gratis tanpa kuota) + OHLCV candle menit.
// Candle diambil lewat CoinGecko On-chain API bila COINGECKO_API_KEY diisi
// (Demo key gratis, 100 req/mnt, 10.000 kredit/bulan, header
// x-cg-demo-api-key), atau lewat GeckoTerminal keyless bila kosong
// (~10 req/mnt per IP bersama — rawan 429).
// Hemat kredit: candle CoinGecko hanya diambil untuk token "panas"
// (pre-filter DexScreener, lihat prefilterHot) dan token berposisi terbuka;
// harga SOL dari DexScreener. Aturan: pace antar request, backoff
// eksponensial saat 429/5xx, jangan dihantam.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class RateLimitedFetcher {
  constructor({ paceMs = 2200, maxRetries = 3 } = {}) {
    this.paceMs = paceMs;
    this.maxRetries = maxRetries;
    this.lastAt = 0;
  }

  async fetchJson(url, label = 'fetch', extraHeaders = {}) {
    let delay = 1000;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const wait = this.paceMs - (Date.now() - this.lastAt);
      if (wait > 0) await sleep(wait);
      this.lastAt = Date.now();
      let res;
      try {
        res = await fetch(url, {
          headers: { 'User-Agent': 'nixon/0.1 (paper bot; contact: local)', Accept: 'application/json', ...extraHeaders },
          signal: AbortSignal.timeout(20000),
        });
      } catch (e) {
        if (attempt === this.maxRetries) throw new Error(`${label}: network gagal (${e.message})`);
        await sleep(delay);
        delay *= 2;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        if (attempt === this.maxRetries) {
          throw new Error(`${label}: HTTP ${res.status} setelah ${this.maxRetries + 1} percobaan`);
        }
        await sleep(delay);
        delay *= 2;
        continue;
      }
      if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
      return res.json();
    }
    throw new Error(`${label}: gagal (tidak tercapai)`);
  }
}

// Candle menit GeckoTerminal: [timestamp, open, high, low, close, volumeUsd]
export function normalizeCandles(ohlcvList) {
  if (!Array.isArray(ohlcvList)) return [];
  return ohlcvList
    .map((c) => ({
      t: c[0] * 1000,
      o: Number(c[1]),
      h: Number(c[2]),
      l: Number(c[3]),
      c: Number(c[4]),
      v: Number(c[5]),
    }))
    .filter((c) => Number.isFinite(c.c) && c.c > 0)
    .sort((a, b) => a.t - b.t);
}

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

// Pre-filter hemat kredit: token dianggap "panas" (layak diambil candle-nya
// lewat CoinGecko) bila perubahan harga rolling 5 menit DexScreener sudah
// mencapai ambang saring. Data hilang/tidak valid -> dingin (lewati siklus
// ini, hemat kredit); saat benar-benar panas, satu fetch candle membawa
// 300 menit riwayat sekaligus, jadi tidak ada baseline yang hilang.
export function prefilterHot(m5Pct, thresholdPct) {
  return Number.isFinite(m5Pct) && m5Pct >= thresholdPct;
}

// Pilih pair DexScreener yang mewakili token: utamakan pairAddress yang sama
// dengan pool candle, lalu PumpSwap, lalu pump.fun, terakhir likuiditas terbesar.
export function pickPair(pairs, poolAddress) {
  if (!Array.isArray(pairs) || !pairs.length) return null;
  return (
    pairs.find((p) => p?.pairAddress && p.pairAddress === poolAddress) ||
    pairs.find((p) => p?.dexId === 'pumpswap') ||
    pairs.find((p) => p?.dexId === 'pumpfun') ||
    [...pairs].sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0] ||
    null
  );
}

export class TokenRegistry {
  constructor(maxCandles = 400) {
    this.tokens = new Map(); // mint -> token
    this.maxCandles = maxCandles;
  }

  upsert(info) {
    const prev = this.tokens.get(info.mint) || { candles: [] };
    const t = { ...prev, ...info };
    if (!Array.isArray(t.candles)) t.candles = [];
    this.tokens.set(info.mint, t);
    return t;
  }

  get(mint) {
    return this.tokens.get(mint);
  }

  all() {
    return [...this.tokens.values()];
  }

  pushCandles(mint, candles) {
    const t = this.tokens.get(mint);
    if (!t) return;
    const byT = new Map(t.candles.map((c) => [c.t, c]));
    for (const c of candles) byT.set(c.t, c);
    t.candles = [...byT.values()].sort((a, b) => a.t - b.t).slice(-this.maxCandles);
    t.lastCandleAt = t.candles.length ? t.candles[t.candles.length - 1].t : null;
  }

  prune(maxAgeMs = 24 * 3600 * 1000) {
    const now = Date.now();
    for (const [mint, t] of this.tokens) {
      if (t.lastCandleAt && now - t.lastCandleAt > maxAgeMs) this.tokens.delete(mint);
    }
  }
}

export class DataFeed {
  constructor(cfg, fetcher = new RateLimitedFetcher({ paceMs: cfg.data.request_pace_ms })) {
    this.cfg = cfg;
    this.fetcher = fetcher;
    this.registry = new TokenRegistry(cfg.data.max_candles);
    this.solUsd = cfg.data.sol_usd_fallback;
    this.solUsdAt = 0;
    this.isMock = false;
  }

  // Sumber candle/trending: CoinGecko On-chain API bila Demo key diisi
  // (base dari coingecko_base + /onchain, header x-cg-demo-api-key),
  // atau GeckoTerminal keyless bila kosong. Respons keduanya berbentuk sama
  // (data.attributes.ohlcv_list), jadi normalizeCandles tidak berubah.
  onchainBase() {
    return this.cfg.data.coingecko_api_key
      ? `${this.cfg.data.coingecko_base}/onchain`
      : this.cfg.data.geckoterminal_base;
  }

  onchainHeaders() {
    return this.cfg.data.coingecko_api_key
      ? { 'x-cg-demo-api-key': this.cfg.data.coingecko_api_key }
      : {};
  }

  onchainSource() {
    return this.cfg.data.coingecko_api_key
      ? 'coingecko-onchain (Demo key, 100 req/mnt)'
      : 'geckoterminal keyless (~10 req/mnt/IP bersama)';
  }

  // Harga SOL/USD (cache 60 dtk). Utama DexScreener (gratis, tanpa kuota):
  // pair WSOL likuiditas terbesar. Fallback CoinGecko simple/price
  // (1 kredit — hanya bila DexScreener gagal), lalu harga terakhir/default.
  async getSolUsd() {
    if (Date.now() - this.solUsdAt < 60_000) return this.solUsd;
    try {
      const byMint = await this.getPairsBatch([WSOL_MINT]);
      const cand = (byMint.get(WSOL_MINT) || [])
        .filter((p) => p?.baseToken?.address === WSOL_MINT)
        .sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0));
      const p = Number(cand[0]?.priceUsd);
      if (Number.isFinite(p) && p > 0) {
        this.solUsd = p;
        this.solUsdAt = Date.now();
        return this.solUsd;
      }
    } catch {
      // lanjut ke fallback CoinGecko di bawah.
    }
    try {
      const j = await this.fetcher.fetchJson(
        `${this.cfg.data.coingecko_base}/simple/price?ids=solana&vs_currencies=usd`,
        'coingecko sol price',
        this.onchainHeaders(),
      );
      const p = j?.solana?.usd;
      if (Number.isFinite(p) && p > 0) {
        this.solUsd = p;
        this.solUsdAt = Date.now();
      }
    } catch {
      // fallback ke harga terakhir / default — jangan matikan bot karena harga SOL.
    }
    return this.solUsd;
  }

  // DexScreener batch: pair untuk banyak mint sekaligus (maks 30 mint/call,
  // gratis tanpa kuota). Mengembalikan Map mint -> array pair (baseToken=mint).
  async getPairsBatch(mints) {
    const out = new Map();
    const uniq = [...new Set((mints || []).filter(Boolean))];
    for (let i = 0; i < uniq.length; i += 30) {
      const chunk = uniq.slice(i, i + 30);
      const j = await this.fetcher.fetchJson(
        `${this.cfg.data.dexscreener_base}/tokens/v1/solana/${chunk.join(',')}`,
        `dexscreener batch ${chunk.length} mint`,
      );
      const pairs = Array.isArray(j) ? j : [];
      for (const p of pairs) {
        const mint = p?.baseToken?.address;
        if (!mint) continue;
        if (!out.has(mint)) out.set(mint, []);
        out.get(mint).push(p);
      }
    }
    return out;
  }

  // Pre-filter hemat kredit: peta mint -> perubahan harga rolling 5 menit (%)
  // DexScreener untuk token registry. null bila pair/data tidak ada
  // (dianggap dingin oleh prefilterHot).
  async getPrefilterM5(tokens) {
    const byMint = await this.getPairsBatch(tokens.map((t) => t.mint));
    const out = new Map();
    for (const t of tokens) {
      const pair = pickPair(byMint.get(t.mint) || [], t.poolAddress);
      const m5 = Number(pair?.priceChange?.m5);
      out.set(t.mint, Number.isFinite(m5) ? m5 : null);
    }
    return out;
  }

  // DexScreener: info pair untuk satu mint. Kembalikan { pair, venue } atau null.
  // Venue: 'pumpswap' bila ada pair PumpSwap (diutamakan — token sudah graduasi),
  // 'pumpfun' bila hanya ada pair bonding curve. Pair address dipakai untuk candle.
  async getPair(mint) {
    const j = await this.fetcher.fetchJson(
      `${this.cfg.data.dexscreener_base}/latest/dex/tokens/${mint}`,
      `dexscreener ${mint.slice(0, 8)}`,
    );
    const pairs = Array.isArray(j?.pairs) ? j.pairs : [];
    const ps = pairs.find((p) => p?.dexId === 'pumpswap' && p?.pairAddress);
    if (ps) return { pair: ps, venue: 'pumpswap' };
    const pf = pairs.find((p) => p?.dexId === 'pumpfun' && p?.pairAddress);
    if (pf) return { pair: pf, venue: 'pumpfun' };
    return null;
  }

  // On-chain API: candle menit untuk satu pool.
  async getMinuteCandles(poolAddress, limit = 300) {
    const url =
      `${this.onchainBase()}/networks/solana/pools/${poolAddress}` +
      `/ohlcv/minute?aggregate=1&limit=${limit}&currency=usd`;
    const j = await this.fetcher.fetchJson(url, `onchain ohlcv ${poolAddress.slice(0, 8)}`, this.onchainHeaders());
    return normalizeCandles(j?.data?.attributes?.ohlcv_list);
  }

  // On-chain API: pool trending Solana (kandidat discovery v1).
  async getTrendingPools() {
    const j = await this.fetcher.fetchJson(
      `${this.onchainBase()}/networks/solana/trending_pools`,
      'onchain trending',
      this.onchainHeaders(),
    );
    return Array.isArray(j?.data) ? j.data : [];
  }

  // Screening: dari trending pools + watchlist config -> token yang lolos filter.
  // Mengembalikan { candidates, screened, rejected } dengan alasan tiap penolakan.
  async screenCandidates() {
    const solUsd = await this.getSolUsd();
    const seen = new Set();
    const mints = [];
    for (const m of this.cfg.data.watchlist_mints || []) {
      if (!seen.has(m)) {
        seen.add(m);
        mints.push(m);
      }
    }
    try {
      const trending = await this.getTrendingPools();
      for (const p of trending) {
        const base = p?.relationships?.base_token?.data?.id;
        const mint = base ? String(base).replace(/^solana_/, '') : null;
        if (mint && !seen.has(mint)) {
          seen.add(mint);
          mints.push(mint);
        }
      }
    } catch (e) {
      // Discovery gagal -> lanjut dengan watchlist saja; dicatat pemanggil via events.
      this.lastScreenError = e.message;
    }

    const candidates = [];
    const rejected = [];
    for (const mint of mints) {
      try {
        const found = await this.getPair(mint);
        if (!found) {
          rejected.push({ mint, reason: 'bukan-pumpswap-atau-pumpfun' });
          continue;
        }
        const { pair, venue } = found;
        const mcUsd = Number(pair.marketCap ?? pair.fdv ?? 0);
        const mcSol = solUsd > 0 ? mcUsd / solUsd : 0;
        const ageS = pair.pairCreatedAt ? (Date.now() - pair.pairCreatedAt) / 1000 : 0;
        const info = {
          mint,
          symbol: pair.baseToken?.symbol || mint.slice(0, 6),
          poolAddress: pair.pairAddress,
          venue,
          isPump: String(mint).endsWith('pump'),
          mcUsd,
          mcSol,
          ageHours: ageS / 3600,
          pairCreatedAt: pair.pairCreatedAt || null,
          priceUsd: Number(pair.priceUsd || 0),
          liquidityUsd: Number(pair.liquidity?.usd || 0),
        };
        const { pass, reasons } = this.checkFilter(info);
        if (pass) {
          this.registry.upsert(info);
          candidates.push(info);
        } else {
          rejected.push({ mint, reason: reasons.join(',') });
        }
      } catch (e) {
        rejected.push({ mint, reason: `error:${e.message}` });
      }
    }
    return { candidates, screened: mints.length, rejected };
  }

  // Filter dari rules choomr (tanpa keamanan holder — sengaja tidak dipakai).
  // - Umur >= 15 menit (hard floor; median observasi 31,8 jam).
  // - Token pump (mint ...pump): MC USD 5.500-48.000 (core 5.500-30.000).
  // - Non-pump: tanpa batas MC keras (observasi — keduanya profitabel).
  checkFilter(info) {
    const f = this.cfg.filter;
    const reasons = [];
    if (!(info.ageHours >= f.min_age_hours)) reasons.push('umur<15mnt');
    if (!(info.priceUsd > 0)) reasons.push('harga-0');
    if (!info.poolAddress) reasons.push('tanpa-pool');
    if (info.isPump) {
      if (!(info.mcUsd >= f.mc_pump_min_usd && info.mcUsd <= f.mc_pump_max_usd)) {
        reasons.push('mc-pump-di-luar-band');
      }
    }
    return { pass: reasons.length === 0, reasons };
  }

  // Refresh candle menit untuk satu token di registry.
  async refreshCandles(mint) {
    const t = this.registry.get(mint);
    if (!t?.poolAddress) return [];
    const candles = await this.getMinuteCandles(t.poolAddress, 300);
    this.registry.pushCandles(mint, candles);
    return candles;
  }
}
