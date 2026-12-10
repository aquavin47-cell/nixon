// nixon — SATU play: pullback pasca-migrasi, paper-forward saja.
// Discovery token migrasi PumpSwap segar (DexScreener + GeckoTerminal),
// loop cepat sejajar batas candle 5 menit agar entry segera sesudah close
// (telat <5 menit; telat 10 menit membunuh edge di backtest).
// Sinyal: ATH episode pertama beku saat pullback >=25%, close 5m di zona
// -40..-60% ATH beku + rasio up/down-volume sejak pullback >0,5 (config).
// TP +40%, SL -25%, time-stop 12 jam, size 0,1 SOL, maks 3, kas 1 SOL.
// Play ke-2 cooldown swing (src/cooldown.js) jalan terpisah: kas,
// statistik, journal, data cooldown-*, label [nixon-cooldown].
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverGecko, discoverNewPools, mergeWatchEntries, universeLabel } from './discovery.js';
import { geckoFetchJson } from './gecko.js';
import {
  analyzeEpisode, closedCandles, fetchCandles5m, fetchCandles5mResult, openPullbackPosition, selectCandleChecks,
  entryCostSol, pullbackTriggers, evaluatePullbackExit, applyPullbackExit,
  pullbackEquitySol, pullbackStats, validateEntryQuote, validateExitQuote,
} from './pullback.js';
import { createCooldownRunner } from './cooldown.js';
import { startMiniApp } from './miniapp.js';
import { startTelegramBot, fmtUsd } from './telegram.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
for (const line of (fs.existsSync(path.join(ROOT, '.env')) ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : '').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}
const DEMO = process.argv.includes('--demo');
const ONCE = process.argv.includes('--once');
const WATCH_FILE = path.join(ROOT, 'data', 'pullback-watch.json');
const POSITIONS_FILE = path.join(ROOT, 'data', 'pullback-positions.json');
const TRADES_FILE = path.join(ROOT, 'data', 'pullback-trades.jsonl');
const STATE_FILE = path.join(ROOT, 'data', 'pullback-state.json');
const TG_OFFSET_FILE = path.join(ROOT, 'data', 'telegram-offset.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const loadJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const saveJson = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 1)); };

const state = { cooldown: null, status: 'mulai', lastRunAt: null, updatedAt: null, watched: 0, admitted: 0, provisional: 0, pendingRefresh: 0, universeLabel: universeLabel(cfg), youngestWatchedMin: null, lastChecked: 0, lastSignals: 0, lastWaiting: 0, lastCheckedAgeHours: null, funnel: null, lastCycle: null, paper: null };
const book = loadJson(POSITIONS_FILE, null) || { cashSol: cfg.pullback_capital_sol ?? 1, positions: [], nextId: 1 };
const pstate = loadJson(STATE_FILE, { nextGeckoPage: 1, episodes: {}, coverage: {} });
pstate.episodes ||= {};
// coverage: mint -> { phase, depthPct, lastCandleCheckAt } fase +
// kedalaman close terakhir tiap token, untuk prioritas waiting /
// mendekati zona (-25 s.d. -40%) + rotasi cek candle.
pstate.coverage ||= {};
const saveBook = () => saveJson(POSITIONS_FILE, book);
const saveState = () => saveJson(STATE_FILE, pstate);
function loadTrades() {
  try { return fs.readFileSync(TRADES_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}
function logTrade(rec) { fs.mkdirSync(path.dirname(TRADES_FILE), { recursive: true }); fs.appendFileSync(TRADES_FILE, JSON.stringify(rec) + '\n'); }
function refreshPaper() {
  const trades = loadTrades();
  state.paper = {
    cashSol: book.cashSol, equitySol: pullbackEquitySol(book, cfg),
    positions: book.positions.map((p) => ({ ...p, triggers: pullbackTriggers(p, cfg) })),
    stats: pullbackStats(trades), history: trades.slice(-20).reverse(),
  };
  state.updatedAt = Date.now();
  syncCooldown();
}
// Funnel fase watchlist dari coverage tersimpan — dihitung ulang tiap
// watchlist berubah (siklus candle DAN polling new_pools antar-siklus)
// agar angka Mini App live, bukan hanya berubah tiap siklus 5 menit.
function computeFunnel(watched) {
  const phaseCount = { tracking: 0, waiting: 0, signal: 0, invalid: 0, passed: 0, belum_dicek: 0 };
  for (const w of watched) {
    const ph = pstate.coverage[w.mint]?.phase;
    phaseCount[ph in phaseCount ? ph : 'belum_dicek']++;
  }
  return phaseCount;
}
function syncWatchState(watched) {
  state.watched = watched.length;
  state.admitted = watched.filter((t) => t.admission === 'admitted').length;
  state.provisional = watched.length - state.admitted;
  state.pendingRefresh = watched.filter((t) => t.admissionPending).length;
  state.universeLabel = universeLabel(cfg);
  state.youngestWatchedMin = watched.length
    ? Math.min(...watched.map((t) => (t.ageDays ?? 9) * 1440)) : null;
  state.funnel = computeFunnel(watched);
  state.lastWaiting = state.funnel.waiting;
  state.updatedAt = Date.now();
  return state.funnel;
}

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) {
    const e = new Error(`${r.status} ${url}`);
    e.status = r.status;
    const ra = Number(r.headers.get('retry-after'));
    if (ra > 0) e.retryAfterSec = ra;
    throw e;
  }
  return r.json();
}
async function notify(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || ONCE) { console.log(text); return; }
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
  }).catch((e) => { console.log(`[nixon-pullback] telegram gagal: ${e.message}`); return null; });
  if (r && !r.ok) console.log(`[nixon-pullback] telegram gagal ${r.status}`);
}

