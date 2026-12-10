// Repair paper: invalidasi satu trade rusak data (mis. trade #4
// Snowball 2026-12-10, harga entry live rusak skala -> PnL karangan
// +101.424 SOL) TANPA menghapus riwayat mentah.
//
// Cara kerja aman:
// - Dry-run default: hanya mencetak rencana, tidak menulis apa pun.
// - --apply: backup data/pullback-positions.json ke .bak-<ts>,
//   append event correction ke data/pullback-trades.jsonl (baris
//   entry/exit asli tetap ada untuk audit; statistik mengecualikan
//   posisi yang diinvalidasi), kas disesuaikan -pnlSol exit agar
//   kembali seperti trade itu tidak pernah terjadi, posisi terbuka
//   (bila masih ada) dibuang dan entryCost-nya dikembalikan.
// - Idempoten: posisi yang sudah punya correction ditolak.
// - Wajib berhenti bot dulu (pm2 stop nixon) agar tidak tabrakan
//   tulis dengan exit-watch; script menolak --apply bila file
//   posisi berubah di tengah jalan (cek mtime sederhana tidak
//   cukup — operator yang memastikan bot berhenti).
//
// Pakai:
//   node src/repair-paper.js --position 4 --reason "harga entry rusak skala"
//   node src/repair-paper.js --position 4 --reason "..." --apply
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planInvalidation } from './pullback.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const POSITIONS_FILE = path.join(ROOT, 'data', 'pullback-positions.json');
const TRADES_FILE = path.join(ROOT, 'data', 'pullback-trades.jsonl');

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const positionId = Number(argVal('--position'));
const reason = argVal('--reason') || 'data harga tidak waras';
const apply = args.includes('--apply');
if (!Number.isInteger(positionId) || positionId <= 0) {
  console.error('wajib: --position <id> [--reason "..."] [--apply]');
  process.exit(2);
}
const book = JSON.parse(fs.readFileSync(POSITIONS_FILE, 'utf8'));
const trades = fs.readFileSync(TRADES_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const plan = planInvalidation(trades, book, positionId, cfg);
if (!plan.ok) { console.error(`[repair] ditolak: ${plan.reason}`); process.exit(1); }

console.log(`[repair] posisi ${plan.positionId} ${plan.name} (${plan.symbol}) CA ${plan.mint}`);
console.log(`[repair] alasan: ${reason}`);
console.log(`[repair] kas ${plan.cashBeforeSol.toFixed(4)} -> ${plan.cashAfterSol.toFixed(4)} SOL (penyesuaian ${plan.cashAdjustmentSol >= 0 ? '+' : ''}${plan.cashAdjustmentSol.toFixed(4)})`);
if (plan.exitPnlSol != null) console.log(`[repair] PnL exit yang dibalik: ${plan.exitPnlSol.toFixed(4)} SOL`);
if (plan.removeOpenPosition) console.log('[repair] posisi masih terbuka: akan dibuang, entryCost dikembalikan');
console.log('[repair] riwayat mentah entry/exit TIDAK dihapus; event correction di-append, statistik mengecualikan posisi ini.');
if (!apply) {
  console.log('[repair] dry-run saja. Pastikan bot berhenti (pm2 stop nixon), lalu ulangi dengan --apply.');
  process.exit(0);
}

const backup = `${POSITIONS_FILE}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
fs.copyFileSync(POSITIONS_FILE, backup);
const correction = {
  event: 'correction', play: 'pullback', invalidatesPositionId: plan.positionId,
  mint: plan.mint, name: plan.name, symbol: plan.symbol, reason,
  cashAdjustmentSol: plan.cashAdjustmentSol,
  cashBeforeSol: plan.cashBeforeSol, cashAfterSol: plan.cashAfterSol,
  at: Date.now(),
};
fs.appendFileSync(TRADES_FILE, JSON.stringify(correction) + '\n');
book.cashSol = plan.cashAfterSol;
if (plan.removeOpenPosition) book.positions = book.positions.filter((p) => p.id !== plan.positionId);
book.invalidatedPositionIds = [...new Set([...(book.invalidatedPositionIds || []), plan.positionId])];
fs.writeFileSync(POSITIONS_FILE, JSON.stringify(book, null, 1));
console.log(`[repair] selesai. backup posisi: ${backup}`);
console.log(`[repair] kas sekarang ${book.cashSol.toFixed(4)} SOL. Nyalakan lagi: pm2 start nixon (atau pm2 restart nixon)`);
