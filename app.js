import * as C from './core.js';
import { FEED_BASE, FEEDS, DATA_BASE, REFRESH_SECONDS } from './config.js';

const KEY = 'boise-bus-settings-v1';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let index = null;
let settings = load();
let draft = null;                 // settings being edited in the setup view
let at = null;                    // 'morning' | 'evening'
const routeData = {};             // routeId -> timetable file
let feeds = { trips: null, vehicles: null, alerts: null };
let lastFetch = 0, liveError = '';

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
function save(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: keep in memory */ }
}

// ---------- Stop search ----------

let places = null;
function buildPlaces() {
  // Stops sharing a name and standing close together become one choice.
  const groups = new Map();
  for (const s of index.stops) {
    const list = groups.get(s[2]) || [];
    let g = list.find((p) => C.metres(p.lat, p.lon, s[3], s[4]) < 300);
    if (!g) { g = { name: s[2], lat: s[3], lon: s[4], n: 0, code: s[1] }; list.push(g); groups.set(s[2], list); }
    g.lat = (g.lat * g.n + s[3]) / (g.n + 1);
    g.lon = (g.lon * g.n + s[4]) / (g.n + 1);
    g.n++;
  }
  places = [];
  for (const list of groups.values()) {
    for (const g of list) places.push({ ...g, label: list.length > 1 && g.code ? `${g.name} (stop ${g.code})` : g.name });
  }
  places.sort((a, b) => a.label.localeCompare(b.label));
}

function searchPlaces(q) {
  const words = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && w !== 'and');
  if (!words.length) return [];
  return places.filter((p) => {
    const l = p.label.toLowerCase();
    return words.every((w) => l.includes(w));
  }).slice(0, 8);
}

// ---------- Setup view ----------

function showSetup() {
  draft = settings ? JSON.parse(JSON.stringify(settings)) : { morning: null, evening: null, routes: [] };
  $('live').hidden = true; $('setup').hidden = false; $('edit').hidden = true;
  document.querySelectorAll('.picker').forEach(renderPicker);
  renderRoutes();
}

function renderPicker(el) {
  const which = el.dataset.which;
  const chosen = draft[which];
  if (chosen) {
    el.innerHTML = `<div class="chosen"><span>${esc(chosen.name)}</span><button class="quiet">Change</button></div>`;
    el.querySelector('button').onclick = () => { draft[which] = null; renderPicker(el); renderRoutes(); el.querySelector('input').focus(); };
    return;
  }
  el.innerHTML = `<input type="search" id="search-${which}" placeholder="Type a stop or street name" autocomplete="off" aria-label="Search stops"><ul></ul>`;
  const input = el.querySelector('input'), list = el.querySelector('ul');
  input.oninput = () => {
    const found = searchPlaces(input.value);
    list.innerHTML = found.map((p, i) => `<li><button data-i="${i}">${esc(p.label)}</button></li>`).join('')
      || (input.value.trim().length > 1 ? '<li class="meta">No stop matches that.</li>' : '');
    list.querySelectorAll('button').forEach((b) => {
      b.onclick = () => {
        const p = found[+b.dataset.i];
        draft[which] = { name: p.label, lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) };
        renderPicker(el); renderRoutes();
      };
    });
  };
}

function renderRoutes() {
  const ready = draft.morning && draft.evening;
  $('routes-section').hidden = !ready;
  if (!ready) { $('save').disabled = true; return; }
  let options = C.routesBetween(index, draft.morning, draft.evening);
  let note = 'These routes run between your two stops. Untick any you don\'t ride.';
  let preselect = true;
  if (!options.length) {
    const near = new Set([...C.placeStops(index, draft.morning).keys(), ...C.placeStops(index, draft.evening).keys()]);
    options = index.routes.filter((r) => r.patterns.some((p) => p.s.some((s) => near.has(s))));
    note = 'No single route runs between these two stops, so here is every route serving either one. Tick the ones you ride.';
    preselect = false;
  }
  const had = new Set(draft.routes);
  const keep = options.filter((r) => had.has(r.id)).map((r) => r.id);
  draft.routes = keep.length ? keep : (preselect ? options.map((r) => r.id) : []);
  $('routes-note').textContent = note;
  $('routes').innerHTML = options.map((r) =>
    `<label><input type="checkbox" value="${esc(r.id)}" ${draft.routes.includes(r.id) ? 'checked' : ''}>
     <span><strong>Route ${esc(r.short || r.long)}</strong>${r.short && r.long ? ' · ' + esc(r.long) : ''}</span></label>`).join('');
  $('routes').querySelectorAll('input').forEach((c) => {
    c.onchange = () => {
      draft.routes = [...$('routes').querySelectorAll('input:checked')].map((x) => x.value);
      $('save').disabled = !draft.routes.length;
    };
  });
  $('save').disabled = !draft.routes.length;
}

