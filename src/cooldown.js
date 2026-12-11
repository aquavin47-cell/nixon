// nixon play ke-2: cooldown swing (paper-forward, TERPISAH dari pullback).
// Aturan persis sel terpilih uji 2026-12-10 (35 token, n=13, test n=5
// exp +15,0% — kandidat, BUKAN bukti edge; survivorship berat):
// candle 1h, umur pool >=24 jam saat sinyal, ATH = high tertinggi
// SEBELUM candle sinyal dan ATH itu >=12 jam sebelum sinyal, close
// -50..-70% dari ATH, sideways 24 jam (range high/low <=100%),
// volume 24 jam >=$20K, entry segera sesudah close (proksi open
// candle berikut di backtest), TP +100%, SL -40%, time-stop 120 jam,
// fee 0,5%/sisi (=1% pulang-pergi seperti backtest), size 0,1 SOL,
// maks 3 posisi, kas paper sendiri 1 SOL.
// Kas/statistik/journal/data cooldown-* sendiri; label Telegram
// [nixon-cooldown]. Paper saja: tidak ada wallet, tidak ada uang asli.
import fs from 'node:fs';
import path from 'node:path';
import { geckoFetchJson } from './gecko.js';
import { parseGeckoPools } from './discovery.js';
import { validateEntryQuote, validateExitQuote, approxAthMcUsd } from './pullback.js';

export const COOLDOWN_LABEL = '[nixon-cooldown]';

// Analisis sinyal cooldown dari candle 1h lama->baru {ts,o,h,l,c,v}
// (ts detik, hanya candle tutup). Sinyal hanya sah di candle
// TERAKHIR: sinyal lampau tidak dikejar (entry backtest = open
// candle berikut). ATH dari candle SEBELUM sinyal saja, persis
// backtest (high candle sinyal tidak ikut ATH).
export function analyzeCooldown(candles, cfg = {}, { pairCreatedAt = null, nowMs = Date.now() } = {}) {
  const minAgeH = cfg.cooldown_min_age_hours ?? 24;
  const athMinAgeH = cfg.cooldown_ath_min_age_hours ?? 12;
  const depthMin = cfg.cooldown_depth_min_pct ?? 50;
  const depthMax = cfg.cooldown_depth_max_pct ?? 70;
  const sideH = cfg.cooldown_sideways_hours ?? 24;
  const rangeMax = cfg.cooldown_sideways_range_max_pct ?? 100;
  const volMin = cfg.cooldown_vol24_min_usd ?? 20000;
  const c = (candles || []).filter((x) => x && x.c > 0);
  if (c.length < Math.max(48, sideH)) return { phase: 'kurang_candle', candles: c.length };
  const i = c.length - 1;
  const sig = c[i];
  // Umur pool saat close sinyal; fallback umur dari candle pertama
  // (backtest: indeks candle >=24 dari candle pertama).
  const signalCloseMs = (sig.ts + 3600) * 1000;
  const ageH = pairCreatedAt
    ? (signalCloseMs - pairCreatedAt) / 3600e3
    : i; // candle ke-i, 1 candle = 1 jam sejak candle pertama
  let ath = -1, athI = -1;
  for (let j = 0; j < i; j++) if (c[j].h > ath) { ath = c[j].h; athI = j; }
  if (!(ath > 0)) return { phase: 'tanpa_ath' };
  const depthPct = (1 - sig.c / ath) * 100;
  const win = c.slice(i - sideH + 1, i + 1);
  const rangePct = win.length >= sideH
    ? (Math.max(...win.map((x) => x.h)) / Math.min(...win.map((x) => x.l)) - 1) * 100
    : null;
  const vol24Usd = c.slice(Math.max(0, i - 23), i + 1).reduce((s, x) => s + (x.v || 0), 0);
  const base = {
    ath, athTs: c[athI].ts, athAgeHours: i - athI, depthPct,
    rangePct, vol24Usd, ageHours: ageH,
    signalTs: sig.ts, signalClose: sig.c,
    episodeKey: `${c[athI].ts}`,
  };
  const fails = [];
  if (ageH < minAgeH) fails.push('umur');
  if (i - athI < athMinAgeH) fails.push('ath_terlalu_baru');
  if (depthPct < depthMin || depthPct > depthMax) fails.push('kedalaman');
  if (rangePct == null || rangePct > rangeMax) fails.push('sideways');
  if (vol24Usd < volMin) fails.push('volume24');
  if (fails.length) return { phase: 'waiting', fails, ...base };
  return { phase: 'signal', fails, ...base };
}

