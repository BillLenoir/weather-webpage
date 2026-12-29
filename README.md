# Weather Webpage

A small, self-hosted weather site for a few locations you care about. A scheduled AWS Lambda fetches the forecast, a second Lambda renders it to plain HTML, and CloudFront serves the result from your own subdomain. One deployment can serve several pages. It's built to be cheap and easy to fork for your own locations.

<!-- ![Screenshot](docs/screenshot.png) -->

## How it works

```
EventBridge Scheduler (hourly by default)
  → fetcher Lambda   — calls the weather provider, normalizes to a Snapshot
  → S3 data bucket   — latest.json + timestamped history copy
  → renderer Lambda  — triggered by the S3 event, renders one page per entry in `pages`
  → S3 site bucket   — <slug>/index.html + a root index
  → CloudFront       — served at https://<subdomain>.<your-domain>/<slug>/
```

Locations shared between pages are fetched once. The pages have no client-side JavaScript; they reload themselves with a `meta refresh` tied to the fetch interval. If a fetch fails, nothing is written. The previous pages stay up, and their timestamps show that they're stale: each location shows when its weather was observed, and the footer shows when the page was last built.

## What the pages show

The pages are deliberately plain, and every element has to earn its place. Values carry symbols but never unit words — `72°`, `76%`, `14 NW` — and there is no unit legend anywhere: the degree sign doesn't say Fahrenheit or Celsius, because whoever reads the page already knows which one they asked for. Precipitation amounts have no symbol at all, so the column header says what the number is. Where the provider supplied no value, the page shows an em dash rather than a zero, since a 0% chance of rain and no forecast at all are different things. Current conditions show one emoji with a short label beside it, because an emoji can't tell light drizzle from heavy.

Each location gets a heading, the time its weather was observed, and two small tables: conditions now, and one row per forecast day. Days are labelled with three-letter weekday names — never "Today", which is confidently wrong on a page that can be an hour stale — and `forecastDays` is capped at 7 so no two rows can carry the same label.

Each location is colored by whether it's day or night where that location is, taken from the observation rather than from the reader's clock. On a page spanning distant time zones, the ones in the dark look it.

Why it works this way — the data model, the presentation rules and the failure design — is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Read that before changing anything in `src/`.

