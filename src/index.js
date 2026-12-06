// nixon/src/index.js — loop utama.
// Mode:
//   - DRY_RUN=true (default): PaperBroker. Tidak ada transaksi nyata.
//   - DRY_RUN=false: LiveBroker (PumpSwap SDK, RPC ROLLING) — HANYA posisi
//     PumpSwap. Entry bonding curve di mode live DITOLAK (butuh program-tx
//     builder terpisah — belum dibangun di v1). Live hanya jalan bila
//     SOLANA_RPC_URL / SOLANA_RPC_URLS + BOT_WALLET_PRIVATE_KEY valid; bila
//     tidak -> MENOLAK start dengan pesan jelas.
//   - NIXON_DEMO=1: mode demo (selalu paper) — skenario mock, jam virtual
//     30 detik, lalu exit.
// Sinyal stop (SIGINT/SIGTERM): posisi PAPER ditutup (alasan shutdown), state
// ditulis, notifikasi dikirim. Posisi LIVE dibiarkan terbuka + dicatat di state
// (user yang mengelola sendiri) — bot tidak pernah menjual live otomatis saat stop.
//
// Catatan granularitas: poll candle 60 detik -> time-stop 60 detik di mode live
// efektif tertembak pada 60-120 detik setelah entry (tergantung fase poll).
// Fast exit (+40% dalam 30 detik) hanya tertembak bila sebuah poll mendarat
// dalam 30 detik setelah entry. Demo memakai langkah 30 detik sehingga exact.
import { loadConfig, loadEnvFile, validateLiveConfig, env, ROOT_DIR, saveParamsOverride } from './config.js';
import { resolveRpcUrls } from './rpc.js';
import { DataFeed, prefilterClassify } from './data.js';
import {
  closedCandles,
  evaluateTrigger,
  chooseSizeTier,
  sizeForTier,
  nextEntryNo,
  evaluateExit,
  shouldExtendRunner,
  positionReturnPct,
} from './strategy.js';
import { PaperBroker, LiveBroker, LAMPORTS_PER_SOL } from './execution.js';
import { RiskManager } from './risk.js';
import { Logger, resolveDataDir } from './logger.js';
import { TelegramNotifier } from './notify.js';
import { createMockFeed, DEMO_EXPECTED, DEMO_EXPECTED_SIZE, DEMO_EXPECTED_HOLD_MIN_MS } from './mock.js';
import { generateMorningReport, readEvents, wibParts } from './morning.js';
import { readTrades } from './logger.js';
import { startMiniApp } from './miniapp/server.js';
import { join } from 'node:path';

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
const entryCounts = new Map(); // mint -> jumlah entry (re-entry, maks 9x)
let stats = { wins: 0, losses: 0 };
const startedAtMs = Date.now();
let lastFeedErrorNotifyAt = 0;
let lastScreenAtMs = 0; // jam screening terakhir (dipakai Mini App: hitung mundur screening berikutnya)
let lastMorningReportKey = null; // kunci hari WIB laporan pagi terakhir yang terkirim

function fmtSol(n) {
  return `${n >= 0 ? '+' : ''}${Number(n).toFixed(4)} SOL`;
}

async function availableSol() {
  if (cfg.DRY_RUN) return broker.solBalance;
  const bal = await broker.getBalance(broker.wallet); // rolling RPC
  return bal / LAMPORTS_PER_SOL - (cfg.execution.min_sol_buffer ?? 0.02);
}

