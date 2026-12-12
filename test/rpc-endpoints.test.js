// Endpoint RPC env: SOLANA_RPC_URL Helius harus dipakai stream
// logsSubscribe DAN eksekusi (bug 2026-12-13: stream hanya membaca
// HELIUS_API_KEY, log tetap "endpoint publik"). Tanpa network,
// key contoh palsu.
import assert from 'node:assert';
import { normalizeRpcUrl, redactRpcUrl, rpcUrlsFromEnv, streamEndpointsFromEnv, parseDotEnv } from '../src/rpc-endpoints.js';
import { Executor } from '../src/live.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const FAKE = 'fake-key-1234567890';

// SOLANA_RPC_URL Helius (bentuk dashboard) -> stream wss + http sama
{
  const env = { SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${FAKE}` };
  const eps = streamEndpointsFromEnv(env);
  ok(eps[0].name === 'helius', 'stream endpoint pertama helius dari SOLANA_RPC_URL');
  ok(eps[0].ws === `wss://mainnet.helius-rpc.com/?api-key=${FAKE}`, 'ws diturunkan https->wss, query dipertahankan');
  ok(eps[0].http === env.SOLANA_RPC_URL, 'http stream = SOLANA_RPC_URL');
  ok(!eps[0].label.includes(FAKE) && eps[0].label.includes('api-key=***'), 'label log terredaksi, key tidak bocor');
  ok(eps[1].name === 'solana-public' && eps[2].name === 'publicnode', 'publik+publicnode failover sesudahnya');
  ok(rpcUrlsFromEnv(env)[0] === env.SOLANA_RPC_URL, 'eksekusi rpc pertama SOLANA_RPC_URL');
  const ex = new Executor({ env, fetchFn: async () => { throw new Error('x'); } });
  ok(ex.rpcUrl === env.SOLANA_RPC_URL, 'Executor memakai SOLANA_RPC_URL');
  ok(!ex.readiness().rpc.includes(FAKE), 'readiness rpc terredaksi');
}
// SOLANA_RPC_URL bentuk wss juga diterima, http diturunkan
{
  const eps = streamEndpointsFromEnv({ SOLANA_RPC_URL: `wss://mainnet.helius-rpc.com/?api-key=${FAKE}` });
  ok(eps[0].ws.startsWith('wss://mainnet.helius-rpc.com/'), 'wss dipertahankan');
  ok(eps[0].http === `https://mainnet.helius-rpc.com/?api-key=${FAKE}`, 'http diturunkan wss->https');
}
// Prioritas: SOLANA_RPC_URL > SOLANA_RPC_URLS > HELIUS_API_KEY > publik
{
  const env = { SOLANA_RPC_URL: 'https://a.example/?api-key=x',
    SOLANA_RPC_URLS: 'https://b.example, https://c.example', HELIUS_API_KEY: FAKE };
  ok(rpcUrlsFromEnv(env).join('|') ===
    'https://a.example/?api-key=x|https://b.example|https://c.example|'
    + `https://mainnet.helius-rpc.com/?api-key=${FAKE}|https://api.mainnet-beta.solana.com`,
    'urutan prioritas + dedupe + publik terakhir');
  const onlyKey = streamEndpointsFromEnv({ HELIUS_API_KEY: FAKE });
  ok(onlyKey[0].name === 'helius' && onlyKey[0].ws.includes(FAKE), 'HELIUS_API_KEY saja tetap helius (perilaku lama)');
  const none = streamEndpointsFromEnv({});
  ok(none[0].name === 'solana-public' && none.length === 2, 'tanpa env = publik + publicnode');
  const urlsOnly = streamEndpointsFromEnv({ SOLANA_RPC_URLS: `https://mainnet.helius-rpc.com/?api-key=${FAKE}` });
  ok(urlsOnly[0].name === 'helius', 'SOLANA_RPC_URLS saja juga dipakai stream');
}
// SOLANA_WS_URL override WS endpoint pertama, http tetap
{
  const eps = streamEndpointsFromEnv({
    SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${FAKE}`,
    SOLANA_WS_URL: `wss://atlas-mainnet.helius-rpc.com/?api-key=${FAKE}` });
  ok(eps[0].ws.startsWith('wss://atlas-mainnet.helius-rpc.com/'), 'SOLANA_WS_URL override ws');
  ok(eps[0].http.startsWith('https://mainnet.helius-rpc.com/'), 'http tidak ikut override');
  ok(!eps[0].label.includes(FAKE), 'label override terredaksi');
}
// Redaksi: userinfo, query kredensial, segmen path mirip key
{
  ok(redactRpcUrl(`https://user:pass@rpc.example/?api-key=${FAKE}&x=1`)
    === 'https://rpc.example/?api-key=***&x=1', 'userinfo+api-key terredaksi');
  ok(!redactRpcUrl('https://rpc.example/abcdefghijklmnopqrstuvwxyz0123456789')
    .includes('abcdefghijklmnopqrstuvwxyz'), 'segmen path panjang terredaksi');
  ok(redactRpcUrl('bukan url') === '(url tidak valid)', 'url rusak aman dilog');
  ok(normalizeRpcUrl('') === null && normalizeRpcUrl('ftp://x.example') === null,
    'kosong/skema asing ditolak');
  ok(rpcUrlsFromEnv({ SOLANA_RPC_URL: '  "https://mainnet.helius-rpc.com/?api-key=' + FAKE + '" ' })[0]
    .includes(FAKE), 'kutip/spasi di nilai env dibersihkan');
}
// Parser .env: export, spasi, CRLF, kutip, nama berangka
{
  const env = parseDotEnv([
    `export SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=${FAKE}`,
    'DRY_RUN = false',
    'SOLANA_PRIVATE_KEY="abc"',
    '# komentar',
    'BURST_PUMPSWAP_LOG=1',
  ].join('\r\n'));
  ok(env.SOLANA_RPC_URL.includes(FAKE), 'export KEY= terbaca');
  ok(env.DRY_RUN === 'false' && env.SOLANA_PRIVATE_KEY === 'abc', 'spasi/kutip/CRLF bersih');
  ok(streamEndpointsFromEnv(env)[0].name === 'helius', '.env hasil parse -> stream helius');
}
console.log(`rpc-endpoints.test PASS ${n} check`);
