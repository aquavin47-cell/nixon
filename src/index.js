// nixon — bot burst streaming. PAPER DEFAULT; kesiapan live dormant
// (filter/risk/eksekusi/kill switch) hanya aktif bila user flip env.
// Play lama (pullback/cooldown) dihapus dari jalur aktif atas perintah
// user 2026-12-11; modulnya stub kosong.
// Streaming logsSubscribe pump.fun real-time (default), deteksi burst
// buy sub-menit, hanya tier awal5 (live-readiness), konfirmasi aktivitas
// berlanjut anti-stale sebelum sinyal diterbitkan dari stream yang sama, paper exit
// 18 (utama)/30/60 detik, biaya pulang-pergi 3% (config).
// Pump.fun: event trade didekode langsung dari log (tanpa fetch/429).
// PumpSwap fetch OPSIONAL (default mati demi CPU ringan): aktifkan
// BURST_PUMPSWAP_FETCH=1 di .env VPS. Bila aktif, fetch getTransaction
// antrean LIFO terbatas, job basi dibuang cepat; RPC publik kena 429
// di jalur ini — key Helius menaikkan tangkapannya.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUMP_FUN, PUMP_SWAP, classifyLogs, parseTrade, pumpswapFetchEnabled, queueLimits } from './burst-parse.js';
import { BurstDetector, PaperBook } from './burst.js';
import { parsePumpEvents, parseCreateEvent } from './burst-event.js';
import { BundleTracker, evaluateBundleGate } from './bundle.js';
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
    fs.appendFileSync(full, JSON.stringify(obj) + '\n');
  } catch (e) {
    if (Date.now() - lastAppendErrorAt > 60000) {
      lastAppendErrorAt = Date.now();
      console.log(`[nixon-burst] append log gagal (${file}): ${e.message}`);
    }
  }
};

// Hanya tier awal5 yang tersisa (pilihan user 2026-12-12): semua
// tier lain (longgar/sedang/ketat/ARC/ketat-umur) dihapus dari kode,
// bukan sekadar dimatikan. Entry awal 5 dtk + umur teramati >=60 dtk
// + MC 30-300 SOL + momentum jendela <=15% (dipromosikan dari
// shadow 2026-12-12: shadow +0,18% n=466 vs utama -1,51% n=582,
// spike tertolak -8,28%; belum signifikan, tetap paper).
const TIERS = [
  { name: 'awal5', cfg: cfg.burst_early_tier || { windowSec: 5, minTrades: 3, minNetBuySol: 1.5, minBuyShare: 0.8, maxMomentumPct: 15, minUniqueBuyers: 3, minObservedAgeSec: 60, minMcSol: 30, maxMcSol: 300 } },
];
const costPct = cfg.burst_round_trip_cost_pct ?? 3;
// Bundle block-0 syarat utama (keputusan user 2026-12-13):
// sinyal awal5 hanya diterbitkan bila bundle detik pertama
// terukur >10% supply; <=10% dan tidak terukur ditolak sebelum
// paper book / order. Config lama burst_bundle_shadow.maxBundlePct
// tetap dibaca sebagai ambang yang sama.
const bundleGateCfg = cfg.burst_bundle_gate || cfg.burst_bundle_shadow || {};
const BUNDLE_MIN_PCT = bundleGateCfg.minBundlePct ?? bundleGateCfg.maxBundlePct ?? 10;
const tiers = TIERS.map(t => ({
  ...t,
  det: new BurstDetector({ ...(cfg.burst_continuation || {}), ...(cfg.burst_memory || {}), ...t.cfg, cooldownSec: cfg.burst_signal_cooldown_sec ?? 120 }),
  book: new PaperBook({ ...(cfg.burst_memory || {}), ...(cfg.burst_trigger_shadow ? { triggerShadow: cfg.burst_trigger_shadow } : {}), bundleGate: { ...bundleGateCfg, minBundlePct: BUNDLE_MIN_PCT }, sizeSol: cfg.burst_size_sol ?? 0.1, exitsSec: cfg.burst_exits_sec ?? [18, 30, 60], roundTripCostPct: costPct, ...(cfg.burst_tpsl_variants ? { tpslVariants: cfg.burst_tpsl_variants } : {}) }),
  signals: 0, mints: new Set(), uniqueBase: 0, lastSignalAt: null,
  // Kandidat trigger lolos yang dinilai gate bundle: sinyal yang
  // diterbitkan = accepted; tertolak tidak masuk paper/order.
  bundleGate: { candidates: 0, accepted: 0, rejectedLe10: 0, rejectedUnmeasured: 0 },
}));
const PUMPSWAP_FETCH = pumpswapFetchEnabled(process.env, cfg);
// Decode log PumpSwap (adaptasi pump-swap-sdk/IDL, 2026-12-12): event
// Buy/Sell didekode dari log tanpa getTransaction per trade; mint
// diresolve cache pool->mint (CreatePoolEvent / fetch akun Pool sekali
// per pool). Default MATI: universe awal5 tidak berubah sampai user
// menyalakan BURST_PUMPSWAP_LOG=1 di .env VPS (persiapan ala choomr,
// token lama PumpSwap; paper tetap, Helius free logsSubscribe cukup).
const PUMPSWAP_LOG = /^(1|true|yes|on)$/i.test(String(process.env.BURST_PUMPSWAP_LOG ?? '').trim())
  || cfg.burst_pumpswap_log_decode === true;
