/**
 * Google Drive v3 recipe validity tests — endpoint coverage + live fetch sanity.
 *
 * Always-on: parses the recipe and pins its domain alias, OAuth2 shape,
 * operation set, and download ops.
 *
 * Live (HOST_INTEGRATION=1): executes every defined operation against the live
 * endpoint and asserts the response has the expected shape. Download executor
 * semantics (accept substitution, missing-`saveTo` refusal, temp/rename
 * mechanics) are host functionality, not duplicated here. The download tests
 * here assert the DOMAIN shape: bytes + md5 against the metadata record's own
 * integrity fields, the streamed content type, and the HTTP-error path writing
 * no file.
 *
 * The sweep paces itself (~1 s between calls); see `../WAF-NOTES.md` for the
 * transient Google-side 403 gating this avoids.
 *
 * Co-located with the guide it tests.
 */

import { statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	type ResolveOpCallOptions,
	createResolveOpFn,
	expectDownloadHttpError,
	expectDownloadedFile,
	itWhen,
	withTempFile,
	withTempGuideDir,
} from "../_shared/test-harness.js";

const DIR = "google-drive";
const DOMAIN = "google-drive";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mediaType = (value: string) =>
	value.split(";")[0]?.trim().toLowerCase() ?? "";

// Keep fixtures in My Drive: several downstream ops (revisions/export) have
// no supportsAllDrives parameter, so a shared-drive fixture would break them.
const MY_DRIVE_SCOPE = {
	corpora: "user",
	includeItemsFromAllDrives: "false",
} as const;

// ── Per-recipe fetch helpers ────────────────────────────────────────

// Every op rides the canonical resolve-op pipeline (auth resolution inside).
const _resolveOp = createResolveOpFn(DOMAIN);

/** Paced resolve-op fetch (Google-side burst gating — see header). */
async function fetchOp(
	guidesDir: string,
	name: string,
	params: Record<string, unknown> = {},
	opts: ResolveOpCallOptions = {},
) {
	await delay(1000);
	return _resolveOp(guidesDir, name, params, opts);
}

// ── Runtime fixture discovery ───────────────────────────────────────

interface FileFixture {
	id: string;
	name: string;
	mimeType: string;
	size: number;
	md5: string;
}

interface DocFile {
	id: string;
	name: string;
}

type ListedFile = {
	id: string;
	name: string;
	mimeType: string;
	size: string;
	md5Checksum: string;
};

const isListedFile = (f: Record<string, string>): f is ListedFile =>
	Boolean(f.id && f.name && f.mimeType && f.size && f.md5Checksum);

function memoize<A, T>(fn: (arg: A) => Promise<T>): (arg: A) => Promise<T> {
	let pending: Promise<T> | undefined;
	return (arg) => {
		if (!pending) {
			pending = fn(arg).catch((error: unknown) => {
				pending = undefined;
				throw error;
			});
		}
		return pending;
	};
}

/**
 * No hardcoded IDs — drift bait. Each discoverer serves the test arms that
 * need exactly that fixture; absence that is the account's shape (no Docs
 * file) returns null for a per-arm skip, while zero files at all is a
 * degraded environment worth a hard failure.
 */
async function loadFileFixture(guidesDir: string): Promise<FileFixture> {
	const page = (await fetchOp(guidesDir, "filesList", {
		pageSize: "50",
		orderBy: "quotaBytesUsed",
		fields: "files(id,name,mimeType,size,md5Checksum)",
		...MY_DRIVE_SCOPE,
	})) as { items: Record<string, string>[] };
	const files = page.items.filter(isListedFile);
	expect(files.length).toBeGreaterThan(0);
	const first = files[0]!;
	return {
		id: first.id,
		name: first.name,
		mimeType: first.mimeType,
		size: Number(first.size),
		md5: first.md5Checksum,
	};
}

/** First Google Docs editors file, or null when the account has none. */
async function loadDocFixture(guidesDir: string): Promise<DocFile | null> {
	const page = (await fetchOp(guidesDir, "filesList", {
		pageSize: "50",
		fields: "files(id,name,mimeType)",
		...MY_DRIVE_SCOPE,
	})) as { items: Record<string, string>[] };
	const doc = page.items.find(
		(f) => f.mimeType === "application/vnd.google-apps.document",
	);
	return doc ? { id: doc.id!, name: doc.name! } : null;
}

