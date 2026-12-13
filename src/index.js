// nixon — play ala choomr (keputusan user 2026-12-13: "build samakan").
// Token lama PumpSwap (sudah migrasi, MC kecil 15-150 SOL = jauh di
// bawah MC migrasi, jadi bukan fresh launch), ledakan aktivitas
// 60 detik (>=10 trade, buyer unik >=4, buy share >=0,6, net buy
// >=1 SOL, momentum <=35%), exit mekanis 60 detik (30/90 pembanding
// paper), PAPER dipaksa (live dimatikan untuk play ini sampai
// validasi lintas jam lolos; flip .env tidak menghidupkan live).
// Dasar choomr: 7.946 trade/47 hari expectancy +2,61%, hold 60-62dtk,
// entry MC median ~$11,7K, trigger aktivitas bukan momentum harga.
// Itu hasil wallet choomr, BUKAN janji replikasi ini.
// HEMAT RPC (syarat user, Helius free dimeter per MB logsSubscribe):
// 1) subscribe HANYA program PumpSwap (pump.fun dimatikan total);
// 2) commitment confirmed (processed terbukti duplikat ~2x = kredit
//    dobel; confirmed memotongnya, latensi <1dtk tidak berarti untuk
//    exit 60dtk);
// 3) trade didekode dari log, tanpa getTransaction per trade;
// 4) track per-POOL; mint pool hanya di-resolve (getMultipleAccounts
//    batch) saat pool jadi kandidat burst, bukan semua pool;
// 5) RugCheck hanya di-prefetch untuk kandidat yang sama;
// 6) trade di luar band MC dibuang sebelum detector (CPU).
// Byte WS + estimasi kredit Helius (20 kredit/MB logsSubscribe)
// dicatat di state/report supaya bakar kredit terukur, bukan tebakan.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUMP_SWAP } from './burst-parse.js';
import { BurstDetector, PaperBook } from './burst.js';
import { parsePumpSwapEvents, parseCreatePoolEvent, parsePoolAccount, PoolMintCache, WSOL_MINT } from './pumpswap.js';
import { renderMiniApp } from './miniapp.js';
import { loadSnapshot, saveSnapshot, summarizePrevious, startMiniAppServer } from './miniapp-state.js';
import { LiveEngine } from './live.js';
import { parseDotEnv, streamEndpointsFromEnv, redactRpcUrl } from './rpc-endpoints.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
// .env MENANG atas environment proses: edit .env + restart harus
// mengubah mode (env lama pm2 tidak boleh diam-diam menimpa).
// Tanda kutip di nilai dibuang.
Object.assign(process.env, parseDotEnv(
  fs.existsSync(path.join(ROOT, '.env')) ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : ''));
const DEMO = process.argv.includes('--demo');
const SMOKE = process.argv.includes('--smoke');
const dataDir = path.join(ROOT, 'data');
fs.mkdirSync(dataDir, { recursive: true });
// Append log tidak boleh menjatuhkan bot (disk penuh/error IO di
// tengah stream): kegagalan dicatat maks 1x/menit. Rotasi sederhana
// >50MB -> .1 (tindih lama) supaya jsonl tidak memenuhi disk VPS
// pada sesi panjang; cek ukuran berkala, bukan tiap append.
const appendState = new Map();
let lastAppendErrorAt = 0;
const append = (file, obj) => {
  try {
    const full = path.join(dataDir, file);
    const st = appendState.get(file) || { count: 0 };
    if (++st.count % 1000 === 0) {
      try {
        if (fs.statSync(full).size > 50 * 1024 * 1024) fs.renameSync(full, `${full}.1`);
      } catch { /* file belum ada */ }
    }
    appendState.set(file, st);
    // Folder data bisa belum ada (clone baru / terhapus): buat
    // otomatis, jangan gagal ENOENT diam-diam.
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(full, JSON.stringify(obj) + '\n');
  } catch (e) {
    if (Date.now() - lastAppendErrorAt > 60000) {
      lastAppendErrorAt = Date.now();
      console.log(`[nixon-burst] append log gagal (${file}): ${e.message}`);
    }
  }
};