const poolCache = new PoolMintCache(cfg.burst_memory?.maxTrackedMints ?? 4000);
// Bundle block-0 ala trench.bot sebagai syarat utama: ukur %
// supply dibeli detik pertama sesudah CreateEvent pump.fun;
// hanya >10% terukur yang jadi sinyal awal5 (paper & live sama).
const bundleTracker = new BundleTracker(bundleGateCfg);
const stats = { pumpswapFetch: PUMPSWAP_FETCH, pumpswapLog: PUMPSWAP_LOG, pumpswapDecoded: 0, pumpswapUnknownPool: 0, pumpswapNonSolQuote: 0, poolCacheSize: 0, notifications: 0, classified: 0, fetched: 0, fetchErrors: 0, droppedQueue: 0, trades: 0, startedAt: Date.now(), endpoint: null, lastTradeAt: null };
const recentSignals = [];
// Snapshot Mini App sesi sebelumnya (ditulis berkala, dibaca saat
// startup): restart pertama langsung menampilkan data sesi lalu
// berlabel jelas, tidak dicampur statistik sesi berjalan.
const snapshotFile = path.join(dataDir, 'miniapp-state.json');
const previousSession = summarizePrevious(loadSnapshot(snapshotFile), stats.startedAt);
// Mesin kesiapan live DORMANT: paper default, order simulasi tier
// terpilih (config burst_live) sesudah filter holder/dev/bundler/fee
// + risk guard. Live hanya user flip DRY_RUN=false + LIVE_CONFIRM.
// DEMO/SMOKE wajib paper: env live di VPS tidak boleh membuat
// perintah tes mengirim order sungguhan / memulihkan posisi live.
const liveEnv = (DEMO || SMOKE) ? { ...process.env, DRY_RUN: 'true' } : process.env;
const live = new LiveEngine({
  cfg: { ...(cfg.burst_live || {}), minBundlePct: BUNDLE_MIN_PCT, stateFile: path.join(dataDir, 'live-state.json') },
  env: liveEnv,
  log: rec => append('burst-live.jsonl', rec),
  killFile: path.join(dataDir, 'KILL'),
  enrichmentEnabled: !DEMO,
});


