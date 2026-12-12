// Test decoder PumpSwap + math quote + preview dry-run (sintetis,
// layout IDL pump_amm / pump-swap-sdk tests/swap_math.rs).
import assert from 'node:assert';
import { parsePumpSwapEvent, parseCreatePoolEvent, parsePoolAccount,
  PoolMintCache, feeOn, quoteSell, quoteBuyExactQuoteIn,
  marketCapLamports, effectiveQuoteReserves, bondingCurveQuote,
  dryRunPreview, WSOL_MINT } from '../src/pumpswap.js';

let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const disc = { buy: [103,244,82,31,44,245,119,119], sell: [62,47,55,10,165,3,220,42],
  createPool: [177,49,12,210,160,118,167,116] };
const pkBytes = seed => Buffer.alloc(32, seed);
function eventBuf(side, { ixName = 'buy_exact_quote_in' } = {}) {
  const tail = side === 'buy' ? 405 + ixName.length + 80 : 440;
  const b = Buffer.alloc(Math.max(440, tail));
  Buffer.from(disc[side]).copy(b, 0);
  b.writeBigInt64LE(1700000000n, 8);
  b.writeBigUInt64LE(5000000000n, 16);        // base 5.000 token
  b.writeBigUInt64LE(200000000000000n, 48);   // pool base reserves
  b.writeBigUInt64LE(50000000000n, 56);       // pool quote 50 SOL
  b.writeBigUInt64LE(1200000000n, 64);        // quote amount
  b.writeBigUInt64LE(20n, 72); b.writeBigUInt64LE(2400000n, 80);
  b.writeBigUInt64LE(5n, 88); b.writeBigUInt64LE(600000n, 96);
  b.writeBigUInt64LE(1250000000n, 112);       // user quote 1,25 SOL
  pkBytes(7).copy(b, 120);                    // pool
  pkBytes(9).copy(b, 152);                    // user
  pkBytes(11).copy(b, 312);                   // coin creator
  b.writeBigUInt64LE(75n, 344); b.writeBigUInt64LE(9000000n, 352);
  if (side === 'sell') {
    b.writeBigInt64LE(-5000000000n, 392);     // virtual i128 negatif (lo)
    b.writeBigInt64LE(-1n, 400);
    b.writeBigUInt64LE(1000000000000000n, 409);
  } else {
    b.writeUInt32LE(ixName.length, 401);
    b.write(ixName, 405);
    const t = 405 + ixName.length;
    b.writeBigInt64LE(17584505288n, t + 32);  // virtual positif
    b.writeBigUInt64LE(1000000000000000n, t + 49);
  }
  return 'Program data: ' + b.toString('base64');
}
const buy = parsePumpSwapEvent([eventBuf('buy')], 'sig1');
ok(buy.side === 'buy' && buy.tokens === 5000 && buy.sol === 1.25, 'buy decode');
ok(buy.priceSol === 0.00025 && buy.feeBps.lp === 20 && buy.feeBps.creator === 75, 'buy price/fee bps');
ok(buy.virtualQuoteReserves === 17584505288n && buy.ixName === 'buy_exact_quote_in', 'buy virtual/ix');
ok(buy.pool && buy.owner && buy.pool !== buy.owner, 'buy pool/user');
const sell = parsePumpSwapEvent([eventBuf('sell')], 'sig2');
ok(sell.side === 'sell' && sell.virtualQuoteReserves === -5000000000n, 'sell virtual negatif');
ok(parsePumpSwapEvent(['Program data: aGVsbG8=']) === null, 'discriminator asing ditolak');
ok(parsePumpSwapEvent([]) === null, 'log kosong null');

