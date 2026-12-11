// nixon — SATU play saja: pullback pasca-migrasi (paper-forward).
// Spesifikasi terpilih anti-overfit (backtest 153 token, sel dipilih dari
// data latih): ATH episode pertama dibekukan saat pullback >=25%, sinyal
// close candle 5m masuk zona -40..-60% dari ATH beku DAN rasio
// up/down-volume kumulatif sejak pullback -25% > 0,8 (mode tunggu: candle
// pertama di zona yang rasionya lolos). Rasio >1,2 dicatat untuk validasi.
// Entry segera sesudah close. TP +40%, SL -25%, time-stop 12 jam,
// fee 0,5%/sisi. Paper saja: tidak ada wallet, tidak ada uang asli.
import { geckoFetchJson } from './gecko.js';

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
  if (!candles || candles.length < 3) {
    const ath0 = candles?.length ? Math.max(...candles.map((c) => c.h)) : null;
    const last0 = candles?.[candles.length - 1];
    return {
      phase: 'tracking', ath: ath0,
      depthPct: ath0 > 0 && last0 ? (1 - last0.c / ath0) * 100 : null,
    };
  }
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
      if (c.h > frozen) return { phase: 'invalid', reason: 'lewat_ath', ath: frozen, athTs: candles[athI].ts, pullStartTs: candles[pullStart].ts, depthPct: (1 - c.c / frozen) * 100 };
      if (minLow <= frozen * 0.20) return { phase: 'invalid', reason: 'tembus_80', ath: frozen, athTs: candles[athI].ts, pullStartTs: candles[pullStart].ts, depthPct: (1 - c.c / frozen) * 100 };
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
  if (frozen == null) {
    const lastT = candles[candles.length - 1];
    return {
      phase: 'tracking', ath, athTs: candles[athI].ts,
      // Kedalaman close terakhir vs ATH berjalan: disimpan di coverage
      // agar token mendekati zona (-25 s.d. -40%) bisa diprioritaskan
      // ceknya sebelum ATH-nya beku sekalipun.
      depthPct: ath > 0 ? (1 - lastT.c / ath) * 100 : null,
    };
  }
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
// newborn yang episodenya belum mungkin terbentuk (ATH median
// 0,3 jam, sinyal median ~37 menit), sementara token jendela sinyal
// antre rotasi. Batas newborn diturunkan 15 -> 10 menit: sinyal
// tercepat teramati umur belasan menit, dan 2 candle tutup pertama
// sudah cukup untuk mulai membaca kedalaman.
// Urutan sekarang:
//  0) invalid/passed KELUAR dari cek candle selamanya (episode selesai;
//     analyzeEpisode dari candle awal akan selalu mengembalikan fase
//     yang sama, jadi cek ulang tidak pernah menghasilkan sinyal).
//  1) waiting yang close terakhirnya DI ZONA (-40 s.d. -60%): sinyal
//     bisa lahir di close berikut bila rasio lolos, cek terlama dulu.
//  2) token MENDEKATI ZONA, kedalaman terakhir -25 s.d. -40% (dari
//     coverage.depthPct, fase apa pun selain terminal): satu candle
//     lagi bisa masuk zona, jadi di atas rotasi umur. Terdalam dulu
//     (paling dekat zona), lalu cek terlama.
//  3) waiting sisanya (memantul <25% / lebih dalam dari zona).
//  4) umur 10-120 menit, rotasi cek terlama (belum pernah dicek = 0).
//  5) sisanya >120 menit, rotasi cek terlama.
//  Newborn <10 menit TIDAK dicek (kecuali waiting / kedalaman sudah
//  mendekati zona): candle pool-nya sering kosong — panggilan Gecko
//  terbuang (smoke 2026-12-10: 4/15 "gagal" candle kosong newborn).
// tokenState: mint -> { phase, depthPct, lastCandleCheckAt, ... }
// persisten (coverage); depthPct = kedalaman close terakhir vs ATH
// (beku untuk waiting, berjalan untuk tracking).
export function selectCandleChecks(tokens, tokenState = {}, limit = 24, cfg = {}) {
  const cap = Math.max(0, limit);
  const ageMin = (t) => t.ageDays == null ? Infinity : t.ageDays * 1440;
  const lastCheck = (t) => tokenState[t.mint]?.lastCandleCheckAt || 0;
  const phase = (t) => tokenState[t.mint]?.phase;
  const depth = (t) => tokenState[t.mint]?.depthPct;
  const minAgeMin = cfg.pullback_check_min_age_min ?? 10;
  const prioMaxAgeMin = cfg.pullback_check_priority_max_age_min ?? 120;
  // Batas kedalaman mengikuti parameter strategi yang ada (freeze
  // 25% -> tepi zona 40% -> dasar zona 60%), bukan angka baru.
  const nearMin = cfg.pullback_freeze_pct ?? 25;
  const zoneMin = cfg.pullback_zone_min_pct ?? 40;
  const zoneMax = cfg.pullback_zone_max_pct ?? 60;
  const nearZone = (t) => depth(t) != null && depth(t) >= nearMin && depth(t) <= zoneMin;
  const inZone = (t) => depth(t) != null && depth(t) >= zoneMin && depth(t) <= zoneMax;
  const eligible = tokens.filter((t) => phase(t) !== 'invalid' && phase(t) !== 'passed'
    && (phase(t) === 'waiting' || nearZone(t) || ageMin(t) >= minAgeMin));
  const picked = [], seen = new Set();
  const take = (list) => {
    for (const t of list) {
      if (picked.length >= cap) break;
      if (seen.has(t.mint)) continue;
      seen.add(t.mint); picked.push(t);
    }
  };
  const byLastCheck = (a, b) => (lastCheck(a) - lastCheck(b)) || (ageMin(a) - ageMin(b));
  const byDepthThenCheck = (a, b) => (depth(b) - depth(a)) || byLastCheck(a, b);
  take(eligible.filter((t) => phase(t) === 'waiting' && inZone(t)).sort(byLastCheck));
  take(eligible.filter((t) => nearZone(t)).sort(byDepthThenCheck));
  take(eligible.filter((t) => phase(t) === 'waiting').sort(byLastCheck));
  // Overlap Charon: muncul >=2 sumber discovery independen -> cek duluan di rotasi umur (operasional, bukan filter entry).
  take(eligible.filter((t) => (t.sources?.length || 0) >= 2).sort(byLastCheck));
  take(eligible.filter((t) => phase(t) !== 'waiting' && ageMin(t) >= minAgeMin && ageMin(t) <= prioMaxAgeMin).sort(byLastCheck));
  take([...eligible].sort(byLastCheck));
  return picked;
}

