// nixon/src/data.js — feed data: DexScreener (screening + pre-filter +
// harga SOL, gratis tanpa kuota) + OHLCV candle menit.
// Candle diambil lewat CoinGecko On-chain API bila COINGECKO_API_KEY diisi
// (Demo key gratis, 100 req/mnt, 10.000 kredit/bulan, header
// x-cg-demo-api-key), atau lewat GeckoTerminal keyless bila kosong
// (~10 req/mnt per IP bersama — rawan 429).
// Hemat kredit (play support MC 20-50K): harga kandidat + posisi dipantau
// via DexScreener (gratis); candle CoinGecko hanya untuk deteksi support
// (token masuk band / cache basi / harga dekat support). Aturan: pace antar
// request, backoff eksponensial saat 429/5xx, jangan dihantam.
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

// Pilih pair DexScreener yang mewakili token: utamakan pairAddress yang sama
// dengan pool candle, lalu pump.fun (bonding curve — kolam play ini),
// terakhir likuiditas terbesar.
export function pickPair(pairs, poolAddress) {
  if (!Array.isArray(pairs) || !pairs.length) return null;
  return (
    pairs.find((p) => p?.pairAddress && p.pairAddress === poolAddress) ||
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
    const t = { ...prev, ...info, lastSeenAt: Date.now() };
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

  // Buang token yang sudah lama tidak lolos screening (12 jam) atau candle
  // terakhirnya basi (24 jam). Token berposisi terbuka tidak pernah dibuang.
  prune(protectedMints = new Set(), maxSeenAgeMs = 12 * 3600 * 1000, maxCandleAgeMs = 24 * 3600 * 1000) {
    const now = Date.now();
    for (const [mint, t] of this.tokens) {
      if (protectedMints.has(mint)) continue;
      const seenStale = t.lastSeenAt && now - t.lastSeenAt > maxSeenAgeMs;
      const candleStale = t.lastCandleAt && now - t.lastCandleAt > maxCandleAgeMs;
      if (seenStale || candleStale) this.tokens.delete(mint);
    }
  }
}

export class DataFeed {
  constructor(cfg, fetcher = null) {
    this.cfg = cfg;
    this.fetcher = fetcher || new RateLimitedFetcher({ paceMs: cfg.data.request_pace_ms });
    // DexScreener gratis (300 req/mnt): pace jauh lebih cepat dari CoinGecko
    // supaya screening banyak mint tidak menahan loop. Stub test (bila
    // diberikan) dipakai untuk kedua jalur.
    this.dexFetcher = fetcher || new RateLimitedFetcher({ paceMs: cfg.data.dex_pace_ms ?? 300 });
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
      const j = await this.dexFetcher.fetchJson(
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

  // Data pair DexScreener (gratis): peta mint -> { m5, h1, marketCap,
  // priceUsd, liquidityUsd, volumeH1, dexId }. Field null bila tidak ada.
  // Dipakai memantau harga posisi (exit) + kandidat (dekat support?) tanpa
  // membakar kredit candle.
  async getPairData(tokens) {
    const byMint = await this.getPairsBatch(tokens.map((t) => t.mint));
    const out = new Map();
    for (const t of tokens) {
      const pair = pickPair(byMint.get(t.mint) || [], t.poolAddress);
      const m5 = Number(pair?.priceChange?.m5);
      const h1 = Number(pair?.priceChange?.h1);
      const mc = Number(pair?.marketCap ?? pair?.fdv);
      const px = Number(pair?.priceUsd);
      const liq = Number(pair?.liquidity?.usd);
      const volH1 = Number(pair?.volume?.h1);
      out.set(t.mint, {
        m5: Number.isFinite(m5) ? m5 : null,
        h1: Number.isFinite(h1) ? h1 : null,
        marketCap: Number.isFinite(mc) && mc > 0 ? mc : null,
        priceUsd: Number.isFinite(px) && px > 0 ? px : null,
        liquidityUsd: Number.isFinite(liq) ? liq : null,
        volumeH1: Number.isFinite(volH1) ? volH1 : null,
        dexId: pair?.dexId || null,
      });
    }
    return out;
  }

  // DexScreener: info pair untuk satu mint. Kembalikan { pair, venue } atau null.
  // Ada pair PumpSwap = token sudah migrasi (venue 'pumpswap', ditolak filter
  // play ini). Hanya pair pump.fun = masih bonding curve (venue 'pumpfun').
  async getPair(mint) {
    const j = await this.dexFetcher.fetchJson(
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

  // On-chain API: pool trending Solana (kandidat discovery). 20 pool/halaman;
  // halaman berikutnya = 1 kredit tambahan per screening.
  async getTrendingPools(page = 1) {
    const j = await this.fetcher.fetchJson(
      `${this.onchainBase()}/networks/solana/trending_pools?page=${page}`,
      'onchain trending',
      this.onchainHeaders(),
    );
    return Array.isArray(j?.data) ? j.data : [];
  }

  // Pool pump.fun (bonding curve) dari on-chain API — discovery UTAMA kolam
  // MC $20-50K. Trending umum isinya kebanyakan token sudah migrasi.
  async getPumpfunPools(page = 1) {
    const j = await this.fetcher.fetchJson(
      `${this.onchainBase()}/networks/solana/dexes/pump-fun/pools?page=${page}`,
      'onchain pumpfun pools',
      this.onchainHeaders(),
    );
    return Array.isArray(j?.data) ? j.data : [];
  }

  // Discovery tambahan DexScreener (gratis, tanpa kuota): token yang sedang
  // di-boost + profil token terbaru. Kembalikan daftar mint Solana.
  async getDiscoveryMints() {
    const mints = [];
    const sources = [
      `${this.cfg.data.dexscreener_base}/token-boosts/top/v1`,
      `${this.cfg.data.dexscreener_base}/token-boosts/latest/v1`,
      `${this.cfg.data.dexscreener_base}/token-profiles/latest/v1`,
    ];
    for (const url of sources) {
      try {
        const j = await this.dexFetcher.fetchJson(url, 'dexscreener discovery');
        for (const x of Array.isArray(j) ? j : []) {
          if (x?.chainId === 'solana' && x?.tokenAddress) mints.push(x.tokenAddress);
        }
      } catch (e) {
        this.lastScreenError = e.message;
      }
    }
    return mints;
  }

  // Screening: watchlist config + trending pools (beberapa halaman) +
  // discovery DexScreener (boosts/profiles, gratis) -> token lolos filter.
  // Mengembalikan { candidates, screened, rejected } dengan alasan tiap penolakan.
  async screenCandidates() {
    const solUsd = await this.getSolUsd();
    const seen = new Set();
    const mints = [];
    const add = (m) => {
      if (m && !seen.has(m)) {
        seen.add(m);
        mints.push(m);
      }
    };
    for (const m of this.cfg.data.watchlist_mints || []) add(m);
    const pfPages = Math.max(0, this.cfg.data.pumpfun_pages ?? 2);
    for (let page = 1; page <= pfPages; page++) {
      try {
        const pools = await this.getPumpfunPools(page);
        for (const p of pools) {
          const base = p?.relationships?.base_token?.data?.id;
          add(base ? String(base).replace(/^solana_/, '') : null);
        }
      } catch (e) {
        this.lastScreenError = e.message;
      }
    }
    const pages = Math.max(1, this.cfg.data.trending_pages ?? 1);
    for (let page = 1; page <= pages; page++) {
      try {
        const trending = await this.getTrendingPools(page);
        for (const p of trending) {
          const base = p?.relationships?.base_token?.data?.id;
          add(base ? String(base).replace(/^solana_/, '') : null);
        }
      } catch (e) {
        // Discovery gagal -> lanjut dengan sumber lain; dicatat via events.
        this.lastScreenError = e.message;
      }
    }
    for (const m of await this.getDiscoveryMints()) add(m);
    const capped = mints.slice(0, this.cfg.data.screen_max_mints ?? 90);

    const candidates = [];
    const rejected = [];
    for (const mint of capped) {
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
          volumeH1: Number(pair.volume?.h1 || 0),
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
    return { candidates, screened: capped.length, rejected };
  }

  // Filter dua kolam play support: (A) bonding curve MC $10-30K,
  // (B) PumpSwap MC $20-50K. Umur + volume minimum sama untuk keduanya.
  checkFilter(info) {
    const f = this.cfg.filter;
    const reasons = [];
    const band = info.venue === 'pumpswap'
      ? { min: f.pumpswap_mc_min_usd, max: f.pumpswap_mc_max_usd }
      : info.venue === 'pumpfun'
        ? { min: f.bonding_mc_min_usd, max: f.bonding_mc_max_usd }
        : null;
    if (!band) reasons.push('venue-tidak-dikenal');
    if (!(info.ageHours >= f.min_age_hours)) reasons.push('umur-kurang');
    if (!(info.priceUsd > 0)) reasons.push('harga-0');
    if (!info.poolAddress) reasons.push('tanpa-pool');
    if (band && !(info.mcUsd >= band.min && info.mcUsd <= band.max)) reasons.push('mc-di-luar-band');
    if (!(info.volumeH1 >= (f.min_volume_h1_usd ?? 0))) reasons.push('volume-kurang');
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