// Semua panggilan Gecko lewat gerbang global (pacing + backoff 429
// bersama, discovery prioritas rendah di bawah candle).
const geckoJson = (url) => geckoFetchJson(url, { priority: 1, cfg, maxBackoffWaitMs: 0 });

// Discovery segar, tiga sumber digabung + dedupe mint:
// new_pools PumpSwap (utama, migrasi sejak awal) + DexScreener
// profiles/boosts + GeckoTerminal pools pumpswap rotasi halaman.
// cacheOnlyNewPools: discovery siklus TIDAK menarik new_pools lagi
// (polling antar-siklus satu-satunya penarik; hemat 6 panggilan/
// siklus untuk cek candle). Bootstrap tetap menarik.
async function discoverMints({ cacheOnlyNewPools = false } = {}) {
  const mints = new Set();
  let dexCount = 0;
  for (const url of [
    'https://api.dexscreener.com/token-profiles/latest/v1',
    'https://api.dexscreener.com/token-boosts/top/v1',
    'https://api.dexscreener.com/token-boosts/latest/v1',
  ]) {
    try { for (const p of await getJson(url)) if (p.chainId === 'solana' && p.tokenAddress) { mints.add(p.tokenAddress); dexCount++; } }
    catch (e) { console.log(`[nixon-pullback] discovery dexscreener gagal: ${e.message}`); }
    await sleep(300);
  }
  const newPools = await discoverNewPools({ state: pstate, cfg, fetchJson: geckoJson, cacheOnly: cacheOnlyNewPools });
  const gecko = await discoverGecko({ state: pstate, cfg, fetchJson: geckoJson });
  pstate.nextGeckoPage = gecko.nextGeckoPage; saveState();
  for (const mint of newPools.pools.keys()) mints.add(mint);
  for (const mint of gecko.pools.keys()) mints.add(mint);
  const youngest = newPools.youngestMin != null ? `, termuda ${newPools.youngestMin.toFixed(1)} menit` : '';
  console.log(`[nixon-pullback] discovery: new_pools halaman ${newPools.fetched.join(',')} -> ${newPools.pools.size} pumpswap${youngest}; dexscreener ${dexCount}; gecko halaman ${gecko.fetched.join(',')} -> ${gecko.pools.size}; total dedupe ${mints.size} mint`);
  return { mints, newPools: [...newPools.pools.values()] };
}

// Batch pair DexScreener: venue, MC, harga, volume, umur pair.
// expectedPairByMint: mint -> pairAddress pool candle/entry. Pair
// yang cocok SELALU menang: insiden Snowball 2026-12-10, quote live
// dari pair lain mint yang sama berskala rusak (price 1,5e-10, MC
// $0,15) lolos karena skor pumpswap+likuiditas tidak mengenal pool
// yang candle-nya melahirkan sinyal.
function parsePairs(pairs, expectedPairByMint = null) {
  const best = new Map();
  for (const p of pairs || []) {
    const mint = p.baseToken?.address; if (!mint) continue;
    const expected = expectedPairByMint?.get(mint);
    // Utamakan pair yang diharapkan, lalu PumpSwap, lalu likuiditas.
    const score = (expected && p.pairAddress === expected ? 1e18 : 0)
      + (p.dexId === 'pumpswap' ? 1e12 : 0) + (p.liquidity?.usd || 0);
    if (!best.has(mint) || score > best.get(mint).score) best.set(mint, { p, score });
  }
  return [...best].map(([mint, { p }]) => ({
    mint, pairAddress: p.pairAddress || null,
    name: p.baseToken?.name || '?', symbol: p.baseToken?.symbol || '?',
    mcUsd: p.marketCap ?? p.fdv ?? 0,
    priceUsd: p.priceUsd ? Number(p.priceUsd) : null,
    volumeH24Usd: p.volume?.h24 ?? null,
    pairCreatedAt: p.pairCreatedAt ?? null,
    ageDays: p.pairCreatedAt ? (Date.now() - p.pairCreatedAt) / 86400e3 : null,
    venue: p.dexId,
  }));
}
// Satu panggilan DexScreener untuk maks 30 mint (exit-watch: maks 3 posisi).
async function fetchTokensBatch(mints, expectedPairByMint = null) {
  const list = [...new Set(mints)].slice(0, 30);
  if (!list.length) return [];
  return parsePairs(await getJson(`https://api.dexscreener.com/tokens/v1/solana/${list.join(',')}`), expectedPairByMint);
}
async function enrich(mints) {
  const list = [...mints];
  const out = [];
  for (let i = 0; i < list.length; i += 30) {
    try { out.push(...await fetchTokensBatch(list.slice(i, i + 30))); }
    catch (e) { console.log(`[nixon-pullback] batch gagal: ${e.message}`); continue; }
    await sleep(300);
  }
  return out;
}

// Play ke-2 cooldown: runner terpisah (kas/statistik/journal/data
// cooldown-* sendiri). Berbagi gerbang Gecko + batch DexScreener +
// Telegram yang sama, label [nixon-cooldown].
const cooldown = createCooldownRunner({
  cfg, root: ROOT, notify, fetchTokensBatch, geckoJson, fmtUsd,
});
function syncCooldown() { try { state.cooldown = cooldown.getState(); } catch (e) { console.log(`[nixon-cooldown] state gagal: ${e.message}`); } state.updatedAt = Date.now(); }

