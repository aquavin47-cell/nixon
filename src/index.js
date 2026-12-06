// nixon/src/index.js — loop utama play SENDIRI nixon v2:
// SUPPORT BOUNCE dua kolam: bonding curve MC $10-30K + PumpSwap MC $20-50K.
// Kerangka Lucidity Academy: pilih kolam MC (3.1), entry dekat support +
// cut loss saat support jebol (3.6), RR>WR + TP bertahap (3.3).
// Menggantikan seluruh kerangka choomr atas keputusan user 2026-12-06.
//
// Mode:
//   - DRY_RUN=true (default): PaperBroker. Tidak ada transaksi nyata.
//   - DRY_RUN=false: entry DITOLAK kedua venue — jual parsial live (TP1
//     separuh) belum didukung LiveBroker dan bonding curve belum punya
//     tx builder. Bot tetap jalan (pantau + dashboard), tidak entry live.
//   - NIXON_DEMO=1: mode demo (selalu paper) — skenario mock, langkah
//     virtual 1 menit, lalu exit.
// Sinyal stop (SIGINT/SIGTERM): posisi PAPER ditutup (alasan shutdown).
//
// Hemat kredit: harga kandidat + posisi dipantau via DexScreener (gratis,
// batch 30 mint). Candle CoinGecko (1 kredit) hanya untuk deteksi support:
// token baru masuk band, cache support basi, atau harga mendekati support.
import { loadConfig, loadEnvFile, validateLiveConfig, env, ROOT_DIR, saveParamsOverride } from './config.js';
import { resolveRpcUrls } from './rpc.js';
import { DataFeed } from './data.js';
import {
  closedCandles,
  detectSupport,
  evaluateSupportEntry,
  evaluateSupportExit,
  mcBandForVenue,
  nextEntryNo,
  positionReturnPct,
} from './strategy.js';
import { PaperBroker, LiveBroker, LAMPORTS_PER_SOL } from './execution.js';
import { RiskManager } from './risk.js';
import { Logger, resolveDataDir, readTrades } from './logger.js';
import { TelegramNotifier } from './notify.js';
import { createMockFeed, DEMO_EXPECTED, DEMO_EXPECTED_PARTIAL } from './mock.js';
import { generateMorningReport, readEvents, wibParts } from './morning.js';
import { startMiniApp } from './miniapp/server.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODE = () => (globalThis.__NIXON_CFG.DRY_RUN ? 'paper' : 'live');

loadEnvFile();
const cfg = loadConfig();
globalThis.__NIXON_CFG = cfg;

const DATA_DIR = resolveDataDir(ROOT_DIR);
const logger = new Logger(DATA_DIR);
const notify = new TelegramNotifier();
const risk = new RiskManager(cfg);
const feed = new DataFeed(cfg);

let broker;
let shuttingDown = false;
const positions = new Map(); // mint -> position
const entryCounts = new Map(); // mint -> jumlah entry (re-entry maks 3x)
const lastEntryAt = new Map(); // mint -> ms entry terakhir (cooldown re-entry)
const liveWarned = new Set(); // mint yang sudah dicatat entry_skip live
let stats = { wins: 0, losses: 0 };
let positionSeq = 0;
const startedAtMs = Date.now();
let lastFeedErrorNotifyAt = 0;
let lastScreenAtMs = 0;
let lastMorningReportKey = null;

function fmtSol(n) {
  return `${n >= 0 ? '+' : ''}${Number(n).toFixed(4)} SOL`;
}

async function availableSol() {
  if (cfg.DRY_RUN) return broker.solBalance;
  const bal = await broker.getBalance(broker.wallet);
  return bal / LAMPORTS_PER_SOL - (cfg.execution.min_sol_buffer ?? 0.02);
}

