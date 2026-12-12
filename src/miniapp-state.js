// State Mini App yang bertahan antar-restart + server yang tahan
// EADDRINUSE. Perbaikan 2026-12-12: sesudah restart pertama Mini App
// kosong (statistik sesi hanya di memori, laporan kalibrasi tidak
// pernah dibaca balik) dan baru terisi sesudah restart kedua /
// sinyal baru; listen tanpa handler error juga bisa menjatuhkan
// proses bila port 8788 masih dipegang proses lama saat pm2 restart.
import fs from 'node:fs';
import http from 'node:http';

// Snapshot ditulis atomik (tmp + rename) supaya restart di tengah
// tulis tidak meninggalkan JSON korup.
export function saveSnapshot(file, state) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...state, savedAt: Date.now() }));
  fs.renameSync(tmp, file);
}

export function loadSnapshot(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!s || !Array.isArray(s.tiers) || !Number.isFinite(s.startedAt)) return null;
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

export function startMiniAppServer({ port, stateJson, render, log = console.log, retryMs = 1000, maxRetries = 30 }) {
  const server = http.createServer((req, res) => {
    res.setHeader('cache-control', 'no-store, no-cache, must-revalidate');
    res.setHeader('pragma', 'no-cache');
    res.setHeader('expires', '0');
    try {
      // pathname saja: query cache-bust (?t=...) dari klien tidak
      // boleh membuat /api/state jatuh ke HTML.
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (pathname === '/api/state') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(stateJson()));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(render(stateJson()));
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      if (!res.writableEnded) res.end('miniapp error');
      log(`[nixon-burst] miniapp error: ${e.message}`);
    }
  });
  let retries = 0;
  server.on('error', e => {
    // Port masih dipegang proses lama (pm2 restart tumpang tindih):
    // coba lagi, jangan jatuhkan proses — itu yang memaksa restart
    // kedua manual.
    if (e.code === 'EADDRINUSE' && retries < maxRetries) {
      retries++;
      log(`[nixon-burst] miniapp port ${port} masih dipakai, coba lagi ${retryMs}ms (${retries}/${maxRetries})`);
      setTimeout(() => server.listen(port), retryMs);
      return;
    }
    log(`[nixon-burst] miniapp gagal listen:${port} ${e.message}`);
  });
  server.listen(port, () => log(`[nixon-burst] miniapp listening:${port}`));
  return server;
}