// Watchlist persisten universe TERFILTER (cap 60, admission MC>=$20K
// pada umur >=10 menit dari MC refresh, provisional <10 menit; lihat
// mergeWatchEntries di discovery.js). Cek candle tetap 18/siklus.
function mergeWatch(tokens) {
  const watch = loadJson(WATCH_FILE, {});
  const r = mergeWatchEntries(watch, tokens, cfg, Date.now(), pstate.coverage);
  saveJson(WATCH_FILE, Object.fromEntries(r.entries.map((w) => [w.mint, w])));
  const out = r.entries;
  out.expired = r.expired; // untuk log funnel siklus
  out.admissionRejected = r.admissionRejected;
  out.admitted = r.admitted; out.provisional = r.provisional;
  out.pendingRefresh = r.pendingRefresh;
  return out;
}
// Watchlist tersimpan, umur dihitung ulang + yang kedaluwarsa dibuang.
// Dipakai agar cek candle jalan SEBELUM discovery siklus ini.
const loadWatch = () => mergeWatch([]);

const REASON = { tp: 'TP +40%', sl: 'SL -25%', time_stop: 'time-stop 12 jam' };
// Antrean tulis buku paper: runOnce (entry) dan exit-watch (exit) tidak
// pernah mengubah book/kas/file bersamaan. Kerja jaringan di luar antrean.
let bookQueue = Promise.resolve();
function withBookLock(fn) {
  const run = bookQueue.then(fn, fn);
  bookQueue = run.then(() => {}, () => {});
  return run;
}
async function monitorPositions(byMint = new Map()) {
  const missing = book.positions.filter((p) => !byMint.has(p.mint)).map((p) => p.mint);
  if (missing.length) {
    const expected = new Map(book.positions.filter((p) => p.pairAddress).map((p) => [p.mint, p.pairAddress]));
    try { for (const t of await fetchTokensBatch(missing, expected)) byMint.set(t.mint, t); }
    catch (e) { console.log(`[nixon-pullback] exit-watch batch gagal: ${e.message}`); }
  }
  const notices = await withBookLock(() => {
    const out = [];
    const now = Date.now();
    for (const pos of [...book.positions]) {
      const t = byMint.get(pos.mint);
      if (!t?.priceUsd) continue;
      // Guard lonjakan mustahil: quote >10x harga entry ditahan satu
      // putaran exit-watch; hanya exit bila cek berikut mengonfirmasi
      // harga sekelas. Glitch skala sesaat tidak menyentuh kas.
      const guard = validateExitQuote(pos, t.priceUsd, cfg);
      if (!guard.ok) {
        if (pos.suspectExitPrice !== guard.suspectExitPrice) {
          console.log(`[nixon-pullback] EXIT DITAHAN ${pos.name} (${pos.symbol}): ${guard.reason} harga ${t.priceUsd} = ${guard.jump?.toFixed(1)}x entry, menunggu konfirmasi cek berikut. CA: ${pos.mint}`);
        }
        pos.suspectExitPrice = guard.suspectExitPrice ?? pos.suspectExitPrice;
        pos.suspectExitAt = now;
        continue;
      }
      if (guard.confirmedSuspect) {
        console.log(`[nixon-pullback] lonjakan ${pos.name} terkonfirmasi cek kedua (${guard.jump.toFixed(1)}x entry), exit diterima. CA: ${pos.mint}`);
      }
      delete pos.suspectExitPrice; delete pos.suspectExitAt;
      pos.lastPrice = t.priceUsd; pos.lastMcUsd = t.mcUsd; pos.lastSeenAt = now;
      const action = evaluatePullbackExit(pos, t.priceUsd, now, cfg);
      if (!action) continue;
      const rec = applyPullbackExit(pos, action, t.priceUsd, t.mcUsd, now, cfg);
      book.cashSol += rec.proceedsSol;
      logTrade(rec);
      book.positions = book.positions.filter((p) => p.id !== pos.id);
      out.push(`[nixon-pullback] EXIT ${pos.name} (${pos.symbol}) — ${REASON[rec.reason]}\nPnL ${rec.pnlSol >= 0 ? '+' : ''}${rec.pnlSol.toFixed(4)} SOL (${rec.pnlPct >= 0 ? '+' : ''}${rec.pnlPct.toFixed(1)}%)\nMC ${fmtUsd(t.mcUsd)} · ATH MC ±${fmtUsd(rec.athMcUsd)} | rasio entry ${pos.signal.ratioInfinite ? '∞' : pos.signal.ratio?.toFixed(2)}${pos.signal.ratioGtRecord ? ' (>1,2)' : ''}\nCA: ${pos.mint}`);
    }
    saveBook();
    refreshPaper();
    return out;
  });
  for (const text of notices) await notify(text);
  return notices.length;
}
// Loop exit-watch terpisah: hanya posisi terbuka (maks 3), satu batch
// DexScreener per putaran, monitorPositions yang sama. Loop entry tetap
// sejajar batas candle 5 menit.
const exitWatchSec = Math.min(60, Math.max(30, cfg.pullback_exit_watch_sec ?? 45));
async function exitWatchLoop() {
  if (book.positions.length) {
    await monitorPositions().catch((e) => console.log(`[nixon-pullback] exit-watch error: ${e.stack || e.message}`));
  }
  setTimeout(exitWatchLoop, exitWatchSec * 1000);
}

