// nixon/src/mock.js — feed sintetis untuk mode DEMO / smoke test.
// Skenario (harga dalam USD, 1 candle = 1 menit, waktu virtual, langkah demo 30 detik):
//   MOMTS    : lolos filter -> naik 5m +25% -> ENTRY -> datar -> TIME-STOP 60 dtk
//   RUNNER   : lolos filter -> naik 5m +25% -> ENTRY -> +18% di 60 dtk -> DIPERPANJANG -> TIME-STOP 600 dtk
//   FASTEXIT : lolos filter -> naik 5m +20% -> ENTRY -> lonjak +45% di menit pertama
//              setelah entry -> FAST-EXIT (di tick +30 dtk via high candle itu)
//   BIGTIER  : lolos filter -> naik pelan +8% lalu spike ke +45% dalam 5 mnt
//              (naik 1j +45% saat trigger pertama tembak) -> ENTRY size BESAR 0,2 SOL
//              -> TIME-STOP 60 dtk
//   YOUNG    : umur 10 mnt -> DITOLAK filter (min 15 mnt)
//   BIGMC    : token pump MC $60.000 -> DITOLAK filter (maks $48.000)
//   SMALLPUMP: naik 5m cuma +10% -> TIDAK ENTRY
// Tidak ada network, tidak ada uang — murni simulasi candle.
const MIN = 60_000;
const BASE_T = Date.now() - 400 * MIN; // mulai 400 menit lalu (waktu virtual)

function fakeId(prefix) {
  return (prefix + '1'.repeat(44)).slice(0, 44);
}

// Mint token pump: 44 karakter, berakhiran 'pump' (dipakai filter MC pump).
function fakePumpMint(prefix) {
  return (prefix + '1'.repeat(44)).slice(0, 40) + 'pump';
}

// segments: [{ minutes, from, to, vol }] — close bergerak linear dari->ke.
export function buildCandles(segments) {
  const candles = [];
  let t = BASE_T;
  let prevClose = segments[0].from;
  for (const seg of segments) {
    for (let i = 0; i < seg.minutes; i++) {
      const frac = (i + 1) / seg.minutes;
      const close = seg.from + (seg.to - seg.from) * frac;
      const open = prevClose;
      candles.push({
        t,
        o: open,
        h: Math.max(open, close) * 1.001,
        l: Math.min(open, close) * 0.999,
        c: close,
        v: seg.vol,
      });
      prevClose = close;
      t += MIN;
    }
  }
  return candles;
}

// Alasan exit PERTAMA per skenario (re-entry setelah exit pertama mungkin terjadi
// dan itu perilaku yang sah — wallet juga re-entry sampai 9x per mint).
export const DEMO_EXPECTED = {
  MOMTS: 'time_stop',
  RUNNER: 'time_stop',
  FASTEXIT: 'fast_exit',
  BIGTIER: 'time_stop',
  YOUNG: 'rejected',
  BIGMC: 'rejected',
  SMALLPUMP: 'no_entry',
};

// Ukuran entry PERTAMA yang diharapkan (tier size).
export const DEMO_EXPECTED_SIZE = {
  MOMTS: 0.1,
  RUNNER: 0.1,
  FASTEXIT: 0.1,
  BIGTIER: 0.2,
};

// Hold minimum (ms) yang diharapkan pada exit pertama.
export const DEMO_EXPECTED_HOLD_MIN_MS = {
  RUNNER: 590_000,
};

