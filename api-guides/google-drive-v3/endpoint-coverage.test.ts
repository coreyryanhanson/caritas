/**
 * Google Drive v3 recipe validity tests — endpoint coverage + live fetch sanity.
 *
 * Live (HOST_INTEGRATION=1): parses the recipe, executes every defined
 * operation against the live endpoint, and asserts the response has the
 * expected shape. Download executor semantics (accept substitution,
 * missing-`saveTo` refusal, temp/rename mechanics) are host functionality —
 * tested in pi-lean-host's axis suite, not duplicated here. The download
 * tests here assert the DOMAIN shape: bytes + md5 against the metadata
 * record's own integrity fields, the streamed content type, and the
 * HTTP-error path writing no file.
 *
 * The sweep paces itself (~1 s between calls): bursts of serial resolve-op
 * executions can trigger transient Google-side 403 gating that clears on
 * its own after a few minutes.
 *
 * Co-located with the guide it tests.
 */

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import {
	createResolveOpFn,
	itWhen,
	withTempDirs,
} from "../_shared/test-harness.js";

const DIR = "google-drive-v3";
const DOMAIN = "gdrive";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Per-recipe fetch helpers ────────────────────────────────────────

// OAuth2 guide: every op rides the canonical resolve-op pipeline (auth
// resolution inside), never the no-auth createFetchOp bootstrap.
const _resolveOp = createResolveOpFn(DOMAIN);

/** Paced resolve-op fetch (Google-side burst gating — see header). */
async function fetchOp(
	guidesDir: string,
	name: string,
	params: Record<string, unknown> = {},
) {
	await delay(1000);
	return _resolveOp(guidesDir, name, params);
}

/** Paced resolve-op fetch with download options (`saveTo`). */
async function fetchDownload(
	guidesDir: string,
	name: string,
	params: Record<string, unknown>,
	opts: { saveTo?: string },
) {
	await delay(1000);
	return _resolveOp(guidesDir, name, params, opts);
}

// ── Runtime fixture discovery ───────────────────────────────────────

