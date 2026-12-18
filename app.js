import * as C from './core.js';
import { FEED_BASE, FEEDS, DATA_BASE, REFRESH_SECONDS } from './config.js';

const KEY = 'boise-bus-settings-v2', OLD_KEY = 'boise-bus-settings-v1';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let index = null;
let settings = load();            // { places: [{id, name, label, lat, lon}], usual: {from, to} }
let trip = null;                  // { from: placeId, to: placeId }
let editing = null;               // id of the stop being edited in setup
const routeData = {};             // routeId -> timetable file
let feeds = { trips: null, vehicles: null, alerts: null };
let lastFetch = 0;

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s?.places) return s;
    const old = JSON.parse(localStorage.getItem(OLD_KEY)); // first version: two stops
    if (old?.morning && old?.evening) {
      return {
        places: [{ id: 'p1', label: '', ...old.morning }, { id: 'p2', label: '', ...old.evening }],
        usual: { from: 'p1', to: 'p2' },
      };
    }
  } catch { /* fall through */ }
  return { places: [], usual: null };
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode: keep in memory */ }
}
const place = (id) => settings.places.find((p) => p.id === id);
const title = (p) => p.label || p.name;
const ready = () => settings.places.length >= 2 && place(settings.usual?.from) && place(settings.usual?.to);

// ---------- Stop search ----------

let stopChoices = null;
function buildChoices() {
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
  stopChoices = [];
  for (const list of groups.values()) {
    for (const g of list) stopChoices.push({ ...g, label: list.length > 1 && g.code ? `${g.name} (stop ${g.code})` : g.name });
  }
  stopChoices.sort((a, b) => a.label.localeCompare(b.label));
}
function searchStops(q) {
  const words = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && w !== 'and');
  if (!words.length) return [];
  return stopChoices.filter((p) => words.every((w) => p.label.toLowerCase().includes(w))).slice(0, 8);
}

// ---------- Setup view ----------

function showSetup() {
  $('live').hidden = true; $('setup').hidden = false;
  $('mode').hidden = false; $('mode').textContent = 'Done';
  renderSetup();
}

