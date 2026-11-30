# Changelog

All notable changes to Garage kit. Versions follow [semantic versioning](https://semver.org); each release has a
Docker image at `ghcr.io/taylorshome/garage-kit:<version>` and a GitHub Release with these notes.

## [0.2.2] - 2026-11-30

Service-history import from a CARFAX PDF, a printable service history, and safer Cloudflare deploys.

### Added
- **Service-history import (CARFAX PDF)**: on a vehicle's History tab, **Import service history (CARFAX PDF)**, or
  email the PDF in (Cloudflare Email Routing, or Docker's IMAP email-in). The AI reads every dated record of the report
  (long reports in overlapping parts, a few at a time) and each record is checked against the report text: a date that
  isn't printed drops the record, an odometer that isn't printed is blanked, the VIN must be printed and pass its check
  digit. A review page (`#/history-import/<id>`) shows each record (date, miles, shop and city, the work, the schedule
  jobs it completes, an "already in history" badge for records near a logged service or imported before) to tick;
  accidents, damage, title, owner and registration records are listed as notes and never imported. **Import** turns
  the ticked records into services marked "CARFAX record": a job's last done only moves forward, each odometer reading
  goes into the mileage log, the vehicle's odometer only goes up, and the report's VIN can be saved to a vehicle that
  has none. The same PDF again returns the same import, and a newer report's already-imported records are skipped, so
  nothing is ever duplicated. MCP `get_car` shows `source: "carfax"` on imported services.
  - Nothing talks to CARFAX (no public API, and scraping it is against its terms): you download the PDF yourself.
  - The vehicle is matched by VIN, then year/make/model from the report header, then the public NHTSA VIN decoder
    (`vpic.nhtsa.dot.gov`, already used for Add a vehicle; Docker's outbound filter allows it as before).
  - Email: a subject with CARFAX / AutoCheck / "vehicle history" / "service history", or a PDF that reads like one,
    is a history report; shop invoices that say "reported to CARFAX" stay receipts, Topdon reports stay scans.
  - Works with every `AI_PROVIDER`, local models included (the same tolerant JSON reading as scan analysis,
    `reasoning_effort: low` where the provider accepts it). With `AI_PROVIDER=none` the import button is hidden.
  - `AI_PROVIDER=mock` (the demo, tests, CI) reads the report text by pattern, so the whole import runs without a
    model; Docker's mock now reads PDF text with unpdf like the real providers.
- **Printable service history**: History tab -> **Print / save as PDF**: one clean sheet with the vehicle, VIN, current
  reading and every service newest first; costs only with **Include costs**.

### Fixed
- Receipts: a **cabin air filter** line ("Cabin air filter replaced") no longer also marks the **engine air filter**
  done.
- A service's job could show the wrong "last done" when two services on the same date were logged in the same second
  (a stable tie-break; this was also the occasional e2e failure "log_service with hours marks the oil done by hours").
- Cloudflare deploys: `npm run deploy` now stops before `wrangler deploy` when a D1 migration fails, when wrangler's
  migration prompt is answered "no" (wrangler exits 0 then), or when `wrangler d1 migrations list --remote` still shows
  a pending migration (new `scripts/migrate-remote.mjs`; `npm run db:check` runs the check alone). Previously a skipped
  migration could leave the new code running on an old database.

### Upgrade notes
- One new migration, `0017_history_imports.sql` (a new `history_imports` table, and new columns on `services` and
  `files`; nothing is changed or removed).
- **Docker / Unraid**: the container applies it on start after copying `/data/state` to
  `/data/backups/<time>-before-0017_history_imports/`. On `:0.2` or `:latest`, just pull and re-create the container
  (Unraid: Check for Updates).
- **Cloudflare**: run the update skill ("update my garage"), or `git pull && npm ci && npm run deploy`. Answer yes to
  the migration prompt; the deploy now checks that `✅ No migrations to apply` before it deploys, and stops with an
  error otherwise. Afterwards `npm run db:check` should also say `✅ No migrations to apply`.

## [0.2.1] - 2026-11-30

Scan analysis, and the mechanic's first checks for scan-tool codes.

### Added
- **Scan analysis**: every scan report on a vehicle gets an AI read of the whole report: a one-line headline, **safe
  to drive** (yes / caution / no, as a colored pill), how the codes connect (often one shared cause), each code's
  meaning and likely causes for that vehicle, checks cheapest first, what the freeze frame and readiness monitors say,
  and what changed since the previous scan. It is marked AI-generated, and any code the AI mentions that isn't on
  the scan is dropped. Shown on the Scans tab (**Analyze** / **Analyze again**; the tab updates by itself every 15 s
  while one runs), in MCP `get_car` (`latest_scan.analysis`), and, on Cloudflare, in the email reply. A scan with codes
  also queues one deep-research job on its most urgent code to-do.
- **First checks for scan-code to-dos**: each new "Diagnose P0xxx" to-do gets the mechanic's first-checks note (the
  same box as symptoms), written for that code and including the scan analysis. It shows "Waiting for the mechanic"
  until the scan analysis is done; older code to-dos get an "Ask the mechanic about P0xxx" button.
- Both run in the **background**, so refreshing or closing the page can't cut them off: uploads, inbox assign and
  Analyze only queue the work. Docker starts it right after the scan lands (and checks once a minute); Cloudflare
  runs it from a cron trigger every minute. A run cut off mid-way is retried after 15 minutes, at most 3 times, one
  scan at a time; a running analysis is never queued twice.
- Works with **local models** (Ollama, qwen3 and similar): the analysis tolerates `<think>` blocks, code fences,
  prose around the JSON, trailing commas and small shape differences, gets a large token budget (12,000) with
  `reasoning_effort: low` where the provider accepts it (Workers AI, the Claude API as effort; OpenAI-compatible
  servers only with `AI_SEND_REASONING_EFFORT=1`), and falls back cleanly to "Analysis failed" + **Analyze again**.
- `AI_PROVIDER=mock` (tests, the demo) answers scan analyses too.

### Changed
- Cloudflare: `wrangler.jsonc` now always has one cron trigger, `* * * * *` (was `0 * * * *`, and only with a
  notification integration). The extra minutes only check the AI queue (two small D1 queries when it's empty); the
  hourly job (reminders, research sweep) still runs at minute 0.

### Upgrade notes
- One new migration, `0016_scan_analysis.sql` (adds columns to `scans`; nothing is changed or removed). **Docker**
  applies it on start after copying `/data/state` to `/data/backups/<time>-before-0016_scan_analysis/`; on `:0.2` or
  `:latest`, just pull and re-create the container (Unraid: Check for Updates). **Cloudflare**: the update skill, or
  `npm run deploy` (it re-runs configure, which adds the every-minute cron, applies the migration and deploys).
- Scans from before the upgrade show "Not analyzed yet" with an **Analyze** button; existing code to-dos are left
  as they were (use "Ask the mechanic about ...").

## [0.2.0] - 2026-11-24

Motorcycles, side-by-sides (UTVs) and ATVs, with engine hours.

### Added
- **Vehicle types**: car, truck, van, SUV, motorcycle, UTV and ATV (`cars.vehicle_type`, migration
  `0015_vehicle_types.sql`). Existing cars keep working unchanged: their type comes from the body style they already
  have (sedan / coupe / hatchback -> car, minivan -> van, pickup -> truck, suv -> SUV) and they stay miles-only. The
  type drives the starter schedule, fluids warnings, parts sources, recall source and wording; Add / Edit vehicle
  has a Type picker, and the body-style picker offers the styles that fit it.
- **Engine hours**: hours on the vehicle (`Update hours` on the Overview), on services, receipts and catch-up, an hours
  log with hours/month, and schedule items with `interval_hours`. An item is due by **miles, hours or date, whichever
  comes first** ("soon" = 10% of the hours interval, 2-25 h). **Date-only items** (months only: tire age, battery
  tending, brake fluid) work without any reading. MCP: `update_hours` (meter reading or `add_hours`, never lower by
  accident), `hours` on `log_service`, `update_mileage`, `add_receipt` / `confirm_receipt`, interval_hours on
  `update_schedule_item`.
- **Monthly reading check asks UTVs / ATVs for engine hours** (push, email and Home Assistant; HA's actionable
  notification gets "Enter hours", action `GARAGE_HR_<id>`, at most 300 h above the last reading).
- **Starter schedules per type** (Add a vehicle, the add-car skill / `scripts/add-car.mjs`, MCP `add_car`), each item
  "typical, check your owner's manual":
  - motorcycles by final drive (chain clean/lube + chain & sprockets, shaft final gear oil, or belt inspection),
    cooling (coolant only if liquid-cooled) and fuel system (carb sync + fuel stabilizer if carbureted), plus oil
    (JASO note), valves, plugs, air filter, brake fluid and pads, tire pressure, tire age (5 years, date-only),
    battery tending, fork oil, cables and steering head;
  - UTV (2024 Polaris RZR XP 1000 chart) and ATV (2022 Sportsman 570 chart) by miles, hours or months: break-in oil,
    oil, CVT belt and clutches, air filter + pre-filter, diffs / gearcase, coolant, grease fittings, CV boots, plug,
    brakes, winch, battery, tire age, with "milky fluid after a water crossing = change it now" notes and a
    water-crossing card on Maintenance;
  - cars: the same 12 items as before.
- Drivetrain facts for bikes and off-road (`attrs`: final drive, cooling, fuel system, clutch, shared sump) and
  "needs info" placeholders (VIN, mileage, hours, color, variant) on the garage card, header and Overview.
- **Wet-clutch oil flag**: the fluids card, MCP `get_fluids` and the mechanic prompt mark a wet-clutch bike's engine oil
  **JASO MA/MA2** with "don't use energy-conserving car oil, it can make the clutch slip", plus the shared / separate
  sump note; a bike without parts research gets a generic JASO oil row.
- **Parts sources per type**: bikes Partzilla / RevZilla / BikeBandit / OEM fiche / local dealer; UTVs and ATVs OEM
  dealer fiche / Partzilla / Rocky Mountain ATV/MC / SuperATV. The shopping list groups and the Alternates sort use them
  (cars stay RockAuto first).
- **Recalls**: `GET /api/cars/:id/recalls`, MCP `get_recalls` and "Look up recalls now" on the Research tab: NHTSA for
  cars, trucks and motorcycles (model names matched to NHTSA's list, e.g. "V Star 650" -> "V STAR"; NHTSA's API
  intermittently answers 400 for some models, so it retries once and then returns the nhtsa.gov VIN-check link), and
  the **CPSC** (saferproducts.gov) for UTVs / ATVs, with the cpsc.gov search link and the maker's VIN lookup as the
  fallback.
- **VIN decode** knows motorcycles (vPIC VehicleType MOTORCYCLE -> cruiser / sport / dual-sport / scooter), and
  UTVs / ATVs by model name when vPIC doesn't call it a road vehicle (a Ford Ranger stays a truck); partial VINs
  (`*` for unknown positions) and no-data answers fall back to manual entry. `decode_vin` returns `vehicle_type`.
- **Procedural 3D vehicles** (`public/vehicles3d.js`, in the owner's color): cruiser, sport, dual-sport and scooter
  motorcycles, a UTV (roll cage, bucket seats, long-travel A-arms) and an ATV, plus SVG fallbacks. `specFor()` picks
  them by body style, then type and make/model (V Star, Vulcan, Shadow -> cruiser; RZR, Maverick, Talon -> UTV;
  Grizzly, Sportsman -> ATV); cars map exactly as before.
- **Guided diagnosis**: built-in plans for every UTV, "CVT belt slip / burning smell / loss of power" and
  "overheating" (12 steps each, from the Polaris manuals and owner forums, sources on every step;
  `src/generic-plans.js`). Generic per-type plans (`vehicle: {"type": "utv"}`) also load through
  `load-research.mjs`. AI-generated plans, the mechanic, receipts (hours, and bike / off-road jobs: valves, carb sync,
  final gear oil, chain, fork oil, CVT belt / clutch, diffs, grease) and the research worker know bikes and UTVs.
- Loose names for vehicles in MCP and the app's resolver: "the bike", "the side by side", "the quad", "vstar".
- **Demo vehicles**: `npm run seed-demo -- --bike --utv` (or `npm run demo`, which now seeds all three) adds a 2007
  Yamaha V Star 650 (real public research for the model: specs, fluids with the JASO flag, a 33-item shaft-drive
  schedule, known issues, parts, brand alternates and a hard-starting diagnosis plan; no VIN or mileage, so it shows
  "needs info") and a side-by-side with hours history, next to the demo sedan.
- research-car skill: bike and UTV sources (model forums, OEM fiche, Partzilla / RevZilla / Rocky Mountain, CPSC),
  what to capture for a bike (final drive, cooling, carbs, wet clutch, JASO oil) and hours-based schedules
  (`interval_hours` in `research.json`). add-car skill: vehicle types, vPIC mapping (UTV / ATV confirmed by hand),
  drivetrain facts, hours, CPSC recalls.

### Fixed
- Loader backups (`load-research.mjs` via `loader-safety.mjs`) export one table per wrangler call. Older wrangler
  releases that this kit allows (e.g. 4.69, the minimum in package.json, or a global install the scripts fall back to)
  take a single `--table`, so every multi-table pre-write backup failed there with exit 4.

### Upgrade notes
- The migration runs by itself on Docker; on Cloudflare the update skill (or `npm run deploy`) applies it.
- Home Assistant actionable mileage replies: update the automation's condition to the one in
  `docs/integrations.md` so "Enter hours" replies from UTVs / ATVs reach the garage.
- `decode_vin` / `GET /api/vin/<vin>` now answer `ok: false` with `manual: true` instead of an error when NHTSA has no
  data; the decoded fields are still at the top level and also under `decoded`.

## [0.1.0] - 2026-11-24

First versioned release.

### Added
- **Docker / Unraid self-hosting** as a second way to run the garage, next to Cloudflare. The same Worker code runs in
  workerd (Cloudflare's open-source Workers runtime) through Miniflare, with SQLite-backed D1 and KV in `/data`.
  `docker run`, `compose.yaml`, and an Unraid Community Applications template (`unraid/garage-kit.xml`).
  - Database migrations run automatically on start (idempotent), with a copy of `/data/state` taken first when an
    upgrade brings new ones.
  - Configuration by environment variables, or Docker secrets via `*_FILE`. Session key, VAPID keys and the research
    worker token are generated once and kept in `/data/secrets.json`, so restarts don't sign anyone out.
  - Hourly scheduled job (reminders, research queue, receipt notices), `/healthz` and a Docker `HEALTHCHECK`,
    graceful shutdown, non-root image, multi-arch (amd64 + arm64).
  - Outbound filter: fetches to private / LAN / metadata addresses are refused unless you configured that host
    (AI server, Home Assistant, OIDC issuer, `OUTBOUND_ALLOW_HOSTS`), checked again at connect time.
  - `TRUST_PROXY` for reverse proxies and tunnels; secure cookies whenever the request arrives over HTTPS.
  - `garage` helper in the container: `backup`, `run-scheduled`, `email-in`, `hash-password`, `research-token`. The
    kit's scripts (`add-car`, `load-research`, `seed-demo`) work against a container with `GARAGE_DOCKER=<name>`.
- **Pluggable AI** (`AI_PROVIDER`): `openai-compatible` (Ollama, LM Studio, OpenAI, OpenRouter...), `anthropic`
  (Claude API), `cloudflare-rest` (Workers AI over REST on your own account) or `none` (AI features hidden). Separate
  chat, fast and vision models. The retry / continue / fallback wrapper works the same on every provider. The
  Cloudflare deploy keeps the Workers AI binding.
- **Email-in by IMAP** for Docker: polls one mailbox folder and runs the same email handler, sender allowlist and
  DMARC/SPF check as Cloudflare Email Routing. Off by default.
- `AI_FAST_MODEL` (Cloudflare and Docker): an optional cheaper model for symptom first checks and email reading.
- The app version in Settings → About, the page footer, `/api/me` and `/api/health`.
- CI (tests + Docker build and end-to-end test) and a tag-driven release workflow (GitHub Actions, `GITHUB_TOKEN` only).
- Docs: `docs/docker.md` (quick start, settings, HTTPS with Cloudflare Tunnel / Tailscale Funnel / a reverse proxy,
  Ollama models, upgrades, backups, troubleshooting); "Choose how to host" in the README; the setup and update skills
  cover Docker.
