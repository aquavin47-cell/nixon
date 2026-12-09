// nixon — SATU play saja: pullback pasca-migrasi (paper-forward).
// Spesifikasi terpilih anti-overfit (backtest 153 token, sel dipilih dari
// data latih): ATH episode pertama dibekukan saat pullback >=25%, sinyal
// close candle 5m masuk zona -40..-60% dari ATH beku DAN rasio
// up/down-volume kumulatif sejak pullback -25% > 0,8 (mode tunggu: candle
// pertama di zona yang rasionya lolos). Rasio >1,2 dicatat untuk validasi.
// Entry segera sesudah close. TP +40%, SL -25%, time-stop 12 jam,
// fee 0,5%/sisi. Paper saja: tidak ada wallet, tidak ada uang asli.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Rasio volume candle hijau / merah dari indeks lo s.d. i (inklusif).
// down=0 & up>0 -> Infinity; keduanya 0 -> null.
export function upDownRatio(candles, lo, i) {
  let up = 0, down = 0;
  for (let j = lo; j <= i; j++) {
    const c = candles[j];
    if (c.c > c.o) up += c.v || 0;
    else if (c.c < c.o) down += c.v || 0;
  }
  if (down > 0) return up / down;
  return up > 0 ? Infinity : null;
}

// Analisis episode dari candle 5m lama->baru {ts,o,h,l,c,v} (ts detik).
// Hanya candle yang SUDAH TUTUP yang dipakai: pemanggil membuang candle
// berjalan terakhir bila belum tutup. Mengembalikan keadaan episode:
//  phase 'tracking'  : ATH belum dibekukan (pullback <25%)
//  phase 'waiting'   : ATH beku, menunggu close di zona + rasio lolos
//  phase 'signal'    : candle terakhir adalah sinyal entry
//  phase 'invalid'   : harga melewati ATH beku / low <=20% ATH sebelum sinyal
//  phase 'passed'    : sinyal pernah muncul di candle lampau (bukan terakhir)
// Sinyal hanya sah pada candle terakhir agar entry tidak telat; sinyal
// lampau tidak dikejar (entry telat 10 menit membunuh edge di backtest).
export function analyzeEpisode(candles, cfg = {}) {
  const freezePct = cfg.pullback_freeze_pct ?? 25;
  const zoneMin = cfg.pullback_zone_min_pct ?? 40;
  const zoneMax = cfg.pullback_zone_max_pct ?? 60;
  const ratioMin = cfg.pullback_ratio_min ?? 0.8;
  const ratioRecord = cfg.pullback_ratio_record ?? 1.2;
  if (!candles || candles.length < 3) return { phase: 'tracking', ath: null };
  let ath = candles[0].h, athI = 0, frozen = null, pullStart = null, minLow = null;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (frozen == null) {
      if (c.h > ath) { ath = c.h; athI = i; }
      if (ath > 0 && c.l <= ath * (1 - freezePct / 100) && i > athI) {
        frozen = ath; pullStart = i; minLow = c.l;
      } else continue;
    } else {
      minLow = Math.min(minLow, c.l);
      if (c.h > frozen) return { phase: 'invalid', reason: 'lewat_ath', ath: frozen, athTs: candles[athI].ts, pullStartTs: candles[pullStart].ts };
      if (minLow <= frozen * 0.20) return { phase: 'invalid', reason: 'tembus_80', ath: frozen, athTs: candles[athI].ts, pullStartTs: candles[pullStart].ts };
    }
    const depthPct = (1 - c.c / frozen) * 100;
    if (depthPct < zoneMin || depthPct > zoneMax) continue;
    const ratio = upDownRatio(candles, pullStart, i);
    if (ratio == null || !(ratio > ratioMin)) continue;
    const isLast = i === candles.length - 1;
    return {
      phase: isLast ? 'signal' : 'passed',
      ath: frozen, athTs: candles[athI].ts, pullStartTs: candles[pullStart].ts,
      signalTs: c.ts, signalClose: c.c, depthPct,
      ratio: ratio === Infinity ? null : ratio, ratioInfinite: ratio === Infinity,
      ratioGtRecord: ratio > ratioRecord,
      episodeKey: `${candles[athI].ts}:${candles[pullStart].ts}`,
    };
  }
  if (frozen == null) return { phase: 'tracking', ath, athTs: candles[athI].ts };
  const last = candles[candles.length - 1];
  return {
    phase: 'waiting', ath: frozen, athTs: candles[athI].ts,
    pullStartTs: candles[pullStart].ts, minLow,
    depthPct: (1 - last.c / frozen) * 100,
    ratio: (() => { const r = upDownRatio(candles, pullStart, candles.length - 1); return r === Infinity ? null : r; })(),
    episodeKey: `${candles[athI].ts}:${candles[pullStart].ts}`,
  };
}