function renderSetup() {
  $('places').innerHTML = settings.places.map((p) => (editing === p.id
    ? `<li><div class="head"><strong>${esc(p.name)}</strong></div>
        <div class="edit"><label for="label-${p.id}">Your label (optional)</label>
        <input type="text" id="label-${p.id}" value="${esc(p.label)}" maxlength="24" placeholder="e.g. Work" autocomplete="off">
        <div class="row"><button data-save="${p.id}" class="primary">Save</button><button data-remove="${p.id}" class="quiet">Remove this stop</button></div></div></li>`
    : `<li><div class="head"><div><strong>${esc(title(p))}</strong><span class="sub">${p.label ? esc(p.name) : 'No label'}</span></div>
        <button data-edit="${p.id}" class="quiet">Edit</button></div></li>`)).join('');
  $('places').querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => { editing = b.dataset.edit; renderSetup(); $(`label-${editing}`).focus(); }; });
  $('places').querySelectorAll('[data-save]').forEach((b) => {
    b.onclick = () => { place(b.dataset.save).label = $(`label-${b.dataset.save}`).value.trim(); editing = null; save(); renderSetup(); };
  });
  $('places').querySelectorAll('[data-remove]').forEach((b) => {
    b.onclick = () => {
      settings.places = settings.places.filter((p) => p.id !== b.dataset.remove);
      editing = null; fixUsual(); save(); renderSetup();
    };
  });
  const can = settings.places.length >= 2;
  $('usual').hidden = !can;
  if (can) {
    fixUsual();
    const opts = (sel) => settings.places.map((p) => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(title(p))}</option>`).join('');
    $('usual-from').innerHTML = opts(settings.usual.from);
    $('usual-to').innerHTML = opts(settings.usual.to);
  }
  $('setup-note').textContent = can ? '' : 'Add at least two stops: for most people, where the day starts and where it ends.';
  $('mode').disabled = !can;
}

function fixUsual() {
  if (settings.places.length < 2) { settings.usual = null; return; }
  const u = settings.usual || {};
  if (!place(u.from)) u.from = settings.places[0].id;
  if (!place(u.to) || u.to === u.from) u.to = settings.places.find((p) => p.id !== u.from).id;
  settings.usual = u;
}
for (const which of ['from', 'to']) {
  $(`usual-${which}`).onchange = (e) => {
    const other = which === 'from' ? 'to' : 'from';
    if (settings.usual[other] === e.target.value) settings.usual[other] = settings.usual[which]; // swap rather than duplicate
    settings.usual[which] = e.target.value;
    save(); renderSetup();
  };
}

$('add-stop').oninput = () => {
  const found = searchStops($('add-stop').value);
  $('add-results').innerHTML = found.map((p, i) => `<li><button data-i="${i}">${esc(p.label)}</button></li>`).join('')
    || ($('add-stop').value.trim().length > 1 ? '<li class="meta">No stop matches that.</li>' : '');
  $('add-results').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      const p = found[+b.dataset.i];
      const id = 'p' + Date.now().toString(36);
      settings.places.push({ id, name: p.label, label: '', lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) });
      $('add-stop').value = ''; $('add-results').innerHTML = '';
      editing = id; fixUsual(); save(); renderSetup(); $(`label-${id}`).focus();
    };
  });
};

$('mode').onclick = () => {
  if ($('setup').hidden) showSetup();
  else if (ready()) { editing = null; trip = null; showLive(); }
};

// ---------- Live view ----------

function usualTrip() {
  const hour = +new Intl.DateTimeFormat('en-US', { timeZone: index.tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date());
  const { from, to } = settings.usual;
  return hour < 12 ? { from, to } : { from: to, to: from };
}

// Work out how to make the current trip, and which timetables that needs.
function plan() {
  const from = place(trip.from), to = place(trip.to);
  const direct = C.directRoutes(index, from, to);
  if (direct.length) return { from, to, direct, need: direct.map((r) => r.id) };
  const vias = settings.places
    .filter((v) => v.id !== from.id && v.id !== to.id)
    .map((v) => ({ v, a: C.directRoutes(index, from, v), b: C.directRoutes(index, v, to) }))
    .filter((x) => x.a.length && x.b.length);
  return { from, to, direct, vias, need: [...new Set(vias.flatMap((x) => [...x.a, ...x.b].map((r) => r.id)))] };
}

async function loadRoutes(ids) {
  await Promise.all(ids.map(async (id) => {
    if (routeData[id]) return;
    const r = index.routes.find((x) => x.id === id);
    if (r) routeData[id] = await (await fetch(`${DATA_BASE}routes/${r.file}.json`)).json();
  }));
}

async function showLive() {
  $('setup').hidden = true; $('live').hidden = false;
  $('mode').hidden = false; $('mode').disabled = false; $('mode').textContent = 'Edit stops';
  if (!trip || !place(trip.from) || !place(trip.to)) trip = usualTrip();
  await setTrip(trip.from, trip.to);
  refresh();
}

async function setTrip(from, to) {
  if (from === to) to = (settings.places.find((p) => p.id !== from) || {}).id;
  trip = { from, to };
  await loadRoutes(plan().need);
  render();
}

$('swap').onclick = () => setTrip(trip.to, trip.from);
$('pick').onclick = () => {
  const open = $('picker').hidden;
  $('picker').hidden = !open;
  $('pick').setAttribute('aria-expanded', open);
  $('pick').textContent = open ? 'Hide stops' : 'Different trip';
};
$('refresh').onclick = () => refresh(true);

async function getFeed(name) {
  const res = await fetch(FEED_BASE + FEEDS[name], { cache: 'no-store' });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return C.decodeFeed(new Uint8Array(await res.arrayBuffer()));
}

let refreshing = false;
async function refresh(manual) {
  if (refreshing || !trip || $('live').hidden) return;
  refreshing = true;
  if (manual) $('freshness').textContent = 'Checking…';
  const [t, v, a] = await Promise.allSettled(['trips', 'vehicles', 'alerts'].map(getFeed));
  if (t.status === 'fulfilled') feeds.trips = t.value;
  if (v.status === 'fulfilled') feeds.vehicles = v.value;
  if (a.status === 'fulfilled') feeds.alerts = a.value;
  if (t.status === 'fulfilled' || v.status === 'fulfilled') lastFetch = Date.now() / 1000;
  refreshing = false;
  render();
}

const clock = (sec) => new Intl.DateTimeFormat('en-US', { timeZone: index.tz, hour: 'numeric', minute: '2-digit' }).format(new Date(sec * 1000));
const ago = (sec) => (sec < 90 ? `${Math.max(0, Math.round(sec))} s ago` : `${Math.round(sec / 60)} min ago`);
const distance = (m) => (m < 160 ? `${Math.round(m * 3.281 / 10) * 10} ft` : `${(m / 1609.34).toFixed(1)} mi`);
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

function whenHtml(time, now) {
  const mins = Math.round((time - now) / 60);
  const tomorrow = C.localDate(time * 1000, index.tz) !== C.localDate(now * 1000, index.tz);
  return mins <= 0 ? 'Now' : mins < 60 ? `${mins} <small>min</small>` : clock(time) + (tomorrow ? ' <small>tomorrow</small>' : '');
}
function statusHtml(d) {
  if (d.status === 'canceled') return '<span class="tag">CANCELED</span>This trip is not running.';
  if (d.status === 'skipped') return '<span class="tag">SKIPS THIS STOP</span>';
  const late = Math.round((d.time - d.scheduled) / 60);
  if (d.live) return `<span class="tag live">LIVE</span>${late > 0 ? `${late} min late` : late < 0 ? `${-late} min early` : 'On time'}`;
  if (d.status === 'estimated') return `<span class="tag live">ESTIMATE</span>About ${late} min late: its bus is running late on the trip before this one.`;
  if (d.status === 'tracked') return '<span class="tag live">BUS TRACKED</span>Its bus is due in on time from its previous trip.';
  return '<span class="tag">SCHEDULE ONLY</span>No live information for this trip yet.';
}
function busHtml(d, now) {
  const v = d.vehicle || d.inbound;
  if (!v) return '';
  const age = v.timestamp ? now - v.timestamp : null;
  const located = age != null ? ` · located ${ago(age)}${age > 120 ? ', may be stale' : ''}` : '';
  const name = `Bus${v.label ? ' ' + esc(v.label) : ''}`;
  if (d.inbound) return `<p>${name} is still finishing its previous trip, ${distance(v.metres)} from this stop${located}.</p>`;
  const where = v.stopsAway > 0 ? `${v.stopsAway} stop${v.stopsAway === 1 ? '' : 's'} before yours (${distance(v.metres)} away)`
    : v.stopsAway === 0 ? `heading to your stop next (${distance(v.metres)} away)` : `${distance(v.metres)} away`;
  return `<p>${name} is ${where}${located}.</p>`;
}
const leavesHtml = (d) => `Leaves ${clock(d.time)} from ${esc(d.stop[2])}${
  (d.live || d.status === 'estimated') && Math.abs(d.time - d.scheduled) >= 60 ? ` (scheduled ${clock(d.scheduled)})` : ''}`;

function directCard(d, i, now) {
  const off = d.status === 'canceled' || d.status === 'skipped';
  return `<li class="dep${i === 0 ? ' first' : ''}${off ? ' off' : ''}">
    <div class="top"><div class="when">${whenHtml(d.time, now)}</div>
    <div class="route">Route ${esc(d.route)}<small>${esc(d.headsign)}</small></div></div>
    <p>${leavesHtml(d)}</p><p>${statusHtml(d)}</p>${busHtml(d, now)}</li>`;
}
function legHtml(n, d, now, destination) {
  return `<li class="leg"><div class="n" aria-hidden="true">${n}</div><div>
    <strong>Route ${esc(d.route)} · ${esc(d.headsign)}</strong>
    <p>${leavesHtml(d)}</p><p>${statusHtml(d)}</p>${busHtml(d, now)}
    <p class="meta">Arrives at ${esc(destination)} about ${clock(d.arrive)}.</p></div></li>`;
}
function changeCard(t, i, now, via, to) {
  const wait = Math.round(t.wait / 60);
  const backup = wait < 6 && t.backup ? ` If you miss it, the next is Route ${esc(t.backup.route)} at ${clock(t.backup.time)}.` : '';
  return `<li class="dep${i === 0 ? ' first' : ''}">
    <div class="top"><div class="when">${whenHtml(t.first.time, now)}</div>
    <div class="route">Arrive ${clock(t.second.arrive)}<small>2 buses, 1 change</small></div></div>
    <ol class="steps">${legHtml(1, t.first, now, title(via))}
    <li class="change">${wait} min to change at ${esc(title(via))}${wait < 6 ? ' (tight)' : ''}.${backup}</li>
    ${legHtml(2, t.second, now, title(to))}</ol></li>`;
}

function render() {
  if (!trip || $('live').hidden) return;
  const now = Date.now() / 1000;
  const p = plan();
  for (const [which, pl] of [['from', p.from], ['to', p.to]]) {
    $(`${which}-label`).textContent = title(pl);
    $(`${which}-stop`).textContent = pl.label ? pl.name : '';
  }
  $('swap').hidden = false;
  $('pick-from').innerHTML = settings.places.map((x) => `<button data-id="${x.id}" aria-pressed="${x.id === trip.from}">${esc(title(x))}</button>`).join('');
  $('pick-to').innerHTML = settings.places.filter((x) => x.id !== trip.from)
    .map((x) => `<button data-id="${x.id}" aria-pressed="${x.id === trip.to}">${esc(title(x))}</button>`).join('');
  $('pick-from').querySelectorAll('button').forEach((b) => { b.onclick = () => setTrip(b.dataset.id, trip.to); });
  $('pick-to').querySelectorAll('button').forEach((b) => { b.onclick = () => setTrip(trip.from, b.dataset.id); });

  const fresh = lastFetch && now - lastFetch < 120;
  const rt = fresh ? C.indexRealtime(feeds.trips, feeds.vehicles) : C.indexRealtime(null, null);
  $('banner').hidden = fresh;
  if (!fresh) $('banner').innerHTML = '<strong>Live data unavailable. These are printed schedule times only.</strong>Trying again shortly.';

  let cards = '', routesUsed = [];
  const loaded = p.need.every((id) => routeData[id]);
  if (!loaded) {
    $('summary').textContent = 'Loading timetable…';
  } else if (p.direct.length) {
    routesUsed = p.direct;
    $('summary').textContent = `Route${p.direct.length > 1 ? 's' : ''} ${list(p.direct.map((r) => r.short || r.long))} run${p.direct.length > 1 ? '' : 's'} this way.`;
    const deps = C.nextDepartures({ index, routeData, ...C.legPlaces(index, p.from, p.to), routeIds: p.need, rt, now, limit: 5 });
    cards = deps.map((d, i) => directCard(d, i, now)).join('')
      || '<li class="empty">No more buses this way in the next 20 hours.</li>';
  } else if (p.vias.length) {
    routesUsed = index.routes.filter((r) => p.need.includes(r.id));
    const trips = p.vias.flatMap((x) => C.tripsWithChange({ index, routeData, fromPlace: p.from, viaPlace: x.v, toPlace: p.to, rt, now })
      .map((t) => ({ t, via: x.v }))).sort((a, b) => a.t.second.arrive - b.t.second.arrive).slice(0, 3);
    $('summary').innerHTML = `<strong>No direct bus from ${esc(title(p.from))} to ${esc(title(p.to))}.</strong> Change at ${esc(list([...new Set(trips.map((x) => title(x.via)))]) || title(p.vias[0].v))}, one of your saved stops.`;
    cards = trips.map((x, i) => changeCard(x.t, i, now, x.via, p.to)).join('')
      || '<li class="empty">No more connections this way for now.</li>';
  } else {
    $('summary').innerHTML = `<strong>No direct bus from ${esc(title(p.from))} to ${esc(title(p.to))}</strong>, and none of your other saved stops connects them. Add the stop where you change buses under Edit stops.`;
  }
  $('departures').innerHTML = cards;

  const alerts = fresh ? C.alertsFor(feeds.alerts, routesUsed, now) : [];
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
  buildChoices();
  if (settings.places.length >= 2) fixUsual();
  if (ready()) { save(); await showLive(); } else showSetup();
  setInterval(render, 5000);
  setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_SECONDS * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}
start();