$('save').onclick = async () => {
  settings = draft; save(settings);
  await showLive();
};
$('edit').onclick = showSetup;

// ---------- Live view ----------

async function showLive() {
  $('setup').hidden = true; $('live').hidden = false; $('edit').hidden = false;
  $('at-morning').querySelector('span').textContent = settings.morning.name;
  $('at-evening').querySelector('span').textContent = settings.evening.name;
  if (!at) {
    const hour = +new Intl.DateTimeFormat('en-US', { timeZone: index.tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date());
    at = hour < 12 ? 'morning' : 'evening';
  }
  await Promise.all(settings.routes.map(async (id) => {
    if (routeData[id]) return;
    const r = index.routes.find((x) => x.id === id);
    if (r) routeData[id] = await (await fetch(`${DATA_BASE}routes/${r.file}.json`)).json();
  }));
  render();
  refresh();
}

for (const which of ['morning', 'evening']) {
  $(`at-${which}`).onclick = () => { at = which; render(); };
}
$('refresh').onclick = () => refresh(true);

async function getFeed(name) {
  const res = await fetch(FEED_BASE + FEEDS[name], { cache: 'no-store' });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return C.decodeFeed(new Uint8Array(await res.arrayBuffer()));
}

let refreshing = false;
async function refresh(manual) {
  if (refreshing || !settings || $('live').hidden) return;
  refreshing = true;
  if (manual) $('freshness').textContent = 'Checking…';
  const results = await Promise.allSettled(['trips', 'vehicles', 'alerts'].map(getFeed));
  const [t, v, a] = results;
  if (t.status === 'fulfilled') feeds.trips = t.value;
  if (v.status === 'fulfilled') feeds.vehicles = v.value;
  if (a.status === 'fulfilled') feeds.alerts = a.value;
  if (t.status === 'fulfilled' || v.status === 'fulfilled') { lastFetch = Date.now() / 1000; liveError = ''; }
  else liveError = String(t.reason?.message || t.reason || 'unknown error');
  refreshing = false;
  render();
}

const clock = (sec) => new Intl.DateTimeFormat('en-US', { timeZone: index.tz, hour: 'numeric', minute: '2-digit' }).format(new Date(sec * 1000));
const ago = (sec) => (sec < 90 ? `${Math.max(0, Math.round(sec))} s ago` : `${Math.round(sec / 60)} min ago`);
const distance = (m) => (m < 160 ? `${Math.round(m * 3.281 / 10) * 10} ft` : `${(m / 1609.34).toFixed(1)} mi`);

function render() {
  if (!settings || $('live').hidden) return;
  const now = Date.now() / 1000;
  $('at-morning').setAttribute('aria-pressed', at === 'morning');
  $('at-evening').setAttribute('aria-pressed', at === 'evening');
  const { from, to } = C.legPlaces(index, settings[at], settings[at === 'morning' ? 'evening' : 'morning']);
  const fresh = lastFetch && now - lastFetch < 120;
  const rt = fresh ? C.indexRealtime(feeds.trips, feeds.vehicles) : C.indexRealtime(null, null);
  const deps = C.nextDepartures({ index, routeData, from, to, routeIds: settings.routes, rt, now, limit: 5 });

  $('banner').hidden = fresh;
  if (!fresh) {
    $('banner').innerHTML = '<strong>Live data unavailable. These are printed schedule times only.</strong>Trying again shortly.';
  }

  $('departures').innerHTML = deps.length ? deps.map((d, i) => {
    const mins = Math.round((d.time - now) / 60);
    const off = d.status === 'canceled' || d.status === 'skipped';
    const tomorrow = C.localDate(d.time * 1000, index.tz) !== C.localDate(now * 1000, index.tz);
    const when = mins <= 0 ? 'Now' : mins < 60 ? `${mins} <small>min</small>` : clock(d.time) + (tomorrow ? ' <small>tomorrow</small>' : '');
    let status;
    if (d.status === 'canceled') status = '<span class="tag">CANCELED</span>This trip is not running.';
    else if (d.status === 'skipped') status = '<span class="tag">SKIPS THIS STOP</span>';
    else if (d.live) {
      const late = Math.round((d.time - d.scheduled) / 60);
      status = `<span class="tag live">LIVE</span>${late > 0 ? `${late} min late` : late < 0 ? `${-late} min early` : 'On time'}`;
    } else if (d.status === 'estimated') {
      const late = Math.round((d.time - d.scheduled) / 60);
      status = `<span class="tag live">ESTIMATE</span>About ${late} min late: its bus is running late on the trip before this one.`;
    } else if (d.status === 'tracked') status = '<span class="tag live">BUS TRACKED</span>Its bus is due in on time from its previous trip.';
    else status = '<span class="tag">SCHEDULE ONLY</span>No live information for this trip yet.';
    let bus = '';
    if (d.vehicle) {
      const v = d.vehicle, age = v.timestamp ? now - v.timestamp : null;
      const where = v.stopsAway > 0 ? `${v.stopsAway} stop${v.stopsAway === 1 ? '' : 's'} before yours (${distance(v.metres)} away)`
        : v.stopsAway === 0 ? `heading to your stop next (${distance(v.metres)} away)` : `${distance(v.metres)} away`;
      bus = `<p>Bus${v.label ? ' ' + esc(v.label) : ''} is ${where}${age != null ? ` · located ${ago(age)}${age > 120 ? ', may be stale' : ''}` : ''}.</p>`;
    } else if (d.inbound) {
      const v = d.inbound, age = v.timestamp ? now - v.timestamp : null;
      bus = `<p>Bus${v.label ? ' ' + esc(v.label) : ''} is still finishing its previous trip, ${distance(v.metres)} from this stop${age != null ? ` · located ${ago(age)}` : ''}.</p>`;
    }
    return `<li class="dep${i === 0 ? ' first' : ''}${off ? ' off' : ''}">
      <div class="top"><div class="when">${when}</div>
      <div class="route">Route ${esc(d.route)}<small>${esc(d.headsign)}</small></div></div>
      <p>Leaves ${clock(d.time)} from ${esc(d.stop[2])}${d.live && Math.abs(d.time - d.scheduled) >= 60 ? ` (scheduled ${clock(d.scheduled)})` : ''}</p>
      <p>${status}</p>${bus}</li>`;
  }).join('') : '<li class="empty">No more buses on your routes from this stop in the next 20 hours.</li>';

  const alerts = fresh ? C.alertsFor(feeds.alerts, index.routes.filter((r) => settings.routes.includes(r.id)), now) : [];
  $('alerts').innerHTML = alerts.map((a) =>
    `<details class="alert"><summary>Service alert: ${esc(a.header || 'see details')}</summary><p>${esc(a.description)}</p></details>`).join('');

  $('freshness').textContent = lastFetch ? `Live data checked ${ago(now - lastFetch)}.` : '';
}

// ---------- Start ----------

async function start() {
  try {
    index = await (await fetch(`${DATA_BASE}index.json`)).json();
  } catch (e) {
    $('loading').textContent = 'Could not load the schedule. Check your connection and reload.';
    return;
  }
  $('loading').hidden = true;
  $('schedule-date').textContent = `Schedule published by VRT ${index.generated.slice(0, 10)}.`;
  buildPlaces();
  if (settings?.morning && settings?.evening && settings.routes?.length) await showLive();
  else showSetup();
  setInterval(render, 5000);
  setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_SECONDS * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}
start();
