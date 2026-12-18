# Boise Bus

Next-bus times for Valley Regional Transit riders in the Boise area, built from VRT's open data.

You pick the stop where your day starts, the stop where it ends, and the routes you ride. The page then shows the next buses from whichever stop you're at, with live predictions and the bus's last reported position where VRT provides them, and the printed schedule otherwise.

## Privacy

Your stops and routes are saved only in your own browser. The site has no accounts, no analytics and no server of its own. The only requests it makes are for the schedule files in this repository and VRT's public live feeds.

## How it works

- `scripts/build_data.py` turns VRT's GTFS schedule into small JSON files in `data/`. A GitHub Action reruns it nightly.
- `core.js` decodes the GTFS Realtime feeds (trip updates, vehicle positions, alerts) and works out the next departures.
- `app.js`, `index.html`, `style.css` are the page. The display is always light-on-dark and uses words, not colour, for status.
- `config.js` holds the feed addresses.
- `relay/worker.js` is a small Cloudflare Worker that passes VRT's live feeds through so a web page is allowed to read them. Without it the page shows schedule times only.

## Data

Schedule and live data come from Valley Regional Transit's GTFS and GTFS Realtime feeds, listed at
https://www.valleyregionaltransit.org/about-us/resources/ and licensed CC BY 3.0. This project is independent and not affiliated with VRT.

## Status

Early version. Arrival times are only as good as the feeds; check them against the real world before trusting them.
