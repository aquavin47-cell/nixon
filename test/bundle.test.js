import assert from 'node:assert';
import { parseCreateEvent, base58 } from '../src/burst-event.js';
import { BundleTracker, evaluateBundleGate } from '../src/bundle.js';
import { PaperBook } from '../src/burst.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// --- parseCreateEvent: buffer sintetis layout live 2026-12-12 ---
{
  const mintBytes = Buffer.alloc(32, 7), userBytes = Buffer.alloc(32, 9);
  const str = s => { const b = Buffer.from(s); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); return Buffer.concat([h, b]); };
  const tail = Buffer.alloc(32 * 4 + 8 + 8 * 4);
  mintBytes.copy(tail, 0); Buffer.alloc(32, 3).copy(tail, 32);
  userBytes.copy(tail, 64); userBytes.copy(tail, 96);
  tail.writeBigInt64LE(1797067260n, 128);
  tail.writeBigUInt64LE(1073000000000000n, 136);
  tail.writeBigUInt64LE(30000000000n, 144);
  tail.writeBigUInt64LE(793100000000000n, 152);
  tail.writeBigUInt64LE(1000000000000000n, 160); // supply raw 1e15 = 1 miliar token
  const ev = Buffer.concat([Buffer.from('1b72a94ddeeb6376', 'hex'), str('Nama Token'), str('NAMA'), str('https://ipfs.io/ipfs/x'), tail, Buffer.alloc(84)]);
  const created = parseCreateEvent(['Program data: ' + ev.toString('base64')], 'sigCreate');
  ok(created && created.mint === base58(mintBytes) && created.creator === base58(userBytes), 'create event mint+creator decode');
  ok(created.name === 'Nama Token' && created.symbol === 'NAMA' && created.supplyTokens === 1e9, 'create event nama/simbol/supply');
  ok(parseCreateEvent(['Program log: Instruction: CreateV2']) === null, 'tanpa program data create = null');
  ok(parseCreateEvent(['Program data: ' + Buffer.alloc(40).toString('base64')]) === null, 'discriminator lain = null');
}

// --- BundleTracker: jendela detik pertama + dedupe duplikat ---
{
  const tr = new BundleTracker({ windowSec: 1, keepSec: 7200, maxTracked: 3 });
  tr.onCreate({ mint: 'M', creator: 'dev', supplyTokens: 1e9 }, 10000);
  tr.onCreate({ mint: 'M', creator: 'dev', supplyTokens: 1e9 }, 10000); // notifikasi duplikat
  ok(tr.stats.createsSeen === 1 && tr.stats.duplicateCreates === 1, 'create duplikat diabaikan');
  // buy awal di tx create yang sama: 100jt token = 10% supply
  tr.onTrade({ mint: 'M', owner: 'dev', side: 'buy', sol: 3, tokens: 1e8, signature: 's1' }, 10000);
  tr.onTrade({ mint: 'M', owner: 'dev', side: 'buy', sol: 3, tokens: 1e8, signature: 's1' }, 10005); // duplikat processed
  ok(tr.stats.duplicateTradesIgnored === 1, 'trade duplikat signature diabaikan');
  // buy sniper di +900ms: 50jt = 5%
  tr.onTrade({ mint: 'M', owner: 'sniper', side: 'buy', sol: 2, tokens: 5e7, signature: 's2' }, 10900);
  // sell di jendela dan buy sesudah jendela tidak terhitung
  tr.onTrade({ mint: 'M', owner: 'x', side: 'sell', sol: 1, tokens: 9e7, signature: 's3' }, 10500);
  tr.onTrade({ mint: 'M', owner: 'late', side: 'buy', sol: 5, tokens: 2e8, signature: 's4' }, 11500);
  ok(tr.lookup('M', 10500).measured === false, 'jendela belum selesai = belum terukur');
  const look = tr.lookup('M', 12000);
  ok(look.measured && look.bundlePct === 15 && look.buyTrades === 2 && look.uniqueBuyers === 2, 'bundle 15% supply detik pertama');
  ok(tr.lookup('TAKDIKENAL', 12000).measured === false, 'create tak teramati = tidak terukur');
  // cap + cleanup umur
  tr.onCreate({ mint: 'A', supplyTokens: 1e9 }, 20000);
  tr.onCreate({ mint: 'B', supplyTokens: 1e9 }, 20000);
  tr.onCreate({ mint: 'C', supplyTokens: 1e9 }, 20000);
  ok(tr.byMint.size === 3 && !tr.byMint.has('M'), 'cap tracked evict create terlama');
  const c = tr.cleanup(20000 + 7201 * 1000);
  ok(c.removed === 3 && tr.byMint.size === 0, 'cleanup keepSec membuang entri lama');
}

