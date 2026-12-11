// Test play ke-2 cooldown: sinyal persis aturan uji + runner terpisah.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeCooldown, closedCandles1h, cooldownWorthWatching, mergeCooldownWatch,
  openCooldownPosition, evaluateCooldownExit, applyCooldownExit,
  cooldownStats, cooldownThesis, cooldownThesisTelegramText, cooldownOutcomeText, createCooldownRunner,
} from '../src/cooldown.js';
import { renderBody } from '../src/miniapp.js';
import { statusText, positionsText } from '../src/telegram.js';

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
// Parameter strategi persis hasil uji, tidak boleh drift diam-diam.
ok(cfg.cooldown_min_age_hours === 24 && cfg.cooldown_ath_min_age_hours === 12, 'umur/ATH 24/12j');
ok(cfg.cooldown_depth_min_pct === 50 && cfg.cooldown_depth_max_pct === 70, 'zona -50..-70%');
ok(cfg.cooldown_sideways_hours === 24 && cfg.cooldown_sideways_range_max_pct === 100, 'sideways 24j range<=100%');
ok(cfg.cooldown_vol24_min_usd === 20000, 'vol24>=$20K');
ok(cfg.cooldown_tp_pct === 100 && cfg.cooldown_sl_pct === 40 && cfg.cooldown_time_stop_hours === 120, 'TP100 SL40 TS120j');
ok(cfg.cooldown_size_sol === 0.1 && cfg.cooldown_max_positions === 3, 'size0.1 maks3');

// Candle 1h sintetis 72 jam: ATH 100 jam ke-10, turun ke 40,
// sideways 24 jam terakhir 38-44 (range ~16%), vol 1000/candle.
const H = 3600;
const t0 = Math.floor(Date.now() / 3600000) * 3600 - 72 * H;
function mkCandles(mut = () => {}) {
  const c = [];
  for (let i = 0; i < 72; i++) {
    let price = 40;
    if (i < 10) price = 50 + i * 5;
    else if (i === 10) price = 95;
    else if (i < 48) price = 90 - (i - 10) * 1.3;
    const hi = i === 10 ? 100 : price * 1.05;
    const lo = price * 0.95;
    c.push({ ts: t0 + i * H, o: price, h: hi, l: lo, c: i === 71 ? 40 : price, v: 1000 });
  }
  mut(c);
  return c;
}
const poolCreatedAt = (t0 - 5 * 86400) * 1000;
let sig = analyzeCooldown(mkCandles(), cfg, { pairCreatedAt: poolCreatedAt });
ok(sig.phase === 'signal', `sinyal sah: ${sig.phase} ${sig.fails}`);
ok(Math.abs(sig.depthPct - 60) < 0.01 && sig.ath === 100, 'kedalaman -60% ATH100');
ok(sig.vol24Usd === 24000 && sig.rangePct <= 100, 'vol24 + sideways lolos');
ok(sig.athAgeHours === 61, 'ATH 61 jam sebelum sinyal');

sig = analyzeCooldown(mkCandles((c) => { c[71].c = 60; }), cfg, { pairCreatedAt: poolCreatedAt });
ok(sig.phase === 'waiting' && sig.fails.includes('kedalaman'), 'close -40% bukan zona');
sig = analyzeCooldown(mkCandles((c) => { c[71].c = 25; }), cfg, { pairCreatedAt: poolCreatedAt });
ok(sig.fails.includes('kedalaman'), 'close -75% terlalu dalam');
sig = analyzeCooldown(mkCandles((c) => { for (let i = 48; i < 72; i++) c[i].v = 100; }), cfg, { pairCreatedAt: poolCreatedAt });
ok(sig.fails.includes('volume24'), 'vol24 <$20K gugur');
sig = analyzeCooldown(mkCandles((c) => { c[60].h = 90; c[60].l = 20; }), cfg, { pairCreatedAt: poolCreatedAt });
ok(sig.fails.includes('sideways'), 'range 24j >100% gugur');
// ATH baru 5 jam sebelum sinyal (high candle sinyal sendiri tidak ikut).
sig = analyzeCooldown(mkCandles((c) => { c[66].h = 100; c[10].h = 90; }), cfg, { pairCreatedAt: poolCreatedAt });
ok(sig.fails.includes('ath_terlalu_baru'), 'ATH <12j gugur');
// Umur pool <24 jam saat sinyal.
sig = analyzeCooldown(mkCandles(), cfg, { pairCreatedAt: (t0 + 60 * H) * 1000 });
ok(sig.fails.includes('umur'), 'umur pool <24j gugur');
ok(analyzeCooldown(mkCandles().slice(0, 30), cfg, {}).phase === 'kurang_candle', 'candle kurang');
ok(closedCandles1h([{ ts: t0 }, { ts: Math.floor(Date.now() / 1000) }]).length === 1, 'candle berjalan dibuang');

