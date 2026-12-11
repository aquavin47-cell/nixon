// Dekode event trade pump.fun langsung dari "Program data:" di log.
// Layout terverifikasi dari sampel live 2026-12-11 vs getTransaction:
// discriminator 8B | mint pubkey @8 | solAmount u64 lamports @40 |
// tokenAmount u64 (6 desimal) @48 | isBuy u8 @56 | user pubkey @57.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(buf) {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s || '1';
}
const PUMP_TRADE_DISC = 'bddb7fd34ee661ee';

export function parsePumpEvent(logs = [], signature = null) {
  for (const line of logs) {
    if (!line.startsWith('Program data: ')) continue;
    let b;
    try { b = Buffer.from(line.slice(14), 'base64'); } catch { continue; }
    if (b.length < 89 || b.subarray(0, 8).toString('hex') !== PUMP_TRADE_DISC) continue;
    const sol = Number(b.readBigUInt64LE(40)) / 1e9;
    const tokens = Number(b.readBigUInt64LE(48)) / 1e6;
    if (!sol || !tokens) continue;
    return {
      mint: base58(b.subarray(8, 40)),
      owner: base58(b.subarray(57, 89)),
      side: b[56] ? 'buy' : 'sell',
      sol, tokens, priceSol: sol / tokens,
      slot: null, blockTime: null, signature, source: 'pump-event',
    };
  }
  return null;
}