async function runOnce() {
  const cycleStart = Date.now();
  // Cek candle SEBELUM discovery: sinyal hanya sah <7 menit sesudah
  // close, sedangkan discovery+enrich memakan menit-menit pertama
  // siklus dan menelatkan entry (diagnosis semalam 0 sinyal).
  // Watchlist persisten + polling new_pools antar-siklus sudah
  // memuat token segar; discovery siklus ini mengisi siklus berikut.
  // Bootstrap: watchlist kosong (start pertama) -> discovery dulu.
  let watched = loadWatch();
  let expired = watched.expired || 0;
  let admissionRejected = watched.admissionRejected || 0;
  let bootstrapped = false;
  if (!watched.length) {
    const disc = await discoverMints();
    const fresh = await enrich(disc.mints);
    watched = mergeWatch([...disc.newPools, ...fresh]);
    expired += watched.expired || 0;
    admissionRejected += watched.admissionRejected || 0;
    bootstrapped = true;
  }
  // MC refresh admission: provisional yang menyeberang 10 menit wajib
  // dinilai dari MC segar (DexScreener batch, bukan kuota Gecko)
  // sebelum cek candle — MC>=$20K admitted, di bawahnya keluar
  // universe. Gagal refresh -> tetap pending, tidak dicek siklus ini,
  // dicoba lagi siklus berikut (tidak dibuang dari MC basi).
  const pending = watched.filter((t) => t.admissionPending);
  if (pending.length) {
    const refreshed = await enrich(new Set(pending.map((t) => t.mint)));
    if (refreshed.length) {
      watched = mergeWatch(refreshed);
      expired += watched.expired || 0;
      admissionRejected += watched.admissionRejected || 0;
    }
  }
  const byMint = new Map(watched.map((t) => [t.mint, t]));

  // Cek candle 5m (batasi per siklus, default 18): invalid/passed
  // keluar, waiting di zona dulu, lalu kedalaman -25 s.d. -40%
  // (mendekati zona), waiting sisanya, umur 10-120 menit rotasi cek
  // terlama, lalu sisanya; newborn <10 menit tidak dicek. 18 sukses > 24
  // dengan 10 gagal: kuota Gecko
  // dipusatkan ke token yang episodenya mungkin memberi sinyal.
  const openMints = new Set(book.positions.map((p) => p.mint));
  // Universe terfilter saja yang dicek: admitted, plus provisional
  // <10 menit (pengecualian mendekati-zona di selectCandleChecks).
  // Pending refresh admission tidak dicek sampai MC segarnya dinilai.
  const eligible = watched.filter((t) => t.pairAddress && !openMints.has(t.mint)
    && !t.admissionPending
    && (t.admission === 'admitted' || (t.ageDays != null && t.ageDays * 1440 < (cfg.pullback_admission_min_age_min ?? 10))));
  const candidates = selectCandleChecks(eligible, pstate.coverage, cfg.pullback_max_candle_checks_per_cycle ?? 18, cfg);
  const waitingBefore = eligible.filter((t) => pstate.coverage[t.mint]?.phase === 'waiting');
  const waitingTotal = waitingBefore.length;
  const waitingChecked = candidates.filter((t) => pstate.coverage[t.mint]?.phase === 'waiting').length;
  const waitingAgesBefore = waitingBefore.map((t) => t.ageDays).filter((a) => a != null).map((a) => a * 24);
  let signals = 0, candleFailed = 0, candleEmpty = 0, candleSkipped = 0, passedNew = 0;
  for (let ci = 0; ci < candidates.length; ci++) {
    const t = candidates[ci];
    const res = await fetchCandles5mResult(t.pairAddress, cfg);
    const candles = closedCandles(res.candles);
    // Pacing antar dispatch diatur gerbang Gecko; jeda tambahan hanya
    // bila config memintanya (default 0, dulu 2,5 dtk di luar pacing).
    if (!res.cached && cfg.pullback_candle_delay_ms) await sleep(cfg.pullback_candle_delay_ms);
    const prevCov = pstate.coverage[t.mint] || {};
    if (!candles?.length) {
      // Candle kosong (pool belum punya OHLCV) bukan kegagalan API.
      if (!res.failed) candleEmpty++; else candleFailed++;
      if (res.rateLimited) {
        // 429: JANGAN geser rotasi (token ini tetap prioritas siklus
        // berikut) dan berhenti cek siklus ini — backoff global
        // sedang jalan, memaksa sisa kandidat hanya menambah gagal
        // dan memolorkan siklus melewati kesegaran sinyal.
        pstate.coverage[t.mint] = { ...prevCov, lastCandleErrorAt: Date.now() };
        candleSkipped = candidates.length - ci - 1;
        break;
      }
      // Gagal/kosong lain tetap dihitung dicek agar rotasi jalan; fase lama dipertahankan.
      pstate.coverage[t.mint] = { ...prevCov, lastCandleCheckAt: Date.now(), lastCandleErrorAt: Date.now() };
      continue;
    }
    const ep = analyzeEpisode(candles, cfg);
    if (ep.phase === 'passed' && prevCov.phase !== 'passed') passedNew++;
    pstate.coverage[t.mint] = {
      phase: ep.phase, depthPct: ep.depthPct ?? null,
      ratio: ep.ratio ?? null, ratioInfinite: !!ep.ratioInfinite,
      episodeKey: ep.episodeKey ?? prevCov.episodeKey ?? null,
      lastCandleCheckAt: Date.now(), lastCandleOkAt: Date.now(),
    };
    if (ep.phase !== 'signal') continue;
    // Sinyal harus segar: close candle sinyal < pullback_signal_max_age_min.
    const signalAgeMin = (Date.now() / 1000 - (ep.signalTs + 300)) / 60;
    if (signalAgeMin > (cfg.pullback_signal_max_age_min ?? 7)) continue;
    const prev = pstate.episodes[t.mint];
    if (prev && prev.episodeKey === ep.episodeKey) continue; // 1 trade/episode
    signals++;
    pstate.episodes[t.mint] = { episodeKey: ep.episodeKey, at: Date.now(), action: 'signal' };
    saveState();
    // Harga/MC segar hanya saat sinyal (1 panggilan), karena cek candle
    // kini jalan sebelum discovery/enrich siklus ini.
    let live = null;
    const expectedPair = t.pairAddress ? new Map([[t.mint, t.pairAddress]]) : null;
    try { live = (await fetchTokensBatch([t.mint], expectedPair))[0] || null; } catch { /* fallback di bawah */ }
    if (live) { byMint.set(t.mint, live); t.mcUsd = live.mcUsd ?? t.mcUsd; }
    const price = live?.priceUsd || ep.signalClose;
    // Guard kewarasan entry (insiden Snowball): quote live wajib
    // konsisten dengan candle sinyal — MC tidak mungil, harga tidak
    // menyimpang berlipat dari signalClose, MC ~ athMc x (1-depth).
    // Gagal = sinyal dilewati, TIDAK entry harga karangan.
    const entryGuard = validateEntryQuote({ price, mcUsd: t.mcUsd, signal: ep }, cfg);
    if (!entryGuard.ok) {
      pstate.episodes[t.mint].action = 'skip_harga_invalid'; saveState();
      const detail = `harga ${price} vs close sinyal ${ep.signalClose}`
        + (entryGuard.priceRatio != null ? ` (rasio ${entryGuard.priceRatio.toExponential(2)})` : '')
        + `, MC ${fmtUsd(t.mcUsd)}`
        + (entryGuard.expectedMcUsd != null ? ` vs MC tersirat zona ${fmtUsd(entryGuard.expectedMcUsd)}` : '')
        + (live?.pairAddress && t.pairAddress && live.pairAddress !== t.pairAddress ? `, pair live ${live.pairAddress} != pool candle ${t.pairAddress}` : '');
      console.log(`[nixon-pullback] ENTRY DITOLAK ${t.name} (${t.symbol}): ${entryGuard.reason} — ${detail}. CA: ${t.mint}`);
      await notify(`[nixon-pullback] ENTRY DITOLAK ${t.name} (${t.symbol}) — data harga tidak waras (${entryGuard.reason})\n${detail}\nSinyal zona -${ep.depthPct.toFixed(1)}% rasio ${ep.ratioInfinite ? '∞' : ep.ratio.toFixed(2)} dilewati, kas tidak disentuh.\nCA: ${t.mint}`);
      continue;
    }
    await notify(`[nixon-pullback] SINYAL ${t.name} (${t.symbol})\nClose 5m di zona -${ep.depthPct.toFixed(1)}% ATH beku · rasio up/down-volume ${ep.ratioInfinite ? '∞' : ep.ratio.toFixed(2)}${ep.ratioGtRecord ? ' (>1,2 ✓ validasi)' : ''}\nMC ${fmtUsd(t.mcUsd)} · umur pair ${t.ageDays != null ? (t.ageDays * 24).toFixed(1) + ' jam' : '?'} · TP +${cfg.pullback_tp_pct}% · SL -${cfg.pullback_sl_pct}% · time-stop ${cfg.pullback_time_stop_hours} jam\nCA: ${t.mint}`);
    // Mutasi buku lewat antrean yang sama dengan exit-watch.
    const opened = await withBookLock(() => {
      if (book.positions.length >= (cfg.pullback_max_positions ?? 3)) { pstate.episodes[t.mint].action = 'skip_penuh'; saveState(); return null; }
      if (book.positions.some((p) => p.mint === t.mint)) { pstate.episodes[t.mint].action = 'skip_sudah_terbuka'; saveState(); return null; }
      const pos = openPullbackPosition({ id: book.nextId++, token: { ...t, mcUsd: byMint.get(t.mint)?.mcUsd ?? t.mcUsd }, signal: ep, price, now: Date.now(), cfg });
      if (book.cashSol < entryCostSol(pos, cfg)) { pstate.episodes[t.mint].action = 'skip_kas'; saveState(); return null; }
      book.cashSol -= entryCostSol(pos, cfg);
      book.positions.push(pos);
      pstate.episodes[t.mint].action = 'entry'; saveState(); saveBook();
      logTrade({ event: 'entry', play: 'pullback', positionId: pos.id, mint: pos.mint, name: pos.name, symbol: pos.symbol, price, mcUsd: pos.entryMcUsd, athMcUsd: pos.athMcUsd, sizeSol: pos.sizeSol, depthPct: ep.depthPct, ratio: ep.ratio, ratioInfinite: ep.ratioInfinite, ratioGtRecord: ep.ratioGtRecord, at: pos.entryAt });
      refreshPaper();
      return pos;
    });
    if (!opened) continue;
    const trig = pullbackTriggers(opened, cfg);
    await notify(`[nixon-pullback] ENTRY paper ${opened.name} (${opened.symbol}) ${opened.sizeSol} SOL\nMC ${fmtUsd(opened.entryMcUsd)} · ATH MC ±${fmtUsd(opened.athMcUsd)} · TP ${fmtUsd(trig.tpMcUsd)} · SL ${fmtUsd(trig.slMcUsd)} · kas sisa ${book.cashSol.toFixed(4)} SOL\nCA: ${opened.mint}`);
  }
  // Discovery sesudah cek candle: mengisi watchlist siklus berikut
  // (polling new_pools antar-siklus tetap jalan). Posisi dimonitor
  // dengan data segar ini; exit-watch 45 detik tetap jalur utama exit.
  if (!bootstrapped) {
    const disc = await discoverMints({ cacheOnlyNewPools: true });
    const fresh = await enrich(disc.mints);
    // Pool new_pools masuk watchlist walau DexScreener belum mengindeksnya;
    // data DexScreener (lebih kaya) menimpa bila ada.
    watched = mergeWatch([...disc.newPools, ...fresh]);
    expired += watched.expired || 0;
    admissionRejected += watched.admissionRejected || 0;
    for (const t of fresh) byMint.set(t.mint, t);
    for (const w of watched) if (!byMint.has(w.mint)) byMint.set(w.mint, w);
  }
  await monitorPositions(byMint);
  // Bersihkan episode + cakupan lama (token tak lagi dipantau & cek >48 jam).
  const watchedMints = new Set(watched.map((t) => t.mint));
  for (const mint of Object.keys(pstate.episodes)) if (Date.now() - pstate.episodes[mint].at > 7 * 86400e3) delete pstate.episodes[mint];
  for (const mint of Object.keys(pstate.coverage)) {
    if (!watchedMints.has(mint) && Date.now() - (pstate.coverage[mint].lastCandleCheckAt || 0) > (cfg.pullback_max_age_hours ?? 6) * 3600e3) delete pstate.coverage[mint];
  }
  saveState();
  const checkedAges = candidates.map((t) => t.ageDays).filter((a) => a != null).map((a) => a * 24);
  const ageRange = checkedAges.length
    ? `${Math.min(...checkedAges).toFixed(1)}-${Math.max(...checkedAges).toFixed(1)} jam` : '?';
  const waitingAgeRange = waitingAgesBefore.length
    ? `${Math.min(...waitingAgesBefore).toFixed(1)}-${Math.max(...waitingAgesBefore).toFixed(1)} jam` : '-';
  const freshChecked = candidates.filter((t) => t.ageDays != null && t.ageDays * 24 <= (cfg.pullback_fresh_age_hours ?? 2)).length;
  state.status = 'online'; state.lastRunAt = Date.now();
  state.lastChecked = candidates.length; state.lastSignals = signals;
  state.lastCheckedAgeHours = checkedAges.length ? [Math.min(...checkedAges), Math.max(...checkedAges)] : null;
  // Funnel + waiting SESUDAH siklus (dulu lastWaiting = hitungan sebelum
  // cek candle, jadi selalu telat satu siklus) -> state Mini App live.
  const phaseCount = syncWatchState(watched);
  const youngestWatchedMin = state.youngestWatchedMin;
  const funnel = Object.entries(phaseCount).map(([k, v]) => `${k} ${v}`).join(', ');
  const durationSec = ((Date.now() - cycleStart) / 1000).toFixed(0);
  state.lastCycle = {
    checked: candidates.length, signals, waitingChecked, waitingBefore: waitingTotal,
    passedNew, expired, admissionRejected, candleFailed, candleEmpty, candleSkipped,
    durationSec: Number(durationSec), at: Date.now(),
  };
  refreshPaper();
  console.log(`[nixon-pullback] dipantau ${watched.length} token migrasi segar [${universeLabel(cfg)}; admitted ${state.admitted}, provisional ${state.provisional}] (termuda ${youngestWatchedMin != null ? youngestWatchedMin.toFixed(1) + ' menit' : '-'}), ${candidates.length} dicek candle 5m (waiting ${waitingChecked}/${waitingTotal} umur ${waitingAgeRange}, segar dicek ${freshChecked}, umur dicek ${ageRange}), ${signals} sinyal, posisi terbuka ${book.positions.length}, kas ${book.cashSol.toFixed(4)} SOL`);
  console.log(`[nixon-pullback] funnel: ${funnel}; passed baru ${passedNew}, expired ${expired}, admission ditolak ${admissionRejected}, candle gagal ${candleFailed}/${candidates.length}, candle kosong ${candleEmpty}, candle dilewati ${candleSkipped}, durasi siklus ${durationSec} dtk`);
  return { watched: watched.length, admitted: state.admitted, provisional: state.provisional, checked: candidates.length, signals, waiting: waitingTotal, waitingChecked, passedNew, expired, admissionRejected, candleFailed, candleEmpty, candleSkipped };
}

