export const config = { matcher: ['/v1/:path*', '/SKILL.md'] };

function publicOrigin(value: string | undefined) {
  const url = new URL(value ?? '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.pathname !== '/' || url.search || url.hash ||
      !url.hostname.includes('.') || /(^|\.)(localhost|local|internal|test)$|^\d+\.\d+\./i.test(url.hostname)) {
    throw new Error('Expected a public HTTPS gateway origin');
  }
  return url;
}

export default async function viewerGateway(request: Request) {
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('Allow', 'GET, HEAD');
    return new Response('Read-only spectator', { status: 405, headers });
  }

  let upstream: URL;
  try {
    upstream = publicOrigin(process.env.STARFRUIT_VIEWER_ORIGIN);
  } catch {
    return new Response('Viewer gateway is not configured', { status: 503, headers });
  }

  const { pathname, search } = new URL(request.url);
  upstream.pathname = pathname;
  upstream.search = search;
  try {
    const result = await fetch(upstream, { method: request.method, redirect: 'error', signal: AbortSignal.timeout(12_000) });
    for (const name of ['Content-Type', 'Content-Disposition']) {
      const value = result.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(result.body, { status: result.status, headers });
  } catch {
    return new Response('Viewer gateway is unavailable', { status: 502, headers });
  }
}