// Universe operasional.
const pool = { mint: 'M1', pairAddress: 'P1', ageDays: 5, volumeH24Usd: 30000, mcUsd: 100000 };
ok(cooldownWorthWatching(pool, cfg), 'pool layak');
ok(!cooldownWorthWatching({ ...pool, ageDays: 0.5 }, cfg), 'pool <24j tidak layak');
ok(!cooldownWorthWatching({ ...pool, volumeH24Usd: 10000 }, cfg), 'vol pool <$20K prefilter');
ok(mergeCooldownWatch({}, [pool, { ...pool, mint: 'M2', volumeH24Usd: 50000 }], cfg).length === 2, 'watchlist gabung');

// Paper: TP/SL/TS + fee.
const token = { mint: 'M1', name: 'Test', symbol: 'TST', pairAddress: 'P1', mcUsd: 40000 };
const signal = analyzeCooldown(mkCandles(), cfg, { pairCreatedAt: poolCreatedAt });
const pos = openCooldownPosition({ id: 1, token, signal, price: 40, now: 1000000, cfg });
ok(pos.athMcUsd === 100000, 'ATH MC aproksimasi');
ok(evaluateCooldownExit(pos, 80, 1000000, cfg)?.type === 'tp', 'TP +100%');
ok(evaluateCooldownExit(pos, 24, 1000000, cfg)?.type === 'sl', 'SL -40%');
ok(evaluateCooldownExit(pos, 41, 1000000 + 120 * 3600e3, cfg)?.type === 'time_stop', 'TS 120j');
ok(evaluateCooldownExit(pos, null, 1000000 + 120 * 3600e3, cfg)?.valuationStatus === 'mark_fallback', 'quote gagal cooldown: TS mark_fallback');
const exit = applyCooldownExit(pos, { type: 'tp' }, 80, 80000, 2000000, cfg);
ok(Math.abs(exit.pnlPct - 98.5) < 0.01, `TP bersih fee 1%: ${exit.pnlPct}`);
ok(cooldownStats([exit]).closed === 1, 'statistik cooldown');
const thesis = cooldownThesis({ token, signal, price: 40, now: 1000000, cfg });
ok(thesis.apa && thesis.kenapa && thesis.pembatal && thesis.kapanCut, 'journal tesis 4 syarat');
const thesisText = cooldownThesisTelegramText(thesis);
ok(thesisText.includes('1. Apa: ' + thesis.apa) && thesisText.includes('2. Kenapa: ' + thesis.kenapa)
  && thesisText.includes('3. Pembatal: ' + thesis.pembatal) && thesisText.includes('4. Kapan cut: ' + thesis.kapanCut),
  'teks telegram tesis 4 syarat utuh');
ok(cooldownOutcomeText('tp').includes('terbukti') && cooldownOutcomeText('sl').includes('batal')
  && cooldownOutcomeText('time_stop').includes('kedaluwarsa'), 'ringkasan outcome tesis per alasan exit');

