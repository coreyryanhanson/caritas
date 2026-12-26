/**
 * GitLab.com recipe validity tests — endpoint coverage + live fetch sanity.
 *
 * Tests the live GitLab REST API (`https://gitlab.com/api/v4`): parses the
 * recipe, executes every defined operation against the live endpoint, and
 * asserts the expected shape. The `listProjects` gatherAll drain is the
 * B2 proof: `page`-style pagination + root-array `itemsPath: $` terminates
 * on the empty array `[]` past the last page.
 *
 * Skipped in bare CI — opt in via HOST_INTEGRATION=1.
 * Co-located with the guide it tests.
 */

import { describe, expect } from "vitest";
import {
	createResolveOpFn,
	itWhen,
	withTempGuideDir,
} from "../_shared/test-harness.js";

const DOMAIN = "gitlab.com";

// Per-recipe fetch helper (resolve-op pipeline shared via createResolveOpFn; no wrapper —
// GitLab needs no pacing/retry/auth overlay, and each test issues 1 request).
const fetchOp = createResolveOpFn(DOMAIN);

// Stable public GitLab.com targets (gitlab-org/gitlab, id 278964).
const PROJECT_ID = 278964;
const ISSUE_IID = 612320; // a real issue iid in gitlab-org/gitlab (permanent)
// A fuzzy project search with a bounded multi-page result set (verified
// 2026-08-11: x-total 20 → 2 real pages of 10 + empty terminator). Search
// counts drift on GitLab.com; the assertion only requires >1 page.
const DRAIN_SEARCH = "python-docx";

/** Run a live users op; return {ok, result|msg}. A scope-denied 403 is a valid outcome. */
async function runUsersOp(
	guidesDir: string,
	opName: string,
	params: Record<string, unknown>,
): Promise<{ ok: boolean; result?: unknown; msg?: string }> {
	try {
		const result = await fetchOp(guidesDir, opName, params);
		return { ok: true, result };
	} catch (e) {
		return { ok: false, msg: String((e as Error)?.message ?? e) };
	}
}

describe("GitLab live integration smoke", () => {
	itWhen(
		"parses and loads the GitLab recipe from a temp user dir",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const { loadApiGuidesFromDir } = await import(
				"pi-lean-host/core/guide-catalog.js"
			);
			const loaded = loadApiGuidesFromDir(guidesDir);
			expect(Object.keys(loaded.guides)).toContain("gitlab");
			expect(loaded.malformed).toHaveLength(0);

			const guide = loaded.guides["gitlab"]!;
			expect(guide.apiHost).toBe("https://gitlab.com");
			if (guide.auth.kind !== "static-key") {
				throw new Error("expected static-key auth");
			}
			expect(guide.auth.secretRefs).toEqual({
				Authorization: { secret: "api_key", prefix: "Bearer ", optional: true },
			});
			const { resolveSecretHeaders } = await import(
				"pi-lean-host/core/auth.js"
			);
			const auth = resolveSecretHeaders(guide.auth, DOMAIN);
			expect(auth.absentRequired).toEqual([]);
			expect(auth.headers["Authorization"]).toBeTruthy();
			expect(auth.headers["Authorization"]!.startsWith("Bearer ")).toBe(true);
			for (const op of guide.operations) {
				expect(op.params["Authorization"]).toBeUndefined();
			}
			expect(guide.operations.length).toBe(7);
		}),
	);

	itWhen(
		"listProjects fetches a root-array first page with page=1 (1-based)",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "listProjects", {
				search: DRAIN_SEARCH,
			})) as { items: Record<string, unknown>[]; urls: string[] };
			// itemsPath: $ resolves the bare root array.
			expect(Array.isArray(result.items)).toBe(true);
			expect(result.items.length).toBeGreaterThan(0);
			// 1-based page seeding: the first request must carry page=1, never page=0.
			expect(result.urls[0]).toContain("page=1");
			const first = result.items[0]!;
			expect(typeof first["id"]).toBe("number");
			expect(typeof first["path_with_namespace"]).toBe("string");
		}),
		20_000,
	);

	itWhen(
		"listProjects gatherAll drains to empty past the last page (B2 proof)",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const result = (await fetchOp(
				guidesDir,
				"listProjects",
				{ search: DRAIN_SEARCH },
				{ gatherAll: true },
			)) as { items: unknown[]; totalFetched: number; pages: number };
			// More than one page collected (pageSize 10 → needs ≥11 results),
			// and the walk terminated on the empty page — no infinite loop,
			// no 405 offset error.
			expect(result.totalFetched).toBeGreaterThan(10);
			expect(result.totalFetched).toBeLessThan(200);
			expect(result.pages).toBeGreaterThan(1);
			expect(result.items.length).toBe(result.totalFetched);
		}),
		30_000,
	);

	itWhen(
		"getProject returns a single project object by id",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "getProject", {
				id: PROJECT_ID,
			})) as { data: Record<string, unknown> };
			expect(result.data).toBeTruthy();
			expect(result.data["id"]).toBe(PROJECT_ID);
			expect(typeof result.data["name"]).toBe("string");
		}),
		20_000,
	);

	itWhen(
		"listProjectIssues lists a public project's issues as a root array",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "listProjectIssues", {
				id: PROJECT_ID,
				state: "opened",
			})) as { items: Record<string, unknown>[] };
			expect(Array.isArray(result.items)).toBe(true);
			expect(result.items.length).toBeGreaterThan(0);
			expect(typeof result.items[0]!["iid"]).toBe("number");
			expect(typeof result.items[0]!["title"]).toBe("string");
		}),
		20_000,
	);

	itWhen(
		"getIssue returns a single issue by project id and iid",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const result = (await fetchOp(guidesDir, "getIssue", {
				id: PROJECT_ID,
				issue_iid: ISSUE_IID,
			})) as { data: Record<string, unknown> };
			expect(result.data).toBeTruthy();
			expect(result.data["iid"]).toBe(ISSUE_IID);
			expect(result.data["project_id"]).toBe(PROJECT_ID);
		}),
		20_000,
	);
});

describe("GitLab (authenticated) — users family", () => {
	itWhen(
		"getAuthenticatedUser returns the token's user (or documented user-scope 403)",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const { ok, result, msg } = await runUsersOp(
				guidesDir,
				"getAuthenticatedUser",
				{},
			);
			if (ok) {
				const data = (result as { data: { username?: string } }).data;
				expect(data).toBeTruthy();
				expect(typeof data.username).toBe("string");
			} else {
				expect(msg).toMatch(/403/);
			}
		}),
		30_000,
	);

	itWhen(
		"listUsers returns users (or documented user-scope 403)",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const { ok, result, msg } = await runUsersOp(guidesDir, "listUsers", {
				username: "octocat",
			});
			if (ok) {
				const items = (result as { items: { id?: number }[] }).items;
				expect(Array.isArray(items)).toBe(true);
			} else {
				expect(msg).toMatch(/403/);
			}
		}),
		30_000,
	);

	itWhen(
		"getUser returns a user by id (or documented user-scope 403)",
		withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const { ok, result, msg } = await runUsersOp(guidesDir, "getUser", {
				id: 1,
			});
			if (ok) {
				const data = (result as { data: { id?: number } }).data;
				expect(data).toBeTruthy();
				expect(data.id).toBe(1);
			} else {
				expect(msg).toMatch(/403/);
			}
		}),
		30_000,
	);
});
