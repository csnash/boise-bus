// Core logic with no page dependencies, so it can be tested outside a browser.

// ---------- GTFS Realtime (protobuf) decoding ----------

function fields(buf, start = 0, end = buf.length) {
  const out = [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = start;
  const varint = () => {
    let lo = 0, hi = 0, shift = 0, b;
    do {
      b = buf[p++];
      if (shift < 28) lo |= (b & 0x7f) << shift;
      else if (shift === 28) { lo |= (b & 0x0f) << 28; hi |= (b & 0x7f) >> 4; }
      else hi |= (b & 0x7f) << (shift - 32);
      shift += 7;
    } while (b & 0x80 && p < end);
    lo >>>= 0; hi >>>= 0;
    if (hi & 0x80000000) return -((~hi >>> 0) * 4294967296 + (~lo >>> 0) + 1); // negative int
    return hi * 4294967296 + lo;
  };
  while (p < end) {
    const key = varint();
    const f = Math.floor(key / 8), wire = key & 7;
    if (wire === 0) out.push([f, varint()]);
    else if (wire === 1) { out.push([f, view.getFloat64(p, true)]); p += 8; }
    else if (wire === 2) { const n = varint(); out.push([f, buf.subarray(p, p + n)]); p += n; }
    else if (wire === 5) { out.push([f, view.getFloat32(p, true)]); p += 4; }
    else break; // unknown wire type: stop rather than misread
  }
  return out;
}

const text = (b) => new TextDecoder().decode(b);

function tripDescriptor(b) {
  const t = {};
  for (const [f, v] of fields(b)) {
    if (f === 1) t.tripId = text(v);
    else if (f === 2) t.startTime = text(v);
    else if (f === 3) t.startDate = text(v);
    else if (f === 4) t.rel = v; // 0 scheduled, 1 added, 2 unscheduled, 3 canceled
    else if (f === 5) t.routeId = text(v);
    else if (f === 6) t.directionId = v;
  }
  return t;
}

function vehicleDescriptor(b) {
  const d = {};
  for (const [f, v] of fields(b)) {
    if (f === 1) d.id = text(v);
    else if (f === 2) d.label = text(v);
  }
  return d;
}

function stopTimeEvent(b) {
  const e = {};
  for (const [f, v] of fields(b)) {
    if (f === 1) e.delay = v;
    else if (f === 2) e.time = v;
  }
  return e;
}

function translated(b) {
  for (const [f, v] of fields(b)) {
    if (f === 1) for (const [g, w] of fields(v)) if (g === 1) return text(w);
  }
  return '';
}

export function decodeFeed(buf) {
  const feed = { timestamp: null, tripUpdates: [], vehicles: [], alerts: [] };
  for (const [f, v] of fields(buf)) {
    if (f === 1) {
      for (const [g, w] of fields(v)) if (g === 3) feed.timestamp = w;
    } else if (f === 2) {
      for (const [g, w] of fields(v)) {
        if (g === 3) {
          const tu = { trip: {}, stops: [] };
          for (const [h, x] of fields(w)) {
            if (h === 1) tu.trip = tripDescriptor(x);
            else if (h === 3) tu.vehicle = vehicleDescriptor(x);
            else if (h === 4) tu.timestamp = x;
            else if (h === 5) tu.delay = x;
            else if (h === 2) {
              const s = {};
              for (const [i, y] of fields(x)) {
                if (i === 1) s.seq = y;
                else if (i === 4) s.stopId = text(y);
                else if (i === 2) s.arrival = stopTimeEvent(y);
                else if (i === 3) s.departure = stopTimeEvent(y);
                else if (i === 5) s.rel = y; // 1 skipped, 2 no data
              }
              tu.stops.push(s);
            }
          }
          feed.tripUpdates.push(tu);
        } else if (g === 4) {
          const vp = { trip: {} };
          for (const [h, x] of fields(w)) {
            if (h === 1) vp.trip = tripDescriptor(x);
            else if (h === 8) vp.vehicle = vehicleDescriptor(x);
            else if (h === 2) {
              for (const [i, y] of fields(x)) {
                if (i === 1) vp.lat = y;
                else if (i === 2) vp.lon = y;
              }
            } else if (h === 3) vp.seq = x;
            else if (h === 7) vp.stopId = text(x);
            else if (h === 5) vp.timestamp = x;
          }
          feed.vehicles.push(vp);
        } else if (g === 5) {
          const a = { periods: [], routes: [], stops: [], header: '', description: '' };
          for (const [h, x] of fields(w)) {
            if (h === 1) {
              const pr = {};
              for (const [i, y] of fields(x)) { if (i === 1) pr.start = y; else if (i === 2) pr.end = y; }
              a.periods.push(pr);
            } else if (h === 5) {
              for (const [i, y] of fields(x)) {
                if (i === 2) a.routes.push(text(y));
                else if (i === 5) a.stops.push(text(y));
              }
            } else if (h === 10) a.header = translated(x);
            else if (h === 11) a.description = translated(x);
          }
          feed.alerts.push(a);
        }
      }
    }
  }
  return feed;
}

// ---------- Dates and times in the agency's time zone ----------

function zoneParts(ms, tz) {
  const p = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
  }).formatToParts(new Date(ms))) p[type] = value;
  return p;
}