const CH = cfg.burst_choomr_tier || {};
const TIERS = [
  { name: 'choomr60', cfg: { windowSec: 60, windowsSec: [30, 60], minTrades: 10, minNetBuySol: 1, minBuyShare: 0.6, maxMomentumPct: 35, minUniqueBuyers: 4, minObservedAgeSec: 0, minMcSol: 15, maxMcSol: 150, ...CH } },
];
const FRESH_POOL_EXCLUDE_MS = (CH.freshPoolExcludeSec ?? 21600) * 1000;
const costPct = cfg.burst_round_trip_cost_pct ?? 3;
const tiers = TIERS.map(t => ({
  ...t,
  det: new BurstDetector({ ...(cfg.burst_continuation || {}), ...(cfg.burst_memory || {}), ...t.cfg, cooldownSec: cfg.burst_signal_cooldown_sec ?? 600 }),
  // Tanpa varian TP/SL: choomr exit mekanis 60dtk murni.
  book: new PaperBook({ ...(cfg.burst_memory || {}), ...(cfg.burst_trigger_shadow ? { triggerShadow: cfg.burst_trigger_shadow } : {}), sizeSol: cfg.burst_size_sol ?? 0.1, exitsSec: cfg.burst_exits_sec ?? [30, 60, 90], roundTripCostPct: costPct, tpslVariants: [] }),
  signals: 0, mints: new Set(), uniqueBase: 0, lastSignalAt: null,
  rejectedFreshPool: 0,
}));
const poolCache = new PoolMintCache(cfg.burst_memory?.maxTrackedMints ?? 4000);
// Pool yang CreatePoolEvent-nya teramati sesi ini = baru migrasi
// (fresh), bukan token lama ala choomr: dikecualikan 6 jam.
const createdPools = new Map(); // pool -> at
const stats = { pumpswapDecoded: 0, pumpswapUnknownPool: 0, pumpswapNonSolQuote: 0, pumpswapOutOfBand: 0, poolCacheSize: 0, poolResolveCalls: 0, poolResolved: 0, notifications: 0, wsBytes: 0, classified: 0, trades: 0, startedAt: Date.now(), endpoint: null, lastTradeAt: null };
const recentSignals = [];
// Snapshot Mini App sesi sebelumnya (ditulis berkala, dibaca saat
// startup): restart pertama langsung menampilkan data sesi lalu
// berlabel jelas, tidak dicampur statistik sesi berjalan.
const snapshotFile = path.join(dataDir, 'miniapp-state.json');
const previousSession = summarizePrevious(loadSnapshot(snapshotFile), stats.startedAt);
// Mesin order PAPER dipaksa untuk play choomr: DRY_RUN selalu true
// di kode (bukan hanya .env) sampai validasi lintas jam lolos dan
// user memutuskan live sebagai keputusan terpisah. Filter RugCheck
// + risk tetap jalan persis seperti jalur order (unverified ditolak).
const liveEnv = { ...process.env, DRY_RUN: 'true' };
const live = new LiveEngine({
  cfg: { ...(cfg.burst_live || {}), stateFile: path.join(dataDir, 'live-state.json') },
  env: liveEnv,
  log: rec => append('burst-live.jsonl', rec),
  killFile: path.join(dataDir, 'KILL'),
  enrichmentEnabled: !DEMO,
});


