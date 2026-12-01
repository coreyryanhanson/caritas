/**
 * Internet Archive recipe validity tests — endpoint coverage + live fetch sanity.
 *
 * Live (HOST_INTEGRATION=1): parses the recipe, executes every defined
 * operation against the live endpoint, and asserts the response has the
 * expected shape. Download executor semantics (accept substitution,
 * missing-`saveTo` refusal) are host functionality — tested in pi-lean-host's
 * axis suite, not duplicated here. Co-located with the guide it tests.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import {
	createFetchOp,
	createResolveOpFn,
	itWhen,
	withTempDirs,
} from "../_shared/test-harness.js";

const DIR = "internet-archive";
const DOMAIN = "archive.org";

// ── Per-recipe fetch helper (bootstrap shared via createFetchOp; no wrapper) ──

const fetchOp = createFetchOp(DOMAIN);

/**
 * Download-arm calls ride the canonical resolve-op pipeline (the keyed-guide
 * seam) with the shared harness's download options — `saveTo` is executor
 * vocabulary (`RestGetOptions`), never a param, so it can't go through
 * `createFetchOp`.
 */
const fetchDownload = createResolveOpFn(DOMAIN);

// ═══════════════════════════════════════════════════════════════════
// Parsing baseline
// ═══════════════════════════════════════════════════════════════════

describe("Internet Archive live integration smoke", () => {
	itWhen(
		"parses and loads the Internet Archive recipe from a temp user dir",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const { loadApiGuidesFromDir } = await import(
				"pi-lean-host/core/guide-catalog.js"
			);
			const loaded = loadApiGuidesFromDir(guidesDir);
			expect(Object.keys(loaded.guides)).toContain("internet-archive");
			expect(loaded.malformed).toHaveLength(0);

			const guide = loaded.guides["internet-archive"]!;
			expect(guide.apiHost).toBe("https://archive.org");
			expect(guide.auth.kind).toBe("none");
			expect(guide.operations.length).toBe(5);
			const names = guide.operations.map((o) => o.name);
			expect(names).toEqual([
				"getItemMetadata",
				"getItemField",
				"getItemFilesSlice",
				"searchItems",
				"downloadItemFile",
			]);
		}),
	);

	itWhen(
		"getItemMetadata fetches the full item record",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "getItemMetadata", {
				identifier: "nasa",
			})) as { data: Record<string, unknown> };
			expect(result.data).toBeTruthy();
			expect(typeof result.data).toBe("object");
			expect(Array.isArray(result.data["files"])).toBe(true);
			expect(result.data["metadata"]).toBeTruthy();
		}),
		20_000,
	);
});

// ═══════════════════════════════════════════════════════════════════
// Group A — Metadata partial reads
// ═══════════════════════════════════════════════════════════════════

describe("Internet Archive Group A — metadata partial reads", () => {
	itWhen(
		"getItemField reads a single top-level metadata field",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "getItemField", {
				identifier: "xfetch",
				field: "server",
			})) as { data: Record<string, unknown> };
			expect(result.data).toBeTruthy();
			expect(result.data["result"]).toBeTruthy();
		}),
		20_000,
	);

	itWhen(
		"getItemFilesSlice returns a non-empty files array slice",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "getItemFilesSlice", {
				identifier: "nasa",
				start: 0,
				count: 2,
			})) as { data: Record<string, unknown> };
			expect(result.data).toBeTruthy();
			expect(Array.isArray(result.data["result"])).toBe(true);
			const files = result.data["result"] as unknown[];
			expect(files.length).toBeGreaterThan(0);
			expect(files.length).toBeLessThanOrEqual(2);
		}),
		20_000,
	);
});

// ═══════════════════════════════════════════════════════════════════
// Group B — Search API
// ═══════════════════════════════════════════════════════════════════

describe("Internet Archive Group B — Search API", () => {
	itWhen(
		"searchItems returns a non-empty docs array via the page paginator",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "searchItems", {
				q: "test",
				fl: "identifier",
			})) as { items: unknown[] };
			expect(Array.isArray(result.items)).toBe(true);
			expect(result.items.length).toBeGreaterThan(0);
		}),
		20_000,
	);

	itWhen(
		"searchItems sort param works as a plain key=value (no helper needed)",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "searchItems", {
				q: "test",
				fl: "identifier,downloads",
				sort: "downloads desc",
			})) as { items: unknown[] };
			expect(Array.isArray(result.items)).toBe(true);
			expect(result.items.length).toBeGreaterThan(0);
		}),
		20_000,
	);
});

// ═════════════════════════════════════════════════════════════════
// Group C — File downloads
// ═════════════════════════════════════════════════════════════════

describe("Internet Archive Group C — file downloads", () => {
	itWhen(
		"downloadItemFile streams the file to saveTo, byte- and md5-verified against the metadata record",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			// The declared size + md5 come from the same API's files record —
			// the download is checked against the provider's own integrity
			// fields, not hardcoded byte counts.
			const meta = (await fetchOp(guidesDir, "getItemMetadata", {
				identifier: "nasa",
			})) as {
				data: { files: { name: string; size: string; md5: string }[] };
			};
			const entry = meta.data.files.find(
				(f) => f.name === "globe_west_540.jpg",
			);
			expect(entry).toBeTruthy();
			// size is optional in the metadata schema — a missing size must fail
			// as "the record lost its size", not as a NaN byte comparison below.
			expect(Number.isFinite(Number(entry!.size))).toBe(true);

			const destDir = mkdtempSync(join(tmpdir(), "ia-download-"));
			const dest = join(destDir, "globe_west_540.jpg");
			try {
				const result = (await fetchDownload(
					guidesDir,
					"downloadItemFile",
					{ identifier: "nasa", fileName: "globe_west_540.jpg" },
					{ saveTo: dest },
				)) as {
					file: { path: string; bytes: number; contentType: string };
				};
				expect(result.file).toBeTruthy();
				expect(result.file.path).toBe(dest);
				expect(result.file.bytes).toBe(Number(entry!.size));
				expect(result.file.contentType).toBe("image/jpeg");
				expect(createHash("md5").update(readFileSync(dest)).digest("hex")).toBe(
					entry!.md5,
				);
			} finally {
				rmSync(destDir, { recursive: true, force: true });
			}
		}),
		60_000,
	);

	itWhen(
		"downloadItemFile surfaces a missing file as an HTTP 404 error, not a written file",
		withTempDirs(DIR)(async ({ guidesDir }) => {
			const destDir = mkdtempSync(join(tmpdir(), "ia-download-404-"));
			const dest = join(destDir, "missing.jpg");
			try {
				// The redirector 302s even for missing files; the final datanode
				// hop answers 404 — checkResponseStatus must name it.
				const err = (await fetchDownload(
					guidesDir,
					"downloadItemFile",
					{ identifier: "nasa", fileName: "nonexistent-file-xyz.jpg" },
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
		20_000,
	);
});