// Pilih token yang dicek candle siklus ini dari watchlist (maks limit).
// Diagnosis semalam 2026-12-09/10: watchlist 120 termuda 1 menit,
// waiting hanya 2-3, 0 sinyal. Slot cek habis untuk token yang
// episodenya sudah selesai (invalid/passed dicek ulang terus) dan
// newborn <15 menit yang episodenya belum mungkin terbentuk
// (ATH median 0,3 jam, sinyal median ~37 menit), sementara token
// umur 15-120 menit — jendela sinyal sebenarnya — antre rotasi.
// Urutan sekarang:
//  0) invalid/passed KELUAR dari cek candle selamanya (episode selesai;
//     analyzeEpisode dari candle awal akan selalu mengembalikan fase
//     yang sama, jadi cek ulang tidak pernah menghasilkan sinyal).
//  1) waiting (cek terlama dulu agar semua waiting kebagian bila >limit).
//  2) umur 15-120 menit, rotasi cek terlama (belum pernah dicek = 0).
//  3) newborn <15 menit (yang paling dekat 15 menit dulu).
//  4) sisanya >120 menit, rotasi cek terlama.
// tokenState: mint -> { phase, lastCandleCheckAt, ... } persisten.
export function selectCandleChecks(tokens, tokenState = {}, limit = 24, cfg = {}) {
  const cap = Math.max(0, limit);
  const ageMin = (t) => t.ageDays == null ? Infinity : t.ageDays * 1440;
  const lastCheck = (t) => tokenState[t.mint]?.lastCandleCheckAt || 0;
  const phase = (t) => tokenState[t.mint]?.phase;
  const minAgeMin = cfg.pullback_check_min_age_min ?? 15;
  const prioMaxAgeMin = cfg.pullback_check_priority_max_age_min ?? 120;
  const eligible = tokens.filter((t) => phase(t) !== 'invalid' && phase(t) !== 'passed');
  const picked = [], seen = new Set();
  const take = (list) => {
    for (const t of list) {
      if (picked.length >= cap) break;
      if (seen.has(t.mint)) continue;
      seen.add(t.mint); picked.push(t);
    }
  };
  const byLastCheck = (a, b) => (lastCheck(a) - lastCheck(b)) || (ageMin(a) - ageMin(b));
  take(eligible.filter((t) => phase(t) === 'waiting').sort(byLastCheck));
  take(eligible.filter((t) => phase(t) !== 'waiting' && ageMin(t) >= minAgeMin && ageMin(t) <= prioMaxAgeMin).sort(byLastCheck));
  take(eligible.filter((t) => ageMin(t) < minAgeMin).sort((a, b) => byLastCheck(a, b) || (ageMin(b) - ageMin(a))));
  take([...eligible].sort(byLastCheck));
  return picked;
}

// Buang candle berjalan (belum tutup) dari ujung: candle ts + 300 > now.
export function closedCandles(candles, nowMs = Date.now()) {
  const nowSec = nowMs / 1000;
  return (candles || []).filter((c) => c.ts + 300 <= nowSec + 5);
}