// Kandidat dekat sinyal (burst 60dtk mendekati ambang): HANYA pool
// ini yang mint-nya di-resolve + RugCheck di-prefetch. Pool lain
// tidak menyentuh RPC HTTP sama sekali (hemat kredit).
const RPC_HEMAT = cfg.burst_rpc_hemat || {};
function nearCandidate(det, trade, now) {
  if (trade.side !== 'buy' || !trade.priceSol) return false;
  const mc = trade.mcSol ?? trade.priceSol * 1e9;
  if (mc < (CH.minMcSol ?? 15) || mc > (CH.maxMcSol ?? 150)) return false;
  if (det.pending.has(trade.mint)) return true;
  const arr = det.byMint.get(trade.mint) || [];
  let trades = 0, net = 0;
  for (let i = arr.length - 1; i >= 0; i--) {
    const t = arr[i];
    if (now - t.at > 60000) break;
    trades++; net += t.side === 'buy' ? (t.sol || 0) : -(t.sol || 0);
  }
  return trades >= (RPC_HEMAT.nearCandidateMinTrades60 ?? 7)
    && net >= (RPC_HEMAT.nearCandidateMinNetBuySol ?? 0.7);
}
function isFreshPool(pool, now = Date.now()) {
  const at = createdPools.get(pool);
  return at != null && now - at < FRESH_POOL_EXCLUDE_MS;
}
// Resolve mint pool kandidat saja, batch getMultipleAccounts
// (1 request untuk banyak pool), cache + negative-cache 10 mnt.
// Mengembalikan Promise<info|null>; pemanggil sinyal menunggu ini
// hanya untuk jalur order, paper book sudah jalan dari harga sinyal.
const poolResolveQueue = new Map(); // pool -> [resolve]
const poolNegative = new Map(); // pool -> at
let poolResolveTimer = null;
function resolvePoolCandidate(pool) {
  if (DEMO) return Promise.resolve(null);
  const cached = poolCache.get(pool);
  if (cached) return Promise.resolve(cached);
  if (poolNegative.has(pool) && Date.now() - poolNegative.get(pool) < 600e3)
    return Promise.resolve(null);
  if (poolResolveQueue.size >= (RPC_HEMAT.poolResolveMaxQueue ?? 100) && !poolResolveQueue.has(pool))
    return Promise.resolve(null);
  return new Promise(resolve => {
    const waiters = poolResolveQueue.get(pool) || [];
    waiters.push(resolve); poolResolveQueue.set(pool, waiters);
    if (poolResolveTimer) return;
    poolResolveTimer = setTimeout(async () => {
      poolResolveTimer = null;
      const batch = [...poolResolveQueue.keys()].slice(0, 100);
      const jobs = batch.map(pool2 => [pool2, poolResolveQueue.get(pool2)]);
      for (const [pool2] of jobs) poolResolveQueue.delete(pool2);
      const resolveHttp = live.executor.rpcUrl || endpoints[endpointIdx % endpoints.length].http;
      try {
        stats.poolResolveCalls++;
        const r = await fetch(resolveHttp, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts',
            params: [batch, { encoding: 'base64', commitment: 'confirmed' }] }),
          signal: AbortSignal.timeout(10000) });
        const j = await r.json();
        const values = j?.result?.value || [];
        jobs.forEach(([pool2, waiters], i) => {
          const v = values[i];
          const info = v?.data?.[0] && parsePoolAccount(Buffer.from(v.data[0], 'base64'));
          if (info && info.quoteMint === WSOL_MINT) {
            poolCache.set(pool2, info); stats.poolResolved++;
            waiters.forEach(w => w(info));
          } else {
            poolNegative.set(pool2, Date.now());
            waiters.forEach(w => w(null));
          }
        });
      } catch {
        for (const [pool2, waiters] of jobs) { poolNegative.set(pool2, Date.now()); waiters.forEach(w => w(null)); }
      }
      if (poolResolveQueue.size) resolvePoolCandidate([...poolResolveQueue.keys()][0]).catch(() => {});
    }, RPC_HEMAT.poolResolveBatchMs ?? 300);
    poolResolveTimer.unref?.();
  });
}
// Notifikasi logsSubscribe bisa duplikat (commitment processed ~2x;
// confirmed jauh lebih sedikit, dedupe tetap pengaman).
const seenTrades = new Map();
function isDuplicateTrade(trade) {
  if (!trade.signature) return false;
  const key = `${trade.signature}|${trade.eventIndex ?? ''}|${trade.mint}|${trade.side}|${trade.owner}|${trade.sol}|${trade.tokens}`;
  if (seenTrades.has(key)) return true;
  seenTrades.set(key, Date.now());
  while (seenTrades.size > 20000) seenTrades.delete(seenTrades.keys().next().value);
  if (seenTrades.size % 5000 === 0) {
    const cutoff = Date.now() - 600e3;
    for (const [k, at] of seenTrades) if (at < cutoff) seenTrades.delete(k);
  }
  return false;
}
function processTrade(trade, receivedAt = Date.now()) {
  if (isDuplicateTrade(trade)) { stats.duplicates = (stats.duplicates || 0) + 1; return; }
  stats.trades++; stats.lastTradeAt = Date.now();
  // Jalur order/filter memakai mint asli bila sudah ter-resolve;
  // detector/paper book selalu key pool (stabil sebelum/sesudah resolve).
  live.onTrade(trade.realMint ? { ...trade, mint: trade.realMint } : trade);
  const now = Date.now();
  for (const t of tiers) {
    for (const ex of t.book.onTrade(trade, now)) {
      append('burst-signals.jsonl', { event: 'exit', tier: t.name, ...ex });
      if (ex.kind === 'time' && ex.sec === 60)
        console.log(`[nixon-burst] exit ${t.name} ${ex.sec}s ${ex.mint.slice(0, 8)} net ${ex.netPct}%${ex.stale ? ' (stale)' : ''}`);
    }
    const sig = t.det.add(trade, now);
    // Kandidat dekat sinyal: resolve mint + prefetch RugCheck di latar.
    if (!sig && nearCandidate(t.det, trade, now) && !isFreshPool(trade.mint, now)) {
      resolvePoolCandidate(trade.mint).then(info => {
        if (info) live.prefetch(info.baseMint, t.det.pending.has(trade.mint) ? 100 : 60);
      }).catch(() => {});
    }
    if (sig) {
      // Pool baru migrasi sesi ini bukan token lama: tolak sinyal.
      if (isFreshPool(sig.mint, now)) {
        t.rejectedFreshPool++;
        append('burst-signals.jsonl', { event: 'signal_rejected_fresh_pool', tier: t.name, pool: sig.mint, at: now, mcSol: sig.mcSol });
        continue;
      }
      const w60 = sig.featuresConfirm?.w60 || sig.features?.w60 || {};
      sig.conviction = (w60.trades >= 15 && w60.uniqueBuyers >= 6 && w60.netBuySol >= 3) ? 'kuat' : 'biasa';
      t.signals++;
      if (t.mints.size >= 10000) { t.uniqueBase += t.mints.size; t.mints.clear(); }
      t.mints.add(sig.mint); t.lastSignalAt = now;
      const known = poolCache.get(sig.mint);
      const rec = { event: 'signal', tier: t.name, pool: sig.mint, mint: known?.baseMint || null, at: now, entryPriceSol: sig.entryPriceSol, windowSec: sig.windowSec, observedAgeSec: sig.observedAgeSec, mcSol: sig.mcSol, conviction: sig.conviction, triggerAt: sig.triggerAt, continuation: sig.continuation, triggerMetrics: sig.triggerMetrics, features: sig.features, latencyMs: now - receivedAt };
      append('burst-signals.jsonl', rec);
      recentSignals.unshift(rec); recentSignals.length = Math.min(recentSignals.length, 20);
      t.book.openSignal(sig);
      // Order paper butuh mint asli: resolve kandidat ini saja.
      const orderSig = info => ({ ...sig, mint: info.baseMint, pool: sig.mint });
      if (known) live.onSignal(t.name, orderSig(known)).catch(e => console.log(`[nixon-burst] live-engine error: ${e.message}`));
      else resolvePoolCandidate(sig.mint).then(info => {
        if (info) { live.prefetch(info.baseMint, 100); return live.onSignal(t.name, orderSig(info)); }
        append('burst-live.jsonl', { event: 'signal_no_mint_resolve', tier: t.name, pool: sig.mint, at: Date.now() });
        return null;
      }).catch(e => console.log(`[nixon-burst] live-engine error: ${e.message}`));
    }
  }
}

