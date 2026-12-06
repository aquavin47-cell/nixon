import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTrigger, checkExit } from './strategy.js';
import { startMiniApp } from './miniapp/server.js';
import { applyParamsPatch } from './config.js';
import { readTrades } from './logger.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const OVERRIDE = path.join(ROOT, 'data', 'params.override.json');
try { applyParamsPatch(cfg, JSON.parse(fs.readFileSync(OVERRIDE, 'utf8'))); } catch {}
for (const line of (fs.existsSync(path.join(ROOT, '.env')) ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : '').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}
const DEMO = process.argv.includes('--demo') || process.env.NIXON_DEMO === '1';
const DATA = path.join(ROOT, DEMO ? 'data-demo' : 'data');
fs.mkdirSync(DATA, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}
async function notify(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || DEMO) { console.log(text); return; }
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
  }).catch(() => {});
}
function logTrade(obj) {
  fs.appendFileSync(path.join(DATA, 'trades.jsonl'), JSON.stringify({ ts: new Date().toISOString(), mode: 'paper', ...obj }) + '\n');
}

// Registry token: poolAddress -> {mint,name,fdvUsd,lastSeen}
const registry = new Map();
const positions = new Map();
const cooldownUntil = new Map();
let capital = cfg.capital_sol, seq = 0;

async function discover() {
  const urls = [
    'https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=1',
    'https://api.geckoterminal.com/api/v2/networks/solana/dexes/pump-fun/pools?page=1',
    'https://api.geckoterminal.com/api/v2/networks/solana/dexes/pumpswap/pools?page=1',
  ];
  let added = 0;
  for (const url of urls) {
    try {
      const d = await getJson(url);
      for (const p of d.data || []) {
        const a = p.attributes, fdv = Number(a.fdv_usd || 0);
        if (fdv < cfg.mc_min_usd * 0.6 || fdv > cfg.mc_max_usd * 1.6) continue;
        const mint = (p.relationships?.base_token?.data?.id || '').replace(/^solana_/, '');
        if (!registry.has(a.address)) added++;
        registry.set(a.address, { mint, name: a.name, fdvUsd: fdv, lastSeen: Date.now() });
      }
    } catch (e) { console.log(`[nixon] discovery gagal: ${e.message}`); }
    await sleep(3200);
  }
  for (const [k, v] of registry) if (Date.now() - v.lastSeen > 12 * 3600e3 && !positions.has(k)) registry.delete(k);
  console.log(`[nixon] screening: registry ${registry.size} token (+${added} baru), posisi ${positions.size}`);
}