async function checkCA(ca) {
  const tokens = await enrich(new Set([ca]));
  const t = tokens.find((x) => x.mint === ca);
  if (!t) return null;
  const candles = t.pairAddress ? closedCandles(await fetchCandles5m(t.pairAddress, cfg).catch(() => null)) : [];
  return { token: t, episode: analyzeEpisode(candles, cfg) };
}

if (DEMO) {
  // Candle sintetis: naik ke ATH 100, pullback beku, close zona -50%
  // dengan rasio hijau/merah >0,8 pada candle sinyal terakhir.
  const base = Math.floor(Date.now() / 300000) * 300 - 20 * 300;
  const mk = (i, o, h, l, c, v) => ({ ts: base + i * 300, o, h, l, c, v });
  const candles = [
    mk(0, 40, 60, 38, 55, 1000), mk(1, 55, 85, 54, 80, 2000),
    mk(2, 80, 100, 78, 95, 3000), // ATH 100
    mk(3, 95, 96, 70, 74, 500), // low 70 <= 75: ATH beku, pull_start
    mk(4, 74, 76, 58, 60, 400),
    mk(5, 60, 62, 48, 50, 100), // close 50 = -50% zona, hijau kecil
  ];
  // Rasio sejak pull_start: hijau vol 100 / merah vol 900 = 0,11 -> belum.
  const noSig = analyzeEpisode(candles, cfg);
  candles[5] = mk(5, 48, 55, 47, 50, 2000); // hijau besar: rasio 2000/900 > 0,8
  const sig = analyzeEpisode(candles, cfg);
  console.log(`[demo] tanpa rasio: ${noSig.phase} · dengan rasio: ${sig.phase} depth -${sig.depthPct?.toFixed(1)}% rasio ${sig.ratio?.toFixed(2)} gt1.2=${sig.ratioGtRecord}`);
  const ok = noSig.phase === 'waiting' && sig.phase === 'signal' && sig.ratioGtRecord;
  console.log(ok ? '[demo] PASS' : '[demo] FAIL');
  process.exit(ok ? 0 : 1);
}

