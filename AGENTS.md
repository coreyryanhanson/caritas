# caritas — agent notes

Reference **API guide recipes** for `pi-lean-host`. A devDep-only **source**
repo (never published to npm); its own test tooling is the consumer. Every
guide is a versioned YAML recipe consumed by the `pi-lean-host` framework.

## Commands

- `npm test` — `vitest run`, the full suite (parse + mocked-transport + the
  `it.skip`-gated live tests, which skip without `HOST_INTEGRATION=1`).
- `npm run test:ci` — same as `npm test` (CI tier): live tests skip without
  `HOST_INTEGRATION=1`, so it is fast, deterministic, and no-network.
- Run one file: `npx vitest run api-guides/boletin-oficial-del-estado/helper.test.ts`
- Run a single test by name: `npx vitest run -t "parses cleanly"`
- Live (nightly) tier: `npm run test:integration` — runs `scripts/test-integration.sh`
  (the real network calls) and **persists a timestamped full log to
  `integration-results/<timestamp>.log`** (`mkdir`-ed on the fly; gitignored).
  Use the script, not a bare `HOST_INTEGRATION=1 npx vitest run` — the bare
  invocation burns upstream calls and leaves no trace, so you can't read the
  last run from disk. Pass extra args through after the script name
  (`npm run test:integration -- api-guides/boletin-oficial-del-estado/endpoint-coverage.test.ts`).
  Red is a **drift signal**, not a gate. Prefer reading the latest
  `integration-results/*.log` over re-running.
- Probe one op against the live endpoint without writing a test:
  `npx tsx api-guides/_shared/probe-op.ts <domain> <operation> [--params '{"k":"v"}'] [--gatherAll] [--saveTo <path>]`

- `npm run lint` — `biome ci` (lint + format report, exits non-zero on
  findings; no auto-fix). CI gates on this.
- No separate `typecheck` script; `tsconfig.json` is `noEmit` strict
  (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `allowImportingTsExtensions`) and type errors surface via vitest/tsx at
  runtime, not a dedicated gate. `include` is `api-guides/**/*.ts` +
  `vitest.config.ts` + `__tests__/**/*.ts`; root-level `.ts` files outside
  those are not type-checked.
- Pre-commit (husky + lint-staged): `biome check --write` on staged `*.ts`
  auto-fixes format/lint. Biome uses **tabs**; `noNonNullAssertion` and
  `useLiteralKeys` are off. `biome ci` (the `lint` script / CI) does **not**
  auto-fix, so a locally-passing commit can still fail CI — run
  `npm run lint` before pushing.

## The devDep is published

`pi-lean-host` is installed from npm as a pinned version in `devDependencies`.
Bumping it is a deliberate, reviewed PR (a host schema change should be a
visible event here, not a silent break).

## Test tiers and the live gate

CI (`.github/workflows/ci.yml`) runs two jobs: `lint` (`biome ci`) and `test`
(`npm run test:ci`); both `npm ci`, Node 24, no network. All `*.test.ts` are
auto-discovered by `vitest.config.ts`; the two tiers differ only by whether
`HOST_INTEGRATION=1` is set, and `itWhen` skips live tests in bare CI — **do
not add extra skip/filter logic in CI**. The per-PR tier runs always-on
parse/structure/helper tests; the nightly tier runs `endpoint-coverage.test.ts`
against live endpoints.

Test-harness contract, per-file rules, and authoring details are canonical in
[`api-guides/CONTRIBUTING.md`](./api-guides/CONTRIBUTING.md).

## Layout

```
api-guides/<slug(shortName)>/
├── guide.md                       ← recipe YAML (the source of truth)
├── helper.ts                      ← optional; param or response transform
├── helper.test.ts / transform.test.ts  ← present iff helper.ts exists
├── endpoint-coverage.test.ts      ← live coverage; HOST_INTEGRATION=1-gated
├── guide.test.ts                  ← optional bare-CI recipe contract pins
├── endpoint-coverage-plan.md      ← endpoint inventory + live-verification notes
└── spec/                          ← optional cached docs (local dev only)
api-guides/_shared/                ← peer test plumbing, NOT framework code
api-guides/CONTRIBUTING.md         ← authoring guide — read before adding a guide
api-guides/WAF-NOTES.md            ← per-domain WAF/CAPTCHA tracker
__tests__/all-guides-parse.test.ts ← per-PR parse + loader gate over every recipe
__tests__/download-destination.test.ts ← bare-CI download refusal pin
```