// Buka posisi support bounce (paper; live ditolak — lihat header).
async function openPosition(token, evalInfo, nowMs, solUsd, pair = null) {
  if (!cfg.DRY_RUN) {
    if (!liveWarned.has(token.mint)) {
      liveWarned.add(token.mint);
      logger.event('entry_skip', { mint: token.mint, reason: 'live-belum-didukung (jual parsial TP1 + bonding curve tx builder belum dibangun)' });
    }
    return null;
  }
  const sizeSol = Math.min(cfg.size.default_sol, await availableSol());
  if (sizeSol < cfg.size.min_sol) {
    logger.event('entry_skip', { mint: token.mint, reason: `saldo-tidak-cukup-untuk-min-${cfg.size.min_sol}-SOL` });
    return null;
  }
  if (!risk.canOpenWithSize(sizeSol)) {
    logger.event('entry_skip', { mint: token.mint, reason: `modal-terbuka-penuh (terbuka ${risk.openCapitalSol.toFixed(2)} + ${sizeSol} > modal ${risk.startCapitalSol} SOL)` });
    return null;
  }
  const entryNo = nextEntryNo(entryCounts, token.mint);
  if (entryNo > cfg.reentry.max_entries_per_mint) {
    logger.event('entry_skip', { mint: token.mint, reason: `re-entry-maks-${cfg.reentry.max_entries_per_mint}x` });
    return null;
  }
  // Harga entry: DexScreener terakhir bila ada, else close candle tutup terakhir.
  const closed = closedCandles(token.candles, nowMs);
  const priceUsd = pair?.priceUsd > 0 ? pair.priceUsd : closed[closed.length - 1]?.c;
  if (!(priceUsd > 0)) return null;
  const fill = broker.buy({ mint: token.mint, symbol: token.symbol, priceUsd, solAmount: sizeSol, solUsd, venue: token.venue });
  positionSeq += 1;
  const pos = {
    positionId: `pos-${startedAtMs}-${positionSeq}`,
    mint: token.mint,
    symbol: token.symbol,
    poolAddress: token.poolAddress,
    venue: token.venue,
    play: 'support',
    entryPriceUsd: fill.fillPriceUsd ?? priceUsd,
    entrySol: sizeSol,
    remainingFraction: 1,
    tokens: fill.tokensReceived ?? 0,
    tokensInitial: fill.tokensReceived ?? 0,
    openedAtMs: nowMs,
    entryNo,
    supportPrice: evalInfo.support.level,
    supportMcUsd: evalInfo.supportMcUsd,
    touches: evalInfo.support.touches,
    distPct: evalInfo.distPct,
    entryMcUsd: evalInfo.mcUsd,
    tp1Done: false,
    peakPriceUsd: fill.fillPriceUsd ?? priceUsd,
    realizedPnlSol: 0,
    signature: fill.signature || null,
  };
  positions.set(token.mint, pos);
  lastEntryAt.set(token.mint, nowMs);
  risk.onOpen(sizeSol);
  logger.trade({ event: 'open', mode: MODE(), ...pos });
  logger.event('entry', {
    mint: token.mint, symbol: token.symbol, sizeSol, entryNo, play: 'support',
    supportMcUsd: Math.round(evalInfo.supportMcUsd), touches: evalInfo.support.touches,
    distPct: +evalInfo.distPct.toFixed(2), mcUsd: Math.round(evalInfo.mcUsd),
  });
  if (cfg.notify.on_entry !== false) {
    await notify.entry({ symbol: token.symbol, mint: token.mint, mcUsd: evalInfo.mcUsd, sizeSol, supportMcUsd: evalInfo.supportMcUsd, touches: evalInfo.support.touches, mode: MODE() });
  }
  console.log(`[entry] ${token.symbol} #${entryNo} ${sizeSol} SOL support $${Math.round(evalInfo.supportMcUsd)} (${evalInfo.support.touches}x sentuh, +${evalInfo.distPct.toFixed(1)}% di atas support) MC $${Math.round(evalInfo.mcUsd)}`);
  return pos;
}

