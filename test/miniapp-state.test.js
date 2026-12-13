import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadSnapshot, saveSnapshot, summarizePrevious, startMiniAppServer } from '../src/miniapp-state.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nixon-miniapp-'));
const file = path.join(dir, 'miniapp-state.json');

// Belum ada snapshot / korup -> null, bukan crash startup.
assert.equal(loadSnapshot(file), null);
fs.writeFileSync(file, '{korup');
assert.equal(loadSnapshot(file), null);

// Roundtrip snapshot sesi lalu.
const prev = {
  startedAt: 1000, updatedAt: 2000, notifications: 12345, trades: 678,
  tiers: [{ name: 'awal5', signals: 42, open: 1, paper: { exit30s: { n: 40, wr: 0.45, expectancyNetPct: 1.1, totalPnlSol: 0.044 } } }],
  recentSignals: [{ tier: 'awal5', mint: 'Mint111', at: 1900 }],
};
saveSnapshot(file, prev);
const loaded = loadSnapshot(file);
assert.equal(loaded.tiers[0].signals, 42);
assert.ok(loaded.savedAt >= 2000);

// Sesi sebelumnya diringkas; snapshot sesi yang sama diabaikan.
const sum = summarizePrevious(loaded, 5000);
assert.equal(sum.notifications, 12345);
assert.equal(sum.tiers[0].paper.exit30s.n, 40);
assert.equal(summarizePrevious(loaded, 1000), null);
assert.equal(summarizePrevious(null, 5000), null);

// Server: /api/state dengan query cache-bust tetap JSON, dan
// EADDRINUSE (port masih dipegang proses lama saat pm2 restart)
// dicoba lagi sampai bebas, bukan menjatuhkan proses.
const blocker = http.createServer((req, res) => res.end('lama'));
await new Promise(r => blocker.listen(0, r));
const port = blocker.address().port;
const logs = [];
const server = startMiniAppServer({
  port, retryMs: 50, maxRetries: 50, log: m => logs.push(m),
  stateJson: () => ({ ok: true, tiers: [] }),
  render: () => '<html>miniapp</html>',
});
await new Promise(r => setTimeout(r, 160));
assert.ok(logs.some(m => m.includes('masih dipakai')), logs.join('\n'));
await new Promise(r => blocker.close(r));
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('server tidak listen sesudah port bebas: ' + logs.join(' | '))), 3000);
  server.once('listening', () => { clearTimeout(t); resolve(); });
  if (server.listening) { clearTimeout(t); resolve(); }
});
const api = await (await fetch(`http://127.0.0.1:${port}/api/state?t=123`)).json();
assert.equal(api.ok, true);
const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
assert.match(html, /miniapp/);
// Routing ketat: path asing 404, method non-GET 405, header keamanan ada
assert.equal((await fetch(`http://127.0.0.1:${port}/favicon.ico`)).status, 404);
assert.equal((await fetch(`http://127.0.0.1:${port}/api/state`, { method: 'POST' })).status, 405);
const hdr = await fetch(`http://127.0.0.1:${port}/api/state`);
assert.equal(hdr.headers.get('x-content-type-options'), 'nosniff');
assert.match(hdr.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
await new Promise(r => server.close(r));

// Folder data belum ada (clone baru): saveSnapshot membuat folder
// otomatis, tidak ENOENT.
const nested = path.join(dir, 'data', 'miniapp-state.json');
saveSnapshot(nested, prev);
assert.equal(loadSnapshot(nested).tiers[0].signals, 42);

// Regresi 2026-12-13: index.js mengimpor startMiniAppServer tapi
// tidak memanggilnya (Mini App tidak bisa dilihat) dan lockfile
// ENOENT di run pertama. Keduanya wajib ada di jalur startup.
const indexSrc = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
assert.match(indexSrc, /startMiniAppServer\(\{ port: cfg\.miniapp_port/);
assert.match(indexSrc, /e\.code !== 'ENOENT'/);
assert.match(indexSrc, /mkdirSync\(path\.dirname\(lockFile\), \{ recursive: true \}\)/);
fs.rmSync(dir, { recursive: true, force: true });
console.log('miniapp-state PASS');
