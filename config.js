// Where the live feeds come from. VRT publishes these openly (CC BY 3.0); see
// https://www.valleyregionaltransit.org/about-us/resources/
// VRT's file host does not send the header that lets a web page read the feeds directly,
// so FEED_BASE must point at a relay (see relay/worker.js) for live times to appear.
export const FEED_BASE = 'https://s3.amazonaws.com/etatransit.gtfs/valleyregionaltransit.etaspot.net/';
export const FEEDS = { trips: 'trip_updates.pb', vehicles: 'position_updates.pb', alerts: 'alerts.pb' };
export const DATA_BASE = 'data/';
export const REFRESH_SECONDS = 20;