function report(final = false) {
  const elapsedSec = (Date.now() - stats.startedAt) / 1000;
  const out = {
    at: new Date().toISOString(), final, elapsedSec: +elapsedSec.toFixed(1),
    endpoint: stats.endpoint, pumpswapDecoded: stats.pumpswapDecoded, pumpswapOutOfBand: stats.pumpswapOutOfBand, poolCacheSize: poolCache.size, poolResolveCalls: stats.poolResolveCalls, poolResolved: stats.poolResolved, notifications: stats.notifications, wsBytes: stats.wsBytes, estHeliusCredits: Math.round((stats.heliusWsBytes || 0) / 1048576 * 20), tradesParsed: stats.trades,
    live: live.state(), memory: memoryInfo(),
    tiers: tiers.map(t => ({
      name: t.name, cfg: t.cfg, filterStats: t.det.filterStats, rejectedFreshPool: t.rejectedFreshPool, signals: t.signals, uniqueMints: t.uniqueBase + t.mints.size,
      signalsPerDayExtrapolated: elapsedSec > 60 ? Math.round(t.signals / elapsedSec * 86400) : null,
      paper: t.book.stats(), triggerCompare: t.book.triggerCompareStats(), sizeSol: cfg.burst_size_sol ?? 0.1, openUnresolved: t.book.open.length,
    })),
  };
  append('burst-calib.jsonl', out);
  console.log(`[nixon-burst] kalibrasi ${JSON.stringify(out.tiers.map(t => ({ tier: t.name, sinyal: t.signals, perHari: t.signalsPerDayExtrapolated, paper: t.paper })))}`);
  return out;
}

