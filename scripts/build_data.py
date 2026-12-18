#!/usr/bin/env python3
"""Boil a GTFS schedule zip down to small JSON files the web page can load.

Usage: build_data.py path/to/gtfs.zip output_dir

Writes:
  index.json           stops, routes, stop patterns per route, service calendar
  routes/<file>.json   every trip of one route, with departure times per stop
"""
import collections
import csv
import datetime
import io
import json
import os
import re
import sys
import zipfile


def rows(z, name):
    if name not in z.namelist():
        return []
    with z.open(name) as f:
        return [
            {(k or "").strip(): (v or "").strip() for k, v in r.items()}
            for r in csv.DictReader(io.TextIOWrapper(f, "utf-8-sig"))
        ]


def secs(t):
    if not t:
        return None
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def fill_gaps(times):
    """Stops without a published time get one interpolated between neighbours."""
    known = [i for i, t in enumerate(times) if t is not None]
    if not known:
        return None
    out = list(times)
    for i in range(known[0]):
        out[i] = out[known[0]]
    for i in range(known[-1] + 1, len(out)):
        out[i] = out[known[-1]]
    for a, b in zip(known, known[1:]):
        for i in range(a + 1, b):
            out[i] = round(out[a] + (out[b] - out[a]) * (i - a) / (b - a))
    return out


def main(zip_path, out_dir):
    z = zipfile.ZipFile(zip_path)

    stops_raw = [s for s in rows(z, "stops.txt") if s.get("location_type", "") in ("", "0")]
    stops_raw.sort(key=lambda s: s["stop_id"])
    stop_idx = {s["stop_id"]: i for i, s in enumerate(stops_raw)}
    stops = [
        [s["stop_id"], s.get("stop_code", ""), s.get("stop_name", ""),
         round(float(s["stop_lat"]), 6), round(float(s["stop_lon"]), 6)]
        for s in stops_raw
    ]

    routes_raw = rows(z, "routes.txt")
    trips_raw = rows(z, "trips.txt")
    trip_info = {t["trip_id"]: t for t in trips_raw}

    by_trip = collections.defaultdict(list)
    for st in rows(z, "stop_times.txt"):
        by_trip[st["trip_id"]].append(st)

    per_route = collections.defaultdict(lambda: {"patterns": [], "key": {}, "trips": [], "heads": []})
    for trip_id, sts in by_trip.items():
        t = trip_info.get(trip_id)
        if not t:
            continue
        sts.sort(key=lambda r: int(r["stop_sequence"]))
        sts = [r for r in sts if r["stop_id"] in stop_idx]
        if len(sts) < 2:
            continue
        times = fill_gaps([secs(r.get("departure_time")) or secs(r.get("arrival_time")) for r in sts])
        if times is None:
            continue
        s_list = [stop_idx[r["stop_id"]] for r in sts]
        q_list = [int(r["stop_sequence"]) for r in sts]
        direction = t.get("direction_id", "")
        key = (direction, tuple(s_list), tuple(q_list))
        R = per_route[t["route_id"]]
        if key not in R["key"]:
            R["key"][key] = len(R["patterns"])
            R["patterns"].append({"d": direction, "s": s_list, "q": q_list})
            R["heads"].append(collections.Counter())
        p = R["key"][key]
        R["heads"][p][t.get("trip_headsign", "")] += 1
        deltas = [b - a for a, b in zip(times, times[1:])]
        R["trips"].append([trip_id, t["service_id"], p, times[0], deltas, t.get("block_id", "")])

    # For each trip, note the trip the same bus runs just before it (same block), so the page
    # can tell when a bus will start late because it is still finishing its previous trip.
    blocks = collections.defaultdict(list)
    for R in per_route.values():
        for t in R["trips"]:
            if t[5]:
                blocks[(t[1], t[5])].append(t)
    for chain in blocks.values():
        chain.sort(key=lambda t: t[3])
        for prev, cur in zip(chain, chain[1:]):
            prev_end = prev[3] + sum(prev[4])
            if prev_end <= cur[3] + 1800:
                cur[5:] = [prev[0], prev_end]
    for R in per_route.values():
        for t in R["trips"]:
            if len(t) == 6:
                t[5:] = []          # no usable previous trip

    os.makedirs(os.path.join(out_dir, "routes"), exist_ok=True)
    routes, used = [], set()
    for r in routes_raw:
        R = per_route.get(r["route_id"])
        if not R:
            continue
        for p, head in zip(R["patterns"], R["heads"]):
            p["h"] = head.most_common(1)[0][0]
        fname = re.sub(r"[^A-Za-z0-9_-]", "_", r["route_id"]) or "route"
        while fname in used:
            fname += "_"
        used.add(fname)
        R["trips"].sort(key=lambda t: t[3])
        with open(os.path.join(out_dir, "routes", fname + ".json"), "w") as f:
            json.dump({"patterns": R["patterns"], "trips": R["trips"]}, f, separators=(",", ":"))
        routes.append({
            "id": r["route_id"],
            "short": r.get("route_short_name", ""),
            "long": r.get("route_long_name", ""),
            "file": fname,
            "patterns": [{"d": p["d"], "h": p["h"], "s": p["s"]} for p in R["patterns"]],
        })

    def natural(r):
        m = re.match(r"\d+", r["short"])
        return (0, int(m.group()), r["short"]) if m else (1, 0, r["short"] or r["long"])
    routes.sort(key=natural)

    services = {}
    for c in rows(z, "calendar.txt"):
        days = "".join(c.get(d, "0") for d in
                       ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"))
        services[c["service_id"]] = [days, c["start_date"], c["end_date"]]
    exceptions = collections.defaultdict(lambda: {"add": [], "remove": []})
    for c in rows(z, "calendar_dates.txt"):
        exceptions[c["date"]]["add" if c["exception_type"] == "1" else "remove"].append(c["service_id"])

    agency = rows(z, "agency.txt")
    feed_info = rows(z, "feed_info.txt")
    index = {
        # Date of the newest file inside the zip, so rebuilding unchanged data changes nothing.
        "generated": "%04d-%02d-%02d" % max(i.date_time for i in z.infolist())[:3],
        "tz": agency[0].get("agency_timezone", "America/Boise") if agency else "America/Boise",
        "agency": agency[0].get("agency_name", "") if agency else "",
        "feed_version": feed_info[0].get("feed_version", "") if feed_info else "",
        "stops": stops,
        "routes": routes,
        "services": services,
        "exceptions": exceptions,
    }
    with open(os.path.join(out_dir, "index.json"), "w") as f:
        json.dump(index, f, separators=(",", ":"))
    print(f"{len(stops)} stops, {len(routes)} routes, "
          f"{sum(len(R['trips']) for R in per_route.values())} trips")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
