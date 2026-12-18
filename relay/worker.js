// Cloudflare Worker that passes VRT's three public live feeds through with the
// header browsers need (Access-Control-Allow-Origin). It stores nothing and
// serves nothing else. Each feed is cached for 10 seconds to go easy on VRT.
const UPSTREAM = 'https://s3.amazonaws.com/etatransit.gtfs/valleyregionaltransit.etaspot.net/';
const FEEDS = new Set(['trip_updates.pb', 'position_updates.pb', 'alerts.pb']);

export default {
  async fetch(request) {
    const name = new URL(request.url).pathname.slice(1);
    if (!FEEDS.has(name)) return new Response('Not found', { status: 404 });
    const upstream = await fetch(UPSTREAM + name, { cf: { cacheTtl: 10, cacheEverything: true } });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=10',
      },
    });
  },
};