// Candle 1h tutup saja: ts + 3600 <= now (+5 dtk toleransi terbit).
export function closedCandles1h(candles, nowMs = Date.now()) {
  return (candles || []).filter((c) => c.ts + 3600 <= nowMs / 1000 + 5);
}

// Candle 1h GeckoTerminal lewat gerbang global yang sama dengan
// pullback (pacing + backoff 429 bersama), prioritas di bawah
// candle pullback (sinyal 5m lebih segar). Cache per batas jam:
// scan ulang dalam jam yang sama tidak mengulang panggilan.
// limit 1000 = ~41 hari, jendela ATH terpanjang yang tersedia.
const candle1hCache = new Map();
export async function fetchCandles1hResult(pairAddress, cfg = {}, deps = {}) {
  if (!pairAddress) return { candles: null, failed: true, rateLimited: false, cached: false };
  const now = deps.now ?? Date.now();
  const boundary = Math.floor(now / 3600000);
  const hit = candle1hCache.get(pairAddress);
  if (hit && hit.boundary === boundary) return { ...hit, cached: true };
  for (const [k, v] of candle1hCache) if (v.boundary < boundary - 1) candle1hCache.delete(k);
  const limit = cfg.cooldown_candle_limit ?? 1000;
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/ohlcv/hour?aggregate=1&limit=${limit}&currency=usd`;
  const fetchJson = deps.fetchJson || ((u) => geckoFetchJson(u, {
    priority: 1, cfg, maxBackoffWaitMs: cfg.cooldown_candle_max_backoff_wait_ms ?? 60000,
  }));
  try {
    const data = await fetchJson(url);
    const rows = data?.data?.attributes?.ohlcv_list || [];
    const candles = rows.slice().reverse().map(([ts, o, h, l, c, v]) => ({ ts, o, h, l, c, v }));
    const result = { boundary, candles, failed: false, rateLimited: false, retryAfterSec: null };
    candle1hCache.set(pairAddress, result);
    return { ...result, cached: false };
  } catch (e) {
    const result = {
      boundary, candles: null, failed: true,
      rateLimited: e.status === 429, retryAfterSec: e.retryAfterSec ?? null,
    };
    candle1hCache.set(pairAddress, result);
    console.log(`${COOLDOWN_LABEL} candle 1h gagal ${String(pairAddress).slice(0, 8)}: ${e.message}`);
    return { ...result, cached: false };
  }
}

// Universe cooldown (operasional, bukan parameter strategi): pool
// umur >=24 jam dan <=60 hari (candle 1h limit 1000 hanya ~41 hari,
// ATH token lebih tua tidak terlihat), volume 24j pool >= ambang
// sinyal sebagai prefilter hemat API. Venue sama dengan universe
// uji: pumpswap + raydium + meteora.
export function cooldownWorthWatching(pool, cfg = {}, now = Date.now()) {
  if (!pool?.mint || !pool.pairAddress) return false;
  if (pool.ageDays == null) return false;
  const ageH = pool.ageDays * 24;
  if (ageH < (cfg.cooldown_min_age_hours ?? 24)) return false;
  if (pool.ageDays > (cfg.cooldown_max_age_days ?? 60)) return false;
  if ((pool.volumeH24Usd || 0) < (cfg.cooldown_vol24_min_usd ?? 20000)) return false;
  if (!(pool.mcUsd > 0)) return false;
  return true;
}

// Gabung watchlist cooldown persisten: dedupe mint (volume terbesar
// menang), buang kedaluwarsa umur, cap dengan prioritas volume 24j
// + yang belum lama dicek. Posisi terbuka selalu dipertahankan.
export function mergeCooldownWatch(existing = {}, incoming = [], cfg = {}, now = Date.now(), openMints = new Set()) {
  const cap = cfg.cooldown_max_watched ?? 40;
  const watch = { ...existing };
  for (const t of incoming) {
    if (!cooldownWorthWatching(t, cfg, now) && !openMints.has(t.mint)) continue;
    const prev = watch[t.mint];
    watch[t.mint] = {
      ...prev, ...t,
      lastCheckAt: prev?.lastCheckAt || 0,
      lastPhase: prev?.lastPhase || null,
      lastSeen: now,
    };
  }
  for (const mint of Object.keys(watch)) {
    const w = watch[mint];
    if (w.pairCreatedAt) w.ageDays = (now - w.pairCreatedAt) / 86400e3;
    if (!openMints.has(mint) && !cooldownWorthWatching(w, cfg, now)) delete watch[mint];
  }
  const sorted = Object.values(watch).sort((a, b) =>
    (openMints.has(b.mint) - openMints.has(a.mint))
    || (b.volumeH24Usd || 0) - (a.volumeH24Usd || 0));
  return sorted.slice(0, Math.max(cap, openMints.size));
}

// --- Paper cooldown (kas sendiri, terpisah dari pullback) ---
const fee = (cfg) => (cfg.cooldown_fee_pct_per_side ?? 0.5) / 100;
export function cooldownEntryCostSol(pos, cfg) { return pos.sizeSol * (1 + fee(cfg)); }
export function openCooldownPosition({ id, token, signal, price, now, cfg }) {
  const athMcUsd = approxAthMcUsd(token.mcUsd ?? null, signal.ath, price);
  return {
    id, mint: token.mint, name: token.name, symbol: token.symbol,
    pairAddress: token.pairAddress || null, venue: token.venue || token.dexId || null,
    entryAt: now, entryPrice: price, entryMcUsd: token.mcUsd ?? null, athMcUsd,
    sizeSol: cfg.cooldown_size_sol ?? 0.1,
    signal: {
      ath: signal.ath, athMcUsd, athTs: signal.athTs, athAgeHours: signal.athAgeHours,
      signalTs: signal.signalTs, depthPct: signal.depthPct,
      rangePct: signal.rangePct, vol24Usd: signal.vol24Usd,
      ageHours: signal.ageHours, episodeKey: signal.episodeKey,
    },
    lastPrice: price, lastMcUsd: token.mcUsd ?? null, lastSeenAt: now,
  };
}
export function cooldownTriggers(pos, cfg) {
  const tp = 1 + (cfg.cooldown_tp_pct ?? 100) / 100;
  const sl = 1 - (cfg.cooldown_sl_pct ?? 40) / 100;
  return {
    tpPrice: pos.entryPrice * tp, slPrice: pos.entryPrice * sl,
    tpMcUsd: pos.entryMcUsd ? pos.entryMcUsd * tp : null,
    slMcUsd: pos.entryMcUsd ? pos.entryMcUsd * sl : null,
    timeStopAt: pos.entryAt + (cfg.cooldown_time_stop_hours ?? 120) * 3600e3,
  };
}
export function evaluateCooldownExit(pos, price, now, cfg) {
  // Quote gagal TIDAK melewatkan evaluasi exit (Kaiser): time-stop
  // tetap jalan dinilai mark_fallback harga terakhir; TP/SL butuh
  // quote segar, tidak dipicu harga basi.
  if (!price) return now - pos.entryAt >= (cfg.cooldown_time_stop_hours ?? 120) * 3600e3
    ? { type: 'time_stop', valuationStatus: 'mark_fallback' } : null;
  if (price >= pos.entryPrice * (1 + (cfg.cooldown_tp_pct ?? 100) / 100)) return { type: 'tp' };
  if (price <= pos.entryPrice * (1 - (cfg.cooldown_sl_pct ?? 40) / 100)) return { type: 'sl' };
  if (now - pos.entryAt >= (cfg.cooldown_time_stop_hours ?? 120) * 3600e3) return { type: 'time_stop' };
  return null;
}
export function applyCooldownExit(pos, action, price, mcUsd, now, cfg) {
  const proceeds = pos.sizeSol * (price / pos.entryPrice) * (1 - fee(cfg));
  const pnlSol = proceeds - cooldownEntryCostSol(pos, cfg);
  return {
    event: 'exit', play: 'cooldown', positionId: pos.id, mint: pos.mint,
    name: pos.name, symbol: pos.symbol, reason: action.type,
    price, mcUsd, athMcUsd: pos.athMcUsd ?? null, entryMcUsd: pos.entryMcUsd ?? null,
    pnlSol, pnlPct: (pnlSol / pos.sizeSol) * 100,
    fillModel: 'mark_price_fee_model_not_executable_quote', valuationStatus: action.valuationStatus || 'live_quote',
    proceedsSol: proceeds, closed: true,
    totalPnlSol: pnlSol, totalPnlPct: (pnlSol / pos.sizeSol) * 100,
    depthPct: pos.signal?.depthPct ?? null,
    rangePct: pos.signal?.rangePct ?? null,
    vol24Usd: pos.signal?.vol24Usd ?? null,
    holdHours: (now - pos.entryAt) / 3600e3, at: now,
  };
}
export function cooldownEquitySol(book, cfg) {
  let eq = book.cashSol;
  for (const pos of book.positions) {
    if (pos.lastPrice && pos.entryPrice) eq += pos.sizeSol * (pos.lastPrice / pos.entryPrice) * (1 - fee(cfg));
  }
  return eq;
}
export function cooldownStats(trades) {
  const closed = trades.filter((t) => t.event === 'exit' && t.closed);
  const wins = closed.filter((t) => t.totalPnlSol > 0).length;
  return {
    closed: closed.length, wins,
    winRatePct: closed.length ? (wins / closed.length) * 100 : null,
    expectancyPct: closed.length ? closed.reduce((s, t) => s + t.totalPnlPct, 0) / closed.length : null,
    totalPnlSol: closed.reduce((s, t) => s + t.totalPnlSol, 0),
  };
}

// Journal tesis otomatis (4 syarat artikel, ditulis SEBELUM entry
// dibukukan, timestamp = waktu sinyal diputuskan).
export function cooldownThesis({ token, signal, price, now, cfg }) {
  return {
    event: 'thesis', play: 'cooldown', at: now,
    mint: token.mint, name: token.name, symbol: token.symbol,
    apa: `${token.name} (${token.symbol}) cooldown swing: close 1h -${signal.depthPct.toFixed(1)}% dari ATH, sideways 24j range ${signal.rangePct.toFixed(1)}%, volume 24j $${Math.round(signal.vol24Usd).toLocaleString('en-US')}, umur pool ${(signal.ageHours / 24).toFixed(1)} hari, ATH ${(signal.athAgeHours / 24).toFixed(1)} hari lalu.`,
    kenapa: `Zona cooldown -50..-70% + sideways + volume hidup adalah sel terpilih uji 2026-12-10 (test exp +15,0%, n=5, survivorship berat — kandidat, bukan bukti). Entry MC ${token.mcUsd ? '$' + Math.round(token.mcUsd).toLocaleString('en-US') : '?'}, size ${cfg.cooldown_size_sol ?? 0.1} SOL paper.`,
    pembatal: `Harga tembus SL -${cfg.cooldown_sl_pct ?? 40}% dari entry, atau ${cfg.cooldown_time_stop_hours ?? 120} jam tanpa TP +${cfg.cooldown_tp_pct ?? 100}% (time-stop).`,
    kapanCut: `Otomatis di SL/time-stop; tidak ada averaging down, tidak ada perpanjangan.`,
    signal: {
      depthPct: signal.depthPct, rangePct: signal.rangePct,
      vol24Usd: signal.vol24Usd, ageHours: signal.ageHours,
      athTs: signal.athTs, signalTs: signal.signalTs, episodeKey: signal.episodeKey,
    },
    entryPrice: price,
  };
}

// Tesis 4 syarat yang sama persis dengan journal, untuk Telegram
// entry (permintaan user 2026-12-10: tesis dikirim ke Telegram).
export function cooldownThesisTelegramText(thesis) {
  return [
    'Tesis (4 syarat):',
    `1. Apa: ${thesis.apa}`,
    `2. Kenapa: ${thesis.kenapa}`,
    `3. Pembatal: ${thesis.pembatal}`,
    `4. Kapan cut: ${thesis.kapanCut}`,
  ].join('\n');
}

export function cooldownOutcomeText(reason) {
  return reason === 'tp'
    ? 'Tesis cooldown terbukti di trade ini: pantulan mencapai TP.'
    : reason === 'sl'
      ? 'Tesis batal: harga tembus SL, cut otomatis sesuai rencana.'
      : 'Tesis kedaluwarsa: time-stop tanpa TP, posisi ditutup sesuai rencana.';
}

// Runner cooldown: discovery + scan candle 1h berkala hemat API,
// monitor exit, semua file data/cooldown-* sendiri.
// deps: { cfg, root, notify, fetchTokensBatch, geckoJson, fmtUsd, log }
// - geckoJson(url): gerbang Gecko bersama (prioritas discovery).
// - fetchTokensBatch(mints, expectedPairByMint): DexScreener batch.
export function createCooldownRunner(deps) {
  const { cfg, root, notify, fetchTokensBatch, geckoJson, fmtUsd = (n) => String(n), log = console.log } = deps;
  const WATCH_FILE = path.join(root, 'data', 'cooldown-watch.json');
  const POSITIONS_FILE = path.join(root, 'data', 'cooldown-positions.json');
  const TRADES_FILE = path.join(root, 'data', 'cooldown-trades.jsonl');
  const STATE_FILE = path.join(root, 'data', 'cooldown-state.json');
  const JOURNAL_FILE = path.join(root, 'data', 'cooldown-journal.jsonl');
  const loadJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
  const saveJson = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 1)); };
  const appendJsonl = (f, rec) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, JSON.stringify(rec) + '\n'); };
  const loadJsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  const book = loadJson(POSITIONS_FILE, null) || { cashSol: cfg.cooldown_capital_sol ?? 1, positions: [], nextId: 1 };
  const cstate = loadJson(STATE_FILE, { episodes: {}, nextDiscoveryPage: 1, lastScanAt: null });
  cstate.episodes ||= {};
  const saveBook = () => saveJson(POSITIONS_FILE, book);
  const saveState = () => saveJson(STATE_FILE, cstate);
  let queue = Promise.resolve();
  const withLock = (fn) => { const run = queue.then(fn, fn); queue = run.then(() => {}, () => {}); return run; };

  const dexes = cfg.cooldown_dexes ?? ['pumpswap', 'raydium', 'meteora'];
  // Discovery hemat: tiap scan hanya sebagian halaman, rotasi antar
  // dex/halaman (default 2 panggilan/scan, halaman 1..5 per dex,
  // urut volume 24j). Watchlist persisten menampung sisanya.
  async function discover(now = Date.now()) {
    const perScan = cfg.cooldown_discovery_pages_per_scan ?? 2;
    const maxPage = cfg.cooldown_discovery_max_page ?? 5;
    const totalSlots = dexes.length * maxPage;
    const found = [];
    const fetched = [];
    for (let k = 0; k < perScan; k++) {
      const slot = ((cstate.nextDiscoveryPage || 1) - 1 + k) % totalSlots;
      // Selang-seling dex dulu (pumpswap p1, raydium p1, meteora p1,
      // pumpswap p2, ...) agar halaman teratas semua dex terjangkau
      // dalam scan-scan pertama, bukan satu dex habis dulu.
      const dex = dexes[slot % dexes.length];
      const page = Math.floor(slot / dexes.length) + 1;
      try {
        const data = await geckoJson(`https://api.geckoterminal.com/api/v2/networks/solana/dexes/${dex}/pools?page=${page}&sort=h24_volume_usd_desc`);
        for (const p of parseGeckoPools(data, now)) {
          if (cooldownWorthWatching(p, cfg, now)) found.push(p);
        }
        fetched.push(`${dex}p${page}`);
      } catch (e) {
        fetched.push(`${dex}p${page}(gagal)`);
        log(`${COOLDOWN_LABEL} discovery ${dex} halaman ${page} gagal: ${e.message}`);
      }
    }
    cstate.nextDiscoveryPage = ((cstate.nextDiscoveryPage || 1) - 1 + perScan) % totalSlots + 1;
    saveState();
    return { found, fetched };
  }

  function loadWatch(now = Date.now()) {
    const openMints = new Set(book.positions.map((p) => p.mint));
    const entries = mergeCooldownWatch(loadJson(WATCH_FILE, {}), [], cfg, now, openMints);
    saveJson(WATCH_FILE, Object.fromEntries(entries.map((w) => [w.mint, w])));
    return entries;
  }
  function mergeWatch(incoming, now = Date.now()) {
    const openMints = new Set(book.positions.map((p) => p.mint));
    const entries = mergeCooldownWatch(loadJson(WATCH_FILE, {}), incoming, cfg, now, openMints);
    saveJson(WATCH_FILE, Object.fromEntries(entries.map((w) => [w.mint, w])));
    return entries;
  }

  const REASON = { tp: `TP +${cfg.cooldown_tp_pct ?? 100}%`, sl: `SL -${cfg.cooldown_sl_pct ?? 40}%`, time_stop: `time-stop ${cfg.cooldown_time_stop_hours ?? 120} jam` };
  async function monitorPositions() {
    if (!book.positions.length) return 0;
    const expected = new Map(book.positions.filter((p) => p.pairAddress).map((p) => [p.mint, p.pairAddress]));
    let byMint = new Map();
    try {
      for (const t of await fetchTokensBatch(book.positions.map((p) => p.mint), expected)) byMint.set(t.mint, t);
    } catch (e) { log(`${COOLDOWN_LABEL} monitor batch gagal: ${e.message} — evaluasi exit lanjut mark_fallback`); }
    const notices = await withLock(() => {
      const out = [];
      const now = Date.now();
      for (const pos of [...book.positions]) {
        const t = byMint.get(pos.mint);
        if (!t?.priceUsd) {
          const action = evaluateCooldownExit(pos, null, now, cfg);
          if (action && pos.lastPrice) {
            const rec = applyCooldownExit(pos, action, pos.lastPrice, pos.lastMcUsd, now, cfg);
            book.cashSol += rec.proceedsSol; appendJsonl(TRADES_FILE, rec);
            book.positions = book.positions.filter((p) => p.id !== pos.id);
            out.push(`${COOLDOWN_LABEL} EXIT ${pos.name} (${pos.symbol}) — time-stop (quote gagal, mark_fallback)\nPnL ${rec.pnlSol >= 0 ? '+' : ''}${rec.pnlSol.toFixed(4)} SOL\nCA: ${pos.mint}`);
          }
          continue;
        }
        const guard = validateExitQuote(pos, t.priceUsd, cfg);
        if (!guard.ok) {
          if (pos.suspectExitPrice !== guard.suspectExitPrice) {
            log(`${COOLDOWN_LABEL} EXIT DITAHAN ${pos.name} (${pos.symbol}): ${guard.reason} harga ${t.priceUsd} = ${guard.jump?.toFixed(1)}x entry, menunggu konfirmasi. CA: ${pos.mint}`);
          }
          pos.suspectExitPrice = guard.suspectExitPrice ?? pos.suspectExitPrice;
          continue;
        }
        delete pos.suspectExitPrice;
        pos.lastPrice = t.priceUsd; pos.lastMcUsd = t.mcUsd; pos.lastSeenAt = now;
        const action = evaluateCooldownExit(pos, t.priceUsd, now, cfg);
        if (!action) continue;
        const rec = applyCooldownExit(pos, action, t.priceUsd, t.mcUsd, now, cfg);
        book.cashSol += rec.proceedsSol;
        appendJsonl(TRADES_FILE, rec);
        const penilaian = cooldownOutcomeText(rec.reason);
        appendJsonl(JOURNAL_FILE, {
          event: 'outcome', play: 'cooldown', at: now, positionId: pos.id,
          mint: pos.mint, name: pos.name, symbol: pos.symbol, reason: rec.reason,
          pnlSol: rec.pnlSol, pnlPct: rec.pnlPct, holdHours: rec.holdHours,
          penilaian,
        });
        book.positions = book.positions.filter((p) => p.id !== pos.id);
        out.push(`${COOLDOWN_LABEL} EXIT ${pos.name} (${pos.symbol}) — ${REASON[rec.reason]}\nPnL ${rec.pnlSol >= 0 ? '+' : ''}${rec.pnlSol.toFixed(4)} SOL (${rec.pnlPct >= 0 ? '+' : ''}${rec.pnlPct.toFixed(1)}%) · hold ${rec.holdHours.toFixed(1)} jam\nHasil tesis: ${penilaian}\nMC ${fmtUsd(t.mcUsd)} · kas cooldown ${book.cashSol.toFixed(4)} SOL\nCA: ${pos.mint}`);
      }
      saveBook();
      return out;
    });
    for (const text of notices) await notify(text);
    return notices.length;
  }

  async function scanOnce(now = Date.now()) {
    const disc = await discover(now);
    let watched = mergeWatch(disc.found, now);
    const openMints = new Set(book.positions.map((p) => p.mint));
    // Cek candle: semua watchlist (cap 40) tiap scan jam-an, yang
    // paling lama tidak dicek dulu. 40 panggilan/jam lewat gerbang
    // pacing 5 dtk, prioritas di bawah candle pullback.
    const cap = cfg.cooldown_max_candle_checks_per_scan ?? 40;
    const candidates = watched
      .filter((t) => t.pairAddress && !openMints.has(t.mint))
      .sort((a, b) => (a.lastCheckAt || 0) - (b.lastCheckAt || 0))
      .slice(0, cap);
    let signals = 0, candleFailed = 0, candleEmpty = 0;
    const watchByMint = new Map(watched.map((w) => [w.mint, w]));
    for (const t of candidates) {
      const res = await (deps.fetchCandles1h || fetchCandles1hResult)(t.pairAddress, cfg);
      const candles = closedCandles1h(res.candles, now);
      const w = watchByMint.get(t.mint);
      if (!candles?.length) {
        if (res.failed) candleFailed++; else candleEmpty++;
        if (w && !res.rateLimited) { w.lastCheckAt = now; w.lastPhase = 'candle_kosong'; }
        if (res.rateLimited) break; // backoff global jalan, scan berikut saja
        continue;
      }
      const sig = analyzeCooldown(candles, cfg, { pairCreatedAt: t.pairCreatedAt, nowMs: now });
      if (w) { w.lastCheckAt = now; w.lastPhase = sig.phase; w.lastDepthPct = sig.depthPct ?? null; }
      if (sig.phase !== 'signal') continue;
      // Sinyal segar saja: close candle sinyal maks ~1 jam lalu
      // (scan jam-an; entry proksi open candle berikut).
      const signalAgeMin = (now / 1000 - (sig.signalTs + 3600)) / 60;
      if (signalAgeMin > (cfg.cooldown_signal_max_age_min ?? 65)) continue;
      const prev = cstate.episodes[t.mint];
      if (prev && prev.episodeKey === sig.episodeKey) continue; // 1 trade/episode ATH
      signals++;
      cstate.episodes[t.mint] = { episodeKey: sig.episodeKey, at: now, action: 'signal' };
      saveState();
      let live = null;
      const expectedPair = t.pairAddress ? new Map([[t.mint, t.pairAddress]]) : null;
      try { live = (await fetchTokensBatch([t.mint], expectedPair))[0] || null; } catch { /* fallback candle */ }
      const token = live ? { ...t, ...live, pairAddress: t.pairAddress } : t;
      const price = live?.priceUsd || sig.signalClose;
      const guard = validateEntryQuote({ price, mcUsd: token.mcUsd, signal: sig }, cfg);
      if (!guard.ok) {
        cstate.episodes[t.mint].action = 'skip_harga_invalid'; saveState();
        log(`${COOLDOWN_LABEL} ENTRY DITOLAK ${t.name} (${t.symbol}): ${guard.reason} harga ${price} vs close sinyal ${sig.signalClose}, MC ${fmtUsd(token.mcUsd)}. CA: ${t.mint}`);
        await notify(`${COOLDOWN_LABEL} ENTRY DITOLAK ${t.name} (${t.symbol}) — data harga tidak waras (${guard.reason})\nSinyal cooldown -${sig.depthPct.toFixed(1)}% dilewati, kas cooldown tidak disentuh.\nCA: ${t.mint}`);
        continue;
      }
      await notify(`${COOLDOWN_LABEL} SINYAL ${t.name} (${t.symbol})\nClose 1h -${sig.depthPct.toFixed(1)}% ATH · sideways 24j range ${sig.rangePct.toFixed(1)}% · volume 24j ${fmtUsd(sig.vol24Usd)} · umur pool ${(sig.ageHours / 24).toFixed(1)} hari\nMC ${fmtUsd(token.mcUsd)} · TP +${cfg.cooldown_tp_pct ?? 100}% · SL -${cfg.cooldown_sl_pct ?? 40}% · time-stop ${cfg.cooldown_time_stop_hours ?? 120} jam\nCA: ${t.mint}`);
      const opened = await withLock(() => {
        if (book.positions.length >= (cfg.cooldown_max_positions ?? 3)) { cstate.episodes[t.mint].action = 'skip_penuh'; saveState(); return null; }
        if (book.positions.some((p) => p.mint === t.mint)) { cstate.episodes[t.mint].action = 'skip_sudah_terbuka'; saveState(); return null; }
        const pos = openCooldownPosition({ id: book.nextId++, token, signal: sig, price, now: Date.now(), cfg });
        if (book.cashSol < cooldownEntryCostSol(pos, cfg)) { cstate.episodes[t.mint].action = 'skip_kas'; saveState(); return null; }
        // Journal tesis ditulis sebelum entry dibukukan; objek yang
        // sama dikirim ke Telegram sesudah entry.
        const thesis = { ...cooldownThesis({ token, signal: sig, price, now: Date.now(), cfg }), positionId: pos.id };
        appendJsonl(JOURNAL_FILE, thesis);
        book.cashSol -= cooldownEntryCostSol(pos, cfg);
        book.positions.push(pos);
        cstate.episodes[t.mint].action = 'entry'; saveState(); saveBook();
        appendJsonl(TRADES_FILE, {
          event: 'entry', play: 'cooldown', positionId: pos.id, mint: pos.mint,
          name: pos.name, symbol: pos.symbol, price, mcUsd: pos.entryMcUsd,
          athMcUsd: pos.athMcUsd, sizeSol: pos.sizeSol, depthPct: sig.depthPct,
          rangePct: sig.rangePct, vol24Usd: sig.vol24Usd, ageHours: sig.ageHours, at: pos.entryAt,
        });
        return { pos, thesis };
      });
      if (!opened) continue;
      const trig = cooldownTriggers(opened.pos, cfg);
      await notify(`${COOLDOWN_LABEL} ENTRY paper ${opened.pos.name} (${opened.pos.symbol}) ${opened.pos.sizeSol} SOL\nMC ${fmtUsd(opened.pos.entryMcUsd)} · ATH MC ±${fmtUsd(opened.pos.athMcUsd)} · TP ${fmtUsd(trig.tpMcUsd)} · SL ${fmtUsd(trig.slMcUsd)} · kas cooldown sisa ${book.cashSol.toFixed(4)} SOL\n${cooldownThesisTelegramText(opened.thesis)}\nCA: ${opened.pos.mint}`);
    }
    saveJson(WATCH_FILE, Object.fromEntries([...watchByMint.values()].map((w) => [w.mint, w])));
    await monitorPositions();
    cstate.lastScanAt = now;
    cstate.lastScan = { watched: watched.length, checked: candidates.length, signals, candleFailed, candleEmpty, discovery: disc.fetched };
    saveState();
    log(`${COOLDOWN_LABEL} scan: discovery ${disc.fetched.join(',')} -> ${disc.found.length} layak, dipantau ${watched.length}, dicek candle 1h ${candidates.length}, ${signals} sinyal, candle gagal ${candleFailed}, kosong ${candleEmpty}, posisi terbuka ${book.positions.length}, kas ${book.cashSol.toFixed(4)} SOL`);
    return cstate.lastScan;
  }

  function getState() {
    const trades = loadJsonl(TRADES_FILE);
    const journal = loadJsonl(JOURNAL_FILE);
    return {
      label: COOLDOWN_LABEL,
      cashSol: book.cashSol,
      equitySol: cooldownEquitySol(book, cfg),
      positions: book.positions.map((p) => ({ ...p, triggers: cooldownTriggers(p, cfg) })),
      stats: cooldownStats(trades),
      history: trades.slice(-20).reverse(),
      journal: journal.slice(-20).reverse(),
      watched: loadJson(WATCH_FILE, {}) ? Object.keys(loadJson(WATCH_FILE, {})).length : 0,
      lastScanAt: cstate.lastScanAt, lastScan: cstate.lastScan || null,
    };
  }

  return { scanOnce, monitorPositions, getState, book, files: { WATCH_FILE, POSITIONS_FILE, TRADES_FILE, STATE_FILE, JOURNAL_FILE } };
}
