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
import { existsSync, readFileSync } from "node:fs";
import { describe, expect } from "vitest";
import {
	createResolveOpFn,
	itWhen,
	withTempFile,
	withTempGuideDir,
} from "../_shared/test-harness.js";

const DIR = "internet-archive";
const DOMAIN = "archive.org";

// ── Per-recipe fetch helper ─────────────────────────────────────────

// Every op rides the canonical resolve-op pipeline; download calls pass
// `saveTo` as executor vocabulary (`RestGetOptions`), never a param.
const fetchOp = createResolveOpFn(DOMAIN);

// ═══════════════════════════════════════════════════════════════════
// Parsing baseline
// ═══════════════════════════════════════════════════════════════════

describe("Internet Archive live integration smoke", () => {
	itWhen(
		"parses and loads the Internet Archive recipe from a temp user dir",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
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
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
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
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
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
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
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
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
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
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "searchItems", {
				q: "test",
				fl: "identifier,downloads",
				sort: "downloads desc",
			})) as { items: { downloads: number }[] };
			expect(Array.isArray(result.items)).toBe(true);
			expect(result.items.length).toBeGreaterThan(0);
			// Non-increasing `downloads` proves the server applied the sort —
			// an ignored sort param would fail this, not just the length check.
			const downloads = result.items
				.map((item) => item.downloads)
				.filter((n): n is number => typeof n === "number");
			expect(downloads.length).toBeGreaterThan(1);
			expect(downloads.every((n, i) => i === 0 || downloads[i - 1]! >= n)).toBe(
				true,
			);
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
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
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

			await withTempFile("ia-download-", "globe_west_540.jpg", async (dest) => {
				const result = (await fetchOp(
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
			});
		}),
		60_000,
	);

	itWhen(
		"downloadItemFile surfaces a missing file as an HTTP 404 error, not a written file",
		withTempGuideDir(DIR)(async ({ guidesDir }) => {
			await withTempFile("ia-download-404-", "missing.jpg", async (dest) => {
				// The redirector 302s even for missing files; the final datanode
				// hop answers 404 — checkResponseStatus must name it.
				const err = (await fetchOp(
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
			});
		}),
		20_000,
	);
});