// Prioritas prefetch RugCheck: hanya mint band MC awal5 yang dekat
// sinyal (umur teramati mendekati >=60dtk + aktivitas burst), bukan
// semua buy — antrean FIFO semua buy membuat mint sinyal tenggelam.
// Unverified ditolak paper & live (2026-12-13), jadi cache bersih
// yang ter-prefetch menentukan kandidat bisa order. 0 = tidak di-prefetch.
function prefetchPriority(det, trade, now) {
  if (!trade.priceSol) return 0;
  const mc = trade.priceSol * 1e9;
  if (mc < 30 || mc > 300) return 0;
  if (det.pending.has(trade.mint)) return 100; // trigger lolos, menunggu konfirmasi
  if (trade.side !== 'buy') return 0;
  const ageSec = (now - (det.firstSeen.get(trade.mint) ?? now)) / 1000;
  if (ageSec < 30) return 0; // belum bisa sinyal (umur >=60), hemat antrean
  const arr = det.byMint.get(trade.mint) || [];
  let trades5 = 0, net5 = 0, trades15 = 0, net15 = 0;
  for (let i = arr.length - 1; i >= 0; i--) {
    const t = arr[i], dt = now - t.at;
    if (dt > 15000) break;
    trades15++; net15 += t.side === 'buy' ? (t.sol || 0) : -(t.sol || 0);
    if (dt <= 5000) { trades5++; net5 += t.side === 'buy' ? (t.sol || 0) : -(t.sol || 0); }
  }
  if (ageSec >= 55 && trades5 >= 2 && net5 >= 0.5) return 60 + Math.min(30, net5 * 5);
  if (ageSec >= 45 && trades15 >= 4 && net15 >= 1) return 40;
  if (trades15 >= 3) return 20;
  if (ageSec >= 60 && (trade.sol || 0) >= 1) return 10;
  return 0;
}
// Notifikasi logsSubscribe commitment processed bisa duplikat ~2x
// (terbukti sampel live 2026-12-12): dedupe per signature+mint+
// side+owner+jumlah supaya burst/buyer unik/volume tidak dobel.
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
  live.onTrade(trade);
  const now = Date.now();
  bundleTracker.onTrade(trade, now); // ukur bundle detik pertama, dedupe signature di dalam
  for (const t of tiers) {
    for (const ex of t.book.onTrade(trade, now)) {
      append('burst-signals.jsonl', { event: ex.kind === 'variant' ? 'variant_exit' : 'exit', tier: t.name, ...ex });
      if (ex.kind === 'time' && t.name === 'awal5')
        console.log(`[nixon-burst] exit ${t.name} ${ex.sec}s ${ex.mint.slice(0, 8)} net ${ex.netPct}%${ex.stale ? ' (stale)' : ''}`);
    }
    const sig = t.det.add(trade, now);
    const pf = prefetchPriority(t.det, trade, now);
    // Prefetch RugCheck hanya mint yang bisa lolos gate bundle:
    // bundle <=10%/tidak terukur pasti ditolak, jangan habiskan antrean.
    if (pf > 0 && evaluateBundleGate(bundleTracker.lookup(trade.mint, now), BUNDLE_MIN_PCT).pass)
      live.prefetch(trade.mint, pf);
    if (sig) {
      sig.bundle = bundleTracker.lookup(sig.mint, now);
      // Syarat utama bundle >10% terukur (2026-12-13): <=10% dan
      // tidak terukur ditolak di sini, sebelum paper book, order,
      // dan hitungan sinyal. Cooldown detector 120 dtk tetap
      // berlaku untuk mint ini (bundle tidak berubah, evaluasi
      // ulang tidak akan lolos).
      t.bundleGate.candidates++;
      const gate = evaluateBundleGate(sig.bundle, BUNDLE_MIN_PCT);
      if (!gate.pass) {
        if (sig.bundle?.measured) t.bundleGate.rejectedLe10++;
        else t.bundleGate.rejectedUnmeasured++;
        append('burst-signals.jsonl', { event: 'signal_rejected_bundle', tier: t.name, mint: sig.mint, at: now, entryPriceSol: sig.entryPriceSol, mcSol: sig.mcSol, bundle: sig.bundle, reason: gate.reason });
        continue;
      }
      t.bundleGate.accepted++;
      t.signals++;
      if (t.mints.size >= 10000) { t.uniqueBase += t.mints.size; t.mints.clear(); } // cap RAM; uniqueMints aproksimasi sesudah cap
      t.mints.add(sig.mint); t.lastSignalAt = now;
      const rec = { event: 'signal', tier: t.name, shadow: !!t.shadow, mint: sig.mint, at: now, entryPriceSol: sig.entryPriceSol, windowSec: sig.windowSec, observedAgeSec: sig.observedAgeSec, mcSol: sig.mcSol, triggerAt: sig.triggerAt, continuation: sig.continuation, triggerMetrics: sig.triggerMetrics, bundle: sig.bundle, features: sig.features, latencyMs: now - receivedAt };
      append('burst-signals.jsonl', rec);
      recentSignals.unshift(rec); recentSignals.length = Math.min(recentSignals.length, 20);
      t.book.openSignal(sig);
      live.onSignal(t.name, sig).catch(e => console.log(`[nixon-burst] live-engine error: ${e.message}`));
    }
  }
}