// Buang candle berjalan (belum tutup) dari ujung: candle ts + 300 > now.
export function closedCandles(candles, nowMs = Date.now()) {
  const nowSec = nowMs / 1000;
  return (candles || []).filter((c) => c.ts + 300 <= nowSec + 5);
}

// --- Candle 5m GeckoTerminal: cache per batas 5 menit + gerbang global ---
// Satu percobaan saja, TANPA retry: retry 429 lama (tidur 4 dtk lalu
// hantam lagi) menggandakan panggilan gagal dan memperpanjang 429.
// Pacing + backoff 429 global di src/gecko.js; candle prioritas
// tertinggi dan mau menunggu backoff maks 15 dtk (sinyal segar <7
// menit), lebih lama dari itu gagal cepat agar siklus tidak molor.
// Hasil sukses DAN gagal di-cache per batas 5 menit: cek CA / siklus
// yang sama tidak mengulang panggilan untuk pair yang sama.
// limit 96 candle = 8 jam, cukup untuk watchlist umur <=6 jam
// (dulu 288 = 24 jam, payload 3x tanpa guna).
const candleCache = new Map(); // pair -> {boundary, candles, failed, rateLimited, retryAfterSec}
export async function fetchCandles5mResult(pairAddress, cfg = {}, deps = {}) {
  if (!pairAddress) return { candles: null, failed: true, rateLimited: false, cached: false };
  const now = deps.now ?? Date.now();
  const boundary = Math.floor(now / 300000);
  const hit = candleCache.get(pairAddress);
  if (hit && hit.boundary === boundary) return { ...hit, cached: true };
  for (const [k, v] of candleCache) if (v.boundary < boundary - 1) candleCache.delete(k);
  const limit = cfg.pullback_candle_limit ?? 96;
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/ohlcv/minute?aggregate=5&limit=${limit}&currency=usd`;
  const fetchJson = deps.fetchJson || ((u) => geckoFetchJson(u, {
    priority: 0, cfg, maxBackoffWaitMs: cfg.pullback_candle_max_backoff_wait_ms ?? 15000,
  }));
  try {
    const data = await fetchJson(url);
    const rows = data?.data?.attributes?.ohlcv_list || [];
    const candles = rows.slice().reverse().map(([ts, o, h, l, c, v]) => ({ ts, o, h, l, c, v }));
    const result = { boundary, candles, failed: false, rateLimited: false, retryAfterSec: null };
    candleCache.set(pairAddress, result);
    return { ...result, cached: false };
  } catch (e) {
    const rateLimited = e.status === 429;
    const result = {
      boundary, candles: null, failed: true, rateLimited,
      retryAfterSec: e.retryAfterSec ?? null,
    };
    candleCache.set(pairAddress, result);
    console.log(`[nixon-pullback] candle gagal ${String(pairAddress).slice(0, 8)}: ${e.message}`);
    return { ...result, cached: false };
  }
}
export async function fetchCandles5m(pairAddress, cfg = {}, deps = {}) {
  return (await fetchCandles5mResult(pairAddress, cfg, deps)).candles;
}

// --- Guard kewarasan data (BUKAN parameter strategi) ---
// Insiden 2026-12-10 trade #4 Snowball: sinyal candle sah (kedalaman
// -50,5%, rasio 0,92), tapi quote live DexScreener saat entry rusak
// skala: price 1,498e-10, mcUsd $0,15, padahal close candle sinyal
// ~9,8e-5 (MC tersirat ~$97,8K dari athMc $197,6K x (1-50,5%)).
// Harga live menyimpang ~650.000x dari close sinyal; exit 5 menit
// kemudian di harga skala normal 1,53e-4 terbaca PnL +101.424 SOL.
// Sebab: entry memakai live?.priceUsd tanpa validasi apa pun terhadap
// candle yang melahirkan sinyal, dan pair live tidak dicocokkan ke
// pairAddress pool candle (parsePairs memilih pumpswap+likuiditas
// terbesar dari semua pair mint itu — pool lain/glitch skala lolos).
// Guard entry: tolak quote yang tidak konsisten; sinyal dilewati,
// bukan di-entry dengan harga karangan.
export function validateEntryQuote({ price, mcUsd, signal }, cfg = {}) {
  const minMc = cfg.pullback_entry_min_mc_usd ?? 1000;
  const tol = cfg.pullback_entry_price_tolerance_mult ?? 2;
  if (!(price > 0) || !Number.isFinite(price)) return { ok: false, reason: 'harga_entry_tidak_valid' };
  if (!(mcUsd > 0) || !Number.isFinite(mcUsd)) return { ok: false, reason: 'mc_entry_tidak_valid' };
  if (mcUsd < minMc) return { ok: false, reason: 'mc_entry_terlalu_kecil', mcUsd, minMc };
  const close = signal?.signalClose;
  if (!(close > 0)) return { ok: false, reason: 'signal_close_tidak_valid' };
  // Harga live sesaat sesudah close wajar bergerak, tapi tidak
  // berlipat-lipat dalam <7 menit: di luar [close/tol, close*tol]
  // berarti skala/desimal/pair salah, bukan gerakan pasar.
  const priceRatio = price / close;
  if (priceRatio > tol || priceRatio < 1 / tol) {
    return { ok: false, reason: 'harga_entry_menyimpang_candle', priceRatio, signalClose: close };
  }
  // Konsistensi MC vs ATH: mcUsd harus ~ athMcUsd x (1-depth).
  // athMcUsd aproksimasi dari mcUsd x (ath/price), jadi cek ini
  // setara price vs signalClose — tetap dihitung eksplisit agar
  // log penolakan menyebut angka MC yang diharapkan.
  const athMcUsd = approxAthMcUsd(mcUsd, signal.ath, price);
  const depthPct = signal.depthPct ?? (1 - close / signal.ath) * 100;
  const expectedMcUsd = athMcUsd != null ? athMcUsd * (1 - depthPct / 100) : null;
  if (expectedMcUsd > 0) {
    const mcRatio = mcUsd / expectedMcUsd;
    if (mcRatio > tol || mcRatio < 1 / tol) {
      return { ok: false, reason: 'mc_entry_tidak_konsisten_ath', mcRatio, expectedMcUsd, athMcUsd };
    }
  }
  return { ok: true, priceRatio, expectedMcUsd, athMcUsd };
}
// Guard exit: lonjakan mustahil dalam satu cek exit-watch (45 dtk)
// tidak langsung dibukukan. Quote mencurigakan ditahan satu putaran;
// bila cek berikut mengonfirmasi harga sekelas (dalam 20%), exit
// diterima di harga konfirmasi — moonshot asli hanya telat 45 dtk,
// glitch sesaat tidak pernah menyentuh kas. Ambang 10x jauh di atas
// overshoot TP teramati (+62%) dan bukan parameter strategi.
export function validateExitQuote(pos, price, cfg = {}) {
  const maxJump = cfg.pullback_exit_max_jump_mult ?? 10;
  if (!(price > 0) || !Number.isFinite(price) || !(pos?.entryPrice > 0)) {
    return { ok: false, reason: 'harga_exit_tidak_valid' };
  }
  const jump = price / pos.entryPrice;
  if (jump <= maxJump) return { ok: true, jump };
  const prev = pos.suspectExitPrice;
  if (prev > 0 && Math.abs(price / prev - 1) <= 0.2) {
    return { ok: true, jump, confirmedSuspect: true };
  }
  return { ok: false, reason: 'lonjakan_exit_mustahil', jump, suspectExitPrice: price };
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
  // Quote gagal TIDAK melewatkan evaluasi exit (Kaiser): time-stop
  // tetap jalan dinilai mark_fallback harga terakhir; TP/SL butuh
  // quote segar, tidak dipicu harga basi.
  if (!price) return now - pos.entryAt >= (cfg.pullback_time_stop_hours ?? 12) * 3600e3
    ? { type: 'time_stop', valuationStatus: 'mark_fallback' } : null;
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
    fillModel: 'mark_price_fee_model_not_executable_quote', valuationStatus: action.valuationStatus || 'live_quote',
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
// Trade yang diinvalidasi lewat event correction (repair paper,
// mis. trade #4 Snowball harga entry rusak skala) dikeluarkan dari
// statistik, tapi baris mentah entry/exit TIDAK dihapus dari
// pullback-trades.jsonl — riwayat tetap bisa diaudit.
export function invalidatedPositionIds(trades) {
  return new Set(trades
    .filter((t) => t.event === 'correction' && t.invalidatesPositionId != null)
    .map((t) => t.invalidatesPositionId));
}
export function pullbackStats(trades) {
  const invalid = invalidatedPositionIds(trades);
  const closed = trades.filter((t) => t.event === 'exit' && t.closed && !invalid.has(t.positionId));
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
    invalidatedClosed: trades.filter((t) => t.event === 'exit' && t.closed && invalid.has(t.positionId)).length,
  };
}

// Rencana repair paper satu posisi: invalidasi trade rusak data
// tanpa menghapus riwayat mentah. Kas dikembalikan persis seperti
// trade itu tidak pernah terjadi: penyesuaian = -pnlSol exit
// (proceeds - entryCost dibalik). Idempoten: posisi yang sudah
// punya correction ditolak. Fungsi murni; penulisan file di
// src/repair-paper.js (dry-run default, --apply untuk eksekusi).
export function planInvalidation(trades, book, positionId, cfg = {}) {
  const entry = trades.find((t) => t.event === 'entry' && t.positionId === positionId);
  const exit = trades.find((t) => t.event === 'exit' && t.positionId === positionId && t.closed);
  if (!entry) return { ok: false, reason: `entry posisi ${positionId} tidak ditemukan` };
  if (invalidatedPositionIds(trades).has(positionId)) {
    return { ok: false, reason: `posisi ${positionId} sudah diinvalidasi sebelumnya` };
  }
  const openPos = (book.positions || []).find((p) => p.id === positionId);
  if (!exit && !openPos) return { ok: false, reason: `posisi ${positionId} tidak terbuka dan tidak ada exit` };
  // Posisi masih terbuka: kembalikan entryCost, buang posisinya.
  // Sudah exit: balik PnL-nya saja.
  const cashAdjustmentSol = exit ? -exit.pnlSol : entryCostSol(openPos, cfg);
  return {
    ok: true, positionId, mint: entry.mint, name: entry.name, symbol: entry.symbol,
    cashAdjustmentSol,
    cashBeforeSol: book.cashSol,
    cashAfterSol: book.cashSol + cashAdjustmentSol,
    removeOpenPosition: !!openPos,
    exitPnlSol: exit?.pnlSol ?? null,
  };
}
