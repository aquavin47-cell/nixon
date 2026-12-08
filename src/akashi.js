// Akashi Zone — play TERPISAH dari play Kureen (dip token migrasi).
// Satu proses/Telegram/Mini App dengan nixon, tapi modul, data
// (data/akashi-positions.json, data/akashi-trades.jsonl), kas, dan
// statistik sendiri. Universe: semua token registry nixon, lolos maupun
// tidak lolos filter ebook.
//
// Setup (blog coinbiopsy + dokumen Akashi Zone, definisi operasional sama
// dengan backtest): kapitulasi -70..-85% dari ATH candle, rebound >=1,5x
// trough membentuk ATH terbaru, retracement 40-55% di bawah ATH terbaru,
// volume 5m > $2.000, volume candle di atas rata-rata 20, StochRSI
// (14,14,3,3) K cross up D dengan K<20 pada candle 1m terakhir.
// Paper: DCA mengecil 1/0,5/0,25 (total 0,1 SOL) di -15%/-30% dari entry
// pertama, TP +35% dari rata-rata, CL -85% ATH, time-stop 240 menit.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// StochRSI(14,14,3,3): RSI Wilder 14, stochastic 14 atas RSI, K=SMA3, D=SMA3(K).
export function stochRsi(closes) {
  const n = closes.length;
  const rsi = new Array(n).fill(null);
  if (n < 30) return { k: new Array(n).fill(null), d: new Array(n).fill(null) };
  let ag = 0, al = 0;
  for (let i = 1; i < 15; i++) { const d = closes[i] - closes[i - 1]; ag += Math.max(d, 0); al += Math.max(-d, 0); }
  ag /= 14; al /= 14;
  const R = () => (al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  rsi[14] = R();
  for (let i = 15; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / 14; al = (al * 13 + Math.max(-d, 0)) / 14;
    rsi[i] = R();
  }
  const raw = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const w = rsi.slice(Math.max(0, i - 13), i + 1).filter((x) => x != null);
    if (w.length === 14 && Math.max(...w) > Math.min(...w)) raw[i] = ((rsi[i] - Math.min(...w)) / (Math.max(...w) - Math.min(...w))) * 100;
  }
  const sma = (a, p) => a.map((_, i) => {
    const w = a.slice(i - p + 1, i + 1);
    return w.length === p && w.every((x) => x != null) ? w.reduce((s, x) => s + x, 0) / p : null;
  });
  const k = sma(raw, 3);
  return { k, d: sma(k, 3) };
}

// Deteksi setup pada candle 1m TERAKHIR. candles lama->baru {ts,o,h,l,c,v}.
// Mengembalikan null atau { ath, trough, reboundPeak, retracementPct,
// vol5mUsd, stochK, stochD, price }.
export function detectSetup(candles, cfg = {}) {
  const minVol5 = cfg.akashi_min_vol5m_usd ?? 2000;
  if (!candles || candles.length < 60) return null;
  const closes = candles.map((c) => c.c);
  const { k, d } = stochRsi(closes);
  let ath = 0, trough = null, reboundPeak = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    ath = Math.max(ath, c.h);
    if (trough == null) {
      // Kapitulasi: low masuk -70..-85% ATH (<=30% ATH tapi masih >15% ATH).
      if (ath > 0 && c.l <= 0.30 * ath && c.l > 0.15 * ath) { trough = c.l; reboundPeak = c.h; }
      continue;
    }
    trough = Math.min(trough, c.l);
    reboundPeak = Math.max(reboundPeak, c.h);
    if (c.c <= 0.15 * ath) return null; // red line jebol sebelum setup: struktur rusak
    if (i !== candles.length - 1) continue;
    // Syarat setup pada candle terakhir.
    if (reboundPeak < 1.5 * trough) return null;
    const retr = 1 - c.c / reboundPeak;
    if (retr < 0.40 || retr > 0.55) return null;
    const vol5 = candles.slice(Math.max(0, i - 4), i + 1).reduce((s, x) => s + (x.v || 0), 0);
    if (!(vol5 > minVol5)) return null;
    const prev = candles.slice(Math.max(0, i - 20), i);
    const volAvg = prev.reduce((s, x) => s + (x.v || 0), 0) / Math.max(1, prev.length);
    if (!((c.v || 0) > volAvg)) return null;
    if (k[i] == null || d[i] == null || k[i - 1] == null || d[i - 1] == null) return null;
    if (!(k[i - 1] <= d[i - 1] && k[i] > d[i] && k[i] < 20)) return null;
    return {
      ath, trough, reboundPeak, retracementPct: retr * 100,
      vol5mUsd: vol5, stochK: k[i], stochD: d[i], price: c.c,
      capitulationPct: (1 - trough / ath) * 100,
    };
  }
  return null;
}

