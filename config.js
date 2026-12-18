// Where the live feeds come from. VRT publishes these openly (CC BY 3.0); see
// https://www.valleyregionaltransit.org/about-us/resources/
// If a browser cannot read them directly, point FEED_BASE at a relay instead.
export const FEED_BASE = 'https://s3.amazonaws.com/etatransit.gtfs/valleyregionaltransit.etaspot.net/';
export const FEEDS = { trips: 'trip_updates.pb', vehicles: 'position_updates.pb', alerts: 'alerts.pb' };
export const DATA_BASE = 'data/';
export const REFRESH_SECONDS = 20;
