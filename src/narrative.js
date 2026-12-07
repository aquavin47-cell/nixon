// Proxy narasi: hanya cek keberadaan akun X / website lewat status HTTP
// publik (tanpa login, tanpa kredensial, tanpa scraping isi).
// 200 = halaman ada, 404 = tidak ada, selain itu tidak diketahui.
// Isi, engagement, dan fase narasi tetap cek manual.

async function statusOf(url, timeoutMs = 6000) {
  try {
    const r = await fetch(url, {
      method: 'GET', redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; nixon-screen/1.0)' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.status === 200) return 'ada';
    if (r.status === 404) return 'tidak-ada';
    return 'tidak-diketahui';
  } catch {
    return 'tidak-diketahui';
  }
}

export async function checkNarrative(socials, timeoutMs) {
  const [xStatus, websiteStatus] = await Promise.all([
    socials.x ? statusOf(socials.x, timeoutMs) : null,
    socials.website ? statusOf(socials.website, timeoutMs) : null,
  ]);
  return { xStatus, websiteStatus };
}