export function createMockFeed() {
  const tokens = [
    {
      mint: fakePumpMint('MOMTS'),
      symbol: 'MOMTS',
      poolAddress: fakeId('POOLMT'),
      venue: 'pumpswap',
      isPump: true,
      mcUsd: 12000,
      ageHours: 48,
      priceUsd: 1.0,
      candles: buildCandles([
        { minutes: 60, from: 1.0, to: 1.0, vol: 10 },
        { minutes: 5, from: 1.0, to: 1.25, vol: 30 },
        { minutes: 5, from: 1.25, to: 1.25, vol: 10 },
      ]),
    },
    {
      mint: fakePumpMint('RUNNER'),
      symbol: 'RUNNER',
      poolAddress: fakeId('POOLRN'),
      venue: 'pumpswap',
      isPump: true,
      mcUsd: 15000,
      ageHours: 72,
      priceUsd: 1.0,
      candles: buildCandles([
        { minutes: 60, from: 1.0, to: 1.0, vol: 10 },
        { minutes: 5, from: 1.0, to: 1.25, vol: 30 },
        { minutes: 1, from: 1.25, to: 1.475, vol: 12 }, // +18% di menit ke-60 -> runner
        { minutes: 10, from: 1.475, to: 1.475, vol: 10 },
      ]),
    },
    {
      mint: fakePumpMint('FASTEXIT'),
      symbol: 'FASTEXIT',
      poolAddress: fakeId('POOLFX'),
      venue: 'pumpfun',
      isPump: true,
      mcUsd: 12000,
      ageHours: 36,
      priceUsd: 1.0,
      candles: buildCandles([
        { minutes: 60, from: 1.0, to: 1.0, vol: 10 },
        { minutes: 4, from: 1.0, to: 1.2, vol: 30 }, // naik 5m mencapai +20% di tutup menit ke-4
        { minutes: 1, from: 1.2, to: 1.74, vol: 40 }, // +45% di menit pertama setelah entry
        { minutes: 5, from: 1.74, to: 1.74, vol: 10 },
      ]),
    },
    {
      mint: fakePumpMint('BIGTIER'),
      symbol: 'BIGTIER',
      poolAddress: fakeId('POOLBT'),
      venue: 'pumpswap',
      isPump: true,
      mcUsd: 20000,
      ageHours: 100,
      priceUsd: 1.0,
      candles: buildCandles([
        { minutes: 60, from: 1.0, to: 1.0, vol: 10 },
        { minutes: 4, from: 1.0, to: 1.08, vol: 30 }, // +8% saja — trigger belum tembak
        { minutes: 1, from: 1.08, to: 1.45, vol: 30 }, // spike ke +45% (5m dan 1j) -> entry BESAR
        { minutes: 5, from: 1.45, to: 1.45, vol: 10 },
      ]),
    },
    {
      mint: fakePumpMint('YOUNG'),
      symbol: 'YOUNG',
      poolAddress: fakeId('POOLYG'),
      venue: 'pumpswap',
      isPump: true,
      mcUsd: 12000,
      ageHours: 0.17, // 10 mnt < 15 mnt -> ditolak
      priceUsd: 1.0,
      candles: buildCandles([
        { minutes: 60, from: 1.0, to: 1.0, vol: 10 },
        { minutes: 5, from: 1.0, to: 1.25, vol: 30 },
      ]),
    },
    {
      mint: fakePumpMint('BIGMC'),
      symbol: 'BIGMC',
      poolAddress: fakeId('POOLBG'),
      venue: 'pumpswap',
      isPump: true,
      mcUsd: 60000, // > $48.000 -> ditolak
      ageHours: 48,
      priceUsd: 5.0,
      candles: buildCandles([
        { minutes: 60, from: 5.0, to: 5.0, vol: 10 },
        { minutes: 5, from: 5.0, to: 6.25, vol: 30 },
      ]),
    },
    {
      mint: fakeId('SMALLPUMP'),
      symbol: 'SMALLPUMP',
      poolAddress: fakeId('POOLSD'),
      venue: 'pumpswap',
      isPump: false,
      mcUsd: 12000,
      ageHours: 48,
      priceUsd: 1.0,
      candles: buildCandles([
        { minutes: 60, from: 1.0, to: 1.0, vol: 10 },
        { minutes: 5, from: 1.0, to: 1.1, vol: 30 }, // naik cuma +10%
        { minutes: 5, from: 1.1, to: 1.1, vol: 10 },
      ]),
    },
  ];
  return { tokens, solUsd: 65, maxLen: Math.max(...tokens.map((t) => t.candles.length)) };
}
