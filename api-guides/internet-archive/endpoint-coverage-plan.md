# Internet Archive API — Endpoint Coverage Plan

> Authoritative docs pages:
>
> - Item Metadata API: <https://archive.org/developers/metadata.html>
> - Metadata Read: <https://archive.org/developers/md-read.html>
> - Metadata Record details: <https://archive.org/developers/md-record.html>
> - Changes API: <https://archive.org/developers/changes.html>
> - Views API: <https://archive.org/developers/views_api.html>
> - Simple Lists: <https://archive.org/developers/simplelists.html>
> - Reviews API: <https://archive.org/developers/reviews.html>
> - Items — Archival URLs:
>   <https://archive.org/developers/items.html#archival-urls>
> - Bots, LLMs, and Automated Access:
>   <https://archive.org/developers/bots.html>
>
> The developer portal is a Sphinx-generated static site (no JS rendering
> needed; curl-friendly). Verified against the live endpoints 2026-07-21
> (metadata / search) and 2026-12-01 (download).

## Coverage

| Operation | Path / via | Docs | Verified |
|-----------|------------|------|----------|
| `getItemMetadata` | `restGet /metadata/{identifier}` | md-read.html | 2026-07-21 |
| `getItemField` | `restGet /metadata/{identifier}/{field}` | md-read.html (partial read) | 2026-08 |
| `getItemFilesSlice` | `restGet /metadata/{identifier}/files?start&count` | md-read.html (array slice) | 2026-08 |
| `searchItems` | `paginate /advancedsearch.php`, `style: page` | simplelists.html (referenced there) | 2026-08 |
| `downloadItemFile` | `restGet /download/{identifier}/{fileName}` + `download: true` | items.html#archival-urls | 2026-12-01 |

All are read-only, no auth. Wire-shape facts the recipe depends on
(live-probed — keep in sync if the recipe changes):

1. **`searchItems` paginates by page index, not row offset.** `page` is
   1-based (`page=2&rows=1` → `start=1`), so the recipe uses `style: page`
   with a +1 advance; the framework's `offset-limit` moves by page size and
   would skip pages. Pagination field names are `pageParam` /
   `pageSizeParam` / `pageSize`.
2. **`output=json` is required on `searchItems`.** Without it the Search API
   returns an HTML results page, not JSON; the recipe defaults
   `output: json` so the paginator always sends it.
3. **`sort` needs no helper.** Plain `sort=downloads desc` returns identical
   sorted results to Solr's `sort[]=date+desc` array syntax.
4. **Download wire shape** (2026-12-01 probes):
   1. `GET /download/nasa/globe_west_540.jpg` → `302` (`Location:` a
      `dn*.ca.archive.org` datanode) → final `200`,
      `Content-Type: image/jpeg`, `Content-Length: 66065`, strong nginx ETag,
      `Accept-Ranges: bytes`, no `Content-Encoding`.
   2. A ranged GET at the datanode answers `206` + `Content-Range` — recorded
      for a possible future chunked-download executor; not exercised by this
      guide.
   3. A **missing** file also 302s (redirector does not pre-check) and lands
      at a final `404` with an nginx HTML body — normal HTTP error handling
      applies at the final hop.
   4. `fileName` values containing `/` (subdirectories) and spaces round-trip
      through the framework's `encodeURIComponent` path-template filling
      (`%2F`, `%20`): probed on
      `A2Video_The_Budgeting_Simulation.thumbs/The Budgeting Simulation_000001.jpg`
      — fully-encoded URL returned `200` with the declared size (3554) and
      `image/jpeg`.
5. **`accept` is deliberately omitted** on `downloadItemFile` (content type
   varies per file); the parser substitutes `*/*` for download ops.
6. Download **executor semantics** (the `*/*` substitution, the pre-dispatch
   missing-`saveTo` refusal) are host functionality, tested in pi-lean-host's
   axis suite on the `google-drive` fixture — not duplicated here.
   Download-arm calls ride the canonical resolve-op pipeline via
   `createResolveOpFn`'s `saveTo` option — `saveTo` is executor vocabulary
   (`RestGetOptions`), not a param.
7. The archival URL (`/download/{identifier}/{fileName}`) is the permalink to
   keep using — it redirects to a rotating datanode. The transport sends a
   descriptive `User-Agent` and honors `429` + `Retry-After` (bots.html).

## Out of scope / deliberate omissions

- **Views API:** three read-only endpoints
  (`/views/v1/short/{ids}`, `/views/v1/long/{ids}`,
  `/views/v1/detail/collection/{collection}/{start}/{end}`), but hosted on
  `be-api.us.archive.org` — a different subdomain from
  `apiHost: https://archive.org` — and labelled "beta" in the docs. The guide
  routes every operation to `apiHost` + `path`; deferred until the guide
  system supports host-per-operation (or a separate guide) or the Views API
  graduates.
- **Changes API:** POST-only, requires S3 keys with the special
  `see_all_catalog_changes` privilege. Not a public read endpoint.
- **Reviews API:** read requires S3 key auth (`Authorization: LOW` header).
  Not a no-auth public read endpoint.
- **Simple Lists read** (`GET /metadata/{identifier}/simplelists`): live
  probe on common items (`nasa`, `gutenberg`, `opensource`) returns an HTTP
  200 error body `{"error":"Couldn't get 'simplelists' for item …"}` — no
  stable 200-with-data to assert. Revisit with an item that has actual
  parent-list relationships.
- **Metadata Write / Tasks / OCR / PDF:** write or transformation endpoints,
  not read-only information retrieval.