// Tutup posisi (fraction = porsi dari posisi AWAL; 1 = tutup penuh).
// TP1 memakai fraction 0,5. Statistik menang/kalah dihitung saat tutup
// penuh dari total PnL posisi (termasuk realisasi parsial).
async function closePosition(pos, reason, exitPriceUsd, nowMs, solUsd, fraction = 1) {
  const frac = Math.min(fraction, pos.remainingFraction);
  const tokensSell = Math.min(pos.tokens, pos.tokensInitial * frac);
  const entrySolPortion = pos.entrySol * frac;
  let fill;
  if (cfg.DRY_RUN) {
    fill = broker.sell({ mint: pos.mint, symbol: pos.symbol, priceUsd: exitPriceUsd, tokens: tokensSell, solUsd, venue: pos.venue });
  } else {
    fill = await broker.sell({ poolAddress: pos.poolAddress, baseMint: pos.mint });
  }
  const solOut = fill.solReceived ?? 0;
  const pnlSol = solOut - entrySolPortion;
  const pnlPct = positionReturnPct(pos.entryPriceUsd, exitPriceUsd) ?? (entrySolPortion > 0 ? (pnlSol / entrySolPortion) * 100 : 0);
  pos.tokens = Math.max(0, pos.tokens - tokensSell);
  pos.remainingFraction = Math.max(0, pos.remainingFraction - frac);
  pos.realizedPnlSol += pnlSol;
  const fullClose = pos.remainingFraction <= 1e-9;
  if (fullClose) {
    positions.delete(pos.mint);
    risk.onClose(pnlSol, entrySolPortion);
    if (pos.realizedPnlSol >= 0) stats.wins += 1;
    else stats.losses += 1;
  } else {
    risk.onPartialClose(pnlSol, entrySolPortion);
    if (reason === 'take_profit_1') pos.tp1Done = true;
  }
  const rec = {
    event: 'close',
    mode: MODE(),
    play: 'support',
    positionId: pos.positionId,
    mint: pos.mint,
    symbol: pos.symbol,
    reason,
    partial: !fullClose,
    fraction: frac,
    entryNo: pos.entryNo,
    venue: pos.venue,
    entryPriceUsd: pos.entryPriceUsd,
    exitPriceUsd,
    entrySol: entrySolPortion,
    entrySolInitial: pos.entrySol,
    solOut,
    pnlSol,
    pnlPct,
    positionPnlSol: pos.realizedPnlSol,
    supportMcUsd: pos.supportMcUsd,
    touches: pos.touches,
    holdMs: nowMs - pos.openedAtMs,
    signature: fill.signature || null,
  };
  logger.trade(rec);
  logger.event('exit', { mint: pos.mint, symbol: pos.symbol, reason, pnlSol, partial: !fullClose });
  if (cfg.notify.on_exit !== false) {
    await notify.exit({ symbol: pos.symbol, mint: pos.mint, reason, pnlSol, pnlPct, capitalSol: risk.capitalSol, mode: MODE(), entryNo: pos.entryNo });
  }
  console.log(`[exit] ${pos.symbol} #${pos.entryNo} ${reason}${fullClose ? '' : ' (parsial)'} PnL ${fmtSol(pnlSol)} (${pnlPct.toFixed(2)}%)`);
  return rec;
}

// Satu tick untuk satu token. pair = data DexScreener terakhir (harga/MC).
// Posisi terbuka: exit dievaluasi dari harga pair (gratis). Tanpa posisi:
// entry dievaluasi hanya bila allowEntry (candle baru saja di-refresh —
// deteksi support + candle pantulan harus segar).
async function tickToken(token, nowMs, solUsd, pair = null, { allowEntry = false } = {}) {
  const pos = positions.get(token.mint);
  if (pos) {
    const price = pair?.priceUsd > 0
      ? pair.priceUsd
      : token.candles[token.candles.length - 1]?.c;
    if (!(price > 0)) return;
    if (price > pos.peakPriceUsd) pos.peakPriceUsd = price;
    const ex = evaluateSupportExit(pos, price, nowMs, cfg);
    if (ex) await closePosition(pos, ex.reason, price, nowMs, solUsd, ex.fraction);
    return;
  }
  if (!allowEntry) return;
  if (!risk.canOpen() || risk.dailyLossBreached()) return;
  // Cooldown re-entry: support harus terbentuk lagi, bukan balas dendam.
  const lastAt = lastEntryAt.get(token.mint);
  if (lastAt && nowMs - lastAt < (cfg.reentry.cooldown_min ?? 30) * 60_000) return;
  if ((entryCounts.get(token.mint) || 0) >= cfg.reentry.max_entries_per_mint) return;
  const evalInfo = evaluateSupportEntry(token, cfg, nowMs, pair);
  token.supportCache = { support: evalInfo.support, at: nowMs };
  if (evalInfo.enter) await openPosition(token, evalInfo, nowMs, solUsd, pair);
}

