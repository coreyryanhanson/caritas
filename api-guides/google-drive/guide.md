---
kind: api
domains:
  # domains[0] is the store namespace (secrets/ and oauth/ <domain>.json).
  # A per-API alias keeps each Google guide's OAuth slot isolated — the slot
  # key is (grant, tokenUrl), which ignores scopes, so a shared
  # googleapis.com domain would clobber tokens across Drive/Sheets/Gmail.
  - google-drive
  # Discovery aliases: what a person types. Precedent: twitch → twitch.tv.
  - drive.google.com
organization: googleapis.com
description: Google Drive API v3 — read-only listing, metadata and byte downloads (alt=media, Workspace export) for files, comments, permissions, revisions, changes, shared drives and apps.
icon: 📂
shortName: google-drive
apiHost: https://www.googleapis.com/drive/v3
docs: https://developers.google.com/workspace/drive/api/reference/rest/v3
gatherAllMax: 20000

auth:
  kind: oauth2
  grant: authorization_code
  tokenUrl: https://oauth2.googleapis.com/token
  authorizeUrl: https://accounts.google.com/o/oauth2/v2/auth
  clientId: { secret: gdrive_client_id }
  clientSecret: { secret: gdrive_client_secret }
  scopes: [https://www.googleapis.com/auth/drive.readonly, https://www.googleapis.com/auth/drive.apps.readonly]
  # Mint-time refresh-token availability: Google issues no refresh token
  # unless the consent asked for one (access_type=offline), and
  # prompt=consent forces the consent screen on re-mints.
  authorizeParams:
    access_type: offline
    prompt: consent

pagination:
  style: cursor
  itemsPath: files
  cursorParam: pageToken
  cursorPath: nextPageToken
  pageSizeParam: pageSize
  pageSize: 100

responseShape:
  format: json
  charset: utf-8

operations:
  - name: aboutGet
    via: restGet
    path: /about
    accept: json
    params:
      fields:
        default: user,storageQuota
        description: >
          Comma-separated fields to return — user, storageQuota,
          importFormats, exportFormats, folderColorPalette, maxImportSizes,
          maxUploadSize, kind. Required by the API; defaults to
          user,storageQuota.

  - name: filesList
    via: paginate
    path: /files
    accept: json
    params:
      q:
        description: >
          Query filter, e.g. name contains 'report', mimeType =
          'application/pdf', 'folderId' in parents, trashed = false, starred,
          visibility = 'anyoneWithLink'. Combine with and / or / not.
      pageSize:
        default: 100
        description: >
          1–1000 items per page. Shared-drive results are capped at 100 per
          page regardless; non-shared listings return the entire set.
      pageToken:
        description: nextPageToken from a previous response.
      orderBy:
        description: >
          createdTime, folder, modifiedByMeTime, modifiedTime, name,
          name_natural, quotaBytesUsed, recency, sharedWithMeTime, starred,
          viewedByMeTime; append ' desc' for descending (e.g.
          'modifiedTime desc').
      fields:
        description: >
          Partial response mask, e.g. files(id,name,mimeType,size,modifiedTime)
          — the default returns only id,name,mimeType per file.
      corpora:
        description: >
          drive (list one shared drive; needs driveId), allDrives (search My
          Drive + all shared drives), domain, user (default). NOT 'allDrive'.
      driveId:
        description: Shared drive ID to search (requires corpora=drive or allDrives).
      spaces:
        description: Comma-separated spaces to search — drive, appDataFolder.
      trashed:
        description: Set true to list only items in the trash.
      includeItemsFromAllDrives:
        default: true
        description: >
          Required true whenever driveId is set or corpora is drive/allDrives
          (the API 403s otherwise). Defaults to true; set false to exclude
          shared-drive items from a plain My Drive listing. Setting it true
          REQUIRES supportsAllDrives=true — the API 403s
          (supportsTeamDrivesRequired) otherwise — which is why this op
          defaults it to true too.
      supportsAllDrives:
        default: true
        description: Set true when operating on shared drives (avoids 400).

  - name: filesGet
    via: restGet
    path: /files/{fileId}
    accept: json
    params:
      fileId:
        description: File or folder ID to fetch metadata for.
      fields:
        description: >
          Partial mask, e.g. id,name,mimeType,size,md5Checksum,modifiedTime,
          owners,permissions,webViewLink,description,starred,trashed.
      supportsAllDrives:
        description: Set true when the file lives on a shared drive.

  - name: filesDownload
    via: restGet
    path: /files/{fileId}
    download: true
    params:
      fileId:
        description: File ID whose blob content to download.
      alt:
        default: media
        description: Must be media to fetch content instead of metadata.
      acknowledgeAbuse:
        description: Set true to acknowledge flagged-file abuse risk warning.
      supportsAllDrives:
        description: Set true when the file lives on a shared drive.

  - name: filesExport
    via: restGet
    path: /files/{fileId}/export
    download: true
    params:
      fileId:
        description: Google Docs editors file ID (Docs/Sheets/Slides/etc.).
      mimeType:
        required: true
        description: >
          Export target MIME, e.g. application/pdf, text/plain,
          application/vnd.openxmlformats-officedocument.wordprocessingml.document,
          text/csv (Sheets), application/zip (Takeout-style). Exported
          content is limited to 10 MB; larger Docs fail with a size error.

  - name: commentsList
    via: restGet
    path: /files/{fileId}/comments
    accept: json
    params:
      fileId:
        description: File ID to list comments on.
      pageSize:
        default: 50
        description: 0–100 items per page (API default 20).
      pageToken:
        description: nextPageToken from a previous response.
      includeDeleted:
        description: Set true to include deleted comments.
      fields:
        default: comments(id,content,author,createdTime)
        description: >
          Required by this endpoint. Partial mask, e.g.
          comments(id,content,author,createdTime,quotedFileContent,resolved).

  - name: repliesList
    via: restGet
    path: /files/{fileId}/comments/{commentId}/replies
    accept: json
    params:
      fileId:
        description: File ID owning the comment.
      commentId:
        description: Comment ID to list replies for.
      pageSize:
        default: 50
        description: 0–100 items per page.
      pageToken:
        description: nextPageToken from a previous response.
      fields:
        default: replies(id,content,author,createdTime)
        description: >
          Required by the API — partial reply mask, e.g.
          replies(id,content,author,createdTime,action,deleted).
          quotedFileContent and resolved are Comment fields, not Reply
          fields — don't use them in this mask.
      includeDeleted:
        description: Set true to include deleted replies.

  - name: permissionsList
    via: restGet
    path: /files/{fileId}/permissions
    accept: json
    params:
      fileId:
        description: File or shared drive ID to list permissions for.
      pageSize:
        default: 100
        description: >
          1–100 items per page. Shared drives are capped at 100 per page
          regardless; non-shared files return the entire list.
      pageToken:
        description: nextPageToken from a previous response.
      supportsAllDrives:
        description: Set true when the file lives on a shared drive.
      useDomainAdminAccess:
        description: Set true to issue as a domain administrator.

  - name: revisionsList
    via: restGet
    path: /files/{fileId}/revisions
    accept: json
    params:
      fileId:
        description: File ID to list revision history for.
      pageSize:
        default: 200
        description: 1–1000 items per page (default 200); values above 1000 are coerced.
      pageToken:
        description: nextPageToken from a previous response.
      fields:
        description: Partial mask, e.g. revisions(id,modifiedTime,lastModifyingUser).

  - name: revisionsDownload
    via: restGet
    path: /files/{fileId}/revisions/{revisionId}
    download: true
    params:
      fileId:
        description: File ID owning the revision.
      revisionId:
        description: Revision ID whose blob content to download.
      alt:
        default: media
        description: Must be media to fetch content instead of metadata.
      acknowledgeAbuse:
        description: Set true to acknowledge flagged-file abuse risk warning.

  - name: changesGetStartPageToken
    via: restGet
    path: /changes/startPageToken
    accept: json
    params:
      driveId:
        description: Shared drive ID to get a change cursor for.
      supportsAllDrives:
        description: Set true when scoping to a shared drive.

  - name: changesList
    via: restGet
    path: /changes
    accept: json
    params:
      pageToken:
        required: true
        description: Token from changesGetStartPageToken or a prior nextPageToken.
      pageSize:
        default: 100
        description: 1–1000 items per page (default 100).
      includeRemoved:
        default: true
        description: Include removed/trashed items (entries with removed true).
      restrictToMyDrive:
        description: Set true to restrict to changes to the user's My Drive root.
      spaces:
        description: Comma-separated spaces — drive, appDataFolder.
      includeItemsFromAllDrives:
        default: true
        description: Set true to include shared-drive changes.
      driveId:
        description: >
          Shared drive from which to return changes (set includeItemsFromAllDrives
          and supportsAllDrives true alongside it).
      includeCorpusRemovals:
        description: >
          Set true to also include the file resource for items removed from
          the corpus but still accessible to the user at request time.
      supportsAllDrives:
        default: true
        description: >
          Set true when including shared-drive items. Required true whenever
          includeItemsFromAllDrives is true (the API 403s
          supportsTeamDrivesRequired otherwise) — hence the default.
      fields:
        description: Partial mask, e.g. changes(fileId,file(name,mimeType)),newStartPageToken.

  - name: drivesList
    via: restGet
    path: /drives
    accept: json
    params:
      pageSize:
        default: 100
        description: 1–100 items per page (guide default 100; API default 10).
      pageToken:
        description: nextPageToken from a previous response.
      q:
        description: Query filter on shared drive fields, e.g. name contains 'team'.
      useDomainAdminAccess:
        description: Set true to issue as a domain administrator.

  - name: drivesGet
    via: restGet
    path: /drives/{driveId}
    accept: json
    params:
      driveId:
        description: Shared drive ID to fetch.
      useDomainAdminAccess:
        description: Set true to issue as a domain administrator.
  - name: appsList
    via: restGet
    path: /apps
    accept: json
    params:
      appFilterExtensions:
        listStyle: comma
        description: Comma-separated file extensions to filter by (e.g. doc,xlsx).
      appFilterMimeTypes:
        listStyle: comma
        description: Comma-separated MIME types to filter by.
      languageCode:
        description: BCP-47 language for localized names/links.

  - name: appsGet
    via: restGet
    path: /apps/{appId}
    accept: json
    params:
      appId:
        description: App ID to fetch (from appsList items[].id).

  - name: commentsGet
    via: restGet
    path: /files/{fileId}/comments/{commentId}
    accept: json
    params:
      fileId:
        description: File ID owning the comment.
      commentId:
        description: Comment ID to fetch.
      fields:
        default: id,content,author,createdTime,resolved
        description: >
          Required by the API — partial mask, e.g.
          id,content,author,createdTime,resolved.
      includeDeleted:
        description: Set true to allow fetching a deleted comment.

  - name: repliesGet
    via: restGet
    path: /files/{fileId}/comments/{commentId}/replies/{replyId}
    accept: json
    params:
      fileId:
        description: File ID owning the comment.
      commentId:
        description: Comment ID owning the reply.
      replyId:
        description: Reply ID to fetch.
      fields:
        default: id,content,author,createdTime
        description: Required by the API — partial reply mask, e.g. id,content,author,createdTime.

  - name: permissionsGet
    via: restGet
    path: /files/{fileId}/permissions/{permissionId}
    accept: json
    params:
      fileId:
        description: File or shared drive ID owning the permission.
      permissionId:
        description: Permission ID to fetch (also accepts aliases like anyoneWithLink, anyoneWithLinkInDomain, anyone, me).
      supportsAllDrives:
        description: Set true when the file lives on a shared drive.
      useDomainAdminAccess:
        description: Set true to issue as a domain administrator.

  - name: revisionsGet
    via: restGet
    path: /files/{fileId}/revisions/{revisionId}
    accept: json
    params:
      fileId:
        description: File ID owning the revision.
      revisionId:
        description: Revision ID to fetch.
      fields:
        description: Partial mask, e.g. id,modifiedTime,lastModifyingUser,size.

  - name: filesListLabels
    via: restGet
    path: /files/{fileId}/listLabels
    accept: json
    params:
      fileId:
        description: File ID to list labels on.
      maxResults:
        description: Maximum labels per page (API caps at 100 per page).
      pageToken:
        description: nextPageToken from a previous response.

  - name: approvalsList
    via: restGet
    path: /files/{fileId}/approvals
    accept: json
    params:
      fileId:
        description: File ID to list approvals on.
      fields:
        default: kind,items(approvalId,status,createTime)
        description: >
          Required to retrieve approval details — without fields the API
          returns a minimal envelope with no items array. The envelope key
          is items.

schemaVersion: 1

verified: "2026-12-01"
---

# Google Drive API v3 — guide notes

- OAuth2 authorization_code with read-only Drive scopes (drive.readonly,
  drive.apps.readonly). drive.readonly covers every read op in this guide
  (metadata, content downloads, comments, permissions, revisions, changes,
  about); drive.apps.readonly is required only by apps.list. Token store
  slot keyed under domain `google-drive` (tokenUrl
  https://oauth2.googleapis.com/token); mint/refresh via `/api oauth google-drive`.
- All list endpoints return `{kind, etag, items-under-a-resource-named-key,
  nextPageToken}` — the collection key matches the resource (`files`,
  `changes`, `comments`, `replies`, `permissions`, `revisions`,
  `drives`; `apps` is the legacy exception, see below). Pagination is
  opaque `pageToken` cursors: pass `nextPageToken` from the previous
  response; missing `nextPageToken` means end of list.
- `fields` masks are load-bearing on Drive: default `files.list` responses
  carry only `id,name,mimeType` per file. Request e.g.
  `fields=files(id,name,mimeType,size,modifiedTime,owners)` for richer rows,
  or `*` inside the mask for everything.
- Files in shared drives need `supportsAllDrives=true` (and
  `includeItemsFromAllDrives=true` + `corpora=drive` + `driveId` on
  files.list — the enum value is `drive`/`allDrives`, never `allDrive`),
  else the API returns 400/403 "Invalid Value" style errors. To list a
  whole shared drive: corpora=drive, driveId=<id>, includeItemsFromAllDrives
  and supportsAllDrives true. Shared drives are discovered via `drivesList`
  (their top-level items carry the drive ID as their parent).
- Google Drive files.list may return a SHORT page (fewer items than
  pageSize) while still carrying a nextPageToken — a single-page result is
  NOT proof the listing is complete. Always use gatherAll for Drive
  listings; with pageSize=1000 one observed drive returned a 460-item page
  plus a continuation token on every single-page call.
- `q` syntax (Google Drive search operators): `name contains 'x'`,
  `fullText contains 'x'`, `mimeType = 'application/pdf'`, `'<folderId>' in
  parents`, `trashed = false`, `starred = true`, `visibility =
  'anyoneWithLink'`, `'me' in owners`. Booleans use `=`/`!=`, strings need
  single quotes, combine with `and`/`or`/`not`.
- `filesDownload` and `filesExport` are **download-class** ops
  (`download: true`): the body streams to the caller's `saveTo` path and the
  result is file metadata (path, bytes, content type), never inline data.
  `saveTo` is required — a download call without it fails before dispatch.
  Download ops omit `accept` (the parser substitutes `*/*`; a binary
  endpoint served `application/json` Accept can 406).
- `filesDownload` (alt=media) returns the raw blob for any file the token
  can read. `filesExport` works only on Google Docs editors files (Docs,
  Sheets, Slides, Drawings); it 403s/400s on uploaded binaries — use
  `filesDownload` for those. Exported content is capped at 10 MB, and
  Google Vids files cannot be exported or fetched via files.get alt=media
  at all — they require the files.download LRO method, which is a POST and
  out of scope for this read-only guide. `revisionsDownload` fetches an
  earlier version of a blob via revisions.get alt=media (blob files only —
  Docs editors revisions have no media arm).
- `changesList` is the delta feed: seed with `changesGetStartPageToken`, then
  re-poll with the last `nextPageToken`; a response ending with
  `newStartPageToken` (no `nextPageToken`) means the walk is complete and the
  value is the new resume point. Removed items appear with `removed: true`.
  Like `filesList`, it defaults `supportsAllDrives=true` — with
  `includeItemsFromAllDrives` on (the default) the API 403s
  `supportsTeamDrivesRequired` otherwise.
- `appsList` requires the `drive.apps.readonly` scope (held by this token).
- `filesListLabels` returns Drive labels applied to a file (empty for most
  accounts — labels are a Workspace editions feature). `approvalsList`
  requires an explicit `fields` mask — without it the API returns a bare
  `{kind}` envelope with no items — and answers 200 with an empty `items`
  selection for consumer accounts. Listing approvals is approver-only per
  the docs; consumer accounts hold no approver roles, hence the empty
  result.
- `accessproposalsList`/`accessproposalsGet` and `approvalsGet` are
  **excluded from this guide** (live-probed 2026-12-01): access proposals
  are approver-only per the docs ("Only approvers are able to list access
  proposals on a file" — the 403 is a role gate, not a scope gate; the
  endpoints do accept drive.readonly), and no read-only fixture holds an
  approver role; there is likewise no approval/proposal ID any read-only
  client could exercise — ops the live tier can never verify don't ship.
- `operationsGet` is likewise excluded: operation IDs are surfaced only by
  async write methods, so a read-only client has nothing to fetch (a bogus
  ID 404s).
- The comment/reply methods (`comments.list`, `comments.get`,
  `replies.list`, `replies.get`) **require** the `fields` parameter — the
  API 400s without it — so this guide defaults `fields` on all four.
- `appsList` returns the legacy envelope: its items live under `items[]`
  (not a resource-named key), alongside `kind: drive#appList`.
- Google APIs return errors as `{error: {code, message, errors[], status}}`;
  403 `rateLimitExceeded`/`userRateLimitExceeded` → back off exponentially.
  Rapid serial calls (dozens of resolve-op executions in seconds) can
  trigger transient Google-side gating — 403 `forbidden` "Permission denied
  on the service" that clears on its own after a couple of minutes, with
  the token slot self-healing through a lazy refresh. Pace download/list
  walks; don't hammer the API in a tight loop.
- Boolean params (`supportsAllDrives`, `trashed`, `includeDeleted`,
  `includeRemoved`, `acknowledgeAbuse`) serialize as `true`/`false`.