function report(final = false) {
  const elapsedSec = (Date.now() - stats.startedAt) / 1000;
  const out = {
    at: new Date().toISOString(), final, elapsedSec: +elapsedSec.toFixed(1),
    endpoint: stats.endpoint, pumpswapFetch: PUMPSWAP_FETCH, pumpswapLog: PUMPSWAP_LOG, pumpswapDecoded: stats.pumpswapDecoded, pumpswapUnknownPool: stats.pumpswapUnknownPool, poolCacheSize: poolCache.size, queueLength: queue.length, notifications: stats.notifications, tradesParsed: stats.trades,
    fetched: stats.fetched, fetchErrors: stats.fetchErrors, droppedQueue: stats.droppedQueue,
    live: live.state(), bundle: bundleTracker.state(), memory: memoryInfo(),
    tiers: tiers.map(t => ({
      name: t.name, shadow: !!t.shadow, cfg: t.cfg, filterStats: t.det.filterStats, bundleGate: { ...t.bundleGate, minBundlePct: BUNDLE_MIN_PCT }, signals: t.signals, uniqueMints: t.uniqueBase + t.mints.size,
      signalsPerDayExtrapolated: elapsedSec > 60 ? Math.round(t.signals / elapsedSec * 86400) : null,
      paper: t.book.stats(), variants: t.book.variantStats(), triggerCompare: t.book.triggerCompareStats(), bundleCompare: t.book.bundleCompareStats(), sizeSol: cfg.burst_size_sol ?? 0.1, openUnresolved: t.book.open.length,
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
  // risk.cfg, variants, bundle, memory TIDAK ikut — laporan kalibrasi
  // internal tetap lengkap lewat report().
  const elapsedSec = (Date.now() - stats.startedAt) / 1000;
  const lv = live.state();
  const trunc = k => k ? `${String(k).slice(0, 4)}…${String(k).slice(-4)}` : null;
  return {
    play: 'burst-streaming', paper: !live.executor.mode.live, mode: live.executor.mode.live ? 'live' : 'paper', startedAt: stats.startedAt, updatedAt: Date.now(), pid: process.pid,
    endpoint: stats.endpoint, pumpswapFetch: PUMPSWAP_FETCH, pumpswapLog: PUMPSWAP_LOG, pumpswapDecoded: stats.pumpswapDecoded, pumpswapUnknownPool: stats.pumpswapUnknownPool, poolCacheSize: poolCache.size, queueLength: queue.length, notifications: stats.notifications, trades: stats.trades,
    fetchErrors: stats.fetchErrors, droppedQueue: stats.droppedQueue, lastTradeAt: stats.lastTradeAt,
    tiers: tiers.map(t => ({
      name: t.name, shadow: !!t.shadow, cfg: t.cfg, filterStats: t.det.filterStats, bundleGate: { ...t.bundleGate, minBundlePct: BUNDLE_MIN_PCT }, signals: t.signals, uniqueMints: t.uniqueBase + t.mints.size,
      // Ekstrapolasi per hari hanya sesi >=1 jam; sesi pendek angkanya liar.
      signalsPerDay: elapsedSec >= 3600 ? Math.round(t.signals / elapsedSec * 86400) : null,
      paper: t.book.stats(), triggerCompare: t.book.triggerCompareStats(), bundleCompare: t.book.bundleCompareStats(), sizeSol: cfg.burst_size_sol ?? 0.1, open: t.book.open.length,
      curve18: curve(t.book, 18),
    })),
    live: {
      mode: lv.mode, readiness: { ...lv.readiness, walletPublicKey: trunc(lv.readiness?.walletPublicKey) },
      balance: { ...lv.balance, walletPublicKey: trunc(lv.balance?.walletPublicKey) },
      stats: lv.stats, realizedPnlSol: lv.realizedPnlSol,
      risk: lv.risk ? { tradesToday: lv.risk.tradesToday, dailyPnlSol: lv.risk.dailyPnlSol,
        open: lv.risk.open, killSwitch: lv.risk.killSwitch, day: lv.risk.day } : null,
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
const endpoints = streamEndpointsFromEnv(process.env);
let endpointIdx = 0, ws = null, reconnectMs = 1000, stopping = false;
const queue = []; let inFlight = 0;
const { maxInFlight: MAX_IN_FLIGHT, maxQueue: MAX_QUEUE, staleMs: FETCH_STALE_MS } = queueLimits(cfg);

async function fetchTx(httpUrl, signature) {
  const r = await fetch(httpUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }] }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`http ${r.status}`);
  return (await r.json()).result;
}
function pumpQueue() {
  while (inFlight < MAX_IN_FLIGHT && queue.length) {
    const job = queue.pop();
    if (Date.now() - job.receivedAt > FETCH_STALE_MS) { stats.droppedQueue++; continue; }
    inFlight++;
    (async () => {
      try {
        let tx = await fetchTx(job.http, job.signature);
        if (!tx) { await new Promise(r => setTimeout(r, 700)); tx = await fetchTx(job.http, job.signature); }
        stats.fetched++;
        const trade = tx && parseTrade(tx, job.side);
        if (trade) processTrade(trade, job.receivedAt);
      } catch (e) {
        stats.fetchErrors++;
        if (stats.fetchErrors <= 5) console.log(`[nixon-burst] fetch gagal: ${e.message}`);
      } finally { inFlight--; pumpQueue(); }
    })();
  }
}
// Resolve mint pool sekali per pool via getMultipleAccounts akun Pool
// (layout IDL, batch 100/request), bukan getTransaction per trade dan
// bukan getAccountInfo per pool (kena rate limit RPC publik, terbukti
// smoke 2026-12-12: 6.902 event terdecode/25dtk, cache hanya 2).
// Antrean pool tak dikenal dibatasi; gagal = dicoba lagi batch berikut.
const poolQueue = new Set();
let poolBatchBusy = false;
function resolvePool(httpUrl, pool) {
  if (!pool || poolCache.get(pool) || poolQueue.size >= 2000) return;
  poolQueue.add(pool);
  if (poolBatchBusy) return;
  poolBatchBusy = true;
  setTimeout(async () => {
    try {
      while (poolQueue.size) {
        const batch = [...poolQueue].slice(0, 100);
        for (const x of batch) poolQueue.delete(x);
        const r = await fetch(httpUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts',
            params: [batch, { encoding: 'base64', commitment: 'confirmed' }] }),
          signal: AbortSignal.timeout(10000) });
        const j = await r.json();
        const values = j?.result?.value || [];
        values.forEach((v, i) => {
          const info = v?.data?.[0] && parsePoolAccount(Buffer.from(v.data[0], 'base64'));
          if (info) poolCache.set(batch[i], info);
        });
        if (!values.length) break; // rate limit/error: berhenti, event berikut antre lagi
      }
    } catch { /* event berikutnya antre lagi */ }
    finally { poolBatchBusy = false; }
  }, 500);
}
function connect() {
  const ep = endpoints[endpointIdx % endpoints.length];
  stats.endpoint = ep.name;
  console.log(`[nixon-burst] connect ${ep.label} logsSubscribe ${PUMPSWAP_LOG ? 'pump.fun+PumpSwap(decode log)' : PUMPSWAP_FETCH ? 'pump.fun+PumpSwap(fetch)' : 'pump.fun saja (decode log)'}`);
  const thisWs = new WebSocket(ep.ws);
  ws = thisWs;
  let id = 1, connNotifications = 0, lastNotificationAt = Date.now();
  thisWs.onopen = () => {
    reconnectMs = 1000;
    for (const program of (PUMPSWAP_FETCH || PUMPSWAP_LOG) ? [PUMP_FUN, PUMP_SWAP] : [PUMP_FUN])
      thisWs.send(JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'logsSubscribe', params: [{ mentions: [program] }, { commitment: 'processed' }] }));
  };
  thisWs.onmessage = ev => {
    // Satu pesan rusak/error proses tidak boleh menjatuhkan bot.
    try {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const value = msg?.params?.result?.value;
      if (!value || value.err) return;
      stats.notifications++; connNotifications++; ep.everNotified = true; lastNotificationAt = Date.now();
      // CreateEvent dulu supaya buy awal di tx yang sama masuk jendela
      // bundle detik pertama; duplikat notifikasi didedupe tracker.
      const createdEv = parseCreateEvent(value.logs || [], value.signature);
      if (createdEv) bundleTracker.onCreate(createdEv);
      // SEMUA trade event tx ini (bundle/multi-buy), bukan pertama saja.
      const pumpEvs = parsePumpEvents(value.logs || [], value.signature);
      if (pumpEvs.length) {
        stats.classified += pumpEvs.length;
        for (const pumpEv of pumpEvs) processTrade(pumpEv);
        return;
      }
      if (PUMPSWAP_LOG) {
        const created = parseCreatePoolEvent(value.logs || []);
        if (created) poolCache.set(created.pool, created);
        const swapEvs = parsePumpSwapEvents(value.logs || [], value.signature);
        if (swapEvs.length) {
          for (const swapEv of swapEvs) {
            stats.classified++; stats.pumpswapDecoded++;
            const info = poolCache.get(swapEv.pool);
            if (!info) { stats.pumpswapUnknownPool++; resolvePool(ep.http, swapEv.pool); continue; }
            if (info.quoteMint !== WSOL_MINT) { stats.pumpswapNonSolQuote++; continue; }
            processTrade({ mint: info.baseMint, owner: swapEv.owner, side: swapEv.side,
              sol: swapEv.sol, tokens: swapEv.tokens, priceSol: swapEv.priceSol,
              pool: swapEv.pool, poolBaseReservesRaw: swapEv.poolBaseReservesRaw,
              poolQuoteReservesRaw: swapEv.poolQuoteReservesRaw,
              virtualQuoteReserves: swapEv.virtualQuoteReserves, feeBps: swapEv.feeBps,
              slot: null, blockTime: swapEv.timestamp ? swapEv.timestamp * 1000 : null,
              signature: swapEv.signature, eventIndex: swapEv.eventIndex, source: 'pumpswap-event' });
          }
          return;
        }
        if (created) return;
      }
      if (!PUMPSWAP_FETCH) return;
      const side = classifyLogs(value.logs || []);
      if (!side) return;
      stats.classified++;
      if (queue.length >= MAX_QUEUE) { stats.droppedQueue++; return; }
      queue.push({ signature: value.signature, side, http: ep.http, receivedAt: Date.now() });
      pumpQueue();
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
  const mint = 'DemoMint1111111111111111111111111111111111';
  const t0 = Date.now();
  // Bundle syarat utama: create teramati + buy 15% supply detik
  // pertama (jendela selesai sebelum sinyal) supaya demo lolos gate.
  bundleTracker.onCreate({ mint, creator: 'dev', supplyTokens: 1e9 }, t0 - 2000);
  bundleTracker.onTrade({ mint, owner: 'dev', side: 'buy', sol: 3, tokens: 1.5e8, signature: 'demoBundle' }, t0 - 1500);
  processTrade({ mint, owner: 'seed', side: 'sell', sol: 0.1, tokens: 1e6, priceSol: 1e-7, signature: 'demoSeed' }, t0);
  tiers[0].det.firstSeen.set(mint, t0 - 70000); // umur teramati >=60dtk
  for (let i = 0; i < 6; i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); // konfirmasi butuh timestamp sesudah trigger
    processTrade({ mint, owner: `buyer${i}`, side: 'buy', sol: 1, tokens: 1e7, priceSol: 1e-7, signature: `demo${i}` }, t0);
  }
  const arc = tiers[0];
  if (tiers.length !== 1 || arc.name !== 'awal5' || arc.signals !== 1) { console.error('DEMO FAIL sinyal awal5', tiers.map(t=>t.name), arc.signals); process.exit(1); }
  for (const t of tiers) for (const p of t.book.open) p.openedAt -= 19000;
  processTrade({ mint, owner: 'buyerX', side: 'buy', sol: 1.1, tokens: 1e7, priceSol: 1.1e-7, signature: 'demoX' });
  const ex = arc.book.done[0]?.exits?.[18] || arc.book.open[0]?.exits?.[18];
  if (!ex || Math.abs(ex.netPct - 7) > 0.01) { console.error('DEMO FAIL exit', ex); process.exit(1); }
  const bc = arc.book.bundleCompareStats();
  if (bc.buckets.find(b=>b.key==='bundle_gt10')?.n !== 1 || bc.coverage !== 1
      || arc.bundleGate.accepted !== 1 || arc.bundleGate.candidates !== 1) { console.error('DEMO FAIL bundleGate', bc, arc.bundleGate); process.exit(1); }
  const tc = arc.book.triggerCompareStats();
  if (tc.buckets.find(b=>b.key==='utama')?.n !== 1 || tc.buckets.find(b=>b.key==='keduanya')?.signals !== 1) { console.error('DEMO FAIL triggerCompare', tc); process.exit(1); }
  console.log('[nixon-burst] DEMO PASS sinyal awal5 + exit18 net +7% (gross +10% - biaya 3%), tier aktif: ' + tiers.map(t=>t.name).join(','));
  process.exit(0);
}