function saveState() {
  logger.saveState({
    mode: MODE(),
    dryRun: cfg.DRY_RUN,
    play: 'support',
    positions: [...positions.values()].map((p) => ({ ...p })),
    entryCounts: Object.fromEntries(entryCounts),
    risk: risk.snapshot(),
    stats,
  });
}

// Status bot + posisi terbuka untuk Mini App (/api/state). Harga kini dari
// DexScreener terakhir di registry. Tidak ada secret di objek ini.
function getState() {
  const nowMs = Date.now();
  const solUsd = feed.solUsd || cfg.data.sol_usd_fallback;
  const positionsOut = [...positions.values()].map((p) => {
    const reg = feed.registry.get(p.mint);
    const curPrice = reg?.priceUsd > 0 ? reg.priceUsd : null;
    const curMcUsd = curPrice != null ? curPrice * 1e9 : null;
    const curValSol = curPrice != null && p.tokens ? (p.tokens * curPrice) / solUsd : null;
    const pnlSol = curValSol != null ? curValSol - p.entrySol * p.remainingFraction + p.realizedPnlSol : null;
    const pnlPct = curPrice != null ? positionReturnPct(p.entryPriceUsd, curPrice) : null;
    const limitMs = cfg.exit.time_stop_min * 60_000;
    const holdMs = nowMs - p.openedAtMs;
    return {
      ...p,
      currentPriceUsd: curPrice,
      currentMcUsd: curMcUsd,
      pnlSol,
      pnlPct,
      holdMs,
      timeStopMs: limitMs,
      remainingMs: Math.max(0, limitMs - holdMs),
    };
  });
  return {
    mode: MODE(),
    dryRun: cfg.DRY_RUN,
    play: 'support',
    uptimeSec: Math.floor((nowMs - startedAtMs) / 1000),
    screenIntervalMin: cfg.data.screen_interval_min,
    nextScreenAtMs: lastScreenAtMs ? lastScreenAtMs + cfg.data.screen_interval_min * 60_000 : null,
    capitalSol: risk.capitalSol,
    startCapitalSol: risk.startCapitalSol,
    peakCapitalSol: risk.peakCapitalSol,
    pnlTodaySol: risk.pnlTodaySol,
    tradesToday: risk.tradesToday,
    dayKey: risk.dayKey,
    wins: stats.wins,
    losses: stats.losses,
    positions: positionsOut,
    solUsd,
    config: {
      filter: cfg.filter,
      support: cfg.support,
      exit: cfg.exit,
      size: cfg.size,
      risk: cfg.risk,
      reentry: cfg.reentry,
      // Hanya field data ini yang diekspos — cfg.data utuh memuat API key.
      data: { screen_interval_min: cfg.data.screen_interval_min },
    },
  };
}

async function maybeDailySummary() {
  const hour = new Date().getHours();
  if (hour < (cfg.notify.daily_summary_hour_local ?? 21)) return;
  const key = RiskManager.dayKey(new Date());
  if (cfg.notify.on_daily_summary) {
    await notify.dailySummary({ dayKey: key, trades: risk.tradesToday, wins: stats.wins, losses: stats.losses, pnlSol: risk.pnlTodaySol, capitalSol: risk.capitalSol, mode: MODE() });
  }
}

// Laporan pagi Telegram: evaluasi 24 jam + saran. Sekali sehari jam WIB
// cfg.notify.morning_report_hour_wib (default 7).
async function maybeMorningReport() {
  if (cfg.notify.on_morning_report === false) return;
  const hour = cfg.notify.morning_report_hour_wib ?? 7;
  const { hour: wibHour, dayKey: wibDay } = wibParts(new Date());
  if (wibHour !== hour) return;
  if (lastMorningReportKey === wibDay) return;
  lastMorningReportKey = wibDay;
  try {
    const text = generateMorningReport({
      cfg,
      nowMs: Date.now(),
      trades: readTrades(DATA_DIR),
      events: readEvents(DATA_DIR),
      watchlist: feed.registry.all().map((t) => ({ symbol: t.symbol })),
    });
    await notify.send(text);
  } catch (e) {
    console.error(`[laporan-pagi] gagal: ${e.message}`);
  }
}

