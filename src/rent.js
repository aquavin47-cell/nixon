// Reclaim rent akun token KOSONG — MANUAL saja (keputusan user
// 2026-12-12/13): perintah terpisah sesudah sell, TIDAK otomatis dan
// TIDAK digabung ke transaksi sell. Menutup akun token bersaldo 0
// (closeAccount SPL Token / Token-2022, instruksi 9) mengembalikan
// rent ±0,002 SOL per akun ke wallet. Akun bersaldo >0 tidak pernah
// disentuh. Script CLI: scripts/reclaim-rent.js (default dry-run,
// kirim hanya dengan --yes).
import { base58 } from './burst-event.js';
import { base58Decode, signSerializedTx } from './live.js';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const CLOSE_ACCOUNT_IX = 9;

function compactU16(n) {
  const out = [];
  let v = n;
  for (;;) { const b = v & 0x7f; v >>= 7; if (v) out.push(b | 0x80); else { out.push(b); break; } }
  return Buffer.from(out);
}

// Saring akun token kosong dari hasil getTokenAccountsByOwner
// (jsonParsed). Hanya amount mentah persis "0"; saldo >0 dilewati.
export function emptyTokenAccounts(rpcValue, programId) {
  const out = [];
  for (const item of rpcValue || []) {
    const info = item?.account?.data?.parsed?.info;
    const amount = info?.tokenAmount?.amount;
    // Akun frozen tidak bisa di-close; satu akun frozen menggagalkan
    // seluruh batch tx, jadi lewati.
    if (!item?.pubkey || amount !== '0' || info.state === 'frozen') continue;
    out.push({
      account: item.pubkey, mint: info.mint || null, programId,
      lamports: item.account.lamports ?? 0,
    });
  }
  return out;
}

// Bangun transaksi legacy closeAccount untuk sekelompok akun kosong
// (boleh campur Token + Token-2022), rent kembali ke owner.
// Mengembalikan bytes transaksi BELUM ditandatangani (placeholder
// signature) supaya bisa diuji/ditandatangani lokal signSerializedTx.
export function buildCloseRentTx({ owner, accounts, blockhash }) {
  if (!accounts?.length) throw new Error('tidak ada akun kosong');
  const ownerBytes = base58Decode(owner);
  const keys = [ownerBytes]; // signer + fee payer + tujuan rent
  const keyIndex = new Map([[owner, 0]]);
  const addKey = (pubkey, readonly) => {
    if (!keyIndex.has(pubkey)) { keyIndex.set(pubkey, keys.length); keys.push(base58Decode(pubkey)); }
    return keyIndex.get(pubkey);
  };
  // Akun token writable dulu, program readonly terakhir (header hitung).
  const accountIdx = accounts.map(a => addKey(a.account));
  const programIdx = new Map();
  for (const a of accounts)
    if (!programIdx.has(a.programId)) programIdx.set(a.programId, addKey(a.programId, true));
  const readonlyUnsigned = programIdx.size;
  const instructions = accounts.map((a, i) => Buffer.concat([
    Buffer.from([programIdx.get(a.programId)]),
    compactU16(3),
    Buffer.from([accountIdx[i], 0, 0]), // akun, tujuan rent=owner, authority=owner
    compactU16(1),
    Buffer.from([CLOSE_ACCOUNT_IX]),
  ]));
  const message = Buffer.concat([
    Buffer.from([1, 0, readonlyUnsigned]), // 1 signer, 0 readonly signed
    compactU16(keys.length), ...keys,
    base58Decode(blockhash),
    compactU16(instructions.length), ...instructions,
  ]);
  return Buffer.concat([compactU16(1), Buffer.alloc(64), message]);
}

export async function rpcCall(rpcUrl, method, params, fetchFn = fetch) {
  const r = await fetchFn(rpcUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json();
  if (j.error) throw new Error(`rpc ${method}: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}

// Ambil semua akun token kosong owner (Token + Token-2022).
export async function listEmptyTokenAccounts(rpcUrl, owner, fetchFn = fetch) {
  const out = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const res = await rpcCall(rpcUrl, 'getTokenAccountsByOwner',
      [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }], fetchFn);
    out.push(...emptyTokenAccounts(res?.value, programId));
  }
  return out;
}

// Kirim closeAccount berkelompok (maks per tx dibatasi ukuran):
// transaksi TERPISAH dari sell, hanya dipanggil perintah manual.
export async function reclaimRent({ rpcUrl, wallet, accounts, batchSize = 15, fetchFn = fetch, log = console.log }) {
  const signatures = [];
  for (let i = 0; i < accounts.length; i += batchSize) {
    const batch = accounts.slice(i, i + batchSize);
    const bh = await rpcCall(rpcUrl, 'getLatestBlockhash', [{ commitment: 'confirmed' }], fetchFn);
    const unsigned = buildCloseRentTx({
      owner: wallet.publicKey, accounts: batch, blockhash: bh.value.blockhash,
    });
    const signed = signSerializedTx(unsigned, wallet);
    const sig = await rpcCall(rpcUrl, 'sendTransaction',
      [signed.toString('base64'), { encoding: 'base64', skipPreflight: false, maxRetries: 3 }], fetchFn);
    signatures.push(sig);
    const rentSol = batch.reduce((a, x) => a + (x.lamports || 0), 0) / 1e9;
    // Konfirmasi on-chain: terkirim belum berarti rent kembali.
    let status = 'timeout';
    for (let i = 0; i < 20 && status === 'timeout'; i++) {
      const res = await rpcCall(rpcUrl, 'getSignatureStatuses',
        [[sig], { searchTransactionHistory: true }], fetchFn).catch(() => null);
      const st = res?.value?.[0];
      if (st?.err) status = `gagal ${JSON.stringify(st.err)}`;
      else if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized'))
        status = 'confirmed';
      else await new Promise(r => setTimeout(r, 700));
    }
    log(`close ${batch.length} akun kosong, rent ±${rentSol.toFixed(6)} SOL, tx ${sig} (${status})`);
    if (status !== 'confirmed') throw new Error(`closeAccount belum confirmed: ${status} tx ${sig}`);
  }
  return signatures;
}

export { base58 };