// Runner terpisah: discovery + scan + entry + journal di root temp,
// kas pullback tidak disentuh (tidak ada file pullback sama sekali).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nixon-cooldown-'));
const notices = [];
const runner = createCooldownRunner({
  cfg, root,
  notify: async (t) => notices.push(t),
  fmtUsd: (v) => '$' + Math.round(v),
  log: () => {},
  geckoJson: async () => ({
    data: [{
      attributes: {
        address: 'P1', name: 'Test / SOL', market_cap_usd: '40000',
        base_token_price_usd: '40', pool_created_at: new Date(poolCreatedAt).toISOString(),
        volume_usd: { h24: '30000' },
      },
      relationships: { base_token: { data: { id: 'solana_M1' } }, dex: { data: { id: 'pumpswap' } } },
    }],
  }),
  fetchTokensBatch: async () => [{ mint: 'M1', pairAddress: 'P1', name: 'Test', symbol: 'TST', mcUsd: 40000, priceUsd: 40, volumeH24Usd: 30000, pairCreatedAt: poolCreatedAt, ageDays: 5, venue: 'pumpswap' }],
  fetchCandles1h: async () => ({ candles: mkCandles(), failed: false, rateLimited: false, cached: false }),
});
const scan = await runner.scanOnce();
ok(scan.signals === 1 && runner.book.positions.length === 1, 'runner entry 1 posisi');
ok(Math.abs(runner.book.cashSol - (1 - 0.1005)) < 1e-9, 'kas cooldown sendiri berkurang entry+fee');
ok(notices.some((t) => t.startsWith('[nixon-cooldown] SINYAL')), 'label telegram cooldown sinyal');
ok(notices.some((t) => t.startsWith('[nixon-cooldown] ENTRY')), 'label telegram cooldown entry');
const entryNotice = notices.find((t) => t.startsWith('[nixon-cooldown] ENTRY'));
ok(entryNotice.includes('Tesis (4 syarat):') && entryNotice.includes('1. Apa:') && entryNotice.includes('2. Kenapa:')
  && entryNotice.includes('3. Pembatal:') && entryNotice.includes('4. Kapan cut:'),
  'notifikasi ENTRY telegram memuat tesis 4 syarat');
for (const f of ['cooldown-watch.json', 'cooldown-positions.json', 'cooldown-trades.jsonl', 'cooldown-state.json', 'cooldown-journal.jsonl']) {
  ok(fs.existsSync(path.join(root, 'data', f)), `file ${f}`);
}
ok(!fs.existsSync(path.join(root, 'data', 'pullback-positions.json')), 'pullback tidak disentuh');
const journal = fs.readFileSync(path.join(root, 'data', 'cooldown-journal.jsonl'), 'utf8');
ok(journal.includes('"event":"thesis"'), 'journal tesis tertulis');
// Scan ulang: episode sama tidak entry dua kali.
const scan2 = await runner.scanOnce();
ok(scan2.signals === 0 && runner.book.positions.length === 1, 'dedupe episode ATH');
const st = runner.getState();
ok(st.cashSol === runner.book.cashSol && st.watched === 1 && st.journal.length === 1, 'state cooldown');
// Exit: ringkasan hasil tesis ikut terkirim ke Telegram.
runner.book.positions[0].entryPrice = 20; // harga batch tetap 40 -> TP
await runner.monitorPositions();
const exitNotice = notices.find((t) => t.startsWith('[nixon-cooldown] EXIT'));
ok(exitNotice && exitNotice.includes('Hasil tesis: Tesis cooldown terbukti'), 'notifikasi EXIT telegram memuat hasil tesis');
ok(runner.book.positions.length === 0, 'posisi cooldown tutup di TP');
// Mini App + Telegram menampilkan seksi cooldown terpisah.
const body = renderBody({ paper: {}, cooldown: st });
ok(body.includes('Play ke-2 cooldown') && body.includes('Journal tesis cooldown'), 'miniapp seksi cooldown');
ok(statusText({ cooldown: st }).includes('Paper cooldown'), 'telegram status cooldown');
ok(positionsText({ positions: [] }, st).includes('Posisi paper cooldown'), 'telegram posisi cooldown');
fs.rmSync(root, { recursive: true, force: true });

// Regresi 2026-12-11: blok loop cooldown pernah terduplikasi dan satu
// salinannya terjebak di dalam newPoolsLoop, sehingga tiap polling
// new_pools melahirkan loop scan cooldown baru -> antrean Gecko dan
// backoff 429 bersama menekan cakupan candle pullback. Tepat satu
// blok startup cooldown boleh ada di index.js.
const indexSrc = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
ok((indexSrc.match(/\[nixon-cooldown\] mulai/g) || []).length === 1, 'satu blok startup cooldown');
ok((indexSrc.match(/setTimeout\(cooldownScanLoop, 60000\)/g) || []).length === 1, 'satu jadwal awal scan cooldown');
ok((indexSrc.match(/setTimeout\(cooldownExitLoop,/g) || []).length === 2, 'satu loop exit cooldown (awal+reschedule)');
console.log(`[cooldown] ${n} check PASS`);
