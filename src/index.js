// nixon — bot screening kandidat dip token migrasi (ebook Nixon) +
// paper trading dari kandidat yang lolos. Notifikasi Telegram + Mini App.
// Paper saja: tidak ada wallet, tidak ada uang asli.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { passesFilter, buildChecklist, scoreChecklist, formatReport, socialsOf } from './screen.js';
import { fetchRugCheck, top10FromRugCheck } from './rugcheck.js';
import { checkClusters } from './cluster.js';
import { checkNarrative } from './narrative.js';
import { evaluateRugFlags } from './rug.js';
import { fetchCandles15m } from './candles.js';
import { makeRpc } from './rpc.js';
import { startMiniApp } from './miniapp.js';
import { evaluateExit, openPosition, applyExit, entryCostSol, equitySol, paperStats, fillDueStages, dcaTriggers, filledSizeSol } from './paper.js';
import { startTelegramBot } from './telegram.js';
import { discoverGecko, funnelLog } from './discovery.js';
import {
  detectSetup, fetchCandles1m, pickRotation, openAkashiPosition, fillAkashiStages,
  evaluateAkashiExit, applyAkashiExit, akashiTriggers, akashiFilledSizeSol,
  akashiEquitySol, akashiStats,
} from './akashi.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
for (const line of (fs.existsSync(path.join(ROOT, '.env')) ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : '').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}
const DEMO = process.argv.includes('--demo');
const ONCE = process.argv.includes('--once');
const SEEN_FILE = path.join(ROOT, 'data', 'seen.json');
const CAND_FILE = path.join(ROOT, 'data', 'candidates.json');
const REGISTRY_FILE = path.join(ROOT, 'data', 'registry.json');
const POSITIONS_FILE = path.join(ROOT, 'data', 'positions.json');
const TRADES_FILE = path.join(ROOT, 'data', 'trades.jsonl');
const TG_OFFSET_FILE = path.join(ROOT, 'data', 'telegram-offset.json');
const DISCOVERY_STATE_FILE = path.join(ROOT, 'data', 'discovery-state.json');
// Akashi Zone: data terpisah penuh dari play Kureen.
const AKASHI_POSITIONS_FILE = path.join(ROOT, 'data', 'akashi-positions.json');
const AKASHI_TRADES_FILE = path.join(ROOT, 'data', 'akashi-trades.jsonl');
const AKASHI_STATE_FILE = path.join(ROOT, 'data', 'akashi-state.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = { status: 'mulai', lastRunAt: null, lastChecked: 0, lastNew: 0, candidates: loadJson(CAND_FILE, []) };

function loadJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function saveJson(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data, null, 1)); }

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

// Discovery gratis DexScreener: profiles + boosts (metadata + sosial).
async function discover() {
  const meta = new Map();
  for (const url of [
    'https://api.dexscreener.com/token-profiles/latest/v1',
    'https://api.dexscreener.com/token-boosts/top/v1',
    'https://api.dexscreener.com/token-boosts/latest/v1',
  ]) {
    try {
      for (const p of await getJson(url)) {
        if (p.chainId !== 'solana' || !p.tokenAddress) continue;
        const cur = meta.get(p.tokenAddress) || { description: '', links: [] };
        if (p.description && p.description.length > cur.description.length) cur.description = p.description;
        for (const l of p.links || []) if (!cur.links.some((x) => x.url === l.url)) cur.links.push(l);
        meta.set(p.tokenAddress, cur);
      }
    } catch (e) { console.log(`[nixon] discovery gagal: ${e.message}`); }
    await sleep(300);
  }
  // GeckoTerminal pools PumpSwap (rotasi halaman): menjangkau token MC kecil
  // umur 1-4 hari yang tidak muncul di boosts/profiles.
  const dstate = loadJson(DISCOVERY_STATE_FILE, {});
  const gecko = await discoverGecko({ state: dstate, cfg, fetchJson: getJson });
  saveJson(DISCOVERY_STATE_FILE, { nextGeckoPage: gecko.nextGeckoPage });
  let geckoNew = 0;
  for (const [mint, m] of gecko.mints) if (!meta.has(mint)) { meta.set(mint, m); geckoNew++; }
  console.log(`[nixon] discovery: dexscreener+gecko halaman ${gecko.fetched.join(',')} -> ${meta.size} mint segar (${geckoNew} dari gecko)`);
  return meta;
}