function curve(book, sec) { return book.curve(sec); } // ringkas, maks 300 titik
function memoryInfo() {
  const m = process.memoryUsage();
  return { rssMb: +(m.rss / 1048576).toFixed(1), heapUsedMb: +(m.heapUsed / 1048576).toFixed(1),
    trackedMints: tiers.reduce((a, t) => a + t.det.byMint.size, 0),
    doneKept: tiers.reduce((a, t) => a + t.book.done.length, 0),
    archived: tiers.reduce((a, t) => a + t.book.archivedPositions, 0) };
}
function stateJson() {
  // State PUBLIK Mini App (tanpa auth di IP publik): allowlist hanya
  // yang dirender UI. Record order mentah (signature/filter/creator),
  // risk.cfg, memory TIDAK ikut — laporan kalibrasi
  // internal tetap lengkap lewat report().
  const elapsedSec = (Date.now() - stats.startedAt) / 1000;
  const lv = live.state();
  const trunc = k => k ? `${String(k).slice(0, 4)}…${String(k).slice(-4)}` : null;
  return {
    play: 'choomr-pumpswap-paper', paper: !live.executor.mode.live, mode: live.executor.mode.live ? 'live' : 'paper', startedAt: stats.startedAt, updatedAt: Date.now(), pid: process.pid,
    endpoint: stats.endpoint, pumpswapDecoded: stats.pumpswapDecoded, pumpswapOutOfBand: stats.pumpswapOutOfBand, poolCacheSize: poolCache.size, poolResolveCalls: stats.poolResolveCalls, poolResolved: stats.poolResolved, notifications: stats.notifications, wsBytes: stats.wsBytes, estHeliusCredits: Math.round((stats.heliusWsBytes || 0) / 1048576 * 20), trades: stats.trades, lastTradeAt: stats.lastTradeAt,
    tiers: tiers.map(t => ({
      name: t.name, cfg: t.cfg, filterStats: t.det.filterStats, rejectedFreshPool: t.rejectedFreshPool, signals: t.signals, uniqueMints: t.uniqueBase + t.mints.size,
      // Ekstrapolasi per hari hanya sesi >=1 jam; sesi pendek angkanya liar.
      signalsPerDay: elapsedSec >= 3600 ? Math.round(t.signals / elapsedSec * 86400) : null,
      paper: t.book.stats(), triggerCompare: t.book.triggerCompareStats(), sizeSol: cfg.burst_size_sol ?? 0.1, open: t.book.open.length,
      curve60: curve(t.book, 60),
    })),
    live: {
      mode: lv.mode, tier: lv.tier, sizeSol: lv.sizeSol, exitSec: lv.exitSec,
      readiness: { ...lv.readiness, walletPublicKey: trunc(lv.readiness?.walletPublicKey) },
      balance: { ...lv.balance, walletPublicKey: trunc(lv.balance?.walletPublicKey) },
      paperBalance: lv.paperBalance, filterCompare: lv.filterCompare,
      stats: lv.stats, realizedPnlSol: lv.realizedPnlSol,
      risk: lv.risk ? { tradesToday: lv.risk.tradesToday, dailyPnlSol: lv.risk.dailyPnlSol,
        open: lv.risk.open, openPositions: lv.risk.openPositions ?? lv.risk.open,
        killSwitch: lv.risk.killSwitch, day: lv.risk.day } : null,
      openPositions: lv.openPositions, closedTrades: lv.closedTrades,
    },
    previousSession: previousSession ? { ...previousSession, recentSignals: undefined } : null,
    recentSignals,
  };
}
// Endpoint stream dari env yang SAMA dengan eksekusi:
// SOLANA_RPC_URL (URL Helius dashboard) > SOLANA_RPC_URLS >
// HELIUS_API_KEY > publik. Dulu stream hanya membaca HELIUS_API_KEY
// sehingga SOLANA_RPC_URL user tidak pernah dipakai stream
// (log "endpoint publik" walau .env sudah diisi, 2026-12-13).
const envEndpoints = streamEndpointsFromEnv(process.env);
// HEMAT KREDIT: stream PumpSwap ±19MB/20dtk terukur smoke lokal
// (±65rb kredit Helius/jam bila lewat Helius). Jadi stream utama
// RPC publik gratis, Helius hanya failover bila publik diam dan
// untuk resolve mint kandidat. CHOOMR_STREAM_HELIUS=1 memaksa Helius.
const endpoints = /^(1|true|yes|on)$/i.test(String(process.env.CHOOMR_STREAM_HELIUS ?? '').trim())
  ? envEndpoints
  : [...envEndpoints.filter(e => e.name === 'solana-public'),
     ...envEndpoints.filter(e => e.name !== 'solana-public')];
