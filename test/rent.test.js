// Test reclaim rent manual: saring akun kosong, bangun tx
// closeAccount, tanda tangan lokal. Tanpa network/key sungguhan.
import assert from 'node:assert';
import crypto from 'node:crypto';
import { base58 } from '../src/burst-event.js';
import { walletFromEnv, signSerializedTx, base58Decode } from '../src/live.js';
import {
  TOKEN_PROGRAM, TOKEN_2022_PROGRAM, CLOSE_ACCOUNT_IX,
  emptyTokenAccounts, buildCloseRentTx, listEmptyTokenAccounts, reclaimRent,
} from '../src/rent.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const fakePubkey = () => base58(crypto.randomBytes(32));

// Saring: hanya amount persis "0"
{
  const value = [
    { pubkey: 'AkunKosong', account: { lamports: 2039280, data: { parsed: { info: { mint: 'MintA', tokenAmount: { amount: '0' } } } } } },
    { pubkey: 'AkunIsi', account: { lamports: 2039280, data: { parsed: { info: { mint: 'MintB', tokenAmount: { amount: '123' } } } } } },
    { pubkey: 'AkunRusak', account: { lamports: 0, data: { parsed: { info: {} } } } },
  ];
  const out = emptyTokenAccounts(value, TOKEN_PROGRAM);
  ok(out.length === 1 && out[0].account === 'AkunKosong' && out[0].lamports === 2039280,
    'hanya akun saldo 0 yang di-claim, saldo >0 tidak disentuh');
}

// Bangun + tandatangani tx closeAccount campur Token/Token-2022
{
  const wallet = walletFromEnv({ SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]) });
  const accounts = [
    { account: fakePubkey(), mint: fakePubkey(), programId: TOKEN_PROGRAM, lamports: 2039280 },
    { account: fakePubkey(), mint: fakePubkey(), programId: TOKEN_2022_PROGRAM, lamports: 2039280 },
  ];
  const unsigned = buildCloseRentTx({ owner: wallet.publicKey, accounts, blockhash: fakePubkey() });
  ok(unsigned.length < 1232, 'tx di bawah batas ukuran');
  // Parse balik: 1 signature, header, keys, blockhash, 2 instruksi ix=9
  let off = 1 + 64;
  ok(unsigned[off] === 1 && unsigned[off + 1] === 0 && unsigned[off + 2] === 2,
    'header: 1 signer, 2 program readonly');
  off += 3;
  const keyCount = unsigned[off++];
  ok(keyCount === 5, 'keys: owner + 2 akun + 2 program');
  ok(unsigned.subarray(off, off + 32).equals(wallet.pubkeyBytes), 'key pertama = owner/fee payer');
  off += keyCount * 32 + 32; // keys + blockhash
  const ixCount = unsigned[off++];
  ok(ixCount === 2, '2 instruksi closeAccount');
  for (let i = 0; i < ixCount; i++) {
    const progIdx = unsigned[off++];
    const acctCount = unsigned[off++];
    const accts = [...unsigned.subarray(off, off + acctCount)]; off += acctCount;
    const dataLen = unsigned[off++];
    const data = [...unsigned.subarray(off, off + dataLen)]; off += dataLen;
    ok(progIdx >= 3 && acctCount === 3 && accts[1] === 0 && accts[2] === 0,
      'tujuan rent + authority = owner');
    ok(dataLen === 1 && data[0] === CLOSE_ACCOUNT_IX, 'instruksi CloseAccount (9)');
  }
  ok(off === unsigned.length, 'serialisasi pas, tanpa byte sisa');
  const signed = signSerializedTx(unsigned, wallet);
  const msg = signed.subarray(65);
  const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: wallet.pubkeyBytes.toString('base64url') }, format: 'jwk' });
  ok(crypto.verify(null, msg, pub, signed.subarray(1, 65)), 'signature owner valid');
  assert.throws(() => buildCloseRentTx({ owner: wallet.publicKey, accounts: [], blockhash: fakePubkey() }));
  n++;
}

// listEmptyTokenAccounts + reclaimRent dengan RPC mock
{
  const wallet = walletFromEnv({ SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]) });
  const emptyAcct = fakePubkey();
  const calls = [];
  const fetchFn = async (url, opts) => {
    const body = JSON.parse(opts.body); calls.push(body.method);
    const result = body.method === 'getTokenAccountsByOwner'
      ? { value: body.params[1].programId === TOKEN_PROGRAM
          ? [{ pubkey: emptyAcct, account: { lamports: 2039280, data: { parsed: { info: { mint: 'MintA', tokenAmount: { amount: '0' } } } } } }]
          : [] }
      : body.method === 'getLatestBlockhash'
        ? { value: { blockhash: fakePubkey() } }
        : body.method === 'getSignatureStatuses'
          ? { value: [{ confirmationStatus: 'confirmed', err: null }] }
          : 'SignatureMock111';
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  const accounts = await listEmptyTokenAccounts('https://rpc.example', wallet.publicKey, fetchFn);
  ok(accounts.length === 1 && accounts[0].account === emptyAcct, 'list akun kosong kedua program');
  const logs = [];
  const sigs = await reclaimRent({ rpcUrl: 'https://rpc.example', wallet, accounts, fetchFn, log: s => logs.push(s) });
  ok(sigs.length === 1 && calls.includes('sendTransaction'), 'claim terkirim 1 tx terpisah');
  ok(/rent ±0\.002039 SOL/.test(logs[0]), 'log rent kembali');
}
console.log(`rent.test PASS ${n} check`);