// Buka posisi (paper/live sama jalurnya; beda hanya di broker).
async function openPosition(token, triggerInfo, nowMs, solUsd) {
  // Live v1 HANYA PumpSwap — bonding curve ditolak dengan pesan jelas.
  if (!cfg.DRY_RUN && token.venue !== 'pumpswap') {
    logger.event('entry_skip', { mint: token.mint, reason: 'live-bonding-curve-tidak-didukung (v1 hanya PumpSwap)' });
    return null;
  }
  const tier = chooseSizeTier(token, cfg, nowMs);
  const sizeSol = sizeForTier(tier, cfg, await availableSol());
  if (sizeSol < cfg.size.min_sol) {
    logger.event('entry_skip', { mint: token.mint, reason: `saldo-tidak-cukup-untuk-min-${cfg.size.min_sol}-SOL` });
    return null;
  }
  // Total posisi terbuka tidak boleh melebihi modal awal.
  if (!risk.canOpenWithSize(sizeSol)) {
    logger.event('entry_skip', { mint: token.mint, reason: `modal-terbuka-penuh (terbuka ${risk.openCapitalSol.toFixed(2)} + ${sizeSol} > modal ${risk.startCapitalSol} SOL)` });
    return null;
  }
  // Re-entry: maks 9x per mint (observasi wallet).
  const entryNo = nextEntryNo(entryCounts, token.mint);
  if (entryNo > cfg.reentry.max_entries_per_mint) {
    logger.event('entry_skip', { mint: token.mint, reason: `re-entry-maks-${cfg.reentry.max_entries_per_mint}x` });
    return null;
  }
  // Harga entry = close candle terakhir yang SUDAH TUTUP (tanpa lookahead).
  const closed = closedCandles(token.candles, nowMs);
  const priceUsd = closed.length
    ? closed[closed.length - 1].c
    : token.candles[token.candles.length - 1].c;
  let fill;
  if (cfg.DRY_RUN) {
    fill = broker.buy({ mint: token.mint, symbol: token.symbol, priceUsd, solAmount: sizeSol, solUsd, venue: token.venue });
  } else {
    fill = await broker.buy({ poolAddress: token.poolAddress, baseMint: token.mint, solAmount: sizeSol, priceUsd });
  }
  const pos = {
    mint: token.mint,
    symbol: token.symbol,
    poolAddress: token.poolAddress,
    venue: token.venue,
    entryPriceUsd: fill.fillPriceUsd ?? priceUsd,
    entrySol: sizeSol,
    tokens: fill.tokensReceived ?? 0,
    openedAtMs: nowMs,
    entryNo,
    tier,
    extended: false,
    rise5m: triggerInfo.rise5m,
    rise1h: triggerInfo.rise1h,
    signature: fill.signature || null,
  };
  positions.set(token.mint, pos);
  risk.onOpen(sizeSol);
  logger.trade({ event: 'open', mode: MODE(), ...pos, tokens: pos.tokens });
  logger.event('entry', { mint: token.mint, symbol: token.symbol, sizeSol, tier, entryNo, path: triggerInfo.path || null, rise5m: triggerInfo.rise5m, rise1h: triggerInfo.rise1h });
  // Notifikasi entry MATI secara default (config notify.on_entry=false):
  // Telegram hanya untuk laporan pagi + error kritis, bukan per-trade.
  if (cfg.notify.on_entry !== false) {
    await notify.entry({ symbol: token.symbol, mint: token.mint, mcUsd: token.mcUsd, sizeSol, tier, rise5m: triggerInfo.rise5m, rise1h: triggerInfo.rise1h, venue: token.venue, mode: MODE() });
  }
  console.log(`[entry] ${token.symbol} #${entryNo} ${sizeSol} SOL (${tier}/${triggerInfo.path || '?'}) @ $${pos.entryPriceUsd.toFixed(6)} (naik 5m ${triggerInfo.rise5m !== null ? triggerInfo.rise5m.toFixed(2) : '?'}%, 1j ${triggerInfo.rise1h !== null ? triggerInfo.rise1h.toFixed(2) : '?'}%)`);
  return pos;
}