// Batch pair DexScreener (maks 30 mint/panggilan): MC, volume, tx, umur pair, venue.
async function enrich(meta) {
  const mints = [...meta.keys()];
  const out = [];
  for (let i = 0; i < mints.length; i += 30) {
    let pairs = [];
    try { pairs = await getJson(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`); }
    catch (e) { console.log(`[nixon] batch gagal: ${e.message}`); continue; }
    const best = new Map();
    for (const p of pairs || []) {
      const mint = p.baseToken?.address; if (!mint) continue;
      const liq = p.liquidity?.usd || 0;
      if (!best.has(mint) || liq > best.get(mint).liq) best.set(mint, { p, liq });
    }
    for (const [mint, { p }] of best) {
      const m = meta.get(mint) || { description: '', links: [] };
      const links = [...m.links];
      for (const w of p.info?.websites || []) if (!links.some((x) => x.url === w.url)) links.push({ label: w.label || 'Website', url: w.url });
      for (const s of p.info?.socials || []) if (!links.some((x) => x.url === s.url)) links.push({ type: s.type, url: s.url });
      out.push({
        mint, pairAddress: p.pairAddress || null,
        name: p.baseToken?.name || '?', symbol: p.baseToken?.symbol || '?',
        description: m.description, links,
        mcUsd: p.marketCap ?? p.fdv ?? 0,
        priceUsd: p.priceUsd ? Number(p.priceUsd) : null,
        priceNative: p.priceNative ? Number(p.priceNative) : null,
        liquidityUsd: p.liquidity?.usd ?? null,
        volumeH24Usd: p.volume?.h24 ?? null, // null = tidak diketahui (bukan nol)
        priceChangeH24Pct: p.priceChange?.h24 ?? null,
        priceChangeH6Pct: p.priceChange?.h6 ?? null,
        priceChangeH1Pct: p.priceChange?.h1 ?? null,
        txnsH24: { buys: p.txns?.h24?.buys ?? null, sells: p.txns?.h24?.sells ?? null },
        ageDays: p.pairCreatedAt ? (Date.now() - p.pairCreatedAt) / 86400e3 : null,
        venue: p.dexId,
      });
    }
    await sleep(300);
  }
  return out;
}

async function notify(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || ONCE) { console.log(text); return; }
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
  });
  if (!r.ok) console.log(`[nixon] telegram gagal ${r.status}`);
}

const rpc = makeRpc(cfg);

// Registry persisten: discovery DexScreener (profiles/boosts) didominasi token
// baru/hype, sedangkan band ebook umur 1-4 hari. Token PumpSwap yang terlihat
// hari ini disimpan dan dicek ulang tiap siklus sampai umurnya masuk band;
// entri >6 hari dibuang. Tanpa ini kandidat hampir tidak pernah muncul.
function mergeRegistry(meta) {
  const reg = loadJson(REGISTRY_FILE, {});
  const now = Date.now();
  for (const [mint, m] of meta) {
    const cur = reg[mint] || { firstSeen: now, description: '', links: [] };
    if (m.description && m.description.length > (cur.description || '').length) cur.description = m.description;
    for (const l of m.links || []) if (!cur.links.some((x) => x.url === l.url)) cur.links.push(l);
    reg[mint] = cur;
  }
  for (const mint of Object.keys(reg)) if (now - reg[mint].firstSeen > 6 * 86400e3) delete reg[mint];
  const entries = Object.entries(reg).sort((a, b) => b[1].firstSeen - a[1].firstSeen).slice(0, 600);
  const pruned = Object.fromEntries(entries);
  saveJson(REGISTRY_FILE, pruned);
  return new Map(entries.map(([mint, v]) => [mint, { description: v.description || '', links: v.links || [] }]));
}

// --- Paper trading: posisi + kas persisten, catatan trades.jsonl ---
const paper = loadJson(POSITIONS_FILE, null) || { cashSol: cfg.paper_capital_sol, positions: [], nextId: 1 };
function savePaper() { saveJson(POSITIONS_FILE, paper); }
function loadTrades() {
  try { return fs.readFileSync(TRADES_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
}
function logTrade(rec) {
  fs.mkdirSync(path.dirname(TRADES_FILE), { recursive: true });
  fs.appendFileSync(TRADES_FILE, JSON.stringify(rec) + '\n');
}
const REASON_LABEL = { tp1: 'TP1 +40% dari rata-rata DCA (jual separuh)', runner_tp: 'runner TP +200% dari rata-rata DCA', tp2: 'TP2 +100% dari rata-rata DCA (tutup semua sisa)', trailing_stop: 'trailing stop -30% dari peak setelah TP1', breakeven: 'kembali ke rata-rata DCA setelah TP1 (impas)', sl: 'SL tahap DCA terakhir terisi', mc_floor: 'MC jebol < $6.000', time_stop: 'time-stop 4 hari' };
const fmtMc = (v) => v == null ? '?' : '$' + Math.round(v).toLocaleString('en-US');
async function notifyFills(pos, fills) {
  for (const f of fills) {
    const trig = dcaTriggers(pos, cfg);
    logTrade({ event: 'entry', positionId: pos.id, mint: pos.mint, name: pos.name, symbol: pos.symbol, price: f.price, mcUsd: f.mcUsd, sizeSol: f.sizeSol, stage: f.stageIndex + 1, levelMc: f.levelMc, score: pos.score, at: pos.lastSeenAt });
    await notify(`[nixon-paper] DCA tahap ${f.stageIndex + 1}/${pos.stages.length} terisi ${pos.name} (${pos.symbol}) ${f.sizeSol} SOL\nLevel ${fmtMc(f.levelMc)} · MC aktual ${fmtMc(f.mcUsd)} | terisi ${filledSizeSol(pos).toFixed(2)}/${pos.plannedSizeSol.toFixed(2)} SOL | rata-rata entry ${fmtMc(trig.avgMcUsd)}\nTP1 ${fmtMc(trig.tp1McUsd)} · runner ${fmtMc(trig.runnerMcUsd)} · SL ${fmtMc(trig.slMcUsd)}${trig.nextStage ? ` · tahap berikut ${fmtMc(trig.nextStage.levelMc)} (${trig.nextStage.sizeSol} SOL)` : ' · semua tahap terisi'}\nCA: ${pos.mint}`);
  }
}
function refreshPaperState() {
  const trades = loadTrades();
  state.paper = {
    enabled: cfg.paper_enabled, cashSol: paper.cashSol, equitySol: equitySol(paper, cfg),
    positions: paper.positions.map((p) => ({ ...p, triggers: dcaTriggers(p, cfg), filledSizeSol: filledSizeSol(p) })), stats: paperStats(trades),
    history: trades.slice(-20).reverse(),
  };
}

async function monitorPaper(tokens) {
  if (!cfg.paper_enabled || !paper.positions.length) return;
  const byMint = new Map(tokens.map((t) => [t.mint, t]));
  const missing = paper.positions.filter((p) => !byMint.has(p.mint)).map((p) => p.mint);
  if (missing.length) {
    const extra = await enrich(new Map(missing.map((m) => [m, { description: '', links: [] }])));
    for (const t of extra) byMint.set(t.mint, t);
  }
  const now = Date.now();
  for (const pos of [...paper.positions]) {
    const t = byMint.get(pos.mint);
    if (!t || !t.priceUsd) continue;
    pos.lastPrice = t.priceUsd; pos.lastMcUsd = t.mcUsd; pos.lastSeenAt = now;
    const fills = fillDueStages(pos, t.priceUsd, t.mcUsd, now, cfg)
      .filter((f) => { if (paper.cashSol >= f.costSol) { paper.cashSol -= f.costSol; return true; } const st = pos.stages[f.stageIndex]; st.filled = false; st.fillPrice = st.fillMcUsd = st.fillAt = null; return false; });
    if (fills.length) await notifyFills(pos, fills);
    for (const action of evaluateExit(pos, t.priceUsd, t.mcUsd, now, cfg)) {
      const rec = applyExit(pos, action, t.priceUsd, t.mcUsd, now, cfg);
      paper.cashSol += rec.proceedsSol;
      logTrade(rec);
      await notify(`[nixon-paper] EXIT ${pos.name} (${pos.symbol}) — ${REASON_LABEL[rec.reason]}\nPnL ${rec.pnlSol >= 0 ? '+' : ''}${rec.pnlSol.toFixed(4)} SOL (${rec.pnlPct >= 0 ? '+' : ''}${rec.pnlPct.toFixed(1)}%)${rec.closed ? `\nTotal posisi: ${rec.totalPnlSol >= 0 ? '+' : ''}${rec.totalPnlSol.toFixed(4)} SOL (${rec.totalPnlPct >= 0 ? '+' : ''}${rec.totalPnlPct.toFixed(1)}%)` : '\nSisa separuh jalan sebagai runner.'}\nMC $${Math.round(t.mcUsd).toLocaleString('en-US')} | skor entry ${pos.score}/10\nCA: ${pos.mint}`);
      if (rec.closed) paper.positions = paper.positions.filter((p) => p.id !== pos.id);
    }
  }
  savePaper();
}

async function paperEntries(send) {
  if (!cfg.paper_enabled) return;
  for (const c of send) {
    if (c.rug30?.skip) continue; // >=2 red flag: notif tetap, paper tidak dibuka
    const t = c.token;
    if (paper.positions.length >= cfg.paper_max_positions) break;
    if (paper.positions.some((p) => p.mint === t.mint)) continue;
    if (!t.priceUsd) continue;
    const pos = openPosition({ id: paper.nextId++, token: t, score: c.score, now: Date.now(), cfg });
    if (paper.cashSol < entryCostSol(pos.plannedSizeSol, cfg)) break;
    paper.positions.push(pos);
    const fills = fillDueStages(pos, t.priceUsd, t.mcUsd, Date.now(), cfg);
    for (const f of fills) paper.cashSol -= f.costSol;
    await notify(`[nixon-paper] RENCANA DCA ${pos.name} (${pos.symbol}) total ${pos.plannedSizeSol} SOL\nTahap: ${pos.stages.map((x) => `${fmtMc(x.levelMc)}=${x.sizeSol}`).join(' · ')} | MC kini ${fmtMc(t.mcUsd)} | skor ${pos.score}/10\nTP1 +${cfg.tp1_pct}% separuh dari rata-rata, runner +${cfg.runner_tp_pct}%, SL per tahap ${pos.stages.map((x) => `${fmtMc(x.levelMc)}=-${x.slPct}%`).join(' · ')} dari MC isian tahap terakhir, time-stop ${cfg.time_stop_days} hari\nCA: ${pos.mint}`);
    await notifyFills(pos, fills);
  }
  savePaper();
}


// --- Akashi Zone (play terpisah): kas, posisi, riwayat, statistik sendiri ---
const akashiBook = loadJson(AKASHI_POSITIONS_FILE, null) || { cashSol: cfg.akashi_capital_sol ?? 1, positions: [], nextId: 1 };
function saveAkashi() { saveJson(AKASHI_POSITIONS_FILE, akashiBook); }
function loadAkashiTrades() {
  try { return fs.readFileSync(AKASHI_TRADES_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
}
function logAkashiTrade(rec) {
  fs.mkdirSync(path.dirname(AKASHI_TRADES_FILE), { recursive: true });
  fs.appendFileSync(AKASHI_TRADES_FILE, JSON.stringify(rec) + '\n');
}
const AKASHI_REASON_LABEL = { tp: 'TP +35% dari rata-rata DCA', cl_ath: 'CL -85% ATH (red line)', time_stop: 'time-stop 240 menit' };
function refreshAkashiState() {
  const trades = loadAkashiTrades();
  state.akashi = {
    enabled: !!cfg.akashi_enabled, cashSol: akashiBook.cashSol,
    equitySol: akashiEquitySol(akashiBook, cfg),
    positions: akashiBook.positions.map((p) => ({ ...p, triggers: akashiTriggers(p, cfg), filledSizeSol: akashiFilledSizeSol(p) })),
    stats: akashiStats(trades),
    history: trades.slice(-20).reverse(),
    lastChecked: state.akashi?.lastChecked ?? 0,
    lastSetups: state.akashi?.lastSetups ?? 0,
  };
}
async function notifyAkashiFills(pos, fills) {
  for (const f of fills) {
    const trig = akashiTriggers(pos, cfg);
    logAkashiTrade({ event: 'entry', play: 'akashi', positionId: pos.id, mint: pos.mint, name: pos.name, symbol: pos.symbol, price: f.price, mcUsd: f.mcUsd, sizeSol: f.sizeSol, stage: f.stageIndex + 1, dropPct: f.dropPct, at: pos.lastSeenAt });
    await notify(`[nixon-akashi] DCA tahap ${f.stageIndex + 1}/${pos.stages.length} terisi ${pos.name} (${pos.symbol}) ${f.sizeSol} SOL${f.dropPct ? ` di -${f.dropPct}% entry pertama` : ''}\nMC ${fmtMc(f.mcUsd)} | terisi ${akashiFilledSizeSol(pos).toFixed(3)}/${pos.plannedSizeSol.toFixed(3)} SOL | rata-rata entry ${fmtMc(trig.avgMcUsd)}\nTP +${cfg.akashi_tp_pct}% ${fmtMc(trig.tpMcUsd)} · CL -${cfg.akashi_cl_ath_pct}% ATH ${fmtMc(trig.clMcUsd)}${trig.nextStage ? ` · tahap berikut ${trig.nextStage.sizeSol} SOL di -${trig.nextStage.dropPct}%` : ' · semua tahap terisi'}\nCA: ${pos.mint}`);
  }
}
// Monitor posisi Akashi + screening setup dari universe registry (semua
// token, lolos/tidak lolos filter ebook), candle 1m berotasi terbatas.
async function runAkashi(tokens) {
  if (!cfg.akashi_enabled) return;
  const now = Date.now();
  const byMint = new Map(tokens.map((t) => [t.mint, t]));
  const missing = akashiBook.positions.filter((p) => !byMint.has(p.mint)).map((p) => p.mint);
  if (missing.length) {
    const extra = await enrich(new Map(missing.map((m) => [m, { description: '', links: [] }])));
    for (const t of extra) byMint.set(t.mint, t);
  }
  for (const pos of [...akashiBook.positions]) {
    const t = byMint.get(pos.mint);
    if (!t || !t.priceUsd) continue;
    const fills = fillAkashiStages(pos, t.priceUsd, t.mcUsd, now, cfg)
      .filter((f) => { if (akashiBook.cashSol >= f.costSol) { akashiBook.cashSol -= f.costSol; return true; } const st = pos.stages[f.stageIndex]; st.filled = false; st.fillPrice = st.fillMcUsd = st.fillAt = null; return false; });
    if (fills.length) await notifyAkashiFills(pos, fills);
    const action = evaluateAkashiExit(pos, t.priceUsd, now, cfg);
    if (action) {
      const rec = applyAkashiExit(pos, action, t.priceUsd, t.mcUsd, now, cfg);
      akashiBook.cashSol += rec.proceedsSol;
      logAkashiTrade(rec);
      await notify(`[nixon-akashi] EXIT ${pos.name} (${pos.symbol}) — ${AKASHI_REASON_LABEL[rec.reason]}\nPnL ${rec.pnlSol >= 0 ? '+' : ''}${rec.pnlSol.toFixed(4)} SOL (${rec.pnlPct >= 0 ? '+' : ''}${rec.pnlPct.toFixed(1)}%)\nMC ${fmtMc(t.mcUsd)} | terisi ${rec.filledSizeSol.toFixed(3)} SOL\nCA: ${pos.mint}`);
      akashiBook.positions = akashiBook.positions.filter((p) => p.id !== pos.id);
    }
  }
  saveAkashi();

  const astate = loadJson(AKASHI_STATE_FILE, { cursor: 0, seen: {} });
  const openMints = new Set(akashiBook.positions.map((p) => p.mint)); // posisi terbuka dimonitor tiap siklus di atas, di luar rotasi
  const { picked, nextCursor, universeTotal, universeFiltered, unknownVolume, deepCorrection } = pickRotation(tokens, astate.cursor, cfg.akashi_max_candle_checks_per_cycle ?? 24, cfg, openMints);
  let setups = 0;
  for (const t of picked) {
    if (akashiBook.positions.some((p) => p.mint === t.mint)) continue;
    const candles = await fetchCandles1m(t.pairAddress, cfg).catch(() => null);
    await sleep(cfg.akashi_candle_delay_ms ?? 2500);
    const setup = candles ? detectSetup(candles, cfg) : null;
    if (!setup) continue;
    setups++;
    const dedupeCutoff = now - (cfg.akashi_dedupe_hours ?? 4) * 3600e3;
    if (astate.seen[t.mint] > dedupeCutoff) continue;
    astate.seen[t.mint] = now;
    await notify(`[nixon-akashi] SETUP ${t.name} (${t.symbol}) — zona Akashi\nKapitulasi -${setup.capitulationPct.toFixed(0)}% ATH · rebound ATH terbaru · retracement -${setup.retracementPct.toFixed(0)}% · volume 5m $${Math.round(setup.vol5mUsd).toLocaleString('en-US')} · StochRSI K ${setup.stochK.toFixed(1)} cross up\nMC ${fmtMc(t.mcUsd)} | DCA mengecil ${(cfg.akashi_stage_sizes_sol || []).join('/')} SOL di 0/-15%/-30% · TP +${cfg.akashi_tp_pct}% rata-rata · CL -${cfg.akashi_cl_ath_pct}% ATH · time-stop ${cfg.akashi_time_stop_min} mnt\nCA: ${t.mint}`);
    if (akashiBook.positions.length >= (cfg.akashi_max_positions ?? 3)) continue;
    const pos = openAkashiPosition({ id: akashiBook.nextId++, token: t, setup, now, cfg });
    const fills = fillAkashiStages(pos, t.priceUsd, t.mcUsd, now, cfg);
    const cost = fills.reduce((s, f) => s + f.costSol, 0);
    if (akashiBook.cashSol < cost) continue;
    akashiBook.cashSol -= cost;
    akashiBook.positions.push(pos);
    await notifyAkashiFills(pos, fills);
    saveAkashi();
  }
  for (const mint of Object.keys(astate.seen)) if (now - astate.seen[mint] > 24 * 3600e3) delete astate.seen[mint];
  saveJson(AKASHI_STATE_FILE, { cursor: nextCursor, seen: astate.seen });
  const roundMin = picked.length ? Math.ceil(universeFiltered / Math.max(1, cfg.akashi_max_candle_checks_per_cycle ?? 24)) * (cfg.interval_min ?? 10) : 0;
  console.log(`[nixon-akashi] universe ${universeTotal} token -> tersaring volume 24j >= $${cfg.akashi_min_volume_h24_usd ?? 2000}: ${universeFiltered} token (${deepCorrection} koreksi dalam diprioritaskan${unknownVolume ? `, ${unknownVolume} tanpa data volume tetap dicek` : ''}) -> ${picked.length} dicek candle 1m siklus ini, estimasi 1 putaran ±${roundMin} mnt, ${setups} setup, posisi terbuka ${akashiBook.positions.length} (dicek tiap siklus di luar rotasi), kas ${akashiBook.cashSol.toFixed(4)} SOL`);
  refreshAkashiState();
  state.akashi.lastChecked = picked.length;
  state.akashi.lastSetups = setups;
}

// Pipeline analisis satu token — sama untuk screening berkala dan cek CA
// interaktif: RugCheck, RPC mint/freeze + Top10, cluster sumber dana,
// proxy narasi, candle tangga, cek rug 30 detik, checklist, skor.
async function analyzeToken(t, { allowCluster = true, fast = false, onTiming = null } = {}) {
  const t0 = Date.now();
  const mark = (name, since) => { if (onTiming) onTiming(name, Date.now() - since); };
  // Jalur interaktif (cek CA): jeda RPC lebih pendek, timeout per panggilan
  // agar satu API lambat tidak menggantung laporan.
  const rpcOpts = fast ? { delayMs: 120, timeoutMs: 6000, retries: 1 } : undefined;
  // Panggilan independen jalan bersamaan: RugCheck, mint/freeze RPC,
  // narasi, candle. Top10 RPC hanya bila RugCheck tidak memberi Top10
  // (sebelumnya selalu dicek berurutan — itu yang paling lambat, belasan
  // panggilan RPC, padahal hasilnya kalah prioritas dari RugCheck).
  const timed = (name, p) => { const s = Date.now(); return Promise.resolve(p).then((v) => { mark(name, s); return v; }); };
  const rugP = timed('rugcheck', fetchRugCheck(t.mint));
  const authP = timed('rpc-auth', rpc.mintAuthorities(t.mint, rpcOpts));
  const narrativeP = timed('narasi', checkNarrative(socialsOf(t), fast ? 5000 : undefined));
  const candlesP = timed('candle', fetchCandles15m(t.pairAddress).catch(() => null));
  const rug = await rugP;
  const rugTop = top10FromRugCheck(rug, t.pairAddress);
  const holdersP = rugTop.top10Pct != null
    ? Promise.resolve({ top10Pct: null, top1Pct: null, lpSeparated: false })
    : timed('rpc-holder', rpc.topHolders(t.mint, t.pairAddress, rpcOpts));
  // Cluster butuh holder RugCheck, jadi mulai setelah RugCheck selesai,
  // bersamaan dengan sisa panggilan lain.
  const clusterChecked = allowCluster && rugTop.holders.length > 0;
  const clusterP = clusterChecked
    ? timed('cluster', checkClusters(rpc, rugTop.holders, cfg.cluster_wallets, rpcOpts).catch(() => null))
    : Promise.resolve(null);
  const [auth, rpcHolders, cluster, narrative, candles] = await Promise.all([authP, holdersP, clusterP, narrativeP, candlesP]);
  const onchain = {
    mintRevoked: auth.mintRevoked ?? rug?.mintRevoked ?? null,
    freezeRevoked: auth.freezeRevoked ?? rug?.freezeRevoked ?? null,
    top10Pct: rugTop.top10Pct ?? rpcHolders.top10Pct,
    top1Pct: rugTop.top1Pct ?? rpcHolders.top1Pct,
    lpSeparated: rugTop.top10Pct != null ? rugTop.lpSeparated : rpcHolders.lpSeparated,
  };
  const rug30 = evaluateRugFlags(t, { onchain, rug, cluster, candles }, cfg);
  const checklist = buildChecklist(t, { onchain, rug, cluster, narrative, rug30 }, cfg);
  const score = scoreChecklist(checklist, rug30);
  mark('total', t0);
  return { token: t, onchain, rug, cluster, narrative, rug30, checklist, score, foundAt: Date.now(), clusterChecked };
}

// Cek CA interaktif: pair DexScreener likuiditas terbaik, lalu pipeline sama.
// Token di luar band filter tetap dianalisis; verdict menandai yang gagal.
async function checkCA(ca) {
  const t0 = Date.now();
  const tokens = await enrich(new Map([[ca, { description: '', links: [] }]]));
  const t = tokens.find((x) => x.mint === ca);
  if (!t) return null;
  const timings = { dexscreener: Date.now() - t0 };
  const result = await analyzeToken(t, {
    allowCluster: true, fast: true,
    onTiming: (name, ms) => { timings[name] = ms; },
  });
  console.log(`[nixon] cek CA ${ca.slice(0, 8)} timing: ${Object.entries(timings).map(([k, v]) => `${k} ${v}ms`).join(', ')}`);
  return result;
}

async function runOnce() {
  const meta = mergeRegistry(await discover());
  const tokens = await enrich(meta);
  await monitorPaper(tokens);
  const filtered = tokens.filter((t) => passesFilter(t, cfg));
  // Prioritaskan volume terbesar untuk cek on-chain (RPC publik terbatas).
  filtered.sort((a, b) => b.volumeH24Usd - a.volumeH24Usd);
  const toCheck = filtered.slice(0, cfg.max_onchain_checks_per_cycle);

  const seen = loadJson(SEEN_FILE, {});
  const candidates = [];
  let clusterChecks = 0;
  for (const t of toCheck) {
    const allowCluster = clusterChecks < cfg.max_cluster_checks_per_cycle;
    const c = await analyzeToken(t, { allowCluster });
    if (c.clusterChecked) clusterChecks++;
    candidates.push(c);
    await sleep(1200); // jeda GeckoTerminal antar kandidat
  }
  candidates.sort((a, b) => b.score - a.score);
  const cutoff = Date.now() - cfg.dedupe_hours * 3600e3;
  const fresh = candidates.filter((c) => (c.score >= cfg.min_score || c.rug30?.skip) && !(seen[c.token.mint] > cutoff));
  const send = fresh.slice(0, cfg.max_reports_per_cycle);

  state.lastRunAt = Date.now();
  state.lastChecked = tokens.length;
  state.lastNew = send.length;
  state.status = 'online';
  if (candidates.length) {
    const merged = [...candidates, ...state.candidates.filter((c) => !candidates.some((n) => n.token.mint === c.token.mint))].slice(0, 50);
    state.candidates = merged;
    saveJson(CAND_FILE, merged);
  }
  console.log(`[nixon] ${tokens.length} token dicek, ${filtered.length} lolos filter ebook, ${candidates.length} dicek on-chain, ${send.length} kandidat baru dikirim (skor >=${cfg.min_score})`);
  const funnel = funnelLog(tokens, cfg);
  console.log(`[nixon] funnel gagal filter: venue ${funnel.counts.venue}, mc ${funnel.counts.mc}, umur ${funnel.counts.umur}, volume ${funnel.counts.volume}, sosial ${funnel.counts.sosial} (satu token bisa gagal >1 sebab)`);
  for (const c of send) {
    await notify(formatReport(c));
    seen[c.token.mint] = Date.now();
  }
  if (send.length) saveJson(SEEN_FILE, seen);
  await paperEntries(send);
  refreshPaperState();
  await runAkashi(tokens).catch((e) => console.log(`[nixon-akashi] error: ${e.message}`));
  return { checked: tokens.length, filtered: filtered.length, candidates, sent: send.length };
}

if (DEMO) {
  const mock = {
    mint: 'DemoNixon111111111111111111111111111111pump', pairAddress: 'DemoPair111',
    name: 'Demo Meme', symbol: 'DEMO', description: 'meme demo',
    links: [{ type: 'twitter', url: 'https://x.com/demo' }, { type: 'telegram', url: 'https://t.me/demo' }],
    mcUsd: 9800, priceUsd: 0.0000098, priceNative: 0.000000163, volumeH24Usd: 4200, txnsH24: { buys: 120, sells: 90 }, ageDays: 2.3, venue: 'pumpswap',
  };
  const onchain = { mintRevoked: true, freezeRevoked: true, top10Pct: 18.4, top1Pct: 4.2, lpSeparated: true };
  const rug = { scoreNormalised: 5, risks: [], lpLockedPct: 100, creatorBalancePct: 0.4, creatorTokens: [], creator: 'DevDemo', topHolders: [], insiderNetworks: [], graphInsidersDetected: 0, totalHolders: 320 };
  const cluster = { checkedWallets: 6, knownSources: 5, freshWallets: 1, largestClusterPct: 0, largestClusterWallets: 0, freshCluster: false, clusters: [] };
  const narrative = { xStatus: 'ada', websiteStatus: null };
  const candles = Array.from({ length: 20 }, (_, i) => { const o = 100 + (i % 3); return { o, h: o + 2, l: o - 2, c: o + (i % 2 ? -1 : 1), v: 100 }; });
  const rug30 = evaluateRugFlags(mock, { onchain, rug, cluster, candles }, cfg);
  const checklist = buildChecklist(mock, { onchain, rug, cluster, narrative, rug30 }, cfg);
  const score = scoreChecklist(checklist, rug30);
  console.log(formatReport({ token: mock, onchain, rug, cluster, rug30, checklist, score }));
  const ok = passesFilter(mock, cfg) && score >= 9 && rug30.count === 0 && !rug30.skip;
  console.log(ok ? '[demo] PASS' : '[demo] FAIL');
  process.exit(ok ? 0 : 1);
}

const CHECK_CA = process.argv.includes('--check') ? process.argv[process.argv.indexOf('--check') + 1] : null;
if (CHECK_CA) {
  const r = await checkCA(CHECK_CA);
  console.log(r ? `[nixon] cek CA selesai: ${r.token.name} (${r.token.symbol}) skor ${r.score}/10, rug flag ${r.rug30.count}, skip ${r.rug30.skip}` : '[nixon] cek CA: token tidak ditemukan');
  process.exit(r ? 0 : 1);
}

if (ONCE) {
  // Smoke satu siklus: laporan dicetak, tidak kirim Telegram sungguhan.
  const r = await runOnce();
  console.log(`[nixon] smoke selesai: ${r.checked} dicek, ${r.filtered} lolos filter, ${r.candidates.length} kandidat on-chain, ${r.sent} laporan (dry print)`);
  process.exit(0);
}

console.log(`[nixon] mulai: dip migrasi MC $${cfg.mc_min_usd}-${cfg.mc_max_usd}, umur ${cfg.age_min_days}-${cfg.age_max_days} hari, skor >=${cfg.min_score}, tiap ${cfg.interval_min} mnt, dedupe ${cfg.dedupe_hours}j`);
if (cfg.paper_enabled) console.log(`[nixon-paper] aktif mode DCA: tahap ${cfg.dca_levels.map((l) => '$' + l.mc + '=' + l.size).join('/')}, maks ${cfg.paper_max_positions} rencana, kas ${paper.cashSol.toFixed(4)} SOL, rencana aktif ${paper.positions.length}`);
refreshPaperState();
if (cfg.akashi_enabled) console.log(`[nixon-akashi] aktif (play terpisah): DCA mengecil ${(cfg.akashi_stage_sizes_sol || []).join('/')} SOL, maks ${cfg.akashi_max_positions} posisi, kas ${akashiBook.cashSol.toFixed(4)} SOL, posisi terbuka ${akashiBook.positions.length}`);
refreshAkashiState();
startMiniApp({ port: cfg.miniapp_port, getState: () => state });
startTelegramBot({
  token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID,
  offsetFile: TG_OFFSET_FILE,
  handlers: { checkCA, getStatus: () => state, getPaper: () => state.paper, cfg },
});
await runOnce().catch((e) => console.log(`[nixon] error: ${e.message}`));
setInterval(() => runOnce().catch((e) => console.log(`[nixon] error: ${e.message}`)), cfg.interval_min * 60000);
