# Google Drive API v3 — Endpoint Coverage Plan

> Drafted 2026-12-01 against the live docs pages:
>
> - REST reference overview: <https://developers.google.com/workspace/drive/api/reference/rest/v3>
> - `files.list` reference: <https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list>
> - About SDK guide: <https://developers.google.com/workspace/drive/api/guides/about-sdk>
>
> Verified live on 2026-12-01 (probe-op / resolve-op pipeline, OAuth2
> `authorization_code` slot under domain `google-drive`, read-only scopes).

## Provenance

The recipe was ported from the pre-download tentative guide
(`~/.pi/agent/pi-lean-host/api-guides/google-drive`, live-verified
2026-11-24) and reshaped against the host `google-drive` download-axis
fixture (the authoring template from the host's download design, now at
`backlog/pi-lean-host/api-byte-download-range-executor.md` in the
pi-lean-dimension repo). Changes made at port time:

- `filesDownload` / `filesExport`: `accept: text` + `parse: {format: text}`
  idiom replaced with **`download: true`** — the ops are download-class,
  stream to `saveTo`, and omit `accept` (the parser substitutes `*/*`).
- `auth` gains **`authorizeParams`** (`access_type: offline`,
  `prompt: consent`) — mint-time refresh-token availability for
  `authorization_code` (Google issues no refresh token unless the consent
  asked for one).
- `filesList` gains a `supportsAllDrives` **default of true** (live
  finding, below); the non-existent `starMinViewCount` parameter
  (in the tentative guide, absent from the `files.list` reference) was
  removed.
- Dead/unverifiable ops excluded (see Exclusions).

## Status quo

`guide.md` declares **22 read-only operations** — every `GET` method of
the Drive v3 reference that a read-only client can actually exercise:

| Resource | Ops |
|----------|-----|
| about | `aboutGet` |
| files | `filesList` (paginate), `filesGet`, `filesDownload` (download), `filesExport` (download), `filesListLabels` |
| comments | `commentsList`, `commentsGet` |
| replies | `repliesList`, `repliesGet` |
| permissions | `permissionsList`, `permissionsGet` |
| revisions | `revisionsList`, `revisionsGet`, `revisionsDownload` (download) |
| changes | `changesGetStartPageToken`, `changesList` |
| drives | `drivesList`, `drivesGet` |
| apps | `appsList`, `appsGet` |
| approvals | `approvalsList` |

## Reference method inventory (read-only GETs only)

From the REST reference overview, every read-only `GET` method and its
disposition:

| # | Method | In guide? | Note |
|---|--------|-----------|------|
| 1 | `about.get` | ✅ | |
| 2 | `files.list` | ✅ | cursor-paginated (`pageToken`/`nextPageToken`) |
| 3 | `files.get` | ✅ | metadata; `alt=media` is the separate download op |
| 4 | `files.get?alt=media` | ✅ `filesDownload` | download-class |
| 5 | `files.export` | ✅ | download-class; Google Docs editors files only |
| 6 | `files.listLabels` | ✅ | |
| 7 | `comments.list` / `comments.get` | ✅ | |
| 8 | `replies.list` / `replies.get` | ✅ | needs a file with comments |
| 9 | `permissions.list` / `permissions.get` | ✅ | |
| 10 | `revisions.list` / `revisions.get` | ✅ | `revisions.get?alt=media` is `revisionsDownload` (download-class) |
| 11 | `changes.getStartPageToken` / `changes.list` | ✅ | |
| 12 | `drives.list` / `drives.get` | ✅ | |
| 13 | `apps.list` / `apps.get` | ✅ | needs `drive.apps.readonly` |
| 14 | `approvals.list` | ✅ | |
| 15 | `approvals.get` | ❌ | no approval ID exists for a read-only client (list answers empty) |
| 16 | `accessproposals.list` / `.get` / `.resolve` | ❌ | approver-only per the docs ("Only approvers are able to list access proposals on a file" — a role gate; the endpoints do accept `drive.readonly`), and no read-only fixture holds an approver role |
| 17 | `operations.get` | ❌ | operation IDs are surfaced only by async write methods; a bogus ID 404s |
| 18 | `files.generateIds` | ❌ | generates IDs for a subsequent create/copy; requires `drive`/`drive.file`/`drive.appdata`, not a read-only scope |
| 19 | `teamdrives.list` / `teamdrives.get` | ❌ | deprecated — superseded by `drives.list`/`drives.get`, both in the guide |
| 20 | `files.generateCseToken` | ❌ | requires the full `drive` scope (not read-only) |
| 21 | `files.download` | ❌ | POST long-running-op — the only download path for Google Vids files; out of the GET-only posture |

Everything not listed above (`create`/`update`/`delete`/`copy`/`watch`/
`emptyTrash`/`channels.stop`/…) mutates and is out of scope per the
read-only posture.