// --- Candle 1m GeckoTerminal: cache + jeda + hormati 429 ---
const candleCache = new Map(); // pair -> {at, value}
export async function fetchCandles1m(pairAddress, cfg = {}) {
  if (!pairAddress) return null;
  const ttl = (cfg.akashi_candle_cache_min ?? 5) * 60e3;
  const hit = candleCache.get(pairAddress);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const limit = cfg.akashi_candle_limit ?? 1000;
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/ohlcv/minute?aggregate=1&limit=${limit}&currency=usd`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (r.status === 429) { await sleep(4000); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      const rows = data?.data?.attributes?.ohlcv_list || [];
      const value = rows.slice().reverse().map(([ts, o, h, l, c, v]) => ({ ts, o, h, l, c, v }));
      candleCache.set(pairAddress, { at: Date.now(), value });
      return value;
    } catch (e) {
      if (attempt === 1) { console.log(`[nixon-akashi] candle gagal ${String(pairAddress).slice(0, 8)}: ${e.message}`); return null; }
      await sleep(2000);
    }
  }
  return null;
}

// Prioritas proxy dekat zona: koreksi dalam pada perubahan harga 24j/6j
// (DexScreener priceChange). Tier 0 = koreksi dalam (h24 <= -40% atau
// h6 <= -25%), tier 1 = koreksi sedang (h24 <= -20% atau h6 <= -15%),
// tier 2 = sisanya/tidak diketahui. Ini hanya urutan cek candle, bukan
// syarat setup — setup tetap ditentukan candle 1m.
export function akashiPriority(t) {
  const h24 = t.priceChangeH24Pct, h6 = t.priceChangeH6Pct;
  const depth = Math.max(0, -(h24 ?? 0), -(h6 ?? 0));
  const tier = (h24 != null && h24 <= -40) || (h6 != null && h6 <= -25) ? 0
    : (h24 != null && h24 <= -20) || (h6 != null && h6 <= -15) ? 1 : 2;
  return { tier, depthPct: depth };
}

// Persempit universe sebelum cek candle: hanya token bervolume 24j hidup
// (>= akashi_min_volume_h24_usd). Token tanpa data volume
// (null/undefined/NaN) tetap boleh lewat dan ditandai volumeUnknown —
// data hilang bukan bukti volume mati. Urutan: tier koreksi, kedalaman
// koreksi, lalu volume tertinggi; volume tak diketahui di belakang
// tier yang sama. Mint posisi terbuka dikeluarkan dari rotasi (posisi
// dimonitor tiap siklus di luar rotasi).
export function filterAkashiUniverse(tokens, cfg = {}, excludeMints = null) {
  const minVol = cfg.akashi_min_volume_h24_usd ?? 2000;
  const base = tokens.filter((t) => t.pairAddress && t.priceUsd && !(excludeMints && excludeMints.has(t.mint)));
  const kept = [];
  let unknownVolume = 0, deepCorrection = 0;
  for (const t of base) {
    const v = t.volumeH24Usd;
    const prio = akashiPriority(t);
    if (v == null || Number.isNaN(Number(v))) { unknownVolume++; kept.push({ ...t, volumeUnknown: true, akashiTier: prio.tier, akashiDepthPct: prio.depthPct }); }
    else if (Number(v) >= minVol) kept.push({ ...t, akashiTier: prio.tier, akashiDepthPct: prio.depthPct });
  }
  for (const t of kept) if (t.akashiTier === 0) deepCorrection++;
  kept.sort((a, b) =>
    a.akashiTier - b.akashiTier ||
    (a.volumeUnknown ? 1 : 0) - (b.volumeUnknown ? 1 : 0) ||
    b.akashiDepthPct - a.akashiDepthPct ||
    Number(b.volumeH24Usd || 0) - Number(a.volumeH24Usd || 0));
  return { tokens: kept, universeTotal: base.length, universeFiltered: kept.length, unknownVolume, deepCorrection };
}

// Pemilihan per siklus: separuh slot untuk prioritas teratas (koreksi
// terdalam + volume hidup) yang dicek TIAP siklus — setup adalah momen
// sesaat, token paling dekat zona tidak boleh menunggu giliran rotasi —
// separuh lagi rotasi melingkar atas sisanya agar seluruh universe
// tersaring tetap terjangkau.
export function pickRotation(tokens, cursor, limit, cfg = {}, excludeMints = null) {
  const f = filterAkashiUniverse(tokens, cfg, excludeMints);
  const universe = f.tokens;
  const meta = { universeTotal: f.universeTotal, universeFiltered: f.universeFiltered, unknownVolume: f.unknownVolume, deepCorrection: f.deepCorrection };
  if (!universe.length || limit <= 0) return { picked: [], nextCursor: 0, universe: 0, ...meta };
  const prioritySlots = Math.min(universe.length, cfg.akashi_priority_slots ?? Math.ceil(limit / 2), limit);
  const picked = universe.slice(0, prioritySlots);
  const rest = universe.slice(prioritySlots);
  let nextCursor = 0;
  if (rest.length && picked.length < limit) {
    const start = ((cursor || 0) % rest.length + rest.length) % rest.length;
    const take = Math.min(limit - picked.length, rest.length);
    for (let i = 0; i < take; i++) picked.push(rest[(start + i) % rest.length]);
    nextCursor = (start + take) % rest.length;
  }
  return { picked, nextCursor, universe: universe.length, priorityChecked: prioritySlots, ...meta };
}

// --- Paper Akashi (terpisah penuh dari paper Kureen) ---
export function akashiStageSizes(cfg = {}) {
  return cfg.akashi_stage_sizes_sol || [0.057, 0.029, 0.014]; // 1 / 0,5 / 0,25 dari total 0,1 SOL
}
export function akashiStageDrops(cfg = {}) {
  return cfg.akashi_stage_drops_pct || [0, 15, 30]; // % di bawah entry pertama
}

export function openAkashiPosition({ id, token, setup, now, cfg }) {
  const sizes = akashiStageSizes(cfg);
  const drops = akashiStageDrops(cfg);
  return {
    id, mint: token.mint, name: token.name, symbol: token.symbol,
    pairAddress: token.pairAddress || null,
    entryAt: now, plannedAt: now,
    plannedSizeSol: sizes.reduce((s, x) => s + x, 0),
    stages: sizes.map((sizeSol, i) => ({
      sizeSol, dropPct: drops[i] ?? 0, filled: false,
      fillPrice: null, fillMcUsd: null, fillAt: null,
    })),
    setup: {
      ath: setup.ath, trough: setup.trough, reboundPeak: setup.reboundPeak,
      retracementPct: setup.retracementPct, vol5mUsd: setup.vol5mUsd,
      stochK: setup.stochK, capitulationPct: setup.capitulationPct,
    },
    clPrice: setup.ath * (1 - (cfg.akashi_cl_ath_pct ?? 85) / 100),
    realizedPnlSol: 0,
    lastPrice: token.priceUsd, lastMcUsd: token.mcUsd, lastSeenAt: now,
  };
}

const filled = (pos) => pos.stages.filter((s) => s.filled);
export function akashiFilledSizeSol(pos) { return filled(pos).reduce((s, x) => s + x.sizeSol, 0); }
export function akashiAvgEntry(pos) {
  const f = filled(pos);
  if (!f.length) return { price: null, mcUsd: null };
  const tot = f.reduce((s, x) => s + x.sizeSol, 0);
  return {
    price: f.reduce((s, x) => s + x.sizeSol * x.fillPrice, 0) / tot,
    mcUsd: f.reduce((s, x) => s + x.sizeSol * (x.fillMcUsd || 0), 0) / tot,
  };
}
const feePerSide = (cfg) => (cfg.akashi_fee_pct_per_side ?? cfg.fee_pct_per_side ?? 0.5) / 100;

// Isi tahap yang levelnya tersentuh: tahap 1 langsung, tahap berikut saat
// harga <= entry pertama x (1 - drop%). Mengembalikan daftar isian.
export function fillAkashiStages(pos, price, mcUsd, now, cfg) {
  if (!price) return [];
  const first = pos.stages[0];
  const fills = [];
  pos.stages.forEach((s, i) => {
    if (s.filled) return;
    const due = i === 0 || (first.filled && price <= first.fillPrice * (1 - s.dropPct / 100));
    if (!due) return;
    s.filled = true; s.fillPrice = price; s.fillMcUsd = mcUsd; s.fillAt = now;
    fills.push({ stageIndex: i, sizeSol: s.sizeSol, dropPct: s.dropPct, price, mcUsd, costSol: s.sizeSol * (1 + feePerSide(cfg)) });
  });
  pos.lastPrice = price; pos.lastMcUsd = mcUsd; pos.lastSeenAt = now;
  return fills;
}

export function akashiTriggers(pos, cfg) {
  const avg = akashiAvgEntry(pos);
  const first = pos.stages[0];
  const next = pos.stages.find((s) => !s.filled);
  return {
    avgPrice: avg.price, avgMcUsd: avg.mcUsd,
    tpPrice: avg.price ? avg.price * (1 + (cfg.akashi_tp_pct ?? 35) / 100) : null,
    tpMcUsd: avg.mcUsd ? avg.mcUsd * (1 + (cfg.akashi_tp_pct ?? 35) / 100) : null,
    clPrice: pos.clPrice,
    clMcUsd: pos.lastMcUsd && pos.lastPrice ? pos.lastMcUsd * (pos.clPrice / pos.lastPrice) : null,
    nextStage: next && first.filled
      ? { sizeSol: next.sizeSol, dropPct: next.dropPct, price: first.fillPrice * (1 - next.dropPct / 100) }
      : null,
    filledCount: filled(pos).length, stageCount: pos.stages.length,
  };
}

// Exit penuh: TP +35% rata-rata / CL -85% ATH / time-stop 240 menit.
export function evaluateAkashiExit(pos, price, now, cfg) {
  if (!price || akashiFilledSizeSol(pos) <= 0) return null;
  const avg = akashiAvgEntry(pos);
  if (price >= avg.price * (1 + (cfg.akashi_tp_pct ?? 35) / 100)) return { type: 'tp' };
  if (price <= pos.clPrice) return { type: 'cl_ath' };
  if (now - pos.entryAt >= (cfg.akashi_time_stop_min ?? 240) * 60e3) return { type: 'time_stop' };
  return null;
}

export function applyAkashiExit(pos, action, price, mcUsd, now, cfg) {
  const fee = feePerSide(cfg);
  const f = filled(pos);
  const size = akashiFilledSizeSol(pos);
  const proceeds = f.reduce((s, x) => s + x.sizeSol * (price / x.fillPrice), 0) * (1 - fee);
  const cost = size * (1 + fee);
  const pnlSol = proceeds - cost;
  pos.realizedPnlSol += pnlSol;
  pos.lastPrice = price; pos.lastMcUsd = mcUsd; pos.lastSeenAt = now;
  return {
    event: 'exit', play: 'akashi', positionId: pos.id, mint: pos.mint,
    name: pos.name, symbol: pos.symbol, reason: action.type,
    price, mcUsd, pnlSol, pnlPct: (pnlSol / size) * 100,
    proceedsSol: proceeds, closed: true,
    totalPnlSol: pos.realizedPnlSol, totalPnlPct: (pos.realizedPnlSol / size) * 100,
    filledSizeSol: size, at: now,
  };
}

export function akashiEquitySol(book, cfg) {
  let eq = book.cashSol;
  const fee = feePerSide(cfg);
  for (const pos of book.positions) {
    if (!pos.lastPrice) continue;
    eq += filled(pos).reduce((s, x) => s + x.sizeSol * (pos.lastPrice / x.fillPrice), 0) * (1 - fee);
  }
  return eq;
}

export function akashiStats(trades) {
  const closed = trades.filter((t) => t.event === 'exit' && t.closed);
  const wins = closed.filter((t) => t.totalPnlSol > 0).length;
  return {
    closed: closed.length, wins,
    winRatePct: closed.length ? (wins / closed.length) * 100 : null,
    expectancyPct: closed.length ? closed.reduce((s, t) => s + t.totalPnlPct, 0) / closed.length : null,
    totalPnlSol: closed.reduce((s, t) => s + t.totalPnlSol, 0),
  };
}