console.log(`[nixon-burst] mulai: burst streaming paper, hanya tier awal5 live-readiness (5dtk, umur>=60dtk, MC 30-300 SOL, momentum<=${cfg.burst_early_tier?.maxMomentumPct ?? 15}%, buyerUnik>=${cfg.burst_early_tier?.minUniqueBuyers ?? 3}), konfirmasi aktivitas berlanjut ${cfg.burst_continuation?.continuationMinTrades ?? 2} trade/${cfg.burst_continuation?.continuationSec ?? 3}dtk anti-stale, exit ${(cfg.burst_exits_sec ?? [18, 30, 60]).join('/')} dtk (${(cfg.burst_exits_sec ?? [18, 30, 60])[0]} utama/order, ${(cfg.burst_exits_sec ?? [18, 30, 60]).slice(1).join('/')} pembanding), bundle block-0 >${BUNDLE_MIN_PCT}% syarat utama (<=${BUNDLE_MIN_PCT}%/tidak terukur ditolak), filter RugCheck pra-hitung/cache prioritas mint dekat sinyal tidak memblokir entry (unverified ditolak paper & live sama), biaya ${costPct}%, size ${cfg.burst_size_sol ?? 0.1} SOL, TP/SL utama tidak ada (time-exit; varian TP/SL shadow tp10/20/30/50), endpoint stream ${endpoints[0].label}, rpc eksekusi ${redactRpcUrl(live.executor.rpcUrl)}, mode ${PUMPSWAP_LOG ? 'pump.fun+PumpSwap decode log (cache pool->mint, tanpa fetch per trade)' : PUMPSWAP_FETCH ? `pump.fun+PumpSwap fetch (antrean maks ${MAX_QUEUE}, in-flight ${MAX_IN_FLIGHT}, basi ${FETCH_STALE_MS}ms)` : 'pump.fun saja decode log (PumpSwap mati, CPU ringan)'}`);
{
  const r = live.executor.readiness();
  console.log(`[nixon-burst] live-readiness: mode ${r.live ? 'LIVE (user flip)' : 'PAPER (DRY_RUN)'} tier=${live.cfg.tier} size=${live.cfg.sizeSol} SOL exit=${live.cfg.exitSec}dtk route=${r.route} wallet=${r.walletConfigured ? r.walletPublicKey : 'belum dikonfigurasi'} kill=${live.risk.state().killSwitch} filter=holder/dev/bundler-proxy/fee-proxy risk=maksPosisi${live.risk.cfg.maxOpenPositions}/rugiHarian${live.risk.cfg.dailyLossLimitSol}SOL/targetProfitHarian${live.risk.cfg.dailyProfitTargetSol}SOL`);
}
startMiniAppServer({ port: cfg.miniapp_port ?? 8788, stateJson, render: renderMiniApp });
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
  removed += bundleTracker.cleanup().removed;
  if (removed) console.log(`[nixon-burst] cleanup RAM: ${removed} state mint dibuang, rss ${memoryInfo().rssMb}MB heap ${memoryInfo().heapUsedMb}MB`);
}, (cfg.burst_memory?.cleanupSec ?? 30) * 1000);
setInterval(() => { try { live.sweep(); for (const t of tiers) t.det.sweep(); for (const t of tiers) for (const ex of t.book.sweep()) append('burst-signals.jsonl', { event: ex.kind === 'variant' ? 'variant_exit' : 'exit', tier: t.name, ...ex }); } catch (e) { console.log(`[nixon-burst] sweep gagal: ${e.message}`); } }, 5000);
setInterval(() => { try { report(false); } catch (e) { console.log(`[nixon-burst] report gagal: ${e.message}`); } }, (cfg.burst_report_sec ?? 600) * 1000);
// Lock single-instance: dua proses = dobel buy + rebutan state.
if (!DEMO && !SMOKE) {
  const lockFile = path.join(ROOT, 'data', 'nixon.lock');
  try {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    const oldPid = Number(fs.readFileSync(lockFile, 'utf8'));
    let alive = false;
    if (oldPid && oldPid !== process.pid) {
      try { process.kill(oldPid, 0); alive = true; } catch {}
    }
    if (alive) { console.error(`[nixon-burst] proses lain jalan (pid ${oldPid}), keluar`); process.exit(1); }
    fs.writeFileSync(lockFile, String(process.pid));
  } catch (e) { console.log(`[nixon-burst] lockfile gagal: ${e.message}`); }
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