let endpointIdx = 0, ws = null, reconnectMs = 1000, stopping = false;
function connect() {
  const ep = endpoints[endpointIdx % endpoints.length];
  stats.endpoint = ep.name;
  console.log(`[nixon-burst] connect ${ep.label} logsSubscribe PumpSwap saja (commitment confirmed, hemat RPC)`);
  const thisWs = new WebSocket(ep.ws);
  ws = thisWs;
  let id = 1, connNotifications = 0, lastNotificationAt = Date.now();
  thisWs.onopen = () => {
    reconnectMs = 1000;
    thisWs.send(JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'logsSubscribe', params: [{ mentions: [PUMP_SWAP] }, { commitment: RPC_HEMAT.commitment || 'confirmed' }] }));
  };
  thisWs.onmessage = ev => {
    // Satu pesan rusak/error proses tidak boleh menjatuhkan bot.
    try {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const value = msg?.params?.result?.value;
      if (!value || value.err) return;
      stats.notifications++; connNotifications++; ep.everNotified = true; lastNotificationAt = Date.now();
      const msgBytes = typeof ev.data === 'string' ? ev.data.length : (ev.data?.byteLength || 0);
      stats.wsBytes += msgBytes;
      if (ep.name === 'helius') stats.heliusWsBytes = (stats.heliusWsBytes || 0) + msgBytes;
      const created = parseCreatePoolEvent(value.logs || []);
      if (created) {
        poolCache.set(created.pool, created);
        if (!createdPools.has(created.pool)) createdPools.set(created.pool, Date.now());
      }
      const swapEvs = parsePumpSwapEvents(value.logs || [], value.signature);
      for (const swapEv of swapEvs) {
        stats.classified++; stats.pumpswapDecoded++;
        const supplyTokens = swapEv.baseSupplyRaw ? Number(swapEv.baseSupplyRaw) / 1e6 : 1e9;
        const mcSol = swapEv.priceSol ? swapEv.priceSol * supplyTokens : null;
        const info = poolCache.get(swapEv.pool);
        if (info && info.quoteMint !== WSOL_MINT) { stats.pumpswapNonSolQuote++; continue; }
        // Buang di luar band MC sebelum detector (kecuali posisi
        // paper terbuka pool ini butuh harga exit).
        const hasOpen = tiers[0].book.open.some(pos => pos.mint === swapEv.pool);
        if (!hasOpen && (mcSol == null || mcSol < 10 || mcSol > 200)) { stats.pumpswapOutOfBand++; continue; }
        processTrade({ mint: swapEv.pool, pool: swapEv.pool, realMint: info?.baseMint || null,
          owner: swapEv.owner, side: swapEv.side, sol: swapEv.sol, tokens: swapEv.tokens,
          priceSol: swapEv.priceSol, mcSol, poolBaseReservesRaw: swapEv.poolBaseReservesRaw,
          poolQuoteReservesRaw: swapEv.poolQuoteReservesRaw,
          virtualQuoteReserves: swapEv.virtualQuoteReserves, feeBps: swapEv.feeBps,
          slot: null, blockTime: swapEv.timestamp ? swapEv.timestamp * 1000 : null,
          signature: swapEv.signature, eventIndex: swapEv.eventIndex, source: 'pumpswap-event' });
      }
    } catch (e) {
      stats.messageErrors = (stats.messageErrors || 0) + 1;
      if (stats.messageErrors <= 5) console.log(`[nixon-burst] pesan stream gagal diproses: ${e.message}`);
    }
  };
  const watchdog = setInterval(() => {
    if (stopping || ws !== thisWs) { clearInterval(watchdog); return; }
    const silentMs = Date.now() - lastNotificationAt;
    // Diam 20 dtk sejak connect (endpoint bisu) atau 60 dtk di tengah
    // jalan (half-open): tutup supaya reconnect/rotasi.
    if (thisWs.readyState === 1
        && ((connNotifications === 0 && silentMs > 20000) || silentMs > 60000)) {
      console.log(`[nixon-burst] ${ep.name} diam ${Math.round(silentMs / 1000)}dtk, reconnect`);
      clearInterval(watchdog);
      try { thisWs.close(); } catch {}
    }
  }, 10000);
  watchdog.unref?.();
  thisWs.onerror = () => { try { thisWs.close(); } catch {} };
  thisWs.onclose = () => {
    if (stopping || ws !== thisWs) return;
    console.log(`[nixon-burst] ws putus (${ep.name}), reconnect ${reconnectMs}ms`);
    // Endpoint yang PERNAH sehat: reconnect endpoint SAMA (Helius
    // yang sempat jalan tidak ditinggal permanen hanya karena satu
    // reconnect gagal nol notifikasi). Rotasi hanya bila endpoint
    // belum pernah mengirim notifikasi sama sekali (mis. key salah,
    // publicnode menerima subscribe tapi diam).
    if (!ep.everNotified && connNotifications === 0) endpointIdx++;
    setTimeout(connect, reconnectMs);
    reconnectMs = Math.min(reconnectMs * 2, 30000);
  };
}

