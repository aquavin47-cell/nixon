// nixon/src/miniapp/server.js — dashboard web buat pantau trade (Mini App).
// HTTP server kecil (tanpa dependensi): serve halaman + background + API JSON.
// Port default 8788 (BUKAN 8787 — itu port swift). Di-start dari src/index.js
// bersama bot; bila gagal bind port, server log warning dan BOT TETAP JALAN
// (mini app tidak boleh mematikan bot). TIDAK ADA login/auth — lihat README.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTrades } from '../logger.js';
import { PARAM_DEFS, getParamValue } from '../config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..');
const DATA_DIR = path.join(ROOT, 'data');

// Satu trade tertutup -> kartu riwayat (field turunan dihitung di sini supaya
// HTML tinggal menampilkan). MC dihitung dari harga x 1e9 (supply pump 1e9 —
// sama seperti swift; untuk token non-pump ini estimasi).
function tradeCard(t) {
  const closeAt = t.ts ? new Date(t.ts).getTime() : Date.now();
  const holdMs = Number.isFinite(t.holdMs) ? t.holdMs : 0;
  const entryAt = new Date(closeAt - holdMs).toISOString();
  return {
    symbol: t.symbol ?? '-',
    mint: t.mint ?? null,
    venue: t.venue ?? '-',
    entryNo: Number.isFinite(t.entryNo) ? t.entryNo : null,
    reason: t.reason ?? '-',
    partial: !!t.partial,
    supportMcUsd: Number.isFinite(t.supportMcUsd) ? Math.round(t.supportMcUsd) : null,
    touches: Number.isFinite(t.touches) ? t.touches : null,
    entryAt,
    closeAt: t.ts ?? null,
    entryMcUsd: Number.isFinite(t.entryMcUsd) ? Math.round(t.entryMcUsd) : (Number.isFinite(t.entryPriceUsd) ? Math.round(t.entryPriceUsd * 1e9) : null),
    exitMcUsd: Number.isFinite(t.exitMcUsd) ? Math.round(t.exitMcUsd) : null,
    entrySol: t.entrySol ?? null,
    solOut: t.solOut ?? null,
    pnlSol: t.pnlSol ?? 0,
    pnlPct: t.pnlPct ?? null,
    holdSec: Math.round(holdMs / 1000),
  };
}

// Agregat statistik dari trades.jsonl (tahan restart bot — dihitung dari file,
// bukan dari memori proses). Dipakai /api/state. daily = PnL + jumlah trade
// per hari WIB (untuk kalender PnL di dashboard).
const wibDayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
});
function tradeStats() {
  const closes = readTrades(DATA_DIR).filter((t) => t.event === 'close');
  const full = closes.filter((t) => !t.partial);
  const s = {
    totalClosed: full.length,
    wins: 0,
    losses: 0,
    totalPnlSol: 0,
    expectancyPct: null,
    winRatePct: null,
    byExitReason: {},
    byVenue: {},
    byEntryNo: {},
    daily: {},
  };
  const bucket = (obj, key, pnl, win) => {
    const b = obj[key] || (obj[key] = { n: 0, wins: 0, pnlSol: 0 });
    b.n += 1;
    b.pnlSol += pnl;
    if (win) b.wins += 1;
    b.winRatePct = +(100 * (b.wins / b.n)).toFixed(1);
    b.pnlSol = +b.pnlSol.toFixed(4);
  };
  // PnL total + kalender: semua close termasuk parsial TP1.
  for (const t of closes) {
    const pnl = t.pnlSol || 0;
    s.totalPnlSol += pnl;
    const day = wibDayFmt.format(new Date(t.ts));
    const d = s.daily[day] || (s.daily[day] = { n: 0, pnlSol: 0 });
    if (!t.partial) d.n += 1;
    d.pnlSol = +(d.pnlSol + pnl).toFixed(4);
  }
  // WR/expectancy per POSISI (tutup penuh, PnL total posisi).
  let pnlPctSum = 0;
  for (const t of full) {
    const pnl = t.positionPnlSol ?? t.pnlSol ?? 0;
    const win = pnl >= 0;
    if (win) s.wins += 1;
    else s.losses += 1;
    pnlPctSum += t.entrySolInitial > 0 ? (pnl / t.entrySolInitial) * 100 : (t.pnlPct || 0);
    bucket(s.byExitReason, t.reason || '-', pnl, win);
    bucket(s.byVenue, t.venue || '-', pnl, win);
    bucket(s.byEntryNo, `#${t.entryNo || 1}`, pnl, win);
  }
  s.totalPnlSol = +s.totalPnlSol.toFixed(4);
  if (full.length) {
    s.winRatePct = +(100 * (s.wins / full.length)).toFixed(1);
    s.expectancyPct = +(pnlPctSum / full.length).toFixed(2);
  }
  return s;
}

