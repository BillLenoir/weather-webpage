# Architecture

This file records the decisions behind the code and the reasons for them. It exists because most of them are cheap to "simplify" into something that looks equivalent and isn't — switching the provider's unit parameters, labelling a day "Today", or converting a timestamp. If you fork this repository, read this before changing anything in `src/`.

For deployment steps see [SETUP.md](SETUP.md). For what the project is, see the [README](../README.md).

Each decision has the same shape: a heading, the rule in a line, the details, and why.

## Don't simplify these

Each of these looks redundant or overcomplicated, and isn't.

- Setting the provider's unit parameters instead of converting at render time. [Why](#units-convert-at-render-time)
- Parsing provider times into `Date` objects, or converting `fetchedAt` out of UTC. [Why](#times-stay-as-the-provider-returns-them)
- Labelling a forecast day "Today" or "Tomorrow". [Why](#weekday-names-never-today)
- Treating a null `precipProbability` as falsy, or clamping a percentage. [Why](#a-missing-value-is-an-em-dash-never-a-zero)
- Making an unrecognized WMO code throw. [Why](#an-unrecognized-wmo-code-falls-back)
- Putting units in column headers, or unit words in values. [Why](#column-headers-name-the-quantity-never-the-unit)
- Adding a `raw()` helper to skip escaping. [Why](#every-interpolated-string-is-escaped-by-default)
- Interpolating anything into the stylesheet. [Why](#one-stylesheet-inlined-serving-both-documents)
- Adding a `prefers-color-scheme` rule. [Why](#data-period-is-the-only-thing-that-changes-a-colour)
- Ignoring or deleting `cdk.context.json` because it's generated. [Why](#the-hosted-zone-lives-outside-the-stack)
- Removing the stack's `validateAndResolve` call because the handlers make it too. [Why](#validation-runs-at-synth-time)
- Adding retries, on either function or on the schedule's target. [Why](#nothing-retries)
- Granting the renderer write access to the data bucket, or moving the S3 event to the site bucket. [Why](#a-render-cant-trigger-another)
- Switching the cache policy to `CachingDisabled`, or invalidating on every render. [Why](#pages-expire-on-their-own)
- Removing the CloudFront Function because `defaultRootObject` is set. [Why](#a-function-appends-indexhtml)
- Renaming a construct ID, or moving it to a different parent. [Why](#physical-names-are-generated-construct-ids-are-permanent)
- Re-running the deploy fetch on a timestamp. [Why](#a-deploy-populates-the-site)
- Replacing the fetcher's renderer-code environment variable with `invalidateVersionBasedOn`. [Why](#how-the-deploy-fetch-works)
- Making the deploy fetch asynchronous. [Why](#a-failed-deploy-fetch-fails-the-deploy)
- Emptying the `compile` task. [Why](#the-build-type-checks-src)

## Contents

- [Pipeline](#pipeline)
  - [The S3 object is the contract](#the-s3-object-is-the-contract)
  - [A render can't trigger another](#a-render-cant-trigger-another)
  - [On failure, write nothing](#on-failure-write-nothing)
  - [Nothing retries](#nothing-retries)
  - [History is kept for an accuracy comparison](#history-is-kept-for-an-accuracy-comparison)
  - [One history object per fetch, keyed by time alone](#one-history-object-per-fetch-keyed-by-time-alone)
  - [History first, then `latest.json`](#history-first-then-latestjson)
- [Data model](#data-model)
  - [The snapshot is page-agnostic](#the-snapshot-is-page-agnostic)
  - [Units convert at render time](#units-convert-at-render-time)
  - [Times stay as the provider returns them](#times-stay-as-the-provider-returns-them)
  - [Provider conventions stop at the adapter](#provider-conventions-stop-at-the-adapter)
  - [Zod validates at the runtime boundaries](#zod-validates-at-the-runtime-boundaries)
- [Configuration](#configuration)
  - [Everything a fork changes lives in three places](#everything-a-fork-changes-lives-in-three-places)
  - [Config is TypeScript, validated beyond its types](#config-is-typescript-validated-beyond-its-types)
  - [Validation and derivation are one call](#validation-and-derivation-are-one-call)
  - [Validation runs at synth time](#validation-runs-at-synth-time)
  - [The fetch interval is used twice](#the-fetch-interval-is-used-twice)
  - [Array order is display order](#array-order-is-display-order)
- [Presentation](#presentation)
  - [Minimal by default](#minimal-by-default)
  - [Page structure](#page-structure)
  - [Time](#time)
  - [Conditions](#conditions)
  - [Numbers](#numbers)
  - [Markup safety](#markup-safety)
  - [Styling](#styling)
- [Delivery](#delivery)
  - [Pages expire on their own](#pages-expire-on-their-own)
  - [A function appends `index.html`](#a-function-appends-indexhtml)
  - [Everything deploys to us-east-1](#everything-deploys-to-us-east-1)
  - [The hosted zone lives outside the stack](#the-hosted-zone-lives-outside-the-stack)
  - [Alerts go out by email, through SNS](#alerts-go-out-by-email-through-sns)
- [Infrastructure](#infrastructure)
  - [One command builds it, one tears it down](#one-command-builds-it-one-tears-it-down)
  - [The deploy role will get its own stack](#the-deploy-role-will-get-its-own-stack)
  - [One stack, built from constructs](#one-stack-built-from-constructs)
  - [Physical names are generated, construct IDs are permanent](#physical-names-are-generated-construct-ids-are-permanent)
  - [What a teardown deletes](#what-a-teardown-deletes)
  - [Both functions get 256 MB, 30 seconds and arm64](#both-functions-get-256-mb-30-seconds-and-arm64)
  - [A deploy populates the site](#a-deploy-populates-the-site)
  - [How the deploy fetch works](#how-the-deploy-fetch-works)
  - [A failed deploy fetch fails the deploy](#a-failed-deploy-fetch-fails-the-deploy)
  - [Deploy and scheduled fetches can overlap](#deploy-and-scheduled-fetches-can-overlap)
- [Testing](#testing)
  - [Tests cover pure functions](#tests-cover-pure-functions)
  - [Renderer fixtures are derived, not recorded](#renderer-fixtures-are-derived-not-recorded)
  - [Renderer tests assert on content, not markup](#renderer-tests-assert-on-content-not-markup)
  - [The build type-checks `src`](#the-build-type-checks-src)
  - [Stack tests target parts of the template](#stack-tests-target-parts-of-the-template)
  - [The weather config is a stack prop](#the-weather-config-is-a-stack-prop)
  - [The deploy fetch is also checked on a deploy](#the-deploy-fetch-is-also-checked-on-a-deploy)

## Pipeline

An EventBridge Scheduler schedule runs the fetcher hourly, and a deploy runs it once more (see [A deploy populates the site](#a-deploy-populates-the-site)). The fetcher calls the weather provider, normalizes the response to a `Snapshot`, and writes it to the data bucket as `latest.json` plus a timestamped copy under a history prefix. That write raises an S3 event, which invokes the renderer. The renderer reads the snapshot, writes one HTML page per configured page to the site bucket as `<slug>/index.html` plus a root `index.html` listing them, and CloudFront serves them.

### The S3 object is the contract

There is no direct invoke and no Step Functions between the two Lambdas: the fetcher's write raises an S3 event, and the event runs the renderer.

- The S3 event fires on objects created under the `latest.json` prefix. S3 filters by prefix and suffix, not by exact key, and nothing else written starts with it, so writing the history copy doesn't fire a second render.
- It fires on any kind of create, not only a `PUT`, which is what makes replaying an old snapshot a one-line copy of a history object onto `latest.json`.
- The renderer ignores the event's contents and reads `latest.json` by key, so a manual invoke with no payload re-renders too.

**Why:** either a valid snapshot exists or it doesn't, and the renderer can be run against any snapshot, including an old one from the history prefix.

### A render can't trigger another

The renderer reads only from the data bucket and writes only to the site bucket, and the event fires only on the data bucket.

- The renderer has no write access to the data bucket at all, and a stack test checks that.

**Why:** if the renderer ever gained that access, or the event moved to the site bucket, every render would start the next one.

### On failure, write nothing

If a fetch fails, the fetcher throws and no snapshot is written.

- The renderer never runs, and the previous pages stay up with their original timestamps.
- This is why the page-level timestamp is load-bearing rather than decoration, and why a CloudWatch alarm on renderer errors matters: a failed render is invisible by design.

**Why:** a stale page with a visible timestamp is a better failure mode than a page that is blank or half-updated.

### Nothing retries

Both functions are set to `retryAttempts: 0`, and so is the schedule's target.

- Both Lambdas are invoked asynchronously — the renderer by the S3 event, the fetcher by the schedule — so an error either one throws would be retried by Lambda itself, twice by default.
- The schedule's retry policy covers only failures to deliver the invocation, such as a missing permission, and by default it keeps trying 185 times over 24 hours.
- The deploy-time fetch is a synchronous call, with no retries to disable.

**Why:** the failures a retry would meet again — a bad config, a malformed snapshot, a provider schema change — would otherwise log three identical errors and fire the alarm on each one, which teaches whoever reads it to treat the alarm as noise. A genuinely transient failure costs at most one interval, because the next scheduled fetch triggers a fresh render.

### History is kept for an accuracy comparison

The history prefix is kept for a future forecast-accuracy comparison: what was predicted for a day versus what happened.

- A snapshot records the coordinates and elevation the provider returned rather than the ones that were configured.

**Why:** an old snapshot has to be self-describing.

### One history object per fetch, keyed by time alone

A fetch writes one snapshot holding every location, so the history copy is one object, at `history/<fetchedAt>.json` with the colons replaced by dashes. `latest.json` sits at the bucket root.

- The key is built from the snapshot's own `fetchedAt` rather than a fresh clock, so the key and the contents can't disagree.
- `fetchedAt` comes from `toISOString`, which is fixed-width, so the keys sort chronologically in S3's byte-order listing and a day or a month is a prefix query.

**Why time alone:** which locations and pages a snapshot covers is in the snapshot.

### History first, then `latest.json`

The two writes happen one after the other, history first. Both copies are the same serialized bytes.

**Why:** if the second write fails, what's left is a history copy that was never rendered, rather than a render whose snapshot was never kept.

## Data model

### The snapshot is page-agnostic

`Snapshot` (`src/shared/model.ts`) is a map of location id to weather, not a page model.

- The fetcher takes the union of every page's locations and dedupes by id.
- Location ids are global: two pages using the same id must mean the same place.

**Why:** a location shared by two pages is fetched once, and adding a page needs no refetch.

### Units convert at render time

The snapshot is metric. Units are converted at render time, per page.

- This is the decision most likely to be "simplified" by setting the provider's unit parameters instead.

**Why:** that would be wrong twice over: one fetch has to serve pages that may ask for different units, and the history files have to stay comparable across future config changes.

### Times stay as the provider returns them

Local ISO strings with no offset for `current.time`, `sunrise` and `sunset`, and `YYYY-MM-DD` dates, stored exactly as returned.

- They are never parsed into `Date` objects anywhere in the pipeline; formatters slice strings and index lookup tables.
- Each location's `daily[0]` is that location's own local today, which can differ from another location's in the same snapshot.
- `fetchedAt` is the one UTC instant in the model.

**Why:** parsing an offsetless string as if it were an instant is what the no-`Date` rule exists to prevent. The one permitted use of `Date` is in [Dates and weekdays come from string slices](#dates-and-weekdays-come-from-string-slices).

### Provider conventions stop at the adapter

The adapter normalizes provider conventions — `is_day` 0/1 becomes an `isDay` boolean — so provider vocabulary never reaches the renderer.

- Field names carry their units: `temperatureC`, `windKph`, `precipitationMm`.

### Zod validates at the runtime boundaries

The provider response in the fetcher, and the snapshot read from S3 in the renderer.

- Types are derived with `z.infer` rather than hand-written alongside the schemas.
- Provider schemas model only the fields that are consumed and stay non-strict, so a new field from the provider never fails a fetch.

## Configuration

### Everything a fork changes lives in three places

Personal values stay out of every other source file.

- `src/config/site.config.ts`: account, region, domain, subdomain, project name, copyright owner.
- `src/config/weather.config.ts`: source, fetch interval, and the pages, each with a slug, title, locations and display settings.
- `bootstrap/*.json`: GitHub owner/repo and account id.

`cdk.context.json` also holds an account ID and a hosted zone ID, but CDK writes it from `site.config.ts`; it isn't edited by hand.

### Config is TypeScript, validated beyond its types

The compiler checks the config's shape. What it cannot check is checked by `validateAndResolve` in `src/config/validate.ts`:

- there is at least one page, and every page has at least one location;
- slugs are unique and URL-safe;
- ids are unique within a page, and one id never means two different coordinate pairs;
- `forecastDays` is a whole number between 1 and 7;
- the fetch interval is a whole number of minutes, at least one, since the schedule's `rate()` takes nothing else;
- coordinates are in range;
- `display.current` is non-empty and duplicate-free;
- titles and labels are non-empty.

Every problem is collected and reported in one error.

**Why:** a config with three mistakes should cost one round of fixing, not three.

### Validation and derivation are one call

The same call also _derives_ what the handlers need: the deduplicated union of locations in request order, and the fetch depth as the largest `forecastDays` across pages.

**Why:** validation and derivation can't drift apart.

### Validation runs at synth time

The stack calls `validateAndResolve` as it builds, not only the handlers at startup.

- Nothing in `WeatherConfig` arrives at runtime; it is a TypeScript literal compiled into both bundles.
- So a bad config fails `npx projen build`, fails CI, and fails `cdk deploy`, rather than passing a green deploy and surfacing as a Lambda init error.
- The handlers call it again at startup as a backstop.

**Why:** these are mostly fetcher constraints. If they failed at runtime, a bad snapshot would be written before the renderer ever ran.

### The fetch interval is used twice

By the stack, as the schedule, and by the renderer, as the `meta refresh` interval.

### Array order is display order

For pages, locations and current fields alike.

## Presentation

### Minimal by default

Every element on the page has to earn its place. The test for anything new is whether a reader would miss it.

- That is why there is no unit legend: a page is read by people who know whether they think in Fahrenheit or Celsius, and printing `°F` beside every number tells them nothing they didn't already know.
- The two timestamps survive this test because they are the only evidence that the pipeline ran; decoration doesn't.

### Page structure

#### A page is one document

`renderPage` is the one place markup stops being `SafeHtml`.

- Its head carries a charset, a viewport, the `meta refresh` and the title. Without the viewport, a phone renders the page at 980px and the portrait-width constraint is gone.
- Its body carries the title again as an `<h1>`, one section per location in config order, and the footer's single `Updated` line.
- There is no `<main>` and no copyright line: a landmark exists to be skipped to, and there is no navigation here to skip past.

**Why it stops there:** nothing wraps a complete document, so nothing can escape it a second time.

#### Each location is a section holding two tables

The section carries the location id as its `id`, and a `data-period` of `day` or `night` taken from the observation's `isDay`.

- The `id` lets a page be linked straight to one location.
- `data-period` is the hook a stylesheet needs to say it's dark out, since there is no client-side JavaScript and saying so in words would cost a row.
- Current and Forecast are separate tables, styled to read as one continuous block: the section clips them, the captions are out of flow and a single rule marks the seam. Columns aligned across that seam is the one thing that isn't achievable.

**Why two tables:** their fields don't align. An observation has wind, humidity and an amount that fell; a day has a high, a low and a chance of rain; a single table would carry a hole in every row. The merged table that would align the columns would also have invalidated `display.current`, since the current fields and the forecast fields would then have to share one column set.

#### Both are real data tables, and one function builds them

`renderTable` owns every `<table>`, `<caption>`, `<th>`, `scope` and `<td>` on the page; its callers decide only what the columns mean.

- Column headers name the fields and a row header names the time — `Now` for the observation, a weekday for each forecast day — so a screen reader announces "Thu, High, 63 degrees" rather than reading cells with nothing to anchor them.
- The caption is each table's accessible name.
- The corner cell where the two header axes meet belongs to neither, so it is a `<td>` and not a `<th>`.
- Cells are values rather than markup, which is what lets `renderTable` escape a plain string on the way in and pass a `SafeHtml` fragment through untouched.
- The condition cell is the only one that needs a fragment. It carries an `aria-hidden` emoji beside its label, because a screen reader would otherwise announce the glyph by its Unicode name and either repeat the label or contradict it.
- A row whose cell count doesn't match the columns throws.

**Why it throws:** the alternative is a page that pairs values with the wrong headers, which reads plausibly and is wrong.

#### The root index is a list of links

A list of links and nothing else.

- Everyone reads their own page and bookmarks it, so the index exists mainly so the site's root isn't a 403.
- It holds no weather, which is why it has no footer and no `meta refresh`: there is nothing for a reload to refresh, and the instinct to make it match a page is worth resisting.
- Its hrefs are `/<slug>/`, with the trailing slash. Without it the link still works, but every click costs a redirect.
- An href is the one context the escaping helper deliberately doesn't cover, because a `javascript:` scheme survives escaping intact. It is safe here only because the path is rooted and `validateAndResolve` has already proved every slug URL-safe, and it stops being safe if either of those changes.

#### No client-side JavaScript

Pages refresh themselves with `<meta http-equiv="refresh">`, derived from the fetch interval rather than a separate constant.

### Time

#### Two timestamps, labelled differently

- Each location's section shows `Observed 5:15 PM` from that location's `current.time`: the provider's observation time, already local, so no timezone math.
- The footer shows `Updated 2026-09-23 21:15 UTC` from `fetchedAt`, as plain UTC with no conversion.

**Why:** they answer different questions, and without the page-level one there is no single freshness signal. A location whose observation happens to be recent could otherwise sit beside a stale one with nothing to distinguish them.

#### Weekday names, never "Today"

Forecast days are three-letter weekday names (`Mon`), never "Today" or "Tomorrow".

- `forecastDays` is capped at 7 — ours, not the provider's limit of 16 — because an eighth row would repeat a weekday and the rows carry no date.

**Why:** the page can be up to an hour stale at any time of day, and a stale "Today" is confidently wrong. A stale weekday name is visibly wrong instead.

#### Dates and weekdays come from string slices

Dates and weekdays are built from string slices and fixed name arrays, never `toLocaleDateString`.

- The one permitted use of `Date` in the whole pipeline is computing a weekday: `new Date(Date.UTC(y, m - 1, d)).getUTCDay()`.

**Why that one is safe:** it is constructed from integers and read in UTC, so it never parses an offsetless string as if it were an instant, which is what the no-`Date` rule exists to prevent.

### Conditions

#### One emoji per icon, never a pair

`describeCondition` returns `{ label, icon }`, and the icon is a single emoji per display group.

- Returning both means moving to inline SVG later doesn't change its callers.

**Why:** pairs don't combine into a single glyph, and they break cell alignment.

#### Icons are per group, labels are per code

`src/renderer/conditions.ts` maps all 28 WMO codes Open-Meteo reports. Several share an icon; labels are per code, in sentence case.

- The label carries what the icon can't, including the intensity: `Light drizzle`, `Drizzle` and `Heavy drizzle` all show 🌦️.

**Why:** emoji cannot tell drizzle from rain or light snow from heavy.

#### Only the clear-sky codes vary by day and night

Clear and Mainly clear show 🌙 at night, and Partly cloudy shows ☁️. Rain at night is still rain.

- That makes Partly cloudy and Overcast share ☁️ after dark, distinguished by label alone, which is the same trade as drizzle against rain.

**Why:** the question those rows answer at night is whether you'll see the stars.

#### Emoji carry U+FE0F only where needed

The variation selector goes only on glyphs that need it; `src/renderer/conditions.ts` says which. A test asserts each icon is exactly one glyph that renders in color, which is what catches a pasted pair.

#### An unrecognized WMO code falls back

It is the one place in the renderer that doesn't fail loudly on unexpected input.

- The code is logged and appears in the label — `Unknown (101)` — so a gap in the table is findable later rather than silent.
- Everything else the renderer can't make sense of — a missing location id, too few days — throws, because those mean the page would be wrong rather than incomplete.
- Both of those errors name what they were rendering. The missing-id one names the page as well as the id and lists the ids the snapshot does have, since what it usually means is a snapshot older than a config change.

**Why:** a provider adding a code should cost one odd-looking cell, not the whole page.

### Numbers

#### Rounding happens in the formatters

Never in a template: whole degrees, whole units of wind speed, one decimal for inches and whole millimetres.

- Halves round toward positive infinity, which is plain `Math.round`, so `-2.5` becomes `-2`.

**Why plain `Math.round`:** weather sources don't agree on half-rounding, and a degree either way is noise.

#### A missing value is an em dash, never a zero

`precipProbability` is the one nullable field in the model, and the check for it is `=== null`, not a falsy test.

- Values outside 0–100 are shown as they arrive rather than clamped: a 120 from the provider is worth seeing on the page rather than quietly massaged into something plausible.

**Why:** a 0% chance of rain and no forecast at all are different facts, and a falsy test would collapse them.

#### Formatters carry symbols but not unit words

`formatTemperature` gives `72°`, `formatHumidity` gives `76%`, `formatWind` gives `14 NW` — never `72°F`, `14 mph` or `0.1 in`.

- `°` deliberately doesn't say which scale.
- Precipitation amounts have no symbol, so they appear as a bare number with the column header doing the work.
- There is one formatter per dimension — temperature, wind, precipitation and percentages — rather than a generic dispatcher, because each owns its own conversion, rounding and shape.
- Percentages have two formatters rather than one: humidity is always present, while precipitation probability is the model's one nullable field, so they differ in signature rather than in output.

**Why:** a degree sign or a percent sign is part of reading the number; spelling out the unit tells readers what they already know.

#### Column headers name the quantity, never the unit

`Condition`, `Temp`, `Feels`, `Humidity`, `Wind`, `Precip`, and not `Precip (in.)`.

- Precipitation is where this is most tempting, because its formatter is the one that emits no symbol at all. But a bare `0.1` is legible to a reader who chose inches, and the magnitude distinguishes the scales on its own, since the same rain reads `0.1` or `2.5`.
- The headers are abbreviated because they are columns on a page that has to fit a phone in portrait, where every character is width the first location can't spare.
- `CURRENT_COLUMNS` is a single `Record<CurrentField, { label, cell }>` rather than a label table beside a switch, so the compiler rejects a new `CurrentField` that has a header but renders nothing, or renders but has no header. `condition` needs no special case, since its header names the quantity exactly as the others do.

**Why:** a unit in the header is the unit legend again, distributed across the top of the table rather than blocked at the foot of the page, and it doubles with the formatter's own symbol: `72°` under `Temp (°F)` states the scale twice.

#### Wind direction uses 8 compass points

Each spans 45°, rounded to the nearest.

- An exact boundary falls in the clockwise sector — 22.5° is NE, not N — which is the same half-up rule the rounding uses everywhere else, so N covers 337.5° up to but not including 22.5°.
- When the speed rounds to zero the direction is dropped entirely and the page shows `0`.

**Why drop it:** a bearing is meaningless at a standstill, and printing one implies a precision the reading doesn't have.

### Markup safety

#### Every interpolated string is escaped by default

Markup is built with a tagged template that escapes plain strings and passes `SafeHtml` through untouched — the type its own output carries.

- So a nested fragment composes without being escaped twice.
- The opt-out is the type rather than a `raw()` helper somebody will reach for by habit.

**Why:** the alternative, a list of which values need escaping, is a list someone will forget to extend.

### Styling

#### One stylesheet, inlined, serving both documents

`src/renderer/styles.ts` exports a single `<style>` block that `renderPage` and `renderIndex` both carry.

- The cost is a few selectors the index never uses, which is less than two sheets maintained in parallel.
- The CSS is written literally inside the template and never interpolated: the escaping helper is right for text and attribute values and wrong for style content, so an interpolated selector arrives with its quotes as entities and the rule is silently dead.
- Nothing in the sheet has a value to substitute, which is why it's a constant. Its explicit `SafeHtml` annotation is required, not redundant; `styles.ts` says why.

**Why:** a page is one object with one cache policy, and the index can't drift out of the palette.

#### `data-period` is the only thing that changes a colour

Every colour inside a section reads a custom property set by `section[data-period='day']` or `[data-period='night']`, and the page frame around the sections is fixed.

- There is deliberately no `prefers-color-scheme` rule.

**Why:** one snapshot can hold three locations in three different periods, so a page that inverted itself as a whole would have to pick one of them and be wrong about the others.

#### Captions are hidden by a rule on the element

Not by a class the renderer applies, because every caption on this site is hidden.

- They stay each table's accessible name, and taking them out of flow is also what keeps the two tables touching.

#### The phone is the layout constraint

Not the desktop. Six columns of current conditions have to fit in portrait.

- The headers are abbreviated.
- Nothing is `nowrap`: the condition label wraps rather than pushing the table past the viewport.
- One media query buys back cell padding at the narrow end, where a single-word header like `Humidity` can't wrap to make room.
- Paring the columns down stays a config edit: `display.current` decides how many there are, so the stylesheet never has to know.

#### The favicon is a data URI, not a file

`src/renderer/favicon.ts` holds a small SVG inlined into the `<link rel="icon">` of both documents.

- The whole SVG is percent-encoded in one call, which isn't optional; `favicon.ts` says why.

**Why:** the same reason the stylesheet is inlined. The page stays one object, the stack has nothing extra to upload, and there is no second request that can 404.

## Delivery

### Pages expire on their own

The rendered HTML is uploaded with a short `Cache-Control` max-age (around 300 seconds), set on the `PutObject` call. There are no per-render CloudFront invalidations.

- The distribution uses a cache policy that honors origin `Cache-Control` (`CachingOptimized`), so the page expires on its own. Don't switch it to `CachingDisabled`.

### A function appends `index.html`

A CloudFront Function on viewer request appends `index.html` to URIs ending in `/`, and redirects `/<slug>` to `/<slug>/`.

- A last segment containing a dot is treated as a file and passes through.
- The redirect is a 301 to an absolute URL; `index-rewrite.ts` says why it can't be relative.
- `defaultRootObject` is set too, only as a backstop.
- A path that matches nothing returns S3's 403. There is no custom error page.

**Why it's required:** `defaultRootObject` only applies at the root, so `/<slug>/` would otherwise return 403 against an origin-access-control origin.

**Why redirect:** people leave the slash off when they type or share an address, and that would be a 403 too. Redirecting, rather than serving the page at both, keeps one URL per page.

### Everything deploys to us-east-1

**Why:** CloudFront requires its ACM certificate there.

### The hosted zone lives outside the stack

The stack looks it up by name and adds records, and never creates or deletes the zone.

- The lookup's result is cached in `cdk.context.json`, which is committed.

**Why it's committed:** the build synthesizes the stack, and CI builds have no AWS credentials to look the zone up with.

### Alerts go out by email, through SNS

Alarms notify an SNS topic with an email subscription, and the address is an optional field in `site.config.ts`.

- A fork that leaves it unset still gets the alarms, but sees them only in the CloudWatch console.
- The subscription is declared in the stack rather than added by hand, so replacing the topic can't silently drop it.
- If you want a text, add a carrier's email-to-SMS address as a second subscription.

**Why email rather than SMS:** sending SMS from AWS in the US requires a registered origination identity, which means a registration process and a monthly fee for a few messages a year.

## Infrastructure

### One command builds it, one tears it down

`npx projen deploy` creates everything in the stack, including waiting for the certificate to validate through DNS, and `npx projen destroy` removes it. A few things deliberately live outside the stack:

- the CDK bootstrap, which every CDK app in the account and region shares;
- the hosted zone, which outlives the app and whose name servers would change if it were recreated;
- the repository's GitHub settings;
- the GitHub deploy role, for now, applied by hand from `bootstrap/*.json`.

### The deploy role will get its own stack

It is planned to move into a second stack that is deployed only from a workstation, never by CI.

- That stack will reference the account's existing GitHub OIDC provider rather than create it, since an account can have only one.

**Why:** the role CI runs as is never something CI can change.

### One stack, built from constructs

The stack is composed of a few constructs, each in its own file, and wires them together:

- the data pipeline: data bucket, both Lambdas, schedule, S3 event;
- site delivery: site bucket, certificate, distribution, CloudFront Function, DNS records.

Site delivery owns the site bucket, because the bucket belongs with the distribution that serves it; the pipeline receives it in order to grant the renderer write access.

**Why not a separate stateful stack:** splitting stateful resources into a stack of their own, which AWS recommends for larger apps, would add cross-stack references for protection that a removal policy already gives.

### Physical names are generated, construct IDs are permanent

Bucket names and the like are left to CDK, never set.

- So a retained resource can never block the next deploy by holding its name, and a second copy of the stack can be deployed beside the first.
- The construct IDs in the code are the opposite: they become CloudFormation logical IDs, so renaming one, or moving it to a different parent, replaces the resource. For a bucket that means a new, empty bucket and the old one deleted.

### What a teardown deletes

Everything that can be regenerated is destroyed with the stack.

- The site bucket and the Lambda log groups are destroyed, the bucket emptied first.
- The data bucket is destroyed the same way while the project is in development, when its history is disposable.
- Before the site goes live, the data bucket moves to `RETAIN`, because the history is the one thing in the stack that can't be regenerated. The switch doesn't replace the bucket, but it is more than the deletion policy: emptying the bucket on delete is only allowed alongside `DESTROY`, so that setting and the custom resource behind it come off too.
- Log groups the stack doesn't declare are left behind: the helper Lambdas CDK adds to empty the buckets, to configure the S3 event and to run the deploy-time fetch write to `/aws/lambda/...` groups that Lambda creates on first use, outside CloudFormation.

### Both functions get 256 MB, 30 seconds and arm64

Each function logs to a log group the stack declares, kept for a month.

- Memory is also the CPU setting, and 256 MB is the usual floor for Node with the AWS SDK; below it, cold starts slow noticeably. Cost doesn't enter into it: a few hundred GB-seconds a month against a free tier of 400,000.
- The timeout sits well above the fetcher's own 10-second abort on the provider call, so a slow provider fails with that clear error rather than a bare timeout, and a renderer anywhere near 30 seconds is broken and should fail.
- Arm64 is cheaper per GB-second, and the bundles are plain JavaScript with nothing native.

### A deploy populates the site

A deploy that changes either Lambda's code or configuration invokes the fetcher once. The renderer still runs only from the S3 event.

- A first deploy fetches too, alongside the schedule's own first run: a new rate schedule runs as soon as it's created, which also covers a redeploy after a teardown, so a first deploy fetches twice, seconds apart.
- What decides whether a deploy re-runs the fetch is the functions themselves, never a timestamp: a timestamp would make every synth differ, so `cdk diff` would never come back clean.

**Why:** a change shows up within seconds rather than at the next scheduled fetch.

### How the deploy fetch works

The fetch is CDK's `Trigger`, pointed at the fetcher's current version.

- It invokes that version during the deploy and runs again whenever the version is replaced, which is whenever the fetcher's code or configuration changes.
- A renderer-only change has to count as well, so the renderer's code hash — its bundle's S3 key, which is a content hash — is set on the fetcher as an environment variable the handler never reads.
- The trigger runs after the renderer and the data bucket's notification are in place, so the render it causes uses the renderer's new code and, on a first deploy, the notification exists before `latest.json` is written.
- Superseded fetcher versions are deleted.

**Why an environment variable:** it has to be a real change to the function. Lambda publishes a new version only when the code or configuration differs from the last one, so marking the version stale without changing the function, which is what `invalidateVersionBasedOn` does, fails the deploy with "A version for this Lambda function exists".

### A failed deploy fetch fails the deploy

The invoke is synchronous, so a fetcher that throws fails the trigger, and CloudFormation rolls the stack back.

- The rollback invokes the trigger again with its previous properties, which runs the previous fetcher version, so the rollback also refreshes the site with the code it restored.
- That has one sharp edge. If the provider is down during a deploy that changes either function, the rollback's fetch fails as well, and the stack stops in `UPDATE_ROLLBACK_FAILED`, where every later deploy fails until it is recovered by telling CloudFormation to skip the trigger, which has nothing to undo (see [Troubleshooting](SETUP.md#troubleshooting)).

**Why synchronous:** broken fetcher code doesn't stay deployed. An asynchronous invoke would avoid the sharp edge, at the cost of broken fetcher code deploying cleanly and showing up only as a stale page. An outage that coincides with a code-changing deploy is rare enough to accept.

### Deploy and scheduled fetches can overlap

A deploy-time fetch can overlap a scheduled one, and nothing prevents it.

- Each S3 write is atomic and the last writer wins, so the worst outcome is a page built from the snapshot that is a few seconds older.
- The history key is built from the full `fetchedAt` instant, so two fetches seconds apart each keep their copy, and the history isn't one snapshot per interval: every deploy adds one.

**Why no guard:** capping the fetcher at one concurrent run would be worse. The losing invocation would be throttled, failing the deploy or, with no retries, silently dropping the scheduled fetch.

## Testing

### Tests cover pure functions

Provider adapters are tested against recorded responses in `test/fixtures`. Handlers stay thin and are not tested.

- The recordings deliberately span a local date boundary and a day/night split, because several tests depend on both.

### Renderer fixtures are derived, not recorded

They are built by running a provider fixture through `toSnapshot`.

**Why:** they cannot drift from what the adapter actually produces.

### Renderer tests assert on content, not markup

That the Fahrenheit value appears, that a forecast has one row per day, that two locations show different weekdays.

- The stylesheet is asserted only as a whole: that it arrives unescaped, and that both documents carry the same one.

**Why:** markup changes in a styling pass shouldn't break them, and asserting individual rules would be the styling pass breaking the tests it was promised not to.

### The build type-checks `src`

`compile` runs `tsc --noEmit -p tsconfig.json`, which projen doesn't do on its own.

- A CDK app runs from ts-node and jest, so projen leaves the `compile` task with no steps, and nothing would then run `tsc` over `src` at all.
- ts-jest type-checks only what the tests import and never emits declarations, and `cdk synth` loads a module graph that never reaches the renderer.

**Why:** a declaration-only error can pass a green CI that way — one did. An empty-looking `compile` on a CDK app is not evidence that it's supposed to be empty.

### Stack tests target parts of the template

Targeted `Template` assertions against a dummy account, rather than snapshots of the synthesized template.

- Bucket rules are asserted over every bucket in the template, so a new bucket is held to them without a new test.
- Each bucket's logical ID is checked against its construct path, which is what fails when a rename would replace it.

### The weather config is a stack prop

`main.ts` fills it with the real one, so the tests build the stack from fixtures, and a fork changing its own interval doesn't break them.

- One test builds it from the real config.
- One checks that an invalid config throws at synth, which is the only thing that would notice the stack's validation call going missing.
- The prop is a test seam, not a way to deploy a different config: the handlers import the config file themselves and it is bundled into them.
- The site config is a prop for the same reason, so the tests use a dummy account and a reserved domain.

### The deploy fetch is also checked on a deploy

The template shows that the trigger invokes the fetcher's version synchronously, that it depends on the renderer and the bucket notification, and that the renderer's code hash appears in the fetcher's environment.

- What the template can't show is Lambda's side: that a renderer-only change actually publishes a new fetcher version. A missing piece there passed `cdk diff` and failed only at deploy.
- So that case is checked on a deploy: change a log message in the renderer, deploy, and the fetcher should have a log stream named for the new version (`[N]` rather than `[$LATEST]`), followed by a render that logs the new message.