## Live verification notes (2026-12-01)

- **`supportsAllDrives` coupling.** `files.list` with
  `includeItemsFromAllDrives=true` and `supportsAllDrives` unset 403s
  (`supportsTeamDrivesRequired`) on this account. The guide defaults
  `supportsAllDrives: true` on `filesList` and `changesList` (both
  default `includeItemsFromAllDrives: true`) so plain listings work
  unadorned.
- **`trashed` is a legal plain query param** on `files.list` (the
  reference prose says "use the `trashed=false` query parameter");
  live-verified.
- **Download arm, md5-verified end-to-end.** `filesDownload` on a
  320,677-byte `audio/x-m4a` recording streamed to `saveTo`; bytes on
  disk == the metadata record's `size`, and the file's md5 == the
  record's `md5Checksum`. `contentType` surfaces as `audio/x-m4a`.
- **Export arm.** `filesExport` (`application/vnd.google-apps.document`
  → `text/plain`) streamed 2,915 bytes as `text/plain`.
- **Comment/reply methods require `fields`.** `comments.list`,
  `comments.get`, `replies.list`, `replies.get` answer 400 "The 'fields'
  parameter is required for this method" without a mask — the guide
  defaults `fields` on all four (the tentative guide documented the
  requirement on two of them but defaulted none).
- **`apps.list` uses the legacy envelope** — its items live under
  `items[]`, not a resource-named key (the guide's notes carry this).
- **Pre-dispatch destination rule.** A download-class call without
  `saveTo` fails before dispatch ("Missing download destination") —
  probe-op confirmed the structured refusal on the live guide.
- **Transient Google-side gating.** A burst of ~60 serial resolve-op
  executions triggered 403 `forbidden` "Permission denied on the
  service" for a few minutes (not the documented
  `rateLimitExceeded` shape); it cleared on its own, and the token slot
  self-healed through a lazy refresh during the burst. The live test
  sweep therefore **paces** its calls (~1 s) — the per-file wrapper is
  the sanctioned place for that.
- **Token slot.** `authorization_code` under store domain `google-drive`
  (`~/.pi/agent/pi-lean-host/oauth/google-drive.json`), refresh token present
  (minted with `access_type=offline`). The minted slot also carries
  `drive.metadata.readonly` from the earlier grant; the guide has since
  dropped that scope as redundant (drive.readonly covers every op), so
  future mints request two scopes.

## Review corrections (2026-12-01, validated live)

A doc-vs-discovery review pass (cached docs + live probes) corrected:
`approvalsList` (invented `view` param removed — the API 400s "Unknown
name 'view'"; `fields` default added — without a mask the API returns a
bare `{kind}` envelope), `filesList` `orderBy` key list (`starredTime`
does not exist; `starred` and `modifiedByMeTime` do), `changesList`
(`driveId` and `includeCorpusRemovals` added), `aboutGet` example fields
(`features`/`maxUploadSizes` are not About fields; `maxUploadSize` is),
`repliesList` fields example (Comment-only fields removed), `spaces`
value `photos` removed (undocumented in v3; uncallable under read-only
scopes), `pageSize` prose corrected, `revisionsDownload` added, the
10 MB export cap and the Vids-only `files.download` caveat documented,
`supportsAllDrives` added to `filesDownload`, and `drive.metadata.readonly`
dropped as a redundant scope.

## Live-test fixture strategy

No hardcoded file IDs (drift bait). The test sweep discovers fixtures at
runtime from the account itself:

- `filesList` (one page, ordered by `quotaBytesUsed`) supplies the
  smallest real file for the md5-verified `filesDownload` and metadata
  ops; a separate lookup for the first
  `application/vnd.google-apps.document` supplies the revisions/export
  arms and **skips with a note** when the account has none (a fixture
  absence, not a drift signal).
- `permissionsList` / `revisionsList` of that file supply the
  `permissionId` / `revisionId` for the `get` ops; `drivesList` /
  `appsList` supply `driveId` / `appId`.
- Comment-dependent ops (`commentsGet`, `repliesList`, `repliesGet`)
  need a file that actually has comments — a bounded, paced walk over
  `commentsList` looks for one and the test **skips with a note** when
  the account has none (a fixture absence, not a drift signal).

## Live-run status (2026-12-01)

`npm run test:integration -- api-guides/google-drive/endpoint-coverage.test.ts`:
**13 passed, 1 skipped** (the comment-fixture walk — the verification
account's first page carries no commented file). The skip path was
exercised; the comment-op assertions themselves await an account with
comments.

## Terms

Google Drive API v3; OAuth2 `authorization_code`; read-only scopes;
content downloads via `alt=media` and Workspace export.
<https://developers.google.com/workspace/drive/api/reference/rest/v3>
