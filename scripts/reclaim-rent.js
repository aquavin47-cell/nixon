#!/usr/bin/env node
// Claim manual rent akun token kosong (sesudah sell, transaksi
// terpisah — tidak otomatis, tidak digabung sell).
//
//   node scripts/reclaim-rent.js            # dry-run: daftar saja
//   node scripts/reclaim-rent.js --yes      # kirim closeAccount
//   node scripts/reclaim-rent.js --mint <CA> --yes   # satu mint saja
//
// Private key dibaca dari .env VPS (SOLANA_PRIVATE_KEY), RPC dari
// SOLANA_RPC_URL / HELIUS_API_KEY / publik. Key tidak pernah dilog.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { walletFromEnv } from '../src/live.js';
import { listEmptyTokenAccounts, reclaimRent } from '../src/rent.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
for (const line of (fs.existsSync(path.join(ROOT, '.env'))
  ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : '').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, ''); // .env menang, sama seperti index.js
}

const args = process.argv.slice(2);
const yes = args.includes('--yes');
const mintIdx = args.indexOf('--mint');
const onlyMint = mintIdx >= 0 ? args[mintIdx + 1] : null;

const wallet = walletFromEnv(process.env);
if (!wallet) {
  console.error('SOLANA_PRIVATE_KEY tidak ada/tidak valid di .env — berhenti, tidak ada yang dikirim.');
  process.exit(1);
}
const rpcUrl = process.env.SOLANA_RPC_URL
  || String(process.env.SOLANA_RPC_URLS || '').split(/[,\s]+/).filter(Boolean)[0]
  || (process.env.HELIUS_API_KEY
    ? `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`
    : 'https://api.mainnet-beta.solana.com');

let accounts = await listEmptyTokenAccounts(rpcUrl, wallet.publicKey);
if (onlyMint) accounts = accounts.filter(a => a.mint === onlyMint);
const rentSol = accounts.reduce((a, x) => a + (x.lamports || 0), 0) / 1e9;
console.log(`wallet ${wallet.publicKey}`);
console.log(`akun token kosong: ${accounts.length}, rent kembali ±${rentSol.toFixed(6)} SOL (sebelum fee tx)`);
for (const a of accounts.slice(0, 50))
  console.log(`  ${a.account} mint ${a.mint} rent ${(a.lamports / 1e9).toFixed(6)} SOL`);
if (accounts.length > 50) console.log(`  ... dan ${accounts.length - 50} akun lagi`);
if (!accounts.length) process.exit(0);
if (!yes) {
  console.log('DRY-RUN: tidak ada transaksi dikirim. Jalankan ulang dengan --yes untuk claim.');
  process.exit(0);
}
const sigs = await reclaimRent({ rpcUrl, wallet, accounts });
console.log(`selesai: ${sigs.length} transaksi closeAccount terkirim (terpisah dari sell).`);