export function localDate(ms, tz) {
  const p = zoneParts(ms, tz);
  return p.year + p.month + p.day;
}

export function shiftDate(yyyymmdd, days) {
  const d = new Date(Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8) + days));
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

// GTFS times count seconds from "noon minus 12 hours" on the service day.
export function serviceDayStart(yyyymmdd, tz) {
  const noonAsUtc = Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8), 12);
  const p = zoneParts(noonAsUtc, tz);
  const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offset = shown - noonAsUtc;
  return (noonAsUtc - offset) / 1000 - 12 * 3600;
}

export function activeServices(index, yyyymmdd) {
  const d = new Date(Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8)));
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  const on = new Set();
  for (const [id, [days, start, end]] of Object.entries(index.services || {})) {
    if (days[dow] === '1' && yyyymmdd >= start && yyyymmdd <= end) on.add(id);
  }
  const ex = (index.exceptions || {})[yyyymmdd];
  if (ex) {
    for (const id of ex.add) on.add(id);
    for (const id of ex.remove) on.delete(id);
  }
  return on;
}

// ---------- Places and routes ----------

export function metres(lat1, lon1, lat2, lon2) {
  const k = Math.PI / 180;
  const x = (lon2 - lon1) * k * Math.cos(((lat1 + lat2) / 2) * k);
  const y = (lat2 - lat1) * k;
  return Math.sqrt(x * x + y * y) * 6371000;
}

export const BOARD_RADIUS_M = 120;   // stops you would walk to and board at
export const ARRIVE_RADIUS_M = 250;  // stops that count as "gets me there"

// A "place" is every stop close to the chosen one, so either side of the street counts.
// Returns Map(stop index -> metres from the chosen point).
export function placeStops(index, place, radius = BOARD_RADIUS_M) {
  const near = new Map();
  index.stops.forEach((s, i) => {
    const d = metres(place.lat, place.lon, s[3], s[4]);
    if (d <= radius) near.set(i, d);
  });
  return near;
}

// Where on this stop pattern would you board at `from` to reach `to`? null if it doesn't go.
// If the pattern passes several stops of the boarding place, the one nearest the chosen point wins.
export function legOnPattern(stops, from, to) {
  let best = null;
  for (let i = 0; i < stops.length; i++) {
    if (!from.has(stops[i])) continue;
    for (let j = i + 1; j < stops.length; j++) {
      if (from.has(stops[j])) continue;
      if (to.has(stops[j])) {
        const d = from.get(stops[i]);
        if (!best || d <= best.d) best = { board: i, alight: j, d };
        break;
      }
    }
  }
  return best;
}

export function legPlaces(index, fromPlace, toPlace) {
  return { from: placeStops(index, fromPlace, BOARD_RADIUS_M), to: placeStops(index, toPlace, ARRIVE_RADIUS_M) };
}

export function routesBetween(index, a, b) {
  const ab = legPlaces(index, a, b), ba = legPlaces(index, b, a);
  return index.routes.filter((r) =>
    r.patterns.some((p) => legOnPattern(p.s, ab.from, ab.to) || legOnPattern(p.s, ba.from, ba.to)));
}

// ---------- Next departures ----------

export function indexRealtime(tripFeed, vehicleFeed) {
  const updates = new Map(), vehicles = new Map();
  for (const tu of tripFeed?.tripUpdates || []) if (tu.trip.tripId) updates.set(tu.trip.tripId, tu);
  for (const v of vehicleFeed?.vehicles || []) if (v.trip.tripId && v.lat != null) vehicles.set(v.trip.tripId, v);
  return { updates, vehicles };
}