/** First comment-bearing file found in a bounded paced walk, or null. */
async function loadCommentedFixture(
	guidesDir: string,
): Promise<{ fileId: string; commentId: string; replyId: string } | null> {
	const page = (await fetchOp(guidesDir, "filesList", {
		pageSize: "30",
		fields: "files(id,name,mimeType)",
		...MY_DRIVE_SCOPE,
	})) as { items: { id: string }[] };
	for (const f of page.items) {
		const result = (await fetchOp(guidesDir, "commentsList", {
			fileId: f.id,
			fields: "comments(id,content,author,createdTime,replies(id,content))",
		})) as {
			data?: { comments?: { id: string; replies?: { id: string }[] }[] };
		};
		const comments = result.data?.comments ?? [];
		const withReplies = comments.find((c) => (c.replies?.length ?? 0) > 0);
		if (comments.length > 0) {
			// the reply must belong to the comment we return, or repliesGet 404s
			const target = withReplies ?? comments[0]!;
			return {
				fileId: f.id,
				commentId: target.id,
				// replies fixtures are scarce; the replyId is optional coverage
				replyId: withReplies?.replies?.[0]?.id ?? "",
			};
		}
	}
	return null;
}

// Fixture IDs are account-scoped, so each discovery runs once per test file.
const discoverFile = memoize(loadFileFixture);
const discoverDoc = memoize(loadDocFixture);
const findCommentedFile = memoize(loadCommentedFixture);

// ═══════════════════════════════════════════════════════════════════
// Recipe structure
// ═══════════════════════════════════════════════════════════════════

describe("Google Drive v3 recipe structure (always-on)", () => {
	it(
		"declares its domains, oauth2 shape, operation set, and download ops",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const { loadApiGuidesFromDir } = await import(
				"pi-lean-host/core/guide-catalog.js"
			);
			const loaded = loadApiGuidesFromDir(guidesDir);
			expect(Object.keys(loaded.guides)).toContain("google-drive");
			expect(loaded.malformed).toHaveLength(0);

			const guide = loaded.guides["google-drive"]!;
			expect(guide.domains).toEqual(["google-drive", "drive.google.com"]);
			expect(guide.apiHost).toBe("https://www.googleapis.com/drive/v3");
			expect(guide.auth.kind).toBe("oauth2");
			// Mint-time refresh-token availability — dropping these makes the
			// next mint non-refreshable, so pin them.
			expect(
				(guide.auth as { authorizeParams?: Record<string, string> })
					.authorizeParams,
			).toEqual({
				access_type: "offline",
				prompt: "consent",
			});
			expect(guide.operations.length).toBe(22);
			// The download axis, on the ops that carry it.
			const downloads = guide.operations.filter((o) => o.download === true);
			expect(downloads.map((o) => o.name)).toEqual([
				"filesDownload",
				"filesExport",
				"revisionsDownload",
			]);
		}),
	);
});

// ═══════════════════════════════════════════════════════════════════
// Group A — metadata + listing
// ═══════════════════════════════════════════════════════════════════

describe("Google Drive v3 Group A — metadata and listing", () => {
	itWhen(
		"aboutGet returns the user and storageQuota",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "aboutGet")) as {
				data: { user: unknown; storageQuota: unknown };
			};
			expect(result.data.user).toBeTruthy();
			expect(result.data.storageQuota).toBeTruthy();
		}),
		30_000,
	);

	itWhen(
		"filesList returns files via the cursor paginator (supportsAllDrives default)",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "filesList", {
				pageSize: "10",
				trashed: "false",
			})) as { items: unknown[] };
			expect(Array.isArray(result.items)).toBe(true);
			expect(result.items.length).toBeGreaterThan(0);
		}),
		30_000,
	);

	itWhen(
		"filesGet returns a metadata record for a listed file",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const file = await discoverFile(guidesDir);
			const result = (await fetchOp(guidesDir, "filesGet", {
				fileId: file.id,
				fields: "id,name,mimeType,size,md5Checksum",
			})) as { data: Record<string, string> };
			expect(result.data.id).toBe(file.id);
			expect(result.data.name).toBe(file.name);
			expect(result.data.mimeType).toBeTruthy();
		}),
		60_000,
	);
});

// ═══════════════════════════════════════════════════════════════════
// Group B — per-resource single reads
// ═══════════════════════════════════════════════════════════════════