if (DEMO) {
  const pool = 'DemoPool11111111111111111111111111111111111';
  const t0 = Date.now();
  // Burst ala choomr: 12 buy unik dalam 60dtk, MC 100 SOL, lalu
  // konfirmasi 1 buy; exit 60dtk harga +10% -> net +7% biaya 3%.
  for (let i = 0; i < 12; i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    processTrade({ mint: pool, pool, realMint: 'DemoMint1111111111111111111111111111111111', owner: `buyer${i}`, side: 'buy', sol: 0.5, tokens: 5e6, priceSol: 1e-7, mcSol: 100, signature: `demo${i}` }, t0);
  }
  const arc = tiers[0];
  if (tiers.length !== 1 || arc.name !== 'choomr60' || arc.signals !== 1) { console.error('DEMO FAIL sinyal choomr60', tiers.map(t=>t.name), arc.signals, arc.det.filterStats); process.exit(1); }
  for (const pos of arc.book.open) pos.openedAt -= 61000;
  processTrade({ mint: pool, pool, realMint: 'DemoMint1111111111111111111111111111111111', owner: 'buyerX', side: 'buy', sol: 0.55, tokens: 5e6, priceSol: 1.1e-7, mcSol: 110, signature: 'demoX' });
  const ex = arc.book.done[0]?.exits?.[60] || arc.book.open[0]?.exits?.[60];
  if (!ex || Math.abs(ex.netPct - 7) > 0.01) { console.error('DEMO FAIL exit60', ex); process.exit(1); }
  console.log('[nixon-burst] DEMO PASS sinyal choomr60 + exit60 net +7% (gross +10% - biaya 3%), paper dipaksa, PumpSwap saja');
  process.exit(0);
}