`api-guides/_shared/` is **peer test plumbing, not framework code**. Framework
code never imports it; guides reach it via `../_shared/test-harness.js`. Its
helpers and the keep-per-file rules are documented in
[`api-guides/CONTRIBUTING.md`](./api-guides/CONTRIBUTING.md#test-harness-shared-plumbing-per-file-assertions).

## Authoring a guide (read CONTRIBUTING.md first)

- **No-auth reference template:** `boletin-oficial-del-estado` — copy its pattern.
- **Keyed (`auth.kind: static-key`) templates:** `github` (optional
  header), `coingecko` (required header), `etherscan` (required
  `?key=` query).
- **Oauth2 (`auth.kind: oauth2`) template:** `google-drive`
  (`authorization_code` grant with refresh tokens).
- **Folder identity (0.4.0):** each guide lives in `api-guides/<slug(shortName)>/`
  — the folder name must equal `slug(shortName)` (lowercase, non-alphanumeric
  runs replaced by `-`). A divergent folder routes the guide to malformed and
  it never loads; `api-learn` save derives the folder from `shortName` itself.
- **Default to no `helper.ts`.** Express the shape via the recipe surface
  (`paginate`, `passthrough`, `itemsPath`, `accept`, `parse`, `dateParams`)
  first. Add `helper.ts` only when a transform the recipe can't carry is
  genuinely needed (positional-array zip, fat `properties` projection,
  structural reshape). Current helpers: `boletin-oficial-del-estado`, `usgs-earthquake`,
  `wikimedia-action`, `wayback-cdx-server`.
- Two helper modes, both in `helper.ts`:
  - `helper: true` on an op → param transform `(params, ctx) => params`
    (e.g. `boletin-oficial-del-estado` `fecha` ISO→YYYYMMDD; `from`/`to` use core `dateParams`
    instead — don't reimplement those).
  - `transform: true` on an op → response transform `(data, ctx) => unknown`,
    loaded by `loadTransform`, invoked at the `restGet` (whole-body) or
    `paginate` (per-item) hookpoint. A throw falls back to raw body with a
    warning — graceful, never disables the op. Pure function, no default export.
- **Secrets never live in the guide.** A keyed guide declares secret names
  (`secretRefs` / `secretQueryRefs` + `requires` / `optional`); values are
  provisioned in `~/.pi/agent/pi-lean-host/secrets/<domain>.json` via
  `/api secrets` and injected at fetch time. The parser enforces every auth
  rule with a `fix:` hint — a bad guide fails at **parse time**, not fetch
  time.
- **Recipe fields that matter:** `apiHost`,
  `auth.kind` ∈ {none, static-key, oauth2},
  op `via` ∈ {restGet, paginate}, op `path` must start with `/`. These are
  asserted by `all-guides-parse.test.ts`.
- **Download ops:** `download: true` on a `restGet` op declares a byte
  endpoint; the caller then passes `saveTo: <path>` per call (executor
  vocabulary, never a param) and gets file metadata instead of data. See
  CONTRIBUTING.md's download section.

## Drafting an endpoint-coverage plan

Start from the API's **official docs**, not from probing. Probe to confirm
shapes; read docs to know what endpoints exist. Cite a docs URL on every
operation row — don't invent endpoints. **Read-only only**; if unsure
whether an endpoint mutates, treat it as out of scope and note the
uncertainty.

WAF/CAPTCHA quirks: many docs sit behind a WAF that blocks `curl`/`web-fetch`.
Use `browser-navigate` (Chromium) for those pages; for Swagger UI docs pull
the full OpenAPI spec via `browser-console`:
`window.ui.specSelectors.specJson().toJS()`. Record per-domain quirks in
`api-guides/WAF-NOTES.md` (see its template). The pi-lean-host tool itself
(Node `fetch()`) usually gets through where `curl` doesn't — point live tests
at the `apiFetch` pipeline, not raw `fetch()` in test code.

## Drift posture

Recipes are proven as of the `verified` date in each `guide.md`, and
`README.md` carries the drift disclaimer (per-recipe `verified`-date
provenance + the `/api learn` / `/api probe` authoring escape hatch). Keep
caritas's drift disclaimer separate from any host-side "unstable"
disclaimer — never fold them together.