function predict(tu, pattern, times, board, dayStart) {
  // Returns { time } | { passed: true } | { skipped: true } | null (no usable live data)
  const seq = pattern.q[board], stopId = pattern.stopIds[board];
  let exact = null, before = null, anyAfter = false;
  for (const s of tu.stops) {
    const sSeq = s.seq != null ? s.seq : (s.stopId != null ? pattern.q[pattern.stopIds.indexOf(s.stopId)] : null);
    if (sSeq == null) continue;
    if (sSeq === seq || (s.seq == null && s.stopId === stopId)) exact = s;
    else if (sSeq < seq) { if (!before || sSeq > before.sSeq) before = { s, sSeq }; }
    else anyAfter = true;
  }
  const sched = dayStart + times[board];
  const eventTime = (s, schedAt) => {
    const e = s.departure || s.arrival;
    if (!e) return null;
    if (e.time) return e.time;
    if (e.delay != null) return schedAt + e.delay;
    return null;
  };
  if (exact) {
    if (exact.rel === 1) return { skipped: true };
    const t = eventTime(exact, sched);
    if (t != null) return { time: t };
  }
  if (before) {
    // A delay reported at an earlier stop carries forward to later stops.
    const idx = pattern.q.indexOf(before.sSeq);
    const schedAt = dayStart + times[idx];
    const t = eventTime(before.s, schedAt);
    if (t != null) return { time: sched + (t - schedAt) };
  }
  if (!exact && !before && anyAfter) return { passed: true };
  if (tu.delay != null) return { time: sched + tu.delay };
  return null;
}