// ------------------------------------------------------------- LIVE LOOP
async function runLive() {
  console.log(`[nixon] play=support-bounce bonding-curve MC $${cfg.filter.bonding_mc_min_usd}-${cfg.filter.bonding_mc_max_usd} + PumpSwap MC $${cfg.filter.pumpswap_mc_min_usd}-${cfg.filter.pumpswap_mc_max_usd} mode=${MODE()} dry_run=${cfg.DRY_RUN} size=${cfg.size.default_sol} SOL max_pos=${cfg.risk.max_open_positions}`);
  console.log(`[nixon] exit: SL -${cfg.exit.sl_pct}%/support-jebol-${cfg.exit.support_break_pct}% TP1 +${cfg.exit.tp1_pct}% (jual ${cfg.exit.tp1_fraction * 100}%) TP2 +${cfg.exit.tp2_pct}% trailing -${cfg.exit.trailing_pct}% time-stop ${cfg.exit.time_stop_min} mnt`);
  console.log(`[nixon] data feed candle: ${feed.onchainSource()} — harga pantau DexScreener (gratis), screening tiap ${cfg.data.screen_interval_min} mnt`);
  if (!cfg.DRY_RUN) {
    console.log('[nixon] PERINGATAN: DRY_RUN=false tapi eksekusi live play support BELUM dibangun (jual parsial TP1) — bot TIDAK akan entry. Kembalikan DRY_RUN=true untuk paper.');
  }

  while (!shuttingDown) {
    try {
      risk.rollDay();
      const now = Date.now();
      if (now - lastScreenAtMs >= cfg.data.screen_interval_min * 60_000) {
        lastScreenAtMs = now;
        const { candidates, screened, rejected } = await feed.screenCandidates();
        logger.event('screen', { screened, candidates: candidates.map((c) => c.symbol), rejected: rejected.length });
        console.log(`[screen] ${screened} token dicek, ${candidates.length} lolos filter dua kolam (${candidates.map((c) => c.symbol + '/' + c.venue).join(', ') || '-'})`);
      }
      const solUsd = await feed.getSolUsd();
      const tokens = feed.registry.all();
      // Pantau harga semua kandidat + posisi via DexScreener (gratis).
      let pairMap = new Map();
      if (tokens.length) {
        try {
          pairMap = await feed.getPairData(tokens);
        } catch (e) {
          logger.event('prefilter_error', { error: e.message });
        }
      }
      const refreshMs = (cfg.data.candle_refresh_min ?? 60) * 60_000;
      const nearPct = cfg.data.near_support_pct ?? 6;
      for (const token of tokens) {
        if (shuttingDown) break;
        const pair = pairMap.get(token.mint) || null;
        if (pair?.marketCap) token.mcUsd = pair.marketCap;
        if (pair?.priceUsd) token.priceUsd = pair.priceUsd;
        if (pair?.liquidityUsd != null) token.liquidityUsd = pair.liquidityUsd;
        if (positions.has(token.mint)) {
          await tickToken(token, Date.now(), solUsd, pair);
          continue;
        }
        // Kandidat: perlu candle segar untuk deteksi support + entry?
        // - belum pernah / cache basi > candle_refresh_min, ATAU
        // - harga mendekati support cache (<= near_support_pct di atasnya)
        //   dan fetch terakhir > 5 mnt lalu (cek candle pantulan).
        // Di luar band MC lebar (0,75x min .. 1,25x max) tidak usah fetch.
        const mc = pair?.marketCap || token.mcUsd || 0;
        const band = mcBandForVenue(token.venue, cfg);
        const inWideBand = mc >= band.min * 0.75 && mc <= band.max * 1.25;
        if (!inWideBand) continue;
        const lastFetch = token.lastCandleFetchAt || 0;
        const cached = token.supportCache?.support;
        const nearSupport = cached && pair?.priceUsd > 0 &&
          pair.priceUsd >= cached.level &&
          pair.priceUsd <= cached.level * (1 + nearPct / 100);
        const needFetch = !lastFetch ||
          Date.now() - lastFetch >= refreshMs ||
          (nearSupport && Date.now() - lastFetch >= 5 * 60_000);
        if (!needFetch) continue;
        try {
          await feed.refreshCandles(token.mint);
          token.lastCandleFetchAt = Date.now();
        } catch (e) {
          logger.event('feed_error', { mint: token.mint, error: e.message });
          if (Date.now() - lastFeedErrorNotifyAt > 10 * 60_000) {
            lastFeedErrorNotifyAt = Date.now();
            await notify.error(`Feed candle gagal untuk ${token.symbol}: ${e.message}`);
          }
          continue;
        }
        await tickToken(token, Date.now(), solUsd, pair, { allowEntry: true });
      }
      feed.registry.prune(new Set(positions.keys()));
      saveState();
      await maybeDailySummary();
      await maybeMorningReport();
    } catch (e) {
      logger.event('loop_error', { error: e.message });
      console.error(`[loop] error: ${e.message}`);
    }
    await sleep(cfg.data.poll_interval_s * 1000);
  }
}

