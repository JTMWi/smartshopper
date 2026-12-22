import dns from 'node:dns/promises';
import net from 'node:net';

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_BYTES = 4 * 1024 * 1024;

export class FetchError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('::ffff:');
}

/** Refuse URLs that point at the server's own network (SSRF guard). */
export async function assertPublicUrl(url, { allowHosts = [] } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new FetchError('Not a valid link', 400);
  }
  if (!/^https?:$/.test(u.protocol)) throw new FetchError('Only http and https links are supported', 400);
  if (allowHosts.includes(u.hostname)) return u;
  if (net.isIP(u.hostname) && isPrivateIp(u.hostname)) throw new FetchError('Private addresses are not allowed', 400);
  if (u.hostname === 'localhost' || u.hostname.endsWith('.local')) throw new FetchError('Private addresses are not allowed', 400);
  try {
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (addrs.some((a) => isPrivateIp(a.address))) throw new FetchError('Private addresses are not allowed', 400);
  } catch (e) {
    if (e instanceof FetchError) throw e;
    throw new FetchError(`Cannot resolve ${u.hostname}`, 400);
  }
  return u;
}

/**
 * Fetch a shop page as a browser would. Returns { html, finalUrl }.
 * `fetchImpl` is injectable for tests.
 */
export async function fetchPage(url, { timeoutMs = 20000, fetchImpl = fetch, allowHosts = [] } = {}) {
  const u = await assertPublicUrl(url, { allowHosts });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(u.href, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'accept-language': 'nl-BE,nl;q=0.9,fr-BE;q=0.8,en;q=0.7',
      },
    });
    if (res.status === 403 || res.status === 429) throw new FetchError(`The shop refused to show this page to the server (HTTP ${res.status}). Shops do that to block automatic visits; try again later`, 502);
    if (!res.ok) throw new FetchError(`Shop answered HTTP ${res.status}`, 502);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new FetchError('Page too large', 502);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new FetchError('Page too large', 502);
    return { html: buf.toString('utf8'), finalUrl: res.url || u.href };
  } catch (e) {
    if (e instanceof FetchError) throw e;
    if (e.name === 'AbortError') throw new FetchError('Shop did not answer in time', 504);
    throw new FetchError(`Could not reach the shop: ${e.message}`, 502);
  } finally {
    clearTimeout(timer);
  }
}