// --- Candle 5m GeckoTerminal: cache per batas 5 menit + hormati 429 ---
const candleCache = new Map(); // pair -> {boundary, value}
export async function fetchCandles5m(pairAddress, cfg = {}) {
  if (!pairAddress) return null;
  const boundary = Math.floor(Date.now() / 300000);
  const hit = candleCache.get(pairAddress);
  if (hit && hit.boundary === boundary) return hit.value;
  const limit = cfg.pullback_candle_limit ?? 288; // 24 jam candle 5m
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/ohlcv/minute?aggregate=5&limit=${limit}&currency=usd`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (r.status === 429) { await sleep(4000); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      const rows = data?.data?.attributes?.ohlcv_list || [];
      const value = rows.slice().reverse().map(([ts, o, h, l, c, v]) => ({ ts, o, h, l, c, v }));
      candleCache.set(pairAddress, { boundary, value });
      return value;
    } catch (e) {
      if (attempt === 1) { console.log(`[nixon-pullback] candle gagal ${String(pairAddress).slice(0, 8)}: ${e.message}`); return null; }
      await sleep(2000);
    }
  }
  return null;
}

// --- Paper pullback ---
const fee = (cfg) => (cfg.pullback_fee_pct_per_side ?? 0.5) / 100;
// MC saat ATH beku tidak tercatat historis; aproksimasi dari MC entry
// diskalakan rasio harga ATH/entry (supply dianggap tetap).
export function approxAthMcUsd(entryMcUsd, ath, entryPrice) {
  return entryMcUsd > 0 && ath > 0 && entryPrice > 0
    ? entryMcUsd * (ath / entryPrice) : null;
}
export function athMcUsdOf(pos) {
  return pos?.athMcUsd ?? pos?.signal?.athMcUsd
    ?? approxAthMcUsd(pos?.entryMcUsd, pos?.signal?.ath, pos?.entryPrice);
}
export function openPullbackPosition({ id, token, signal, price, now, cfg }) {
  const athMcUsd = approxAthMcUsd(token.mcUsd ?? null, signal.ath, price);
  return {
    id, mint: token.mint, name: token.name, symbol: token.symbol,
    pairAddress: token.pairAddress || null,
    entryAt: now, entryPrice: price, entryMcUsd: token.mcUsd ?? null,
    athMcUsd,
    sizeSol: cfg.pullback_size_sol ?? 0.1,
    signal: {
      ath: signal.ath, athMcUsd, athTs: signal.athTs, pullStartTs: signal.pullStartTs,
      signalTs: signal.signalTs, depthPct: signal.depthPct,
      ratio: signal.ratio, ratioInfinite: !!signal.ratioInfinite,
      ratioGtRecord: !!signal.ratioGtRecord, episodeKey: signal.episodeKey,
    },
    lastPrice: price, lastMcUsd: token.mcUsd ?? null, lastSeenAt: now,
  };
}
export function entryCostSol(pos, cfg) { return pos.sizeSol * (1 + fee(cfg)); }
export function pullbackTriggers(pos, cfg) {
  const tp = 1 + (cfg.pullback_tp_pct ?? 40) / 100;
  const sl = 1 - (cfg.pullback_sl_pct ?? 25) / 100;
  return {
    tpPrice: pos.entryPrice * tp, slPrice: pos.entryPrice * sl,
    tpMcUsd: pos.entryMcUsd ? pos.entryMcUsd * tp : null,
    slMcUsd: pos.entryMcUsd ? pos.entryMcUsd * sl : null,
  };
}
export function evaluatePullbackExit(pos, price, now, cfg) {
  if (!price) return null;
  if (price >= pos.entryPrice * (1 + (cfg.pullback_tp_pct ?? 40) / 100)) return { type: 'tp' };
  if (price <= pos.entryPrice * (1 - (cfg.pullback_sl_pct ?? 25) / 100)) return { type: 'sl' };
  if (now - pos.entryAt >= (cfg.pullback_time_stop_hours ?? 12) * 3600e3) return { type: 'time_stop' };
  return null;
}
export function applyPullbackExit(pos, action, price, mcUsd, now, cfg) {
  const proceeds = pos.sizeSol * (price / pos.entryPrice) * (1 - fee(cfg));
  const pnlSol = proceeds - entryCostSol(pos, cfg);
  return {
    event: 'exit', play: 'pullback', positionId: pos.id, mint: pos.mint,
    name: pos.name, symbol: pos.symbol, reason: action.type,
    price, mcUsd, athMcUsd: athMcUsdOf(pos), entryMcUsd: pos.entryMcUsd ?? null,
    pnlSol, pnlPct: (pnlSol / pos.sizeSol) * 100,
    proceedsSol: proceeds, closed: true,
    totalPnlSol: pnlSol, totalPnlPct: (pnlSol / pos.sizeSol) * 100,
    ratio: pos.signal?.ratio ?? null, ratioGtRecord: !!pos.signal?.ratioGtRecord,
    depthPct: pos.signal?.depthPct ?? null, at: now,
  };
}
export function pullbackEquitySol(book, cfg) {
  let eq = book.cashSol;
  for (const pos of book.positions) {
    if (pos.lastPrice && pos.entryPrice) eq += pos.sizeSol * (pos.lastPrice / pos.entryPrice) * (1 - fee(cfg));
  }
  return eq;
}
const bandStats = (rows) => ({
  closed: rows.length,
  wins: rows.filter((t) => t.totalPnlSol > 0).length,
  winRatePct: rows.length ? (rows.filter((t) => t.totalPnlSol > 0).length / rows.length) * 100 : null,
  expectancyPct: rows.length ? rows.reduce((s, t) => s + t.totalPnlPct, 0) / rows.length : null,
  totalPnlSol: rows.reduce((s, t) => s + t.totalPnlSol, 0),
});
export function pullbackStats(trades) {
  const closed = trades.filter((t) => t.event === 'exit' && t.closed);
  const wins = closed.filter((t) => t.totalPnlSol > 0).length;
  const hi = closed.filter((t) => t.ratioGtRecord);
  return {
    closed: closed.length, wins,
    winRatePct: closed.length ? (wins / closed.length) * 100 : null,
    expectancyPct: closed.length ? closed.reduce((s, t) => s + t.totalPnlPct, 0) / closed.length : null,
    totalPnlSol: closed.reduce((s, t) => s + t.totalPnlSol, 0),
    ratioGtRecordClosed: hi.length,
    ratioGtRecordExpectancyPct: hi.length ? hi.reduce((s, t) => s + t.totalPnlPct, 0) / hi.length : null,
    // Band ATH MC aproksimasi: <=$200K vs >$200K (yang tak diketahui dilewati).
    athMcLe200k: bandStats(closed.filter((t) => t.athMcUsd != null && t.athMcUsd <= 200000)),
    athMcGt200k: bandStats(closed.filter((t) => t.athMcUsd != null && t.athMcUsd > 200000)),
    athMcUnknownClosed: closed.filter((t) => t.athMcUsd == null).length,
  };
}