interface Fixture {
	smallest: {
		id: string;
		name: string;
		mimeType: string;
		size: number;
		md5: string;
	};
	doc: { id: string; name: string };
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

/**
 * One filesList page ordered by quotaBytesUsed supplies every fixture the
 * sweep needs: the smallest real file (md5/size verified download) and the
 * first Google Docs editors file (export). No hardcoded IDs — drift bait.
 */
async function discoverFixtures(guidesDir: string): Promise<Fixture> {
	const page = (await fetchOp(guidesDir, "filesList", {
		pageSize: "50",
		orderBy: "quotaBytesUsed",
		fields: "files(id,name,mimeType,size,md5Checksum)",
	})) as { items: Record<string, string>[] };
	const files = page.items.filter(isListedFile);
	expect(files.length).toBeGreaterThan(0);
	const first = files[0]!;
	const doc = page.items.find(
		(f) => f.mimeType === "application/vnd.google-apps.document",
	)!;
	expect(doc, "account has at least one Google Docs editors file").toBeTruthy();
	return {
		smallest: {
			id: first.id,
			name: first.name,
			mimeType: first.mimeType,
			size: Number(first.size),
			md5: first.md5Checksum,
		},
		doc: { id: doc.id!, name: doc.name! },
	};
}

/** First comment-bearing file found in a bounded paced walk, or null. */
async function findCommentedFile(
	guidesDir: string,
): Promise<{ fileId: string; commentId: string; replyId: string } | null> {
	const page = (await fetchOp(guidesDir, "filesList", {
		pageSize: "30",
		fields: "files(id,name,mimeType)",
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

// ═══════════════════════════════════════════════════════════════════
// Parsing baseline
// ═══════════════════════════════════════════════════════════════════

describe("Google Drive v3 live integration smoke", () => {
	itWhen(
		"parses and loads the Google Drive v3 recipe from a temp user dir",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const { loadApiGuidesFromDir } = await import(
				"pi-lean-host/core/guide-catalog.js"
			);
			const loaded = loadApiGuidesFromDir(guidesDir);
			expect(Object.keys(loaded.guides)).toContain("google-drive-v3");
			expect(loaded.malformed).toHaveLength(0);

			const guide = loaded.guides["google-drive-v3"]!;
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
		withTempDirs(DIR)(async ({ guidesDir }) => {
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
		withTempDirs(DIR)(async ({ guidesDir }) => {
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
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const fx = await discoverFixtures(guidesDir);
			const result = (await fetchOp(guidesDir, "filesGet", {
				fileId: fx.smallest.id,
				fields: "id,name,mimeType,size,md5Checksum",
			})) as { data: Record<string, string> };
			expect(result.data.id).toBe(fx.smallest.id);
			expect(result.data.name).toBe(fx.smallest.name);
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
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const fx = await discoverFixtures(guidesDir);
			const list = (await fetchOp(guidesDir, "permissionsList", {
				fileId: fx.smallest.id,
			})) as { data: { permissions: { id: string }[] } };
			expect(Array.isArray(list.data.permissions)).toBe(true);
			const permId = list.data.permissions[0]?.id;
			expect(permId, "file has at least one permission").toBeTruthy();
			const one = (await fetchOp(guidesDir, "permissionsGet", {
				fileId: fx.smallest.id,
				permissionId: permId!,
			})) as { data: { id: string } };
			expect(one.data.id).toBe(permId);
		}),
		60_000,
	);

	itWhen(
		"revisionsList + revisionsGet walk a real revision ID",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const fx = await discoverFixtures(guidesDir);
			const list = (await fetchOp(guidesDir, "revisionsList", {
				fileId: fx.doc.id,
			})) as { data: { revisions: { id: string }[] } };
			expect(Array.isArray(list.data.revisions)).toBe(true);
			expect(list.data.revisions.length).toBeGreaterThan(0);
			const revId = list.data.revisions[0]!.id;
			const one = (await fetchOp(guidesDir, "revisionsGet", {
				fileId: fx.doc.id,
				revisionId: revId,
			})) as { data: { id: string } };
			expect(one.data.id).toBe(revId);
		}),
		60_000,
	);

	itWhen(
		"changesGetStartPageToken seeds changesList",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const seed = (await fetchOp(guidesDir, "changesGetStartPageToken")) as {
				data: { startPageToken: string };
			};
			expect(seed.data.startPageToken).toMatch(/^\d+$/);
			const changes = (await fetchOp(guidesDir, "changesList", {
				pageToken: seed.data.startPageToken,
				pageSize: "10",
			})) as { data: { changes: unknown[]; newStartPageToken: string } };
			expect(Array.isArray(changes.data.changes)).toBe(true);
			expect(changes.data.newStartPageToken).toMatch(/^\d+$/);
		}),
		60_000,
	);

	itWhen(
		"drivesList + drivesGet walk a real shared drive (skip when the account has none)",
		withTempDirs(DIR)(async ({ guidesDir }, ctx) => {
			const list = (await fetchOp(guidesDir, "drivesList")) as {
				data: { drives: { id: string }[] };
			};
			expect(Array.isArray(list.data.drives)).toBe(true);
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
		"appsList + appsGet walk a real app ID (skip when the token exposes none)",
		withTempDirs(DIR)(async ({ guidesDir }, ctx) => {
			const list = (await fetchOp(guidesDir, "appsList")) as {
				data: { items: { id: string }[] };
			};
			expect(Array.isArray(list.data.items)).toBe(true);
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
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const fx = await discoverFixtures(guidesDir);
			const labels = (await fetchOp(guidesDir, "filesListLabels", {
				fileId: fx.smallest.id,
			})) as { data: { kind: string; labels: unknown[] } };
			expect(labels.data.kind).toBe("drive#labelList");
			expect(Array.isArray(labels.data.labels)).toBe(true);
			const approvals = (await fetchOp(guidesDir, "approvalsList", {
				fileId: fx.smallest.id,
			})) as { data: { kind: string } };
			expect(approvals.data.kind).toBe("drive#approvalList");
		}),
		60_000,
	);

	itWhen(
		"commentsGet / repliesList / repliesGet walk a real comment (skip when no file has comments)",
		withTempDirs(DIR)(async ({ guidesDir }, ctx) => {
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

			if (fixture.replyId) {
				const reply = (await fetchOp(guidesDir, "repliesGet", {
					fileId: fixture.fileId,
					commentId: fixture.commentId,
					replyId: fixture.replyId,
				})) as { data: { id: string } };
				expect(reply.data.id).toBe(fixture.replyId);
			} else {
				ctx?.skip("comment has no replies — repliesGet unverifiable");
			}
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
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const fx = await discoverFixtures(guidesDir);
			const destDir = mkdtempSync(join(tmpdir(), "gdrive-download-"));
			const dest = join(destDir, "download.bin");
			try {
				const result = (await fetchDownload(
					guidesDir,
					"filesDownload",
					{ fileId: fx.smallest.id },
					{ saveTo: dest },
				)) as { file: { path: string; bytes: number; contentType: string } };
				expect(result.file).toBeTruthy();
				expect(result.file.path).toBe(dest);
				// The provider's own integrity fields, not hardcoded counts.
				expect(result.file.bytes).toBe(fx.smallest.size);
				expect(createHash("md5").update(readFileSync(dest)).digest("hex")).toBe(
					fx.smallest.md5,
				);
				// Assert consistency with the metadata record, not a hardcoded
				// literal, so a different smallest fixture file still passes.
				expect(result.file.contentType).toBe(fx.smallest.mimeType);
			} finally {
				rmSync(destDir, { recursive: true, force: true });
			}
		}),
		120_000,
	);

	itWhen(
		"revisionsDownload streams a revision blob to saveTo",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const fx = await discoverFixtures(guidesDir);
			const list = (await fetchOp(guidesDir, "revisionsList", {
				fileId: fx.smallest.id,
			})) as { data: { revisions: { id: string }[] } };
			expect(list.data.revisions.length).toBeGreaterThan(0);
			const revId = list.data.revisions[0]!.id;
			const destDir = mkdtempSync(join(tmpdir(), "gdrive-revision-"));
			const dest = join(destDir, "revision.bin");
			try {
				const result = (await fetchDownload(
					guidesDir,
					"revisionsDownload",
					{ fileId: fx.smallest.id, revisionId: revId },
					{ saveTo: dest },
				)) as { file: { bytes: number; contentType: string } };
				// Revision content may legitimately differ from the current blob
				// (edited file), so assert the stream, not byte equality.
				expect(result.file.bytes).toBeGreaterThan(0);
				expect(result.file.contentType).toBe(fx.smallest.mimeType);
			} finally {
				rmSync(destDir, { recursive: true, force: true });
			}
		}),
		120_000,
	);

	itWhen(
		"filesExport streams a Google Docs file's export to saveTo",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const fx = await discoverFixtures(guidesDir);
			const destDir = mkdtempSync(join(tmpdir(), "gdrive-export-"));
			const dest = join(destDir, "export.txt");
			try {
				const result = (await fetchDownload(
					guidesDir,
					"filesExport",
					{ fileId: fx.doc.id, mimeType: "text/plain" },
					{ saveTo: dest },
				)) as { file: { path: string; bytes: number; contentType: string } };
				expect(result.file).toBeTruthy();
				expect(result.file.path).toBe(dest);
				expect(result.file.bytes).toBeGreaterThan(0);
				expect(result.file.bytes).toBe(statSync(dest).size);
				expect(result.file.contentType).toBe("text/plain");
			} finally {
				rmSync(destDir, { recursive: true, force: true });
			}
		}),
		120_000,
	);

	itWhen(
		"filesDownload surfaces a missing file as an HTTP 404 error, not a written file",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const destDir = mkdtempSync(join(tmpdir(), "gdrive-download-404-"));
			const dest = join(destDir, "missing.bin");
			try {
				const err = (await fetchDownload(
					guidesDir,
					"filesDownload",
					{ fileId: "nonexistent-file-id-xyz" },
					{ saveTo: dest },
				).catch((e: unknown) => e)) as {
					name?: string;
					field?: string;
					message?: string;
				};
				expect(err.name).toBe("HelperError");
				expect(err.field).toBe("response");
				expect(err.message).toContain("404");
				// No file written outside the 2xx window.
				expect(existsSync(dest)).toBe(false);
			} finally {
				rmSync(destDir, { recursive: true, force: true });
			}
		}),
		60_000,
	);
});