describe("Google Drive v3 Group B — single-resource reads", () => {
	itWhen(
		"permissionsList + permissionsGet walk a real permission ID",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const file = await discoverFile(guidesDir);
			const list = (await fetchOp(guidesDir, "permissionsList", {
				fileId: file.id,
			})) as { data: { permissions: { id: string }[] } };
			expect(Array.isArray(list.data.permissions)).toBe(true);
			const permId = list.data.permissions[0]?.id;
			expect(permId, "file has at least one permission").toBeTruthy();
			const one = (await fetchOp(guidesDir, "permissionsGet", {
				fileId: file.id,
				permissionId: permId!,
			})) as { data: { id: string } };
			expect(one.data.id).toBe(permId);
		}),
		60_000,
	);

	itWhen(
		"revisionsList + revisionsGet walk a real revision ID (skip when the account has no Docs file)",
		withTempGuideDir(DIR)(async ({ guidesDir }, ctx) => {
			const doc = await discoverDoc(guidesDir);
			if (!doc) {
				ctx?.skip(
					"no Google Docs editors file in the account's first page — revisions unverifiable",
				);
				return;
			}
			const list = (await fetchOp(guidesDir, "revisionsList", {
				fileId: doc.id,
			})) as { data: { revisions: { id: string }[] } };
			expect(Array.isArray(list.data.revisions)).toBe(true);
			expect(list.data.revisions.length).toBeGreaterThan(0);
			const revId = list.data.revisions[0]!.id;
			const one = (await fetchOp(guidesDir, "revisionsGet", {
				fileId: doc.id,
				revisionId: revId,
			})) as { data: { id: string } };
			expect(one.data.id).toBe(revId);
		}),
		60_000,
	);

	itWhen(
		"changesGetStartPageToken seeds changesList",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const seed = (await fetchOp(guidesDir, "changesGetStartPageToken")) as {
				data: { startPageToken: string };
			};
			expect(seed.data.startPageToken).toMatch(/^\d+$/);
			const changes = (await fetchOp(guidesDir, "changesList", {
				pageToken: seed.data.startPageToken,
				pageSize: "10",
			})) as {
				data: {
					changes?: unknown[];
					newStartPageToken?: string;
					nextPageToken?: string;
				};
			};
			expect(Array.isArray(changes.data.changes ?? [])).toBe(true);
			expect(
				changes.data.newStartPageToken ?? changes.data.nextPageToken,
			).toMatch(/^\d+$/);
		}),
		60_000,
	);

	itWhen(
		"drivesList lists shared drives",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const list = (await fetchOp(guidesDir, "drivesList")) as {
				data: { drives: { id: string }[] };
			};
			expect(Array.isArray(list.data.drives)).toBe(true);
		}),
		60_000,
	);

	itWhen(
		"drivesGet fetches a real shared drive (skip when the account has none)",
		withTempGuideDir(DIR)(async ({ guidesDir }, ctx) => {
			const list = (await fetchOp(guidesDir, "drivesList")) as {
				data: { drives: { id: string }[] };
			};
			const driveId = list.data.drives[0]?.id;
			if (!driveId) {
				ctx?.skip("account has no shared drives — drivesGet unverifiable");
				return;
			}
			const one = (await fetchOp(guidesDir, "drivesGet", {
				driveId,
			})) as { data: { id: string } };
			expect(one.data.id).toBe(driveId);
		}),
		60_000,
	);

	itWhen(
		"appsList lists apps visible to the token",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const list = (await fetchOp(guidesDir, "appsList")) as {
				data: { items: { id: string }[] };
			};
			expect(Array.isArray(list.data.items)).toBe(true);
		}),
		60_000,
	);

	itWhen(
		"appsGet fetches a real app ID (skip when the token exposes none)",
		withTempGuideDir(DIR)(async ({ guidesDir }, ctx) => {
			const list = (await fetchOp(guidesDir, "appsList")) as {
				data: { items: { id: string }[] };
			};
			const appId = list.data.items[0]?.id;
			if (!appId) {
				ctx?.skip("appsList returned no items — appsGet unverifiable");
				return;
			}
			const one = (await fetchOp(guidesDir, "appsGet", {
				appId: String(appId),
			})) as { data: { id: string | number } };
			expect(String(one.data.id)).toBe(String(appId));
		}),
		60_000,
	);

	itWhen(
		"filesListLabels and approvalsList answer 200 with their (possibly empty) envelopes",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const file = await discoverFile(guidesDir);
			const labels = (await fetchOp(guidesDir, "filesListLabels", {
				fileId: file.id,
			})) as { data: { kind: string; labels: unknown[] } };
			expect(labels.data.kind).toBe("drive#labelList");
			expect(Array.isArray(labels.data.labels)).toBe(true);
			const approvals = (await fetchOp(guidesDir, "approvalsList", {
				fileId: file.id,
			})) as { data: { kind: string } };
			expect(approvals.data.kind).toBe("drive#approvalList");
		}),
		60_000,
	);

	itWhen(
		"commentsGet and repliesList walk a real comment (skip when no file has comments)",
		withTempGuideDir(DIR)(async ({ guidesDir }, ctx) => {
			const fixture = await findCommentedFile(guidesDir);
			if (!fixture) {
				ctx?.skip("no comment-bearing file in the account's first page");
				return;
			}
			const comment = (await fetchOp(guidesDir, "commentsGet", {
				fileId: fixture.fileId,
				commentId: fixture.commentId,
			})) as { data: { id: string } };
			expect(comment.data.id).toBe(fixture.commentId);

			const replies = (await fetchOp(guidesDir, "repliesList", {
				fileId: fixture.fileId,
				commentId: fixture.commentId,
			})) as { data: { replies: unknown[] } };
			expect(Array.isArray(replies.data.replies)).toBe(true);
		}),
		300_000,
	);

	itWhen(
		"repliesGet fetches a real reply (skip when no comment has replies)",
		withTempGuideDir(DIR)(async ({ guidesDir }, ctx) => {
			const fixture = await findCommentedFile(guidesDir);
			if (!fixture?.replyId) {
				ctx?.skip("no comment with replies in the account's first page");
				return;
			}
			const reply = (await fetchOp(guidesDir, "repliesGet", {
				fileId: fixture.fileId,
				commentId: fixture.commentId,
				replyId: fixture.replyId,
			})) as { data: { id: string } };
			expect(reply.data.id).toBe(fixture.replyId);
		}),
		300_000,
	);
});