const CHECK_CA = process.argv.includes('--check') ? process.argv[process.argv.indexOf('--check') + 1] : null;
if (CHECK_CA) {
  const r = await checkCA(CHECK_CA);
  console.log(r ? `[nixon-pullback] cek CA ${r.token.name} (${r.token.symbol}) fase ${r.episode.phase} depth ${r.episode.depthPct?.toFixed(1) ?? '?'}% rasio ${r.episode.ratio?.toFixed(2) ?? '?'}` : '[nixon-pullback] cek CA: token tidak ditemukan');
  process.exit(r ? 0 : 1);
}
if (process.argv.includes('--cooldown-once')) {
  const r = await cooldown.scanOnce();
  console.log(`[nixon-cooldown] smoke selesai: dipantau ${r.watched}, dicek ${r.checked}, sinyal ${r.signals} (dry print)`);
  process.exit(0);
}
if (ONCE) {
  const r = await runOnce();
  console.log(`[nixon-pullback] smoke selesai: dipantau ${r.watched}, dicek ${r.checked}, sinyal ${r.signals} (dry print)`);
  process.exit(0);
}

console.log(`[nixon-pullback] mulai: satu play pullback pasca-migrasi, ${universeLabel(cfg)}, cek candle maks ${cfg.pullback_max_candle_checks_per_cycle ?? 18}/siklus, zona -${cfg.pullback_zone_min_pct}..-${cfg.pullback_zone_max_pct}% ATH beku, rasio >${cfg.pullback_ratio_min}, TP +${cfg.pullback_tp_pct}%, SL -${cfg.pullback_sl_pct}%, time-stop ${cfg.pullback_time_stop_hours} jam, size ${cfg.pullback_size_sol} SOL maks ${cfg.pullback_max_positions}, exit-watch ${exitWatchSec} detik, kas ${book.cashSol.toFixed(4)} SOL, posisi terbuka ${book.positions.length}`);
refreshPaper();
syncWatchState(loadWatch()); // angka awal Mini App dari watchlist persisten, bukan 0
startMiniApp({ port: cfg.miniapp_port ?? 8788, getState: () => state });
startTelegramBot({
  token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID,
  offsetFile: TG_OFFSET_FILE,
  handlers: { checkCA, getStatus: () => state, getPaper: () => state.paper, cfg },
});
// Loop sejajar batas 5 menit + offset agar candle tutup terbit.
async function loop() {
  await runOnce().catch((e) => console.log(`[nixon-pullback] error: ${e.stack || e.message}`));
  const offsetMs = (cfg.pullback_cycle_offset_sec ?? 20) * 1000;
  const next = Math.ceil((Date.now() - offsetMs) / 300000) * 300000 + offsetMs;
  setTimeout(loop, Math.max(5000, next - Date.now()));
}
loop();
exitWatchLoop();
// Polling new_pools di antara siklus candle: token migrasi masuk
// watchlist menit-menit pertama, tidak menunggu siklus 5 menit berikut.
// mergeWatch sinkron (fs sync) jadi tidak tabrakan tulis dengan runOnce.
const newPoolsPollSec = Math.min(180, Math.max(60, cfg.pullback_new_pools_poll_sec ?? 90));
async function newPoolsLoop() {
  try {
    const r = await discoverNewPools({ state: pstate, cfg, fetchJson: geckoJson });
    saveState();
    // Selalu merge (juga saat 0 pool: entri kedaluwarsa terbuang) dan
    // sinkronkan state — dulu hanya file watchlist yang berubah, angka
    // Mini App (watched/waiting/funnel) beku sampai siklus candle berikut.
    const watched = mergeWatch([...r.pools.values()]);
    syncWatchState(watched);
    if (r.pools.size) {
      const youngest = r.youngestMin != null ? `, termuda ${r.youngestMin.toFixed(1)} menit` : '';
      console.log(`[nixon-pullback] new_pools halaman ${r.fetched.join(',')}: ${r.pools.size} pumpswap${youngest}, watchlist ${watched.length} [${universeLabel(cfg)}; admitted ${watched.admitted ?? '?'}, provisional ${watched.provisional ?? '?'}]`);
    } else {
      console.log(`[nixon-pullback] new_pools halaman ${r.fetched.join(',')}: 0 pumpswap`);
    }
  } catch (e) { console.log(`[nixon-pullback] new_pools error: ${e.stack || e.message}`); }
  setTimeout(newPoolsLoop, newPoolsPollSec * 1000);
// Play ke-2 cooldown: scan candle 1h sejajar batas jam + offset
// (default +3 menit agar candle tutup terbit), discovery rotasi
// hemat API di dalam scan. Monitor exit posisi cooldown tiap
// cooldown_exit_watch_min (default 15 menit, hold berhari-hari).
console.log(`[nixon-cooldown] mulai: play cooldown swing terpisah, candle 1h umur>=${cfg.cooldown_min_age_hours}j, ATH>=${cfg.cooldown_ath_min_age_hours}j sebelum sinyal, close -${cfg.cooldown_depth_min_pct}..-${cfg.cooldown_depth_max_pct}% ATH, sideways ${cfg.cooldown_sideways_hours}j range<=${cfg.cooldown_sideways_range_max_pct}%, vol24>=$${cfg.cooldown_vol24_min_usd}, TP +${cfg.cooldown_tp_pct}%, SL -${cfg.cooldown_sl_pct}%, time-stop ${cfg.cooldown_time_stop_hours} jam, size ${cfg.cooldown_size_sol} SOL maks ${cfg.cooldown_max_positions}, kas ${cooldown.book.cashSol.toFixed(4)} SOL, posisi terbuka ${cooldown.book.positions.length}`);
syncCooldown();
async function cooldownScanLoop() {
  await cooldown.scanOnce().catch((e) => console.log(`[nixon-cooldown] scan error: ${e.stack || e.message}`));
  syncCooldown();
  const offsetMs = (cfg.cooldown_scan_offset_min ?? 3) * 60000;
  const next = Math.ceil((Date.now() - offsetMs) / 3600000) * 3600000 + offsetMs;
  setTimeout(cooldownScanLoop, Math.max(60000, next - Date.now()));
}
setTimeout(cooldownScanLoop, 60000); // scan pertama 1 menit sesudah start
async function cooldownExitLoop() {
  await cooldown.monitorPositions().catch((e) => console.log(`[nixon-cooldown] monitor error: ${e.stack || e.message}`));
  syncCooldown();
  setTimeout(cooldownExitLoop, (cfg.cooldown_exit_watch_min ?? 15) * 60000);
}
setTimeout(cooldownExitLoop, (cfg.cooldown_exit_watch_min ?? 15) * 60000);
}
setTimeout(newPoolsLoop, newPoolsPollSec * 1000);
// Play ke-2 cooldown: scan candle 1h sejajar batas jam + offset
// (default +3 menit agar candle tutup terbit), discovery rotasi
// hemat API di dalam scan. Monitor exit posisi cooldown tiap
// cooldown_exit_watch_min (default 15 menit, hold berhari-hari).
console.log(`[nixon-cooldown] mulai: play cooldown swing terpisah, candle 1h umur>=${cfg.cooldown_min_age_hours}j, ATH>=${cfg.cooldown_ath_min_age_hours}j sebelum sinyal, close -${cfg.cooldown_depth_min_pct}..-${cfg.cooldown_depth_max_pct}% ATH, sideways ${cfg.cooldown_sideways_hours}j range<=${cfg.cooldown_sideways_range_max_pct}%, vol24>=$${cfg.cooldown_vol24_min_usd}, TP +${cfg.cooldown_tp_pct}%, SL -${cfg.cooldown_sl_pct}%, time-stop ${cfg.cooldown_time_stop_hours} jam, size ${cfg.cooldown_size_sol} SOL maks ${cfg.cooldown_max_positions}, kas ${cooldown.book.cashSol.toFixed(4)} SOL, posisi terbuka ${cooldown.book.positions.length}`);
syncCooldown();
async function cooldownScanLoop() {
  await cooldown.scanOnce().catch((e) => console.log(`[nixon-cooldown] scan error: ${e.stack || e.message}`));
  syncCooldown();
  const offsetMs = (cfg.cooldown_scan_offset_min ?? 3) * 60000;
  const next = Math.ceil((Date.now() - offsetMs) / 3600000) * 3600000 + offsetMs;
  setTimeout(cooldownScanLoop, Math.max(60000, next - Date.now()));
}
setTimeout(cooldownScanLoop, 60000); // scan pertama 1 menit sesudah start
async function cooldownExitLoop() {
  await cooldown.monitorPositions().catch((e) => console.log(`[nixon-cooldown] monitor error: ${e.stack || e.message}`));
  syncCooldown();
  setTimeout(cooldownExitLoop, (cfg.cooldown_exit_watch_min ?? 15) * 60000);
}
setTimeout(cooldownExitLoop, (cfg.cooldown_exit_watch_min ?? 15) * 60000);
