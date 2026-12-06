// nixon/src/mock.js — feed sintetis mode DEMO / smoke test play support.
// Harga dinyatakan dalam MC ribu USD (priceUsd = MC / 1e9, supply 1e9).
// Skenario:
//   SUPWIN   : support $28K disentuh 2x + pantulan, harga kembali dekat
//              support -> ENTRY -> naik +45% -> TP1 parsial -> TP2 tutup
//   SUPBREAK : formasi sama -> ENTRY -> harga jebol support -> SUPPORT_BREAK
//   SUPTIME  : formasi sama -> ENTRY -> datar 130 mnt -> TIME_STOP
//   NOSUP    : naik terus tanpa lantai -> TIDAK ENTRY
//   CHASE    : support ada tapi harga jauh di atasnya -> TIDAK ENTRY
//   YOUNG    : umur 10 mnt -> DITOLAK filter (min 30 mnt)
//   BIGMC    : MC $60K -> DITOLAK filter (band $20-50K)
//   SUPPS    : formasi sama di PumpSwap MC $28K -> ENTRY -> TP2 (kolam B)
//   BIGPS    : PumpSwap MC $60K -> DITOLAK filter (band B $20-50K)
const MIN = 60_000;
const BASE_T = Date.now() - 400 * MIN;

function fakeId(prefix) {
  return (prefix + '1'.repeat(44)).slice(0, 44);
}
function fakePumpMint(prefix) {
  return (prefix + '1'.repeat(44)).slice(0, 40) + 'pump';
}

// segments: [{ minutes, from, to, vol }] — from/to dalam MC ribu USD.
export function buildCandles(segments) {
  const candles = [];
  let t = BASE_T;
  let prevClose = segments[0].from / 1e6;
  for (const seg of segments) {
    for (let i = 0; i < seg.minutes; i++) {
      const frac = (i + 1) / seg.minutes;
      const close = (seg.from + (seg.to - seg.from) * frac) / 1e6;
      const open = prevClose;
      candles.push({
        t,
        o: open,
        h: Math.max(open, close) * 1.001,
        l: Math.min(open, close) * 0.999,
        c: close,
        v: seg.vol ?? 100,
      });
      prevClose = close;
      t += MIN;
    }
  }
  return candles;
}

// Formasi support $28K: turun-sentuh, pantul, turun-sentuh, pantul,
// kembali mendekati support dengan candle hijau -> siap entry ~$28,8K.
const SUPPORT_FORMATION = [
  { minutes: 20, from: 34, to: 28 },
  { minutes: 15, from: 28, to: 34 },
  { minutes: 20, from: 34, to: 28 },
  { minutes: 15, from: 28, to: 33 },
  { minutes: 15, from: 33, to: 28.6 },
  { minutes: 3, from: 28.6, to: 28.9 },
];

export const DEMO_EXPECTED = {
  SUPWIN: 'take_profit_2',
  SUPBREAK: 'support_break',
  SUPTIME: 'time_stop',
  NOSUP: 'no_entry',
  CHASE: 'no_entry',
  YOUNG: 'rejected',
  BIGMC: 'rejected',
  SUPPS: 'take_profit_2',
  BIGPS: 'rejected',
};

export const DEMO_EXPECTED_PARTIAL = {
  SUPWIN: 'take_profit_1',
};

function tok(symbol, over, segments) {
  return {
    mint: fakePumpMint(symbol),
    symbol,
    poolAddress: fakeId('POOL' + symbol),
    venue: 'pumpfun',
    isPump: true,
    mcUsd: 30000,
    ageHours: 48,
    liquidityUsd: 0,
    volumeH1: 5000,
    priceUsd: segments[0].from / 1e6,
    candles: buildCandles(segments),
    ...over,
  };
}

export function createMockFeed() {
  const tokens = [
    tok('SUPWIN', {}, [
      ...SUPPORT_FORMATION,
      { minutes: 20, from: 28.9, to: 42.5 },
      { minutes: 5, from: 42.5, to: 42.5 },
    ]),
    tok('SUPBREAK', {}, [
      ...SUPPORT_FORMATION,
      { minutes: 10, from: 28.9, to: 24 },
      { minutes: 5, from: 24, to: 24 },
    ]),
    tok('SUPTIME', {}, [
      ...SUPPORT_FORMATION,
      { minutes: 135, from: 28.9, to: 29.5 },
    ]),
    tok('NOSUP', {}, [
      { minutes: 90, from: 22, to: 40 },
      { minutes: 5, from: 40, to: 40 },
    ]),
    tok('CHASE', {}, [
      { minutes: 20, from: 34, to: 28 },
      { minutes: 15, from: 28, to: 34 },
      { minutes: 20, from: 34, to: 28 },
      { minutes: 15, from: 28, to: 38 },
      { minutes: 20, from: 38, to: 38 },
    ]),
    tok('YOUNG', { ageHours: 0.17 }, [...SUPPORT_FORMATION]),
    tok('BIGMC', { mcUsd: 60000 }, [...SUPPORT_FORMATION]),
    tok('SUPPS', { venue: 'pumpswap' }, [
      { minutes: 40, from: 30, to: 30 },
      ...SUPPORT_FORMATION,
      { minutes: 20, from: 28.9, to: 42.5 },
      { minutes: 5, from: 42.5, to: 42.5 },
    ]),
    tok('BIGPS', { venue: 'pumpswap', mcUsd: 60000 }, [...SUPPORT_FORMATION]),
  ];
  return { tokens, solUsd: 65, maxLen: Math.max(...tokens.map((t) => t.candles.length)) };
}