// Tutup posisi dengan alasan fast_exit/time_stop/shutdown.
async function closePosition(pos, reason, exitPriceUsd, nowMs, solUsd) {
  let fill;
  if (cfg.DRY_RUN) {
    fill = broker.sell({ mint: pos.mint, symbol: pos.symbol, priceUsd: exitPriceUsd, tokens: pos.tokens, solUsd, venue: pos.venue });
  } else {
    fill = await broker.sell({ poolAddress: pos.poolAddress, baseMint: pos.mint });
  }
  const solOut = fill.solReceived ?? 0;
  const pnlSol = solOut - pos.entrySol;
  const pnlPct = positionReturnPct(pos.entryPriceUsd, exitPriceUsd) ?? (pnlSol / pos.entrySol) * 100;
  positions.delete(pos.mint);
  risk.onClose(pnlSol, pos.entrySol);
  if (pnlSol >= 0) stats.wins += 1;
  else stats.losses += 1;
  const rec = {
    event: 'close',
    mode: MODE(),
    mint: pos.mint,
    symbol: pos.symbol,
    reason,
    entryNo: pos.entryNo,
    tier: pos.tier,
    venue: pos.venue,
    extended: pos.extended,
    entryPriceUsd: pos.entryPriceUsd,
    exitPriceUsd,
    entrySol: pos.entrySol,
    solOut,
    pnlSol,
    pnlPct,
    holdMs: nowMs - pos.openedAtMs,
    signature: fill.signature || null,
  };
  logger.trade(rec);
  logger.event('exit', { mint: pos.mint, symbol: pos.symbol, reason, pnlSol });
  // Notifikasi exit MATI secara default (config notify.on_exit=false).
  if (cfg.notify.on_exit !== false) {
    await notify.exit({ symbol: pos.symbol, mint: pos.mint, reason, pnlSol, pnlPct, capitalSol: risk.capitalSol, mode: MODE(), entryNo: pos.entryNo });
  }
  console.log(`[exit] ${pos.symbol} #${pos.entryNo} ${reason} PnL ${fmtSol(pnlSol)} (${pnlPct.toFixed(2)}%)`);
  return rec;
}

// Satu tick untuk satu token: evaluasi exit (bila ada posisi) lalu entry (bila tidak).
// Exit memakai candle TERBARU (boleh candle yang masih berjalan — exit bereaksi
// ke high/low intra-menit). Entry HANYA memakai candle yang sudah tutup.
// pair = data DexScreener terakhir (pre-filter) untuk cek ulang band MC.
async function tickToken(token, nowMs, solUsd, pair = null) {
  const pos = positions.get(token.mint);
  const last = token.candles[token.candles.length - 1];
  if (!last) return;
  if (pos) {
    // Runner extension (ASUMSI) dicek DULU saat time-stop 60 dtk tercapai:
    // bila PnL >= ambang, perpanjang ke 600 dtk alih-alih menutup.
    const ageMs = nowMs - pos.openedAtMs;
    if (!pos.extended && ageMs >= cfg.exit.time_stop_s * 1000) {
      if (shouldExtendRunner(pos, last, nowMs, cfg)) {
        pos.extended = true;
        const pnl = positionReturnPct(pos.entryPriceUsd, last.c);
        logger.event('runner_extend', { mint: pos.mint, symbol: pos.symbol, pnlPct: pnl });
        // Notifikasi runner MATI secara default (config notify.on_runner=false).
        if (cfg.notify.on_runner !== false) {
          await notify.runner({ symbol: pos.symbol, mint: pos.mint, pnlPct: pnl ?? 0, mode: MODE() });
        }
        console.log(`[runner] ${pos.symbol} #${pos.entryNo} diperpanjang ke 600 dtk (PnL +${(pnl ?? 0).toFixed(2)}% di 60 dtk)`);
        return;
      }
    }
    const ex = evaluateExit(pos, last, nowMs, cfg);
    if (ex) await closePosition(pos, ex.reason, ex.price, nowMs, solUsd);
    return;
  }
  if (!risk.canOpen() || risk.dailyLossBreached()) return;
  // Cek ulang band MC saat entry: info screening bisa basi dan registry
  // menumpuk kandidat lama. Hanya token pump; MC dari DexScreener terakhir.
  if (pair?.marketCap && token.isPump) {
    const f = cfg.filter;
    if (pair.marketCap < f.mc_pump_min_usd || pair.marketCap > f.mc_pump_max_usd) return;
  }
  const trig = evaluateTrigger(token, cfg, nowMs);
  if (trig.enter) await openPosition(token, trig, nowMs, solUsd);
}