// POST /api/params — simpan parameter strategi dari submenu Ubah Strategi.
// Body JSON {key: value}; nilai divalidasi dulu; perubahan berlaku langsung
// (cfg di-mutasi) + tersimpan di data/params.override.json untuk restart.
function handleParamsPost(req, res, opts) {
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > 8192) { req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => {
    try {
      const patch = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (typeof opts.saveParams !== 'function') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, errors: ['penyimpanan parameter tidak tersedia'] }));
        return;
      }
      const r = opts.saveParams(patch);
      if (!r.ok) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, errors: r.errors }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, applied: r.applied }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, errors: ['body JSON tidak valid: ' + e.message] }));
    }
  });
  req.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, errors: ['gagal membaca body'] }));
    }
  });
}

function readClosedTrades(limit = 100) {
  const closes = readTrades(DATA_DIR).filter((t) => t.event === 'close');
  closes.sort((a, b) => new Date(b.ts) - new Date(a.ts));
  return closes.slice(0, limit).map(tradeCard);
}

// Mini App backend. getState: () => status bot + posisi terbuka (in-memory,
// dari index.js). onStop: () => graceful shutdown bot (dari index.js).
// opts.getParams: () => nilai parameter strategi saat ini (dari cfg).
// opts.saveParams: (patch) => {ok, errors, applied} — validasi + simpan.
export function startMiniApp(getState, port, onStop, opts = {}) {
  const html = fs.readFileSync(path.join(here, 'index.html'), 'utf8');
  const server = http.createServer((req, res) => {
    try {
      if (req.url === '/api/params' && req.method === 'GET') {
        const st = getState();
        const values = {};
        for (const d of PARAM_DEFS) values[d.key] = getParamValue(st.config || {}, d.key);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ defs: PARAM_DEFS, values }));
        return;
      }
      if (req.url === '/api/params' && req.method === 'POST') {
        handleParamsPost(req, res, opts);
        return;
      }
      if (req.url === '/' || req.url.startsWith('/?')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      } else if (req.url === '/api/state') {
        const st = getState();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...st, stats: tradeStats() }));
      } else if (req.url === '/api/trades') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ trades: readClosedTrades(100) }));
      } else if (req.url === '/api/stop' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, message: 'Bot sedang dihentikan.' }));
        if (onStop) setImmediate(() => onStop());
      } else {
        res.writeHead(404);
        res.end();
      }
    } catch (e) {
      console.error(`[miniapp] error ${req.method} ${req.url}: ${e.message}`);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
    }
  });
  server.on('error', (e) => {
    // Gagal bind (mis. port sudah dipakai): JANGAN matikan bot — dashboard
    // saja yang tidak jalan. Pesan ini yang dilihat user di log.
    console.warn(`[miniapp] gagal listen di port ${port}: ${e.message} — bot tetap jalan tanpa dashboard.`);
  });
  server.listen(port, () => console.log(`[miniapp] listening on :${port}`));
  return server;
}