// ------------------------------------------------------------- DEMO / SMOKE TEST
async function runDemo() {
  console.log('[nixon] MODE DEMO (paper, candle sintetis, langkah virtual 1 mnt)');
  const { readFileSync, existsSync } = await import('node:fs');
  const prevLines = existsSync(logger.tradesPath)
    ? readFileSync(logger.tradesPath, 'utf8').trim().split('\n').filter(Boolean).length
    : 0;
  const { tokens, solUsd, maxLen } = createMockFeed();
  const rejected = {};
  for (const t of tokens) {
    feed.registry.upsert({ ...t, candles: [] });
    const f = feed.checkFilter(t);
    if (!f.pass) rejected[t.symbol] = f.reasons.join(',');
  }
  for (let step = 0; step < maxLen + 2; step++) {
    const nowMs = tokens[0].candles[0].t + step * 60_000;
    for (const t of tokens) {
      const avail = t.candles.filter((c) => c.t <= nowMs);
      if (!avail.length) continue;
      const reg = feed.registry.get(t.mint);
      feed.registry.pushCandles(t.mint, avail);
      if (rejected[t.symbol]) continue;
      const last = avail[avail.length - 1];
      reg.priceUsd = last.c;
      reg.mcUsd = last.c * 1e9;
      await tickToken(reg, nowMs, solUsd, { priceUsd: last.c, marketCap: last.c * 1e9 }, { allowEntry: true });
    }
    await sleep(2);
  }
  for (const pos of [...positions.values()]) {
    const reg = feed.registry.get(pos.mint);
    const last = reg.candles[reg.candles.length - 1];
    await closePosition(pos, 'time_stop', last.c, last.t + 60_000, solUsd, pos.remainingFraction);
  }
  const allLines = readFileSync(logger.tradesPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const lines = allLines.slice(prevLines);
  const finalClose = {};
  const partialClose = {};
  const opens = {};
  for (const l of lines) {
    if (l.event === 'open' && !(l.symbol in opens)) opens[l.symbol] = l.entrySol;
    if (l.event === 'close' && l.partial && !(l.symbol in partialClose)) partialClose[l.symbol] = l.reason;
    if (l.event === 'close' && !l.partial && !(l.symbol in finalClose)) finalClose[l.symbol] = l.reason;
  }
  console.log('\n=== HASIL SMOKE TEST DEMO ===');
  let allPass = true;
  for (const [sym, expected] of Object.entries(DEMO_EXPECTED)) {
    let got;
    if (expected === 'rejected') got = rejected[sym] ? 'rejected' : 'FAIL-bukan-rejected';
    else if (expected === 'no_entry') got = sym in opens ? 'FAIL-entry-tak-diharapkan' : 'no_entry';
    else got = finalClose[sym] || 'FAIL-tidak-ada-exit';
    const pass = got === expected;
    if (!pass) allPass = false;
    console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${sym.padEnd(9)} harapan=${expected.padEnd(14)} hasil=${got}`);
  }
  for (const [sym, expected] of Object.entries(DEMO_EXPECTED_PARTIAL)) {
    const got = partialClose[sym] || 'FAIL-tidak-ada-parsial';
    const pass = got === expected;
    if (!pass) allPass = false;
    console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${sym.padEnd(9)} parsial harapan=${expected} hasil=${got}`);
  }
  const pnl = lines.filter((l) => l.event === 'close').reduce((s, l) => s + (l.pnlSol || 0), 0);
  console.log(`  trade tertutup: ${lines.filter((l) => l.event === 'close' && !l.partial).length} posisi, PnL demo: ${fmtSol(pnl)}, modal paper: ${risk.capitalSol.toFixed(4)} SOL`);
  console.log(allPass ? '=== SEMUA SKENARIO LOLOS ===' : '=== ADA SKENARIO GAGAL ===');
  saveState();
  process.exit(allPass ? 0 : 1);
}