export function nextDepartures({ index, routeData, from, to, routeIds, rt, now, limit = 5 }) {
  const tz = index.tz;
  const today = localDate(now * 1000, tz);
  const dates = [shiftDate(today, -1), today, shiftDate(today, 1)];
  const out = [];
  for (const routeId of routeIds) {
    const data = routeData[routeId];
    const route = index.routes.find((r) => r.id === routeId);
    if (!data || !route) continue;
    const legs = data.patterns.map((p) => {
      if (!p.stopIds) p.stopIds = p.s.map((i) => index.stops[i][0]);
      return legOnPattern(p.s, from, to);
    });
    // Full timetable per trip is rebuilt lazily from start + deltas.
    const timesOf = (trip) => {
      if (!trip.t) {
        const t = [trip[3]];
        for (const d of trip[4]) t.push(t[t.length - 1] + d);
        trip.t = t;
      }
      return trip.t;
    };
    for (const date of dates) {
      const services = activeServices(index, date);
      const dayStart = serviceDayStart(date, tz);
      for (const trip of data.trips) {
        const leg = legs[trip[2]];
        if (!leg || !services.has(trip[1])) continue;
        const pattern = data.patterns[trip[2]];
        const times = timesOf(trip);
        const scheduled = dayStart + times[leg.board];
        if (scheduled < now - 3600 || scheduled > now + 20 * 3600) continue;
        const dep = {
          routeId, route: route.short || route.long, headsign: pattern.h,
          tripId: trip[0], stop: index.stops[pattern.s[leg.board]],
          scheduled, time: scheduled, live: false, status: 'scheduled',
          ride: times[leg.alight] - times[leg.board], // seconds on board
        };
        const tu = rt.updates.get(trip[0]);
        const sameDay = !tu?.trip.startDate || tu.trip.startDate === date;
        if (tu && sameDay) {
          if (tu.trip.rel === 3) dep.status = 'canceled';
          else {
            const p = predict(tu, pattern, times, leg.board, dayStart);
            if (p?.passed) continue;
            if (p?.skipped) dep.status = 'skipped';
            else if (p?.time) { dep.time = p.time; dep.live = true; dep.status = 'live'; }
          }
        }
        const v = rt.vehicles.get(trip[0]);
        if (v && sameDay) {
          dep.vehicle = vehicleInfo(v, tu, pattern, leg.board, dep.stop);
          if (dep.vehicle.stopsAway != null && dep.vehicle.stopsAway < 0 && !dep.live) continue; // already gone by
        } else if (!tu && trip[5]) {
          // The bus has not started this trip. Is it still finishing the previous trip of its block?
          const ptu = rt.updates.get(trip[5]), pv = rt.vehicles.get(trip[5]);
          if (pv) {
            dep.inbound = {
              label: pv.vehicle?.id || '',
              metres: Math.round(metres(pv.lat, pv.lon, dep.stop[3], dep.stop[4])),
              timestamp: pv.timestamp || null,
            };
          }
          const last = ptu?.stops[ptu.stops.length - 1];
          const ev = last && (last.arrival || last.departure);
          if (ev && ptu.trip.rel !== 3) {
            const prevEnd = dayStart + trip[6];
            const arrives = ev.time ? ev.time : prevEnd + (ev.delay || 0);
            const shift = Math.max(0, arrives - (dayStart + times[0]));
            dep.status = 'tracked';
            if (shift >= 60) { dep.time = scheduled + shift; dep.status = 'estimated'; }
          }
        }
        if (dep.time < now - 60) continue;
        dep.arrive = dep.time + dep.ride; // any lateness is assumed to carry through the ride
        out.push(dep);
      }
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out.slice(0, limit);
}

function vehicleInfo(v, tu, pattern, board, stop) {
  // The first stop listed in a trip update is the next stop the bus will serve.
  let next = -1;
  if (tu?.stops.length) {
    const s = tu.stops[0];
    next = s.seq != null ? pattern.q.indexOf(s.seq) : pattern.stopIds.indexOf(s.stopId);
  } else if (v.seq != null) next = pattern.q.indexOf(v.seq);
  else if (v.stopId != null) next = pattern.stopIds.indexOf(v.stopId);
  return {
    label: v.vehicle?.id || '',
    metres: Math.round(metres(v.lat, v.lon, stop[3], stop[4])),
    stopsAway: next >= 0 ? board - next : null,
    timestamp: v.timestamp || null,
  };
}

// VRT's alerts are sometimes tagged with the wrong route id, so the route numbers named in
// the headline count too.
export function alertsFor(alertFeed, routes, now) {
  const ids = new Set(routes.map((r) => r.id));
  const names = new Set(routes.map((r) => String(r.short)));
  return (alertFeed?.alerts || []).filter((a) => {
    const m = /\broutes?\s+((?:\d+[\s,&]*(?:and\s+)?)+)/i.exec(a.header || '');
    const named = m ? m[1].match(/\d+/g) : [];
    if (!a.routes.some((r) => ids.has(r)) && !named.some((n) => names.has(n))) return false;
    if (!a.periods.length) return true;
    return a.periods.some((p) => (!p.start || p.start <= now) && (!p.end || p.end >= now));
  });
}

// ---------- Trips between saved places ----------

// Routes with a bus that runs from one place to the other, in that direction.
export function directRoutes(index, fromPlace, toPlace) {
  const { from, to } = legPlaces(index, fromPlace, toPlace);
  return index.routes.filter((r) => r.patterns.some((p) => legOnPattern(p.s, from, to)));
}

export const MIN_CHANGE_SECONDS = 180;

// Two-bus trips that change at `via`. Each first bus is paired with the earliest second bus
// leaving at least MIN_CHANGE_SECONDS after it is expected to arrive.
export function tripsWithChange({ index, routeData, fromPlace, viaPlace, toPlace, rt, now, limit = 3 }) {
  const first = legPlaces(index, fromPlace, viaPlace), second = legPlaces(index, viaPlace, toPlace);
  const ids = (a, b) => directRoutes(index, a, b).map((r) => r.id);
  const legs1 = nextDepartures({ index, routeData, ...first, routeIds: ids(fromPlace, viaPlace), rt, now, limit: 8 })
    .filter((d) => d.status !== 'canceled' && d.status !== 'skipped');
  const legs2 = nextDepartures({ index, routeData, ...second, routeIds: ids(viaPlace, toPlace), rt, now, limit: 40 })
    .filter((d) => d.status !== 'canceled' && d.status !== 'skipped');
  const byConnection = new Map();
  for (const a of legs1) {
    const i = legs2.findIndex((d) => d.time >= a.arrive + MIN_CHANGE_SECONDS && d.tripId !== a.tripId);
    if (i < 0) continue;
    const b = legs2[i];
    if (b.time - a.arrive > 90 * 60) continue; // not a connection anyone would wait for
    // If two first buses catch the same second bus, keep the later one (less waiting).
    byConnection.set(b.tripId + '|' + b.scheduled, { first: a, second: b, wait: b.time - a.arrive, backup: legs2[i + 1] || null });
  }
  return [...byConnection.values()].sort((x, y) => x.first.time - y.first.time).slice(0, limit);
}
