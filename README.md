# Central Oregon Snow

A personal snow forecast app for Mt. Bachelor, Hoodoo, Mt. Hood Meadows, Tumalo Mountain, Tam McArthur Rim and the city of Bend. It's a static site with no build step, and you can add it to an iPhone Home Screen. It works offline with the last forecast it saved.

Forked from [Wasatch BC Atlas](https://github.com/skitech007/wasatch-bc-atlas) by Matt Sanford (MIT). The forecast method is his. This fork drops the Utah-only parts: the 3D backcountry map, Alta's snow report and study-plot snow ratio, the Hidden Peak wind correction, UAC data and the nightly scorecard.

## Places

| Place | Forecast point | SNOTEL used for corrections | Avalanche center |
|---|---|---|---|
| Mt. Bachelor | 7,380 ft, halfway between base and summit | Three Creeks Meadow (815), 5,690 ft, ~17 km N | COAC |
| Hoodoo | 5,185 ft | Hogg Pass (526), 4,800 ft, ~1.6 km | COAC |
| Mt. Hood Meadows | 5,900 ft | Mt Hood Test Site (651), 5,380 ft, ~4 km | NWAC Mt Hood |
| Tumalo Mountain | 7,030 ft, east bowl | Three Creeks Meadow (815) | COAC |
| Tam McArthur Rim | 7,100 ft, above Three Creek Lake | Three Creeks Meadow (815), ~4 km | COAC |
| Bend | 3,650 ft, downtown | None near town height, so the raw models | None |

The forecast points are approximate (see `sources` in `data/resorts.json`). Edit `lat`, `lon` and `ft` there to move one. The NWS grid cell is looked up from the point automatically.

## How the snow forecast is made

1. **Water**: hourly precipitation from NBM, ECMWF, GFS and GEM at the forecast point, via Open-Meteo, with the point's elevation passed in.
2. **Correction** (after `tools/calibrate.py` has run for that place): each model's water is scaled by lead day and storm direction, and its temperature is corrected by month and time of day, all measured against the SNOTEL over winters 2024–25 and 2025–26. Models that missed less get more weight. Where the SNOTEL is more than 3 km away, the model is measured at the SNOTEL itself, so the difference in elevation and location isn't counted as model error. Until a place is calibrated, its page says "raw models".
3. **Snow from water**: rain/snow split from 32°F (all snow) to 37.4°F (all rain), and the Kuchera snow ratio. There's no measured snow ratio for the Cascades yet. Alta's doesn't fit our wetter snow.
4. **Days 5–15**: average of the 82 ECMWF and GFS ensemble runs, corrected the same way. The ensembles also give the odds of a 6"+ day and the likely range.
5. **Snow level, alerts, forecast discussion**: NWS (api.weather.gov), for the point's grid cell and office.
6. **What fell**: the SNOTEL's daily snow-depth change. Mt. Bachelor and Tumalo use Mt. Bachelor's own snow report, and Mt. Hood Meadows its own (the last three days; the phone keeps older days it has seen). Bend uses CoCoRaHS volunteers in town, from the NWS Pendleton bulletin (about a week back; the phone keeps older days it has seen).

Days run 6 pm to 6 pm, OpenSnow's convention.

## Run locally

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080.

## Calibrate

```bash
python3 -I tools/calibrate.py bachelor   # then hoodoo, meadows, tumalo, tamrim
```

This uses only the standard library. It needs network access to `previous-runs-api.open-meteo.com`, `historical-forecast-api.open-meteo.com` and `wcc.sc.egov.usda.gov`, and writes `data/<id>_calibration.json`. Each place takes a few minutes. Then add the new files to `SHELL` in `sw.js` so they work offline.

## Host it

This copy publishes itself: Cloudflare builds and deploys the `empty-moon-66b7` worker on every push to `main` (https://empty-moon-66b7.libtec7.workers.dev).

**Easiest (no command line):** in the Cloudflare dashboard, go to Workers & Pages → Create → upload assets, and drag in this folder. You get a `*.workers.dev` or `*.pages.dev` link. Open it in Safari, tap Share → Add to Home Screen.

**With the Worker** (adds an Open-Meteo pass-through for when the free API rate-limits a phone network, and refreshes the offline copy on each deploy):

```bash
npx wrangler@4 deploy
```

GitHub Pages works too. Without the Worker, bump `CACHE` in `sw.js` when you change files, so phones pick up the new version.

## License

MIT, as the original (`LICENSE`). Forecast data stays under its sources' terms (Open-Meteo CC BY 4.0, NWS and NRCS public domain).

This is a planning aid, not an avalanche forecast. Read COAC or NWAC and make your own decisions in the field.