async function fetchCandles(pool) {
  const d = await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=100`);
  return (d.data?.attributes?.ohlcv_list || []).slice().reverse()
    .map((r) => ({ ts: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }));
}

async function poll() {
  const entries = [...registry.entries()].sort((a, b) => (positions.has(b[0]) ? 1 : 0) - (positions.has(a[0]) ? 1 : 0));
  let fetched = 0;
  for (const [pool, tok] of entries) {
    const isPos = positions.has(pool);
    if (!isPos && (tok.fdvUsd < cfg.mc_min_usd || tok.fdvUsd > cfg.mc_max_usd)) continue;
    if (!isPos && fetched >= 25) continue;
    fetched++;
    let candles;
    try { candles = await fetchCandles(pool); } catch { await sleep(3200); continue; }
    await sleep(3200);
    if (candles.length < 41) continue;
    const last = candles[candles.length - 1];
    const mc = tok.fdvUsd; // FDV screening terakhir; entry dicek ulang dari skala harga
    const pos = positions.get(pool);
    if (pos) {
      const ex = checkExit(pos, last.c, Date.now(), cfg);
      pos.peakPct = Math.max(pos.peakPct || 0, ex.pnlPct);
      if (ex.exit) {
        const pnlSol = pos.sizeSol * ((ex.pnlPct - cfg.fee_pct) / 100);
        capital += pnlSol;
        logTrade({ event: 'close', ...pos, symbol: pos.name, venue: 'momentum', entryNo: 1, entryPriceUsd: pos.entryPrice, exitPriceUsd: last.c, exitMcUsd: Math.round(pos.entryMcUsd * last.c / pos.entryPrice), entrySol: pos.sizeSol, solOut: pos.sizeSol + pos.sizeSol * ((ex.pnlPct - cfg.fee_pct) / 100), holdMs: Date.now() - pos.openedAtMs, supportMcUsd: pos.entryMcUsd, exitPrice: last.c, reason: ex.reason, pnlPct: ex.pnlPct - cfg.fee_pct, pnlSol, holdMin: Math.round((Date.now() - pos.openedAtMs) / 60000) });
        console.log(`[exit] ${pos.name} ${ex.reason} PnL ${pnlSol >= 0 ? '+' : ''}${pnlSol.toFixed(4)} SOL (${(ex.pnlPct - cfg.fee_pct).toFixed(1)}%) modal ${capital.toFixed(4)}`);
        if (cfg.notify_entry_exit) await notify(`[nixon-momentum] EXIT ${pos.name} ${ex.reason} PnL ${pnlSol >= 0 ? '+' : ''}${pnlSol.toFixed(4)} SOL (${(ex.pnlPct - cfg.fee_pct).toFixed(1)}%)`);
        positions.delete(pool);
        cooldownUntil.set(pool, Date.now() + cfg.cooldown_min * 60000);
      }
      continue;
    }
    if (positions.size >= cfg.max_positions) continue;
    if (mc < cfg.mc_min_usd || mc > cfg.mc_max_usd) continue;
    if ((cooldownUntil.get(pool) || 0) > Date.now()) continue;
    const t = checkTrigger(candles, cfg);
    if (!t.fire) continue;
    const posNew = {
      positionId: `pos-${Date.now()}-${++seq}`, pool, mint: tok.mint, name: tok.name,
      entryPrice: last.c, entryMcUsd: Math.round(mc), sizeSol: cfg.size_sol,
      openedAtMs: Date.now(), rsi: Math.round(t.rsi * 10) / 10, volumeRatio: Math.round(t.volumeRatio * 10) / 10,
    };
    positions.set(pool, posNew);
    logTrade({ event: 'open', ...posNew, symbol: tok.name, venue: 'momentum', entryNo: 1, entryPriceUsd: last.c, entrySol: cfg.size_sol, supportMcUsd: posNew.entryMcUsd, touches: posNew.rsi });
    console.log(`[entry] ${tok.name} ${cfg.size_sol} SOL MC $${Math.round(mc)} RSI ${posNew.rsi} vol ${posNew.volumeRatio}x`);
    if (cfg.notify_entry_exit) await notify(`[nixon-momentum] ENTRY ${tok.name} ${cfg.size_sol} SOL MC $${Math.round(mc)} RSI ${posNew.rsi} volume ${posNew.volumeRatio}x SL -${cfg.sl_pct}% TP +${cfg.tp_pct}%`);
  }
}

if (DEMO) {
  // Candle naik bertahap lalu breakout volume besar, kemudian TP.
  const candles = [];
  let p = 100;
  for (let i = 0; i < 45; i++) { const o = p; p *= i % 2 === 1 ? 0.995 : 1.006; candles.push({ o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p, v: 1000 }); }
  const prevHigh = candles[candles.length - 1].h;
  candles.push({ o: p, h: prevHigh * 1.03, l: p * 0.999, c: prevHigh * 1.025, v: 3500 });
  const t = checkTrigger(candles, cfg);
  const entry = candles[candles.length - 1].c;
  const ex = checkExit({ entryPrice: entry, openedAtMs: Date.now() }, entry * 1.31, Date.now(), cfg);
  console.log(`[demo] trigger=${t.fire} rsi=${t.rsi.toFixed(1)} volRatio=${t.volumeRatio.toFixed(1)} exit=${ex.reason}`);
  console.log(t.fire && ex.reason === 'take_profit' ? '[demo] PASS' : '[demo] FAIL');
  process.exit(t.fire && ex.reason === 'take_profit' ? 0 : 1);
}

if (!cfg.dry_run) { console.log('[nixon] LIVE belum didukung, bot hanya dry run.'); process.exit(1); }
console.log(`[nixon] play=momentum dry run: MC $${cfg.mc_min_usd}-${cfg.mc_max_usd} RSI ${cfg.rsi_min}-${cfg.rsi_max} vol>=${cfg.volume_mult}x SL -${cfg.sl_pct}% TP +${cfg.tp_pct}% size ${cfg.size_sol} SOL maks ${cfg.max_positions} posisi modal paper ${cfg.capital_sol} SOL`);
startMiniApp(() => ({
  play: 'momentum', dryRun: cfg.dry_run, config: cfg, capitalSol: +capital.toFixed(4),
  registrySize: registry.size,
  positions: [...positions.values()].map((p) => ({ symbol: p.name, supportMcUsd: p.entryMcUsd, touches: p.rsi, pnlPct: null })),
}), cfg.miniapp_port || 8788, () => process.exit(0), {
  saveParams: (patch) => {
    const r = applyParamsPatch(cfg, patch);
    if (r.ok) { fs.mkdirSync(path.dirname(OVERRIDE), { recursive: true }); fs.writeFileSync(OVERRIDE, JSON.stringify(r.applied)); }
    return r;
  },
});
let lastMorningDay = '';
setInterval(async () => {
  if (!cfg.morning_report) return;
  const now = new Date();
  const wib = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
  const day = wib.toISOString().slice(0, 10);
  if (wib.getHours() !== 7 || lastMorningDay === day) return;
  lastMorningDay = day;
  const closes = readTrades(DATA).filter((t) => t.event === 'close' && Date.now() - new Date(t.ts).getTime() < 24 * 3600e3);
  const wins = closes.filter((t) => (t.pnlSol || 0) > 0).length;
  const pnl = closes.reduce((s2, t) => s2 + (t.pnlSol || 0), 0);
  await notify(`[nixon-momentum] Laporan pagi: ${closes.length} posisi tertutup 24j, menang ${wins}, PnL ${pnl >= 0 ? '+' : ''}${pnl.toFixed(4)} SOL, modal paper ${capital.toFixed(4)} SOL. Sampel ${closes.length} trade.`);
}, 60000);
await discover().catch((e) => console.log(`[nixon] error ${e.message}`));
let lastScreen = Date.now();
for (;;) {
  await poll().catch((e) => console.log(`[nixon] error ${e.message}`));
  if (Date.now() - lastScreen >= cfg.screen_interval_min * 60000) {
    startMiniApp(() => ({
  play: 'momentum', dryRun: cfg.dry_run, config: cfg, capitalSol: +capital.toFixed(4),
  registrySize: registry.size,
  positions: [...positions.values()].map((p) => ({ symbol: p.name, supportMcUsd: p.entryMcUsd, touches: p.rsi, pnlPct: null })),
}), cfg.miniapp_port || 8788, () => process.exit(0), {
  saveParams: (patch) => {
    const r = applyParamsPatch(cfg, patch);
    if (r.ok) { fs.mkdirSync(path.dirname(OVERRIDE), { recursive: true }); fs.writeFileSync(OVERRIDE, JSON.stringify(r.applied)); }
    return r;
  },
});
let lastMorningDay = '';
setInterval(async () => {
  if (!cfg.morning_report) return;
  const now = new Date();
  const wib = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
  const day = wib.toISOString().slice(0, 10);
  if (wib.getHours() !== 7 || lastMorningDay === day) return;
  lastMorningDay = day;
  const closes = readTrades(DATA).filter((t) => t.event === 'close' && Date.now() - new Date(t.ts).getTime() < 24 * 3600e3);
  const wins = closes.filter((t) => (t.pnlSol || 0) > 0).length;
  const pnl = closes.reduce((s2, t) => s2 + (t.pnlSol || 0), 0);
  await notify(`[nixon-momentum] Laporan pagi: ${closes.length} posisi tertutup 24j, menang ${wins}, PnL ${pnl >= 0 ? '+' : ''}${pnl.toFixed(4)} SOL, modal paper ${capital.toFixed(4)} SOL. Sampel ${closes.length} trade.`);
}, 60000);
await discover().catch((e) => console.log(`[nixon] error ${e.message}`));
    lastScreen = Date.now();
  }
  await sleep(cfg.poll_sec * 1000);
}