// ------------------------------------------------------------- STARTUP
async function main() {
  broker = new PaperBroker({
    capitalSol: cfg.risk.paper_capital_sol,
    feeBpsPerSide: cfg.fees.pumpswap_fee_bps_per_side,
    bondingCurveFeeBpsPerSide: cfg.fees.bonding_curve_fee_bps_per_side,
    slippagePct: cfg.execution.slippage_pct,
  });
  if (process.env.NIXON_DEMO === '1') {
    await runDemo();
    return;
  }
  if (cfg.DRY_RUN === false) {
    // Live belum didukung untuk play bonding curve ini. Validasi env tetap
    // dijalankan supaya user tahu apa yang kurang, tapi bot jalan mode pantau.
    const v = validateLiveConfig(cfg);
    if (!v.ok) {
      console.error('[nixon] DRY_RUN=false tapi live belum bisa:');
      for (const e of v.errors) console.error(`  - ${e}`);
    }
    try {
      const rpcUrls = resolveRpcUrls({ cfg });
      broker = await LiveBroker.create({
        rpcUrls,
        privateKeyRaw: env('BOT_WALLET_PRIVATE_KEY'),
        slippagePct: cfg.execution.live_slippage_pct,
        sendTimeoutMs: cfg.execution.send_timeout_ms,
      });
      console.log(`[nixon] LIVE wallet: ${broker.walletAddress} (entry tetap ditolak — jual parsial live belum dibangun)`);
    } catch (e) {
      console.error(`[nixon] LiveBroker gagal dibuat: ${e.message} — lanjut mode pantau, entry ditolak.`);
    }
  }

  let miniServer = null;
  const onStop = async (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[nixon] ${sig} — shutdown...`);
    if (miniServer) {
      try { miniServer.close(); } catch { /* abaikan */ }
    }
    if (cfg.DRY_RUN) {
      for (const pos of [...positions.values()]) {
        const reg = feed.registry.get(pos.mint);
        const price = reg?.priceUsd > 0 ? reg.priceUsd : pos.entryPriceUsd;
        try {
          await closePosition(pos, 'shutdown', price, Date.now(), await feed.getSolUsd(), pos.remainingFraction);
        } catch (e) {
          console.error(`[shutdown] gagal tutup ${pos.symbol}: ${e.message}`);
        }
      }
    }
    saveState();
    console.log('[nixon] berhenti.');
    process.exit(0);
  };
  process.on('SIGINT', () => onStop('SIGINT'));
  process.on('SIGTERM', () => onStop('SIGTERM'));

  const miniCfg = cfg.miniapp || {};
  if (miniCfg.enabled !== false) {
    const port = Number(process.env.NIXON_MINIAPP_PORT) || miniCfg.port || 8788;
    try {
      miniServer = startMiniApp(getState, port, () => onStop('MINIAPP'), {
        saveParams: (patch) => saveParamsOverride(cfg, patch),
      });
    } catch (e) {
      console.warn(`[miniapp] gagal start: ${e.message} — bot tetap jalan tanpa dashboard.`);
    }
  }

  await runLive();
}

main().catch((e) => {
  console.error(`[nixon] fatal: ${e.message}`);
  process.exit(1);
});
