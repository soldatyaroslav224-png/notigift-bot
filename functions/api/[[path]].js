const WORKER_ORIGIN = 'https://notigift-bot.xdezzzka.workers.dev';

export async function onRequest(context) {
  const { request } = context;
  const incomingUrl = new URL(request.url);
  const targetUrl = WORKER_ORIGIN + incomingUrl.pathname + incomingUrl.search;
  const headers = new Headers(request.headers);
  headers.delete('host');
  const init = {
    method: request.method,
    headers,
    redirect: 'manual',
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = await request.arrayBuffer();
  }
  const upstream = await fetch(targetUrl, init);
  const respHeaders = new Headers(upstream.headers);
  respHeaders.set('Cache-Control', 'no-store');
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: respHeaders,
  });
}
