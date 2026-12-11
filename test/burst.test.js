import assert from 'node:assert';
import { classifyLogs, parseTrade, pumpswapFetchEnabled, queueLimits } from '../src/burst-parse.js';
import { BurstDetector, PaperBook } from '../src/burst.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

ok(classifyLogs(['Program log: Instruction: Buy']) === 'buy', 'classify buy');
ok(classifyLogs(['Program log: Instruction: Sell']) === 'sell', 'classify sell');
ok(classifyLogs(['Program log: Instruction: Create']) === null, 'classify lain');

const tx = {
  slot: 1, blockTime: 1700000000,
  transaction: { signatures: ['sig'], message: { accountKeys: [{ pubkey: 'buyer' }, { pubkey: 'pool' }] } },
  meta: {
    err: null, preBalances: [5e9, 0], postBalances: [4e9, 0],
    preTokenBalances: [{ owner: 'buyer', mint: 'MINT', uiTokenAmount: { uiAmount: 0 } }],
    postTokenBalances: [{ owner: 'buyer', mint: 'MINT', uiTokenAmount: { uiAmount: 1000000 } }],
  },
};
const tr = parseTrade(tx, 'buy');
ok(tr.side === 'buy' && tr.sol === 1 && tr.tokens === 1000000 && tr.priceSol === 1e-6, 'parse buy');

const d = new BurstDetector();
let sig = null;
for (let i = 0; i < 6; i++) {
  sig = d.add({ mint: 'M', owner: 'u' + i, side: 'buy', sol: 1, tokens: 1e6, priceSol: 1e-6 }, 1000 + i * 1000) || sig;
}
ok(sig && sig.features.w15.netBuySol >= 3 && sig.features.w15.buyShare === 1, 'burst terdeteksi');
ok(d.add({ mint: 'M', owner: 'x', side: 'buy', sol: 5, tokens: 1, priceSol: 1e-6 }, 8000) === null, 'cooldown sinyal');

const d2 = new BurstDetector();
let sig2 = null;
for (let i = 0; i < 6; i++) sig2 = d2.add({ mint: 'N', owner: 'u' + i, side: i % 2 ? 'sell' : 'buy', sol: 1, tokens: 1, priceSol: 1 }, i * 1000) || sig2;
ok(sig2 === null, 'buy share rendah tidak sinyal');

const book = new PaperBook({ roundTripCostPct: 3 });
book.openSignal({ mint: 'M', at: 0, entryPriceSol: 1e-6 });
const ex1 = book.onTrade({ mint: 'M', priceSol: 1.1e-6 }, 34000);
ok(ex1.length === 1 && ex1[0].sec === 33 && Math.abs(ex1[0].netPct - 7) < 0.01, 'exit 33 net');
const ex2 = book.onTrade({ mint: 'M', priceSol: 0.9e-6 }, 61000);
ok(ex2.length === 1 && ex2[0].sec === 60 && ex2[0].netPct < 0, 'exit 60 rugi');
ok(book.stats().exit33s.n === 1, 'stats');

const book2 = new PaperBook();
book2.openSignal({ mint: 'Z', at: 0, entryPriceSol: 1 });
ok(book2.sweep(100000).every(e => e.stale), 'sweep stale');

ok(pumpswapFetchEnabled({}, {}) === false, 'default pump.fun saja');
ok(pumpswapFetchEnabled({ BURST_PUMPSWAP_FETCH: '1' }, {}) === true, 'env aktifkan pumpswap');
ok(pumpswapFetchEnabled({ BURST_PUMPSWAP_FETCH: '0' }, { burst_pumpswap_fetch: true }) === false, 'env menang config');
ok(pumpswapFetchEnabled({}, { burst_pumpswap_fetch: true }) === true, 'config aktifkan pumpswap');
const ql = queueLimits({ burst_max_queue: 9999, burst_max_in_flight: 99, burst_fetch_stale_ms: 99999 });
ok(ql.maxQueue === 200 && ql.maxInFlight === 8 && ql.staleMs === 4000, 'antrean di-clamp');
const qd = queueLimits({});
ok(qd.maxQueue === 100 && qd.maxInFlight === 4 && qd.staleMs === 2000, 'antrean default ketat');
console.log('burst-stream ' + n + ' check PASS');

import { parsePumpEvent } from '../src/burst-event.js';
const ev = parsePumpEvent(['Program data: vdt/007mYe7k1lLLhK4zi72HjPmxyttJeSIAaK+a14txo502D4+Fz3H40wUAAAAAYW2GBZgAAAABc5jZze/w+Llip9nTGcBu56FZ6KFbFfmdlV8D8M+RJQwwyBtrAAAAAJ8JRi0QAAAAXuj+pF+lAQCfXSIxCQAAAF5Q7FjOpgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABfAAAAAAAAAHksDgAAAAAADTSKtBujRAVSUFqqFOT0vbH/nBAkRj4EV6jUGQn+8qQeAAAAAAAAANZ5BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEgAAAGJ1eV9leGFjdF9xdW90ZV9pbgAAAAAAAAAAAAAAAAAAAAAAiBMAAAAAAAA8FgcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHH40wUAAAAAnwlGLRAAAACfXSIxCQAAAB4AAAAAAAAA1nkEAAAAAADHiHEaAAAAAAAAAAAAAAAAAAAAAAAAAAA='], 'sig');
ok(ev && ev.mint === 'GQHWDomYL8JUbnFJSg49KemTGF8PAiWQWU4ME9Rypump' && ev.side === 'buy' && Math.abs(ev.sol - 0.097777777) < 1e-9, 'pump event decode');
console.log(`burst-stream event check PASS`);
