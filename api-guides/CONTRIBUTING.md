# Contributing an API guide

> How a guide's tests stay decoupled from framework base code, and the
> shape every guide's test files follow. `boletin-oficial-del-estado` is the reference template
> for no-auth guides — read it first, then copy its pattern. For a **keyed**
> guide (`auth.kind: static-key`), start from a keyed recipe instead — see
> [Authoring a keyed guide](#authoring-a-keyed-guide-static-key-auth).
>
> The guide **schema itself** — every frontmatter field, pagination style,
> response shape, auth shape, and helper contract — is documented once in
> pi-lean-host's [docs/authoring.md](https://github.com/coreyryanhanson/pi-lean-dimension/blob/main/packages/pi-lean-host/docs/authoring.md).
> This file covers what contributing to the *library* adds on top: directory
> layout, tests, and provenance. Don't duplicate schema detail here.

## Directory layout

Each guide lives in its own directory under `api-guides/<slug(shortName)>/`
and ships its **own** test files co-located with `guide.md`. Tests do **not**
live in `packages/pi-lean-host/__tests__/` — that dir holds framework
structural tests only.

**Folder identity (pi-lean-host 0.4.0):** the folder name must equal
`slug(shortName)` — the guide's `shortName` lowercased, non-alphanumeric runs
replaced by `-` (e.g. `shortName: Boletín Oficial del Estado` → folder `boletin-oficial-del-estado`). A divergent folder
routes the guide to malformed and it never loads; `api-learn` derives the
save folder from `shortName` itself, so hand-written guides must match.

```text
api-guides/<slug(shortName)>/
├── guide.md                       ← the recipe YAML
├── helper.ts                      ← optional; present when a guide needs a transform
├── endpoint-coverage-plan.md      ← endpoint inventory + live-verification notes
├── endpoint-coverage.test.ts      ← live coverage; HOST_INTEGRATION=1-gated
├── helper.test.ts                 ← only present when helper.ts exists
└── spec/                          ← optional cached docs reference (gitignored
                                     from the npm tarball, local dev only)
```

**Test wiring:** `vitest.config.ts` includes `["api-guides/**/*.test.ts", "__tests__/**/*.test.ts"]`,
so every co-located `*.test.ts` is picked up automatically — no central
registration. `npm run test:ci` (same as `npm test`) runs every file; live
`itWhen` tests are `it.skip` unless `HOST_INTEGRATION=1`, so bare CI runs the
always-on parse/structure/helper tests without network.

## Test files, by job

- **`endpoint-coverage.test.ts`** — parses the recipe and pins always-on
  recipe contracts (domains, auth shape, op set), then executes **every**
  defined operation against the live endpoint, asserting each response has
  the expected shape (HTTP 200 + non-empty body / expected `itemsPath`).
  Live calls are gated by `HOST_INTEGRATION=1` → `it.skip` in bare CI. **This
  is the file every guide touches.** Every operation is covered by at least
  one live assertion (existing + new — not just the new ones); grouping or
  pairing ops is fine when one supplies another's fixture.
- **`helper.test.ts`** — bare-CI transform checks (run every commit)
  **plus** `HOST_INTEGRATION=1`-gated live compose tests. Present whenever
  `helper.ts` exists; absent otherwise.

## When to add a `helper.ts`

Default to **no helper** — generalize via the recipe surface (`paginate`,
`passthrough`, `itemsPath`, `accept`, `parse`) whenever it can carry the
endpoint's shape. Reach for a `helper.ts` only when the response genuinely
needs a transform the recipe can't express: a positional array that must
be zipped into row objects (MediaWiki `opensearch`, Wayback CDX), a fat
`properties` bag that should be projected to a lean agent-ready set
(USGS GeoJSON), or a structural reshape the parser can't do for you.

Current guides with a helper: `boletin-oficial-del-estado`, `usgs-earthquake`,
`wikimedia-action`, `wayback-cdx-server` — each closes a real gap the
recipe surface couldn't. The decision criteria live in
  [`api-helper-escape-valve.md`](https://github.com/coreyryanhanson/pi-lean-dimension/blob/main/packages/pi-lean-host/docs/design/api-helper-escape-valve.md);
read it before adding another.

The `transform` contract (`(data, ctx) => unknown`, declared via
`transform: true` on the op in `guide.md`, graceful throw → raw data with a
warning, pure function, no default export) is specified in
[docs/authoring.md](https://github.com/coreyryanhanson/pi-lean-dimension/blob/main/packages/pi-lean-host/docs/authoring.md#local-user-helpers).

## Authoring a keyed guide (static-key auth)

`boletin-oficial-del-estado` is the reference for **no-auth** guides. When the endpoint requires a
key, start from a keyed reference recipe instead: `github`
(optional header ref), `coingecko` (required header ref), or
`etherscan` (required query `?key=` ref) cover the shapes.

The guide **declares the secret by name**; the value never lives in the guide.
`api-fetch` reads the value from the per-domain secrets store
(`~/.pi/agent/pi-lean-host/secrets/<domain>.json`, provisioned via
`/api secrets`) and injects it in code — a real key committed to the recipe
would be one `cat` from the agent's context.

The full guide-side YAML (`secretRefs` / `secretQueryRefs`, `prefix`,
`optional`) and the parser-enforced invariants (fail-closed required refs,
query-ref/params collisions, per-grant `oauth2` field rules) live in
[docs/authoring.md](https://github.com/coreyryanhanson/pi-lean-dimension/blob/main/packages/pi-lean-host/docs/authoring.md#static-key-auth-in-the-guide) —
that is the canonical schema reference; keep it that way rather than
re-copying YAML here.

**Keyed-guide tests** follow the
`etherscan`/`coingecko`/`telegram-bot-api` `endpoint-coverage.test.ts`
pattern: parse/recipe assertions run always; live calls ride the canonical
resolve-op pipeline via `createResolveOpFn` from `../_shared/test-harness.js`
(auth resolution, helper dispatch and transform wiring happen inside the
pipeline — don't re-implement them per-file) and are
`HOST_INTEGRATION=1`-gated. Hold the raw secret via a per-file `rawKey()`-style
helper only for `not.toContain` negative assertions. Framework structural
tests inject a temp store
via `setSecretsDir` (`__tests__/auth.test.ts`) — use that seam for a keyed
guide's pure assertions and assert the output-channel invariants too: a
missing required ref (no `optional: true`) fails closed **before** the
request (surfacing as `auth_required_not_provisioned` naming the secret), a
missing `optional` ref proceeds unauthenticated, and no secret
value ever appears in
`result.url`, `details.params`, the 401 body, or `details.headers` (names +
redaction on every surfaced channel).

## Declaring a download op

An endpoint that returns a byte stream (a file, not JSON data) is declared
with `download: true` on a `restGet` op — never the legacy
`accept: text` + `parse: { format: text }` idiom, which mangles binary.

- `download: true` is legal only on a `restGet` op. The op skips `parse` /
  `transform` / `errorPath` by declaration; declaring any of them, or a
  `pagination` block / `gatherAllMax`, alongside `download` is a parse error.
- The **caller** chooses the destination: `saveTo: <path>` per call is
  required (there is no default location — a download without it is refused
  before dispatch). `saveTo` is executor vocabulary; it never appears in
  `params`.
- Leave `accept` unset unless the endpoint requires a specific media type;
  the parser substitutes `*/*` for a download op with no authored `accept`.
- The **parent directory of `saveTo` must already exist** — a missing parent
  is refused before dispatch (a `HelperError` naming the path), so create
  `./out/` before asking for `saveTo: ./out/x.zip`.
- A successful download **replaces** an existing destination atomically
  (write to a unique `.part` temp file, then rename) — last writer wins;
  there is no collision suffix or merge.

Test it through the harness's `opts` seam:
`createResolveOpFn(domain)(guidesDir, opName, params, { saveTo: dest })`.
Live-tier assertions check the returned `file` metadata (`path`, `bytes`,
`contentType`) and ideally verify the bytes against a provider integrity
field such as a checksum — see `internet-archive/endpoint-coverage.test.ts`.
Use `expectDownloadedFile` / `expectDownloadHttpError` from the harness for
the shared metadata/integrity and HTTP-error checks; keep fixture discovery
and provider-specific assertions per guide. A bare-CI pin for the destination
refusal lives in `__tests__/download-destination.test.ts`.

## Test harness: shared plumbing, per-file assertions

The `boletin-oficial-del-estado` recipe-setup pattern is reusable verbatim. Import the
temp-dir plumbing from
[`_shared/test-harness.ts`](./_shared/test-harness.ts):

- **`withTempGuideDir(...domains)(fn)`** — copies the named guide folders (by `slug(shortName)` dir name) into a temp dir and runs the body against it. Runs in both tiers; `itWhen` skips live tests before the wrapper runs.
- **`withTempFile(prefix, fileName, fn)`** — a throwaway directory plus a destination path inside it for a download op's `saveTo` (the file itself is not created — the executor writes it). For use inside a `withTempGuideDir` body.
- **`createResolveOpFn(domain)`** — the resolve-op pipeline: every guide's
  live ops ride this, including auth resolution, download ops' `saveTo`, and
  paginate `gatherAll`.
- **`createResolveOpOutcomeFn(domain)`** — the same canonical pipeline
  returning the full `ResolveOpResult`; use it when a test needs `authOpts`
  or the raw outcome envelope.
- **`itWhen`** — the `HOST_INTEGRATION ? it : it.skip` gate.

`_shared/test-harness.ts` is **peer test plumbing, not framework code**.
It is not under `core/`, the framework never imports it, and a guide
reaches it via a relative path (`../_shared/test-harness.js`). Sharing
temp-dir plumbing between sibling test files is not base-code coupling.

**Keep per-file, do not share:**

- A per-file `fetchOp` **wrapper** when a domain needs pacing, 503-retry,
  or similar (e.g. `openlibrary.org` 400ms pacing,
  `musicbrainz.org`/`api.gbif.org` 503-retry). Compose it around
  `createResolveOpFn`. The wrapper encodes domain-specific shape and cannot
  be shared.
- The per-op assertions. These encode domain-specific response shape
  (`restGet` vs `paginate`, `itemsPath`, rate limits) and cannot be
  shared.

A new guide imports `withTempGuideDir` (plus `withTempFile` for download ops),
`createResolveOpFn` (or `createResolveOpOutcomeFn`), and `itWhen` from
`../_shared/test-harness.js`, then swaps the domain + per-op assertions.
See `boletin-oficial-del-estado/endpoint-coverage.test.ts` for the reference shape.

## Reading the docs when authoring a guide

An endpoint-coverage plan (or a fresh guide) starts from the API's own
documentation, not from probing the live API. **Probe the API to confirm
shapes; read the official docs to know what endpoints exist.** A plan
built from probing alone is guesswork — it invents endpoints and misses
real ones.

- Reach for `browser-navigate` early. Many catalog docs sit behind a
  reCAPTCHA / Imperva WAF that serves a challenge page to `curl` and
  `web-fetch`; a real Chromium session loads the real docs. When the
  docs are a Swagger UI, `browser-console` can pull the full OpenAPI
  spec from the in-memory store
  (`window.ui.specSelectors.specJson().toJS()`) — the single most
  reliable way to get the authoritative endpoint list, paths, params,
  and enums in one shot. Track per-domain bot/WAF quirks in
  [`WAF-NOTES.md`](./WAF-NOTES.md).
- **Cite the source.** Every operation row in a plan must be traceable
  to a docs URL (and, where cached, a `spec/<file>.md` section). Don't
  invent endpoints.
- **Read-only only.** If unsure whether an endpoint mutates, treat it
  as out of scope and note the uncertainty — don't add it.

## Disclaimers: keep the two distinct

caritas carries a **perpetual drift disclaimer** (per-recipe `verified:`-date
provenance: "proven as of a date, may break"). It applies forever to a
content library of third-party API recipes, no matter how mature
pi-lean-host gets, and it lives in the repo `README.md`.

pi-lean-host carries its own **pre-1.0 "schema still settling" disclaimer**,
which is *removed* once the framework locks its schema. That one lives in the
host repo, not here.

These answer different questions and must **never be folded into one
statement**. When editing the README's drift section, do not re-import host's
pre-lockstep framing, and do not drop caritas's perpetual framing at
lockstep — the two are deliberately separate.