// CreatePoolEvent -> cache pool->mint
const cp = Buffer.alloc(260);
Buffer.from(disc.createPool).copy(cp, 0);
pkBytes(3).copy(cp, 18); pkBytes(21).copy(cp, 50);
Buffer.from([0x69,0x9a,0x3b,0x64,0x86,0x75,0xf5,0x21,0x63,0x91,0xca,0x64,0x4c,0xa1,0x71,0x97,0xda,0xc7,0x39,0x83,0xc1,0xdd,0xdb,0x69,0x91,0x3c,0xcb,0xbf,0x5a,0xcd,0x58,0x01]).copy(cp, 82); // WSOL-ish bytes, hanya cek terbaca
cp[114] = 6; cp[115] = 9; pkBytes(7).copy(cp, 173);
const created = parseCreatePoolEvent(['Program data: ' + cp.toString('base64')]);
ok(created.pool === buy.pool && created.baseDecimals === 6 && created.quoteDecimals === 9, 'create pool decode');
const cache = new PoolMintCache(2);
cache.set(created.pool, created); cache.set('p2', { baseMint: 'm2' }); cache.set('p3', { baseMint: 'm3' });
ok(cache.size === 2 && cache.get(created.pool) === null && cache.get('p3').baseMint === 'm3', 'cache cap evict');

// Akun Pool
const poolAcct = Buffer.alloc(301);
pkBytes(21).copy(poolAcct, 43); pkBytes(22).copy(poolAcct, 75);
poolAcct.writeBigInt64LE(123n, 245);
const pa = parsePoolAccount(poolAcct);
ok(pa.baseMint === created.baseMint && pa.virtualQuoteReserves === 123n, 'pool account decode');
ok(parsePoolAccount(Buffer.alloc(10)) === null, 'pool account pendek null');

// Math: fee per komponen ceil, quote sell/buy, MC, effective reserves
ok(feeOn(1000000n, { lp: 20, protocol: 5, creator: 75 }) === 2000n + 500n + 7500n, 'feeOn komponen');
ok(feeOn(3n, { lp: 20 }) === 1n, 'feeOn ceil');
const qs = quoteSell(5000000000n, 200000000000000n, 50000000000n, { lp: 20, protocol: 5, creator: 75 });
ok(qs.grossAmountOut > qs.amountOut && qs.fee > 0n && qs.minAmountOut === qs.amountOut, 'quoteSell');
const qb = quoteBuyExactQuoteIn(100000000n, 200000000000000n, 50000000000n, { lp: 20, protocol: 5, creator: 75 }, 10);
ok(qb.amountOut > 0n && qb.fee > 0n && qb.minAmountOut < qb.amountOut, 'quoteBuyExactQuoteIn');
ok(marketCapLamports(1000000000000000n, 200000000000000n, 50000000000n) === 250000000000n, 'MC lamports');
ok(effectiveQuoteReserves(50000000000n, -5000000000n) === 45000000000n, 'effective reserves negatif');
ok(effectiveQuoteReserves(10n, -20n) === 0n, 'effective reserves clamp 0');

// Bonding curve awal: harga ~30 SOL / 1,073 miliar token, MC ~27,96 SOL
const bc = bondingCurveQuote({});
ok(Math.abs(bc.mcSol - 27.96) < 0.1 && bc.curveProgress === null, 'bonding MC awal');
ok(Math.abs(bondingCurveQuote({ realTokenRaw: 396550000000000n }).curveProgress - 0.5) < 0.001, 'curve progress');

// Preview dry-run: reserves -> math program; tanpa reserves -> spot berlabel
const prev = dryRunPreview({ sizeSol: 0.1, poolBaseReservesRaw: 200000000000000n,
  poolQuoteReservesRaw: 50000000000n, feeBps: { lp: 20, protocol: 5, creator: 75 }, slippagePct: 15 });
ok(prev.simulated && prev.previewModel.includes('constant_product') && prev.expectedTokens > 0
  && prev.minTokensOut < prev.expectedTokens && prev.feeSol > 0, 'preview reserves');
const spot = dryRunPreview({ sizeSol: 0.1, priceSol: 0.00025 });
ok(spot.previewModel === 'spot_price_no_reserves' && spot.expectedTokens === 400, 'preview spot');
ok(WSOL_MINT.startsWith('So111'), 'wsol mint');

console.log(`pumpswap.test PASS ${n} check`);
