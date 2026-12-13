// State Mini App yang bertahan antar-restart + server yang tahan
// EADDRINUSE. Perbaikan 2026-12-12: sesudah restart pertama Mini App
// kosong (statistik sesi hanya di memori, laporan kalibrasi tidak
// pernah dibaca balik) dan baru terisi sesudah restart kedua /
// sinyal baru; listen tanpa handler error juga bisa menjatuhkan
// proses bila port 8788 masih dipegang proses lama saat pm2 restart.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

// Snapshot ditulis atomik (tmp + rename) supaya restart di tengah
// tulis tidak meninggalkan JSON korup.
export function saveSnapshot(file, state) {
  // Folder data dibuat otomatis bila belum ada (clone baru).
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...state, savedAt: Date.now() }));
  fs.renameSync(tmp, file);
}

export function loadSnapshot(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!s || !Array.isArray(s.tiers) || !Number.isFinite(s.startedAt)) return null;
    if (!s.tiers.every(t => t && typeof t === 'object' && typeof t.name === 'string')) return null;
    return s;
  } catch { return null; }
}

// Ringkasan sesi sebelumnya untuk ditampilkan berlabel jelas, TIDAK
// dicampur ke statistik sesi berjalan (sampel validasi tetap bersih).
// Snapshot dari sesi yang sama (startedAt >= sesi ini) diabaikan.
export function summarizePrevious(snapshot, currentStartedAt) {
  if (!snapshot || snapshot.startedAt >= currentStartedAt) return null;
  return {
    startedAt: snapshot.startedAt,
    savedAt: snapshot.savedAt ?? snapshot.updatedAt ?? null,
    notifications: snapshot.notifications ?? 0,
    trades: snapshot.trades ?? 0,
    tiers: snapshot.tiers.map(t => ({
      name: t.name, signals: t.signals ?? 0, open: t.open ?? 0,
      paper: t.paper || {},
    })),
    recentSignals: Array.isArray(snapshot.recentSignals) ? snapshot.recentSignals.slice(0, 12) : [],
  };
}

export function startMiniAppServer({ port, stateJson, render, log = console.log, retryMs = 1000, maxRetries = Infinity }) {
  // State dihitung ulang itu mahal (stats semua tier) dan thread-nya
  // sama dengan loop exit 18 detik: cache 1 detik + rate-limit per IP
  // supaya hammering publik tidak menunda exit.
  let cache = null, cacheAt = 0;
  const cachedState = () => {
    const now = Date.now();
    if (!cache || now - cacheAt > 1000) { cache = stateJson(); cacheAt = now; }
    return cache;
  };
  const hits = new Map(); // ip -> [timestamps]
  const rateLimited = ip => {
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
    arr.push(now);
    if (hits.size > 1000) hits.clear();
    hits.set(ip, arr);
    return arr.length > 120;
  };
  const server = http.createServer((req, res) => {
    res.setHeader('cache-control', 'no-store, no-cache, must-revalidate');
    res.setHeader('pragma', 'no-cache');
    res.setHeader('expires', '0');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy',
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain' }); res.end('method not allowed'); return;
      }
      if (pathname !== '/' && pathname !== '/api/state') {
        res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return;
      }
      if (rateLimited(req.socket.remoteAddress || '?')) {
        res.writeHead(429, { 'content-type': 'text/plain' }); res.end('too many requests'); return;
      }
      if (pathname === '/api/state') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(cachedState()));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(render(cachedState()));
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      if (!res.writableEnded) res.end('miniapp error');
      log(`[nixon-burst] miniapp error: ${e.message}`);
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  server.maxConnections = 50;
  let retries = 0;
  server.on('error', e => {
    // Port masih dipegang proses lama (pm2 restart tumpang tindih):
    // coba lagi dengan backoff tanpa menyerah diam-diam — dashboard
    // yang disajikan proses lama terlihat seperti restart gagal.
    if (e.code === 'EADDRINUSE' && retries < maxRetries) {
      retries++;
      const delay = Math.min(retryMs * 2 ** Math.min(retries - 1, 5), 30000);
      if (retries <= 3 || retries % 10 === 0)
        log(`[nixon-burst] miniapp port ${port} masih dipakai, coba lagi ${delay}ms (${retries})`);
      setTimeout(() => server.listen(port), delay);
      return;
    }
    log(`[nixon-burst] miniapp gagal listen:${port} ${e.message}`);
  });
  server.listen(port, () => log(`[nixon-burst] miniapp listening:${port}`));
  return server;
}