function saveState() {
  logger.saveState({
    mode: MODE(),
    dryRun: cfg.DRY_RUN,
    positions: [...positions.values()].map((p) => ({ ...p })),
    entryCounts: Object.fromEntries(entryCounts),
    risk: risk.snapshot(),
    stats,
  });
}

// Status bot + posisi terbuka untuk Mini App (/api/state). Harga/MC saat ini
// dari candle terakhir di registry (null bila belum ada candle). Tidak ada
// secret di objek ini (posisi tidak membawa key/token).
function getState() {
  const nowMs = Date.now();
  const solUsd = feed.solUsd || cfg.data.sol_usd_fallback;
  const positionsOut = [...positions.values()].map((p) => {
    const reg = feed.registry.get(p.mint);
    const last = reg?.candles?.[reg.candles.length - 1];
    const curPrice = last ? last.c : null;
    const curMcUsd = curPrice != null ? curPrice * 1e9 : null;
    const curValSol = curPrice != null && p.tokens ? (p.tokens * curPrice) / solUsd : null;
    const pnlSol = curValSol != null ? curValSol - p.entrySol : null;
    const pnlPct = curPrice != null ? positionReturnPct(p.entryPriceUsd, curPrice) : null;
    const limitMs = (p.extended ? cfg.exit.runner_time_stop_s : cfg.exit.time_stop_s) * 1000;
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
      trigger: cfg.trigger,
      size: cfg.size,
      exit: cfg.exit,
      risk: cfg.risk,
      filter: cfg.filter,
      reentry: cfg.reentry,
      // Hanya dua field data ini yang diekspos ke Mini App — cfg.data utuh
      // memuat CoinGecko API key, JANGAN diekspos.
      data: {
        prefilter_m5_pct: cfg.data.prefilter_m5_pct,
        screen_interval_min: cfg.data.screen_interval_min,
      },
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

// Laporan pagi Telegram: evaluasi 24 jam + saran perbaikan. Dikirim sekali
// sehari saat jam WIB mencapai cfg.notify.morning_report_hour_wib (default 7).
// Gagal kirim tidak boleh mematikan loop.
async function maybeMorningReport() {
  if (cfg.notify.on_morning_report === false) return;
  const hour = cfg.notify.morning_report_hour_wib ?? 7;
  const { hour: wibHour, dayKey: wibDay } = wibParts(new Date());
  if (wibHour !== hour) return;
  if (lastMorningReportKey === wibDay) return;
  lastMorningReportKey = wibDay;
  try {
    const dataDir = DATA_DIR;
    const text = generateMorningReport({
      cfg,
      nowMs: Date.now(),
      trades: readTrades(dataDir),
      events: readEvents(dataDir),
      watchlist: feed.registry.all().map((t) => ({ symbol: t.symbol })),
    });
    await notify.send(text);
  } catch (e) {
    console.error(`[laporan-pagi] gagal: ${e.message}`);
  }
}

// ------------------------------------------------------------- LIVE LOOP
async function runLive() {
  console.log(`[nixon] mode=${MODE()} dry_run=${cfg.DRY_RUN} time-stop=${cfg.exit.time_stop_s}s runner=${cfg.exit.runner_time_stop_s}s fast-exit=+${cfg.exit.fast_exit_pct}%/${cfg.exit.fast_exit_window_s}s max_pos=${cfg.risk.max_open_positions} (ASUMSI)`);
  console.log(`[nixon] data feed: ${feed.onchainSource()}`);
  if (cfg.data.prefilter_m5_pct != null) {
    console.log(`[nixon] hemat kredit: candle hanya token panas (spike m5 >= ${cfg.data.prefilter_m5_pct}% / tren 1j >= ${cfg.trigger.trend_1h_pct}%) + posisi terbuka, harga SOL via DexScreener, screening tiap ${cfg.data.screen_interval_min} mnt (trending ${cfg.data.trending_pages ?? 1} hal + boosts/profiles)`);
  }
  if (!cfg.DRY_RUN) {
    console.log(`[nixon] LIVE wallet: ${broker.walletAddress}`);
    console.log('[nixon] PERINGATAN: live BELUM teruji — validasi dulu dengan jumlah kecil. Live hanya PumpSwap; entry bonding curve ditolak.');
  }

  while (!shuttingDown) {
    try {
      risk.rollDay();
      const now = Date.now();
      // Interval dibaca dari cfg tiap siklus supaya ubahan Mini App
      // (screening/poll) berlaku langsung tanpa restart.
      if (now - lastScreenAtMs >= cfg.data.screen_interval_min * 60_000) {
        lastScreenAtMs = now;
        const { candidates, screened, rejected } = await feed.screenCandidates();
        logger.event('screen', { screened, candidates: candidates.map((c) => c.symbol), rejected: rejected.length });
        console.log(`[screen] ${screened} token dicek, ${candidates.length} lolos filter (${candidates.map((c) => c.symbol).join(', ') || '-'})`);
      }
      const solUsd = await feed.getSolUsd();
      const tokens = feed.registry.all();
      // Pre-filter hemat kredit: token tanpa posisi hanya diambil candle-nya
      // (CoinGecko, 1 kredit) bila DexScreener mengklasifikasikannya panas:
      // 'spike' (m5 tinggi, calon lonjakan) atau 'trend' (1j kuat, m5 tidak
      // merah — calon jalur trend). Token dingin dilewati siklus ini; trigger
      // tidak dievaluasi dari candle basi. Jalur trend diberi cooldown antar
      // fetch (default 5 mnt) supaya token bertren lama tidak membakar
      // kredit tiap menit — entry ke tren berjam-jam tidak butuh presisi
      // 1 menit. Posisi terbuka SELALU di-refresh supaya exit tidak tertunda.
      let pairMap = null;
      if (cfg.data.prefilter_m5_pct != null) {
        const cold = tokens.filter((t) => !positions.has(t.mint));
        if (cold.length) {
          try {
            pairMap = await feed.getPrefilterData(cold);
          } catch (e) {
            // Pre-filter gagal -> token tanpa posisi dilewati siklus ini
            // (hemat kredit); posisi terbuka tetap jalan di bawah.
            logger.event('prefilter_error', { error: e.message });
            pairMap = new Map();
          }
        }
      }
      const trendCooldownMs = (cfg.data.trend_cooldown_min ?? 5) * 60_000;
      for (const token of tokens) {
        if (shuttingDown) break;
        const pair = pairMap?.get(token.mint) || null;
        if (pair?.marketCap) token.mcUsd = pair.marketCap;
        if (pair?.priceUsd) token.priceUsd = pair.priceUsd;
        if (pairMap && !positions.has(token.mint)) {
          const cls = prefilterClassify(pair, cfg);
          if (!cls) continue;
          if (cls === 'trend') {
            if (token.lastTrendFetchAt && Date.now() - token.lastTrendFetchAt < trendCooldownMs) continue;
            token.lastTrendFetchAt = Date.now();
          }
        }
        try {
          await feed.refreshCandles(token.mint);
        } catch (e) {
          logger.event('feed_error', { mint: token.mint, error: e.message });
          if (Date.now() - lastFeedErrorNotifyAt > 10 * 60_000) {
            lastFeedErrorNotifyAt = Date.now();
            await notify.error(`Feed gagal untuk ${token.symbol}: ${e.message}`);
          }
          continue;
        }
        await tickToken(token, Date.now(), solUsd, pair);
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
  console.log('[nixon] MODE DEMO (paper, candle sintetis, jam virtual 30 dtk)');
  // Hitung baris log yang sudah ada, supaya ringkasan hanya menghitung trade
  // dari sesi demo ini (trades.jsonl terakumulasi antar run).
  const { readFileSync, existsSync } = await import('node:fs');
  const prevLines = existsSync(logger.tradesPath)
    ? readFileSync(logger.tradesPath, 'utf8').trim().split('\n').filter(Boolean).length
    : 0;
  const { tokens, solUsd, maxLen } = createMockFeed();
  const outcomes = {};
  const rejected = {};
  for (const t of tokens) {
    feed.registry.upsert({ ...t, candles: [] });
    const f = feed.checkFilter(t);
    if (!f.pass) rejected[t.symbol] = f.reasons.join(',');
  }
  // Langkah 30 detik: fast exit (jendela 30 dtk) dan time-stop 60 dtk bisa
  // diuji secara exact; entry tetap hanya pada candle yang sudah tutup.
  const totalSteps = maxLen * 2;
  for (let step = 0; step < totalSteps; step++) {
    const nowMs = tokens[0].candles[0].t + step * 30_000;
    for (const t of tokens) {
      const avail = t.candles.filter((c) => c.t <= nowMs);
      if (!avail.length) continue;
      const reg = feed.registry.get(t.mint);
      feed.registry.pushCandles(t.mint, avail);
      if (rejected[t.symbol]) continue; // ditolak filter -> tidak dipantau
      await tickToken(reg, nowMs, solUsd);
    }
    await sleep(5);
  }
  // Tutup posisi yang masih terbuka di akhir demo (dicatat sebagai time-stop bila lewat).
  for (const pos of [...positions.values()]) {
    const reg = feed.registry.get(pos.mint);
    const last = reg.candles[reg.candles.length - 1];
    await closePosition(pos, 'time_stop', last.c, last.t, solUsd);
  }
  // Kumpulkan hasil dari trades.jsonl sesi ini saja (bukan akumulasi run lama).
  // Alasan exit + ukuran yang dicek adalah yang PERTAMA per simbol (re-entry
  // setelah exit pertama adalah perilaku sah, bukan kegagalan skenario).
  const allLines = readFileSync(logger.tradesPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const lines = allLines.slice(prevLines);
  const closes = {};
  const closeHold = {};
  const opens = {};
  for (const l of lines) {
    if (l.event === 'open' && !(l.symbol in opens)) opens[l.symbol] = l.entrySol;
    if (l.event === 'close' && !(l.symbol in closes)) {
      closes[l.symbol] = l.reason;
      closeHold[l.symbol] = l.holdMs;
    }
  }
  for (const sym of Object.keys(DEMO_EXPECTED)) {
    if (DEMO_EXPECTED[sym] === 'rejected') outcomes[sym] = rejected[sym] ? 'rejected' : 'FAIL-bukan-rejected';
    else if (DEMO_EXPECTED[sym] === 'no_entry') outcomes[sym] = sym in opens ? 'FAIL-entry-tak-diharapkan' : 'no_entry';
    else outcomes[sym] = closes[sym] || 'FAIL-tidak-ada-exit';
  }
  console.log('\n=== HASIL SMOKE TEST DEMO ===');
  let allPass = true;
  for (const [sym, expected] of Object.entries(DEMO_EXPECTED)) {
    const got = outcomes[sym];
    const pass = got === expected;
    if (!pass) allPass = false;
    console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${sym.padEnd(9)} harapan=${expected.padEnd(12)} hasil=${got}`);
  }
  for (const [sym, expectedSize] of Object.entries(DEMO_EXPECTED_SIZE)) {
    const got = opens[sym];
    const pass = got === expectedSize;
    if (!pass) allPass = false;
    console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${sym.padEnd(9)} size-pertama harapan=${expectedSize} hasil=${got}`);
  }
  for (const [sym, minHold] of Object.entries(DEMO_EXPECTED_HOLD_MIN_MS)) {
    const got = closeHold[sym];
    const pass = typeof got === 'number' && got >= minHold;
    if (!pass) allPass = false;
    console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${sym.padEnd(9)} hold-pertama >= ${minHold}ms hasil=${got}ms`);
  }
  const pnl = lines.filter((l) => l.event === 'close').reduce((s, l) => s + (l.pnlSol || 0), 0);
  console.log(`  trade tertutup: ${lines.filter((l) => l.event === 'close').length}, PnL demo: ${fmtSol(pnl)}, modal paper: ${risk.capitalSol.toFixed(4)} SOL`);
  console.log(allPass ? '=== SEMUA SKENARIO LOLOS ===' : '=== ADA SKENARIO GAGAL ===');
  saveState();
  process.exit(allPass ? 0 : 1);
}

// ------------------------------------------------------------- STARTUP
async function main() {
  if (process.env.NIXON_DEMO === '1') {
    broker = new PaperBroker({
      capitalSol: cfg.risk.paper_capital_sol,
      feeBpsPerSide: cfg.fees.pumpswap_fee_bps_per_side,
      bondingCurveFeeBpsPerSide: cfg.fees.bonding_curve_fee_bps_per_side,
      slippagePct: cfg.execution.slippage_pct,
    });
    await runDemo();
    return;
  }

  if (cfg.DRY_RUN === false) {
    const v = validateLiveConfig(cfg);
    if (!v.ok) {
      console.error('[nixon] LIVE DITOLAK start:');
      for (const e of v.errors) console.error(`  - ${e}`);
      console.error('[nixon] Isi .env dulu (SOLANA_RPC_URL atau SOLANA_RPC_URLS + BOT_WALLET_PRIVATE_KEY), atau kembalikan DRY_RUN=true untuk paper.');
      process.exit(2);
    }
    const rpcUrls = resolveRpcUrls({ cfg });
    console.log(`[nixon] RPC rolling: ${rpcUrls.length} endpoint (${rpcUrls.join(', ')})`);
    try {
      broker = await LiveBroker.create({
        rpcUrls,
        privateKeyRaw: env('BOT_WALLET_PRIVATE_KEY'),
        slippagePct: cfg.execution.live_slippage_pct,
        sendTimeoutMs: cfg.execution.send_timeout_ms,
      });
    } catch (e) {
      console.error(`[nixon] LIVE DITOLAK start: ${e.message}`);
      process.exit(2);
    }
  } else {
    broker = new PaperBroker({
      capitalSol: cfg.risk.paper_capital_sol,
      feeBpsPerSide: cfg.fees.pumpswap_fee_bps_per_side,
      bondingCurveFeeBpsPerSide: cfg.fees.bonding_curve_fee_bps_per_side,
      slippagePct: cfg.execution.slippage_pct,
    });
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
        const last = reg?.candles?.[reg.candles.length - 1];
        try {
          await closePosition(pos, 'shutdown', last ? last.c : pos.entryPriceUsd, Date.now(), await feed.getSolUsd());
        } catch (e) {
          console.error(`[shutdown] gagal tutup ${pos.symbol}: ${e.message}`);
        }
      }
    } else {
      console.log(`[nixon] posisi LIVE dibiarkan terbuka (${positions.size}) — tercatat di state.json, kelola manual.`);
      await notify.send(`nixon berhenti. Posisi live terbuka: ${positions.size} (tidak dijual otomatis).`);
    }
    saveState();
    console.log('[nixon] berhenti.');
    process.exit(0);
  };
  process.on('SIGINT', () => onStop('SIGINT'));
  process.on('SIGTERM', () => onStop('SIGTERM'));

  // Mini App dashboard (port 8788 default). Bila gagal bind, server.js hanya
  // log warning — bot tetap jalan tanpa dashboard. Save parameter dari
  // submenu Ubah Strategi memutasi cfg langsung (berlaku tanpa restart) +
  // tersimpan di data/params.override.json untuk restart berikutnya.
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
