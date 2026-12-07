// Proxy narasi: hanya cek keberadaan akun X / website lewat status HTTP
// publik (tanpa login, tanpa kredensial, tanpa scraping isi).
// 200 = halaman ada, 404 = tidak ada, selain itu tidak diketahui.
// Isi, engagement, dan fase narasi tetap cek manual.

async function statusOf(url) {
  try {
    const r = await fetch(url, {
      method: 'GET', redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; kureen-screen/1.0)' },
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 200) return 'ada';
    if (r.status === 404) return 'tidak-ada';
    return 'tidak-diketahui';
  } catch {
    return 'tidak-diketahui';
  }
}

export async function checkNarrative(socials) {
  const out = { xStatus: null, websiteStatus: null };
  if (socials.x) out.xStatus = await statusOf(socials.x);
  if (socials.website) out.websiteStatus = await statusOf(socials.website);
  return out;
}