console.log(`[nixon-burst] mulai: play ala choomr PAPER dipaksa, token lama PumpSwap MC ${CH.minMcSol ?? 15}-${CH.maxMcSol ?? 150} SOL, burst 60dtk >=${CH.minTrades ?? 10} trade/buyer unik >=${CH.minUniqueBuyers ?? 4}/buy share >=${CH.minBuyShare ?? 0.6}/net buy >=${CH.minNetBuySol ?? 1} SOL/momentum <=${CH.maxMomentumPct ?? 35}%, pool baru migrasi sesi ini dikecualikan ${Math.round(FRESH_POOL_EXCLUDE_MS/3600000)} jam, exit 60dtk utama/order (30/90 pembanding), biaya ${costPct}%, size ${cfg.burst_size_sol ?? 0.1} SOL, filter RugCheck kandidat saja (unverified ditolak), endpoint stream ${endpoints[0].label}, subscribe PumpSwap saja commitment ${RPC_HEMAT.commitment || 'confirmed'} (hemat RPC: stream publik gratis, Helius failover+resolve kandidat)`);
setInterval(() => { // snapshot untuk restart berikut; hanya sesudah feed hidup supaya restart cepat beruntun tidak menimpa data sesi lalu dengan sesi kosong
  // Jangan timpa snapshot sesi sebelumnya yang kaya dengan sesi baru
  // yang masih kosong (sinyal pertama butuh umur teramati >=60 dtk):
  // tulis hanya sesudah ada sinyal atau sesi berjalan >3 menit.
  const totalSignals = tiers.reduce((a, t) => a + t.signals, 0);
  if (totalSignals > 0 || Date.now() - stats.startedAt > 180000) { try { saveSnapshot(snapshotFile, stateJson()); } catch (e) { console.log(`[nixon-burst] snapshot miniapp gagal: ${e.message}`); } }
}, 10000);
setInterval(() => { // cleanup berkala: buang mint selesai screening/sepi
  let removed = 0;
  for (const t of tiers) removed += t.det.cleanup().removed;
  removed += live.cleanup().removed;
  for (const [pool, at] of createdPools) if (Date.now() - at > FRESH_POOL_EXCLUDE_MS) createdPools.delete(pool);
  if (removed) console.log(`[nixon-burst] cleanup RAM: ${removed} state mint dibuang, rss ${memoryInfo().rssMb}MB heap ${memoryInfo().heapUsedMb}MB`);
}, (cfg.burst_memory?.cleanupSec ?? 30) * 1000);
setInterval(() => { try { live.sweep(); for (const t of tiers) t.det.sweep(); for (const t of tiers) for (const ex of t.book.sweep()) append('burst-signals.jsonl', { event: ex.kind === 'variant' ? 'variant_exit' : 'exit', tier: t.name, ...ex }); } catch (e) { console.log(`[nixon-burst] sweep gagal: ${e.message}`); } }, 5000);
setInterval(() => { try { report(false); } catch (e) { console.log(`[nixon-burst] report gagal: ${e.message}`); } }, (cfg.burst_report_sec ?? 600) * 1000);
// Lock single-instance: dua proses = dobel buy + rebutan state.
if (!DEMO && !SMOKE) {
  const lockFile = path.join(ROOT, 'data', 'nixon.lock');
  try {
    // Folder data dibuat otomatis (clone baru belum punya data/).
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    // Lock belum ada = normal di run pertama, BUKAN error: dulu
    // readFileSync ENOENT tertangkap catch luar sehingga lock tidak
    // pernah tertulis dan log "lockfile gagal: ENOENT ..." muncul.
    let oldPid = 0;
    try { oldPid = Number(fs.readFileSync(lockFile, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    let alive = false;
    if (oldPid && oldPid !== process.pid) {
      try { process.kill(oldPid, 0); alive = true; } catch {}
    }
    if (alive) { console.error(`[nixon-burst] proses lain jalan (pid ${oldPid}), keluar`); process.exit(1); }
    fs.writeFileSync(lockFile, String(process.pid));
  } catch (e) { console.log(`[nixon-burst] lockfile gagal: ${e.message}`); }
}
// Mini App WAJIB dinyalakan di run normal: versi choomr mengimpor
// startMiniAppServer/renderMiniApp tapi tidak pernah memanggilnya,
// jadi port 8788 tidak listen dan dashboard tidak bisa dilihat
// (2026-12-13). Demo/smoke tidak menyalakan server.
if (!DEMO && !SMOKE) {
  startMiniAppServer({ port: cfg.miniapp_port ?? 8788, stateJson, render: renderMiniApp });
}
for (const sigName of ['SIGTERM', 'SIGINT']) {
  process.on(sigName, () => {
    stopping = true;
    try { live._persistLiveState(); } catch {}
    try { ws?.close(); } catch {}
    process.exit(0);
  });
}
connect();
if (SMOKE) {
  const sec = Number(process.env.SMOKE_SEC || 25);
  setTimeout(() => { stopping = true; try { ws?.close(); } catch {} report(true); process.exit(stats.notifications > 0 ? 0 : 2); }, sec * 1000);
}