// --- Gate syarat utama: hanya terukur >10% yang lolos ---
{
  ok(evaluateBundleGate({ measured: true, bundlePct: 10.001 }).pass, 'bundle >10% lolos gate');
  ok(!evaluateBundleGate({ measured: true, bundlePct: 10 }).pass, 'bundle tepat 10% ditolak gate');
  ok(!evaluateBundleGate({ measured: true, bundlePct: 2 }).pass, 'bundle <=10% ditolak gate');
  const un = evaluateBundleGate({ measured: false, reason: 'create_tidak_teramati' });
  ok(!un.pass && un.reason.includes('tidak_terukur'), 'bundle tidak terukur ditolak gate');
  ok(!evaluateBundleGate(null).pass, 'bundle tanpa data ditolak gate');
}

// --- PaperBook: kelompok bundle untuk laporan gate ---
{
  const b = new PaperBook({ roundTripCostPct: 3, bundleGate: { minBundlePct: 10, windowSec: 1, exitSec: 18 } });
  const mk = (mint, bundle, exitPrice) => {
    b.openSignal({ mint, at: 0, entryPriceSol: 1, windowSec: 5, bundle });
    b.onTrade({ mint, priceSol: exitPrice }, 34000);
  };
  mk('L1', { measured: true, bundlePct: 2 }, 1.10);   // <=10 ditolak gate, net +7
  mk('L2', { measured: true, bundlePct: 10 }, 1.00);  // batas ditolak gate, net -3
  mk('D1', { measured: true, bundlePct: 25 }, 0.90);  // >10 lolos+ekstrem, net -13
  mk('U1', { measured: false, reason: 'create_tidak_teramati' }, 1.20); // tak terukur, net +17
  mk('U2', null, 0.80);                               // tanpa label, net -23
  const bc = b.bundleCompareStats();
  const by = k => bc.buckets.find(x => x.key === k);
  ok(by('bundle_le10').signals === 2 && by('bundle_le10').n === 2 && Math.abs(by('bundle_le10').expectancyNetPct - 2) < 0.01, 'kelompok bundle <=10% (ditolak gate) expectancy');
  ok(by('bundle_gt10').signals === 1 && by('bundle_gt10').expectancyNetPct === -13, 'kelompok bundle >10% (lolos gate) expectancy');
  ok(by('bundle_ekstrem').signals === 1 && by('bundle_ekstrem').avgBundlePct === 25, 'ekstrem >20% subset lolos');
  ok(by('bundle_tidak_terukur').signals === 2 && by('bundle_tidak_terukur').n === 2, 'tidak terukur kelompok sendiri');
  ok(bc.exitSec === 18 && bc.measuredSignals === 3 && bc.totalSignals === 5 && bc.coverage === 0.6, 'coverage terukur + exit utama 18 dilaporkan');
  ok(by('bundle_le10').avgBundlePct === 6 && by('bundle_tidak_terukur').avgBundlePct === null, 'rata-rata bundle per kelompok');
}
console.log('bundle ' + n + ' check PASS');