Weather data comes from [Open-Meteo](https://open-meteo.com/), which doesn't need an API key. Its free API is for non-commercial use; check [their terms](https://open-meteo.com/en/terms) before deploying your own copy.

## Prerequisites

- An AWS account with a **public Route 53 hosted zone** for your domain. The stack adds records to the zone but never creates or deletes it.
- Node 22 (`.nvmrc` is included).
- AWS CLI 2.32 or later, for `aws login`.
- A GitHub account.

## Make it yours

1. Click **Use this template** on GitHub to create your own repository.
2. Edit `src/config/site.config.ts` and set your AWS account ID, domain (the hosted zone name), subdomain, project name and `copyrightOwner`. The project name is used as the cost allocation tag; see [Cost](#cost).
3. Edit `src/config/weather.config.ts`. Set the fetch interval, then one entry per page: its `slug` (the URL path), `title`, locations (label, latitude, longitude), units, which current conditions to show and the number of forecast days.
4. Edit `bootstrap/trust-policy.json` and `bootstrap/permissions-policy.json`. Replace the account ID and the `repo:<owner>/<repo>` subject with your own.
5. Delete `cdk.context.json`. It caches this repository's hosted zone; your first build writes your own.

The region is fixed to `us-east-1`; see [Region](#region).

Your config is checked when the project builds, not when it deploys: `npx projen build` fails if a slug is malformed or duplicated, if two pages give one location id different coordinates, if `forecastDays` is outside the 1–7 range, if the fetch interval isn't a whole number of minutes, or if a title or label is empty. Every problem is reported at once, so one build tells you everything to fix.

## Deploy

A repository created from the template doesn't inherit this one's GitHub settings (rulesets, Actions variables) or anything in AWS. These steps set those up. Each is described in full in [docs/SETUP.md](docs/SETUP.md).

1. [Install dependencies](docs/SETUP.md#1-install-dependencies): `npm install`, then `npx projen`.
2. [Sign in to AWS](docs/SETUP.md#2-sign-in-to-aws): `aws login --profile <profile>`, then `AWS_PROFILE=<profile> npx projen build`. The first build looks up your hosted zone. Commit everything that changed, including `cdk.context.json`.
3. [Bootstrap CDK](docs/SETUP.md#3-bootstrap-cdk): `AWS_PROFILE=<profile> npx cdk bootstrap aws://<account>/us-east-1`
4. [Create the GitHub OIDC provider](docs/SETUP.md#4-create-the-github-oidc-provider) if your account doesn't already have one.
5. [Create the deploy role](docs/SETUP.md#5-create-the-deploy-role) from `bootstrap/*.json` with the AWS CLI. CDK does not manage these files, so editing them has no effect until you re-apply them.
6. [Set the repository variable](docs/SETUP.md#6-set-the-repository-variable): `AWS_DEPLOY_ROLE_ARN` = the role's ARN.
7. [Deploy locally once](docs/SETUP.md#7-deploy-locally): `AWS_PROFILE=<profile> npx projen deploy`
8. [Push to `main`](docs/SETUP.md#8-push-to-main). From then on, the GitHub Actions `deploy` workflow builds and deploys on every push to `main`.
9. Optional: [protect your branches](docs/SETUP.md#9-protect-your-branches) with rulesets on `main` and `develop` that require the CI checks and enforce the merge methods described in [Branches](#branches).

The deploy role trusts only `refs/heads/main` of your repository. Its only permission is to assume the CDK bootstrap roles.

Pages are public to anyone who knows the URL and search engines (unless you add a robots.txt file to restrict indexing). Adding or changing a page means editing the config and deploying, so pages you host for other people are yours to maintain.

## Region

Everything deploys to `us-east-1` because CloudFront only accepts ACM certificates issued in that region. Keeping the whole stack in one region avoids a cross-region certificate setup.

This doesn't slow the pages down for visitors. Most requests are served from CloudFront's edge caches worldwide. The origin in `us-east-1` is contacted roughly once per cache period, which is five minutes (set by the `Cache-Control` header the renderer writes on each page). The Lambdas run on a schedule, not when someone loads a page, so where they run has no effect on page load time.

## Cost

Expect a few cents a month, since usage is well within the free tier or close to it for Lambda, S3 and CloudFront. The Route 53 hosted zone costs $0.50/month and is billed separately from this stack.

Every taggable resource in the stack is tagged `project=<projectName>`, using the project name from `site.config.ts`. To see this project's cost separately in Cost Explorer, activate `project` under **Billing and Cost Management → Cost allocation tags**. The tag shows up there about a day after the first deploy, and applies only to costs incurred after you activate it.

## Development

```sh
npx projen build          # compile, test, synth
npx projen test           # tests only
npx projen diff           # what a deploy would change; check for replacements
npx projen deploy         # deploy with your current AWS credentials
npx projen destroy        # tear the stack down
npx projen fetch:once     # fetch live weather and print the Snapshot
npx projen fetch:fixture  # the same, saved to tmp/snapshot.json
npx projen render:once    # render tmp/snapshot.json into tmp/site
npx projen run:local      # serve tmp/site at http://localhost:3000
```

`render:once` reads the snapshot `fetch:fixture` saved rather than fetching, so a styling pass costs nothing and doesn't call the provider on every iteration. It writes the same keys the renderer writes to S3 — `<slug>/index.html` per page and a root `index.html` — so the layout the CloudFront Function depends on is visible on disk.

`run:local` then serves that directory over HTTP, which is how to view it: a directory request resolves to its `index.html` the way it will in production, so the root index's absolute `/<slug>/` links work. Opening a page file directly over `file://` renders the page fine but leaves those links broken.

`diff` is the plan step: run it before a deploy and look for any resource marked for replacement, which for a bucket means a new, empty one. A deploy that changes either Lambda also runs one fetch before it finishes, so the change is live when the deploy completes; if that fetch fails, the deploy fails and rolls back. `destroy` deletes everything in the stack, including the data bucket's history for now; see [What a teardown deletes](docs/ARCHITECTURE.md#what-a-teardown-deletes). The hosted zone and the CDK bootstrap are outside the stack and stay.

`npx projen build` type-checks `src` with `tsc --noEmit` before the tests run. Projen leaves the `compile` task empty for a CDK app, since nothing needs transpiling ahead of time, but that also means nothing type-checks the sources — so the task is given that one step on purpose. Don't remove it as redundant.

This is a [projen](https://projen.io/) project. Don't hand-edit a generated file: `.gitattributes` lists them all, each marked `linguist-generated` — among them `package.json`, `tsconfig*.json`, the eslint config, `.github/workflows/*`, the pull request template, `.gitignore` and `LICENSE`, plus the generated `*-function.ts` files. Change `.projenrc.ts` instead and run `npx projen`, then `npx projen build`, and commit everything both commands change; CI fails the build if it produces uncommitted changes.

Tests use Jest and cover the pure functions: provider adapters against recorded responses in `test/fixtures`, and rendering against Snapshot fixtures derived from those recordings. The Lambda handlers are kept thin and aren't tested. Stack tests assert on the synthesized CloudFormation template, built from fixture config rather than yours. See [Testing](docs/ARCHITECTURE.md#testing) for what the renderer tests assert and why.

### Branches

- Work happens on `feature/*` and `fix/*` branches.
- These are merged into `develop` with a merge commit.
- `develop` is merged into `main` with a merge commit. Never squash: it rewrites commits the other branch already has.
- The build workflow runs on every PR and on every push to `develop`.
- Pushing to `main` deploys.

## License

[MIT](LICENSE)