// ═══════════════════════════════════════════════════════════════════
// Group C — byte downloads (the download axis, live)
// ═══════════════════════════════════════════════════════════════════

describe("Google Drive v3 Group C — byte downloads", () => {
	itWhen(
		"filesDownload streams the file to saveTo, byte- and md5-verified against the metadata record",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const file = await discoverFile(guidesDir);
			await withTempFile("gdrive-download-", "download.bin", async (dest) => {
				const result = (await fetchOp(
					guidesDir,
					"filesDownload",
					{ fileId: file.id },
					{ saveTo: dest },
				)) as { file: { path: string; bytes: number; contentType: string } };
				// The provider's own integrity fields, not hardcoded counts.
				expectDownloadedFile(result.file, dest, {
					bytes: file.size,
					md5: file.md5,
				});
				// Compare media types only — the raw Content-Type header may carry
				// parameters such as charset.
				expect(mediaType(result.file.contentType)).toBe(
					mediaType(file.mimeType),
				);
			});
		}),
		120_000,
	);

	itWhen(
		"revisionsDownload streams a revision blob to saveTo",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const file = await discoverFile(guidesDir);
			const list = (await fetchOp(guidesDir, "revisionsList", {
				fileId: file.id,
			})) as { data: { revisions: { id: string }[] } };
			expect(list.data.revisions.length).toBeGreaterThan(0);
			const revId = list.data.revisions[0]!.id;
			await withTempFile("gdrive-revision-", "revision.bin", async (dest) => {
				const result = (await fetchOp(
					guidesDir,
					"revisionsDownload",
					{ fileId: file.id, revisionId: revId },
					{ saveTo: dest },
				)) as { file: { bytes: number; contentType: string } };
				// Revision content may legitimately differ from the current blob
				// (edited file), so assert the stream, not byte equality.
				expect(result.file.bytes).toBeGreaterThan(0);
				expect(mediaType(result.file.contentType)).toBe(
					mediaType(file.mimeType),
				);
			});
		}),
		120_000,
	);

	itWhen(
		"filesExport streams a Google Docs file's export to saveTo (skip when the account has no Docs file)",
		withTempGuideDir(DIR)(async ({ guidesDir }, ctx) => {
			const doc = await discoverDoc(guidesDir);
			if (!doc) {
				ctx?.skip(
					"no Google Docs editors file in the account's first page — export unverifiable",
				);
				return;
			}
			await withTempFile("gdrive-export-", "export.txt", async (dest) => {
				const result = (await fetchOp(
					guidesDir,
					"filesExport",
					{ fileId: doc.id, mimeType: "text/plain" },
					{ saveTo: dest },
				)) as { file: { path: string; bytes: number; contentType: string } };
				expect(result.file).toBeTruthy();
				expect(result.file.path).toBe(dest);
				expect(result.file.bytes).toBeGreaterThan(0);
				expect(result.file.bytes).toBe(statSync(dest).size);
				expect(mediaType(result.file.contentType)).toBe("text/plain");
			});
		}),
		120_000,
	);

	itWhen(
		"filesDownload surfaces a missing file as an HTTP 404 error, not a written file",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			await withTempFile(
				"gdrive-download-404-",
				"missing.bin",
				async (dest) => {
					await expectDownloadHttpError(
						() =>
							fetchOp(
								guidesDir,
								"filesDownload",
								{ fileId: "nonexistent-file-id-xyz" },
								{ saveTo: dest },
							),
						dest,
						404,
					);
				},
			);
		}),
		60_000,
	);
});
