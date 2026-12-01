/**
 * Shared recipe-setup harness for co-located guide tests.
 *
 * Layer 1 only: temp-dir plumbing. Copies guide folders into a throwaway dir
 * so the real `apiFetch` pipeline runs against an isolated user-guides dir.
 * This is the part that is byte-for-byte identical across every guide's
 * tests; it never touches any API.
 *
 * Layer 1.5 — the resolve-op seam: `createResolveOpFn` runs one
 * op through the canonical `resolveOpForExecution` pipeline (the exact path
 * api-fetch and /api verify ride), so guides that need resolved auth
 * (keyed) or download dispatch (`saveTo`) stop re-implementing that
 * sequence per-file.
 *
 * Layer 2 — the `fetchOp` wrapper + per-op assertions — stays per-file. The
 * wrapper encodes domain-specific shape (delay, 503-retry) and
 * cannot be shared. Auth resolution is not per-file: keyed guides ride the
 * `createResolveOpFn` pipeline above. But the bare bootstrap (load recipe,
 * dispatch on `via`) is
 * generic and lives here as `createFetchOp`; per-file wrappers compose around it.
 *
 * Not under `core/`: this is peer test plumbing, not framework code. A guide
 * imports it via a relative path (`../_shared/test-harness.js`); base code
 * never imports it.
 */

import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TransformFn } from "pi-lean-host/core/local-helpers.js";
import { it } from "vitest";

const _dirname = dirname(fileURLToPath(import.meta.url));
// _shared/ lives one level under api-guides/, so the guides root is its parent.
const REPO_API_GUIDES = join(_dirname, "..");

function copyDir(src: string, dest: string): void {
	if (!existsSync(src)) return;
	const entries = readdirSync(src);
	mkdirSync(dest, { recursive: true });
	for (const entry of entries) {
		const srcPath = join(src, entry);
		const destPath = join(dest, entry);
		if (statSync(srcPath).isDirectory()) {
			copyDir(srcPath, destPath);
		} else {
			copyFileSync(srcPath, destPath);
		}
	}
}

function copyDomains(guidesDir: string, ...domains: string[]): void {
	for (const domain of domains) {
		const src = join(REPO_API_GUIDES, domain);
		if (!existsSync(src)) throw new Error(`Recipe folder not found: ${src}`);
		copyDir(src, join(guidesDir, domain));
	}
}

export interface TempDirs {
	/** Temp guides dir for the fetch/resolve helpers. Vitest's test context
	 *  is the withTempDirs body's SECOND argument (see its JSDoc), not a
	 *  member here. */
	guidesDir: string;
}

const HOST_INTEGRATION = process.env["HOST_INTEGRATION"] === "1";

/** Live-gate: runs the test only under HOST_INTEGRATION=1, else it.skip. */
export const itWhen = (HOST_INTEGRATION ? it : it.skip) as typeof it;

/**
 * Generic fetchOp bootstrap: load the recipe from `guidesDir`, find the named
 * op, and dispatch on the op's own `via` (restGet | paginate). Encodes no
 * domain shape. For delay/retry/auth-overlay, compose a per-file wrapper
 * around the returned function — do NOT add options here.
 */
export function createFetchOp(
	domain: string,
): (
	guidesDir: string,
	name: string,
	params?: Record<string, unknown>,
) => Promise<unknown> {
	let keyedWarned = false;
	return async (guidesDir, name, params = {}) => {
		const { restGet, paginate } = await import("pi-lean-host/core/helpers.js");
		const { setUserGuidesDir, findGuidesByDomain } = await import(
			"pi-lean-host/core/guide-store.js"
		);
		setUserGuidesDir(guidesDir);
		// Resolve like the real api-fetch tool: every guide claiming `domain`,
		// then the op by name across all matches (multi-recipe safe).
		// Explicit throw instead of `!` so a typo'd op name reads as a message,
		// not a context-free undefined deref (same as createResolveOpFn below).
		const match = findGuidesByDomain(domain).find(({ guide }) =>
			guide.operations.some((o) => o.name === name),
		);
		if (!match) throw new Error(`op ${name} not found for ${domain}`);
		const op = match.guide.operations.find((o) => o.name === name)!;
		// Auth-kind guard: this is the no-auth bootstrap. An oauth2 guide's
		// ops always need resolved auth, so dispatching one through here sends
		// unauthenticated requests that can read like server-side rate
		// limiting (e.g. Google's 403 ACCESS_DENIED) — fail loudly instead.
		// Static-key guides keep the warn path: unauthenticated calls are
		// legal there (gitlab's public endpoints, pubmed's optional key), just
		// not for their authenticated ops.
		if (match.guide.auth.kind === "oauth2") {
			throw new Error(
				`op ${name} on oauth2 guide ${domain} went through the no-auth createFetchOp bootstrap — use createResolveOpFn (auth resolution happens inside the pipeline)`,
			);
		}
		if (match.guide.auth.kind === "static-key" && !keyedWarned) {
			keyedWarned = true;
			console.warn(
				`⚠ createFetchOp dispatched op ${name} on keyed guide ${domain} unauthenticated — fine for public endpoints, but authenticated ops must resolve auth explicitly or ride createResolveOpFn`,
			);
		}
		// Mirror api-fetch's transform wiring: when the op declares
		// `transform: true`, load the named `transform` export from the
		// matched guide's helper.ts and pass it into the executor. Without
		// this, a transform-adopting op run through the harness would return
		// raw data and the live assertions would be a silent lie.
		let transformFn: TransformFn | null = null;
		if (op.transform === true) {
			const { loadTransform } = await import(
				"pi-lean-host/core/local-helpers.js"
			);
			transformFn = await loadTransform(match.dirName);
		}
		const passTransform = transformFn ?? undefined;
		return op.via === "paginate"
			? paginate(match.guide.apiHost, op, params, match.guide, {
					transformFn: passTransform,
					dirName: match.dirName,
					// Live tier is always fresh — a module-level transport cache
					// could otherwise feed this test a ≤60s-stale body warmed by
					// an earlier test in the same vitest process.
					fresh: true,
				})
			: restGet(match.guide.apiHost, op, params, match.guide, {
					transformFn: passTransform,
					dirName: match.dirName,
					fresh: true,
				});
	};
}

/**
 * Run one op through the canonical resolve-op pipeline (the exact path
 * api-fetch and /api verify ride): load the guide by domain, resolve the op
 * by name across all matches, execute — auth resolution, helper dispatch and
 * transform wiring all happen inside the pipeline, so per-guide copies of
 * that sequence go away. Throws on every failure mode — pipeline rejection
 * (helper_disabled / auth_required_not_provisioned / oauth_token_missing)
 * and executor throw (HTTP >= 400 HelperError) alike — so the live tier's
 * happy path stays single-expression. Callers wanting the failure envelope
 * catch around this helper.
 *
 * The optional fourth argument threads download-axis call options into the
 * executor: `opts.saveTo` is the caller's download destination (executor
 * vocabulary, never a param), rejected on paginate ops — a paginate walk has
 * no single body to save. Required on `download: true` ops (the executor
 * refuses a destination-less download before dispatch).
 */
export function createResolveOpFn(
	domain: string,
): (
	guidesDir: string,
	name: string,
	params?: Record<string, unknown>,
	opts?: { saveTo?: string },
) => Promise<unknown> {
	return async (guidesDir, name, params = {}, opts = {}) => {
		const { setUserGuidesDir, findGuidesByDomain } = await import(
			"pi-lean-host/core/guide-store.js"
		);
		const { resolveOpForExecution } = await import(
			"pi-lean-host/core/resolve-op.js"
		);
		setUserGuidesDir(guidesDir);
		// Resolve like the real api-fetch tool: every guide claiming `domain`,
		// then the op by name across all matches (multi-recipe safe). Explicit
		// throw instead of `!` so a typo'd op name reads as a message, not a
		// context-free undefined deref.
		const match = findGuidesByDomain(domain).find(({ guide }) =>
			guide.operations.some((o) => o.name === name),
		);
		if (!match) throw new Error(`op ${name} not found for ${domain}`);
		const op = match.guide.operations.find((o) => o.name === name)!;
		// Mirror api-fetch's tool-layer combo rejection: a paginate walk has no
		// single body to save, so a saveTo here would be silently ignored.
		if (opts.saveTo !== undefined && op.via === "paginate") {
			throw new Error(
				`--saveTo cannot be combined with paginated operation '${name}' — a paginate walk has no single body to save`,
			);
		}
		const res = await resolveOpForExecution(match.guide, op, match.dirName, {
			userParams: params,
			// Download-axis call options, threaded to the executor exactly as
			// the api-fetch tool does (saveTo is executor vocabulary, never a
			// param).
			saveTo: opts.saveTo,
			// Never validate a live recipe against a cached body — the module-level
			// transport cache could otherwise feed this test a ≤60s-stale body
			// warmed by an earlier test in the same vitest process.
			fresh: true,
		});
		if (!res.ok) {
			// The structured failure payload: which secrets the store lacks for
			// auth_required_not_provisioned, the human-readable nudge otherwise.
			const detail =
				res.reason === "auth_required_not_provisioned"
					? res.missing.join(", ")
					: res.message;
			throw new Error(`${name}: pipeline rejected — ${res.reason}: ${detail}`);
		}
		return res.result;
	};
}

/**
 * Wrap a test body in temp-dir setup/teardown. Pass the domains to copy in.
 * Returns a fn suitable for `it(..., harness("boletin-oficial-del-estado")(async ({ guidesDir }) => { ... }))`.
 * Vitest's test context (e.g. for `ctx.skip()` inside chain tests) is
 * forwarded as the second argument when the harness runs the body.
 *
 * No-op (returns immediately) when `HOST_INTEGRATION !== "1"`, so bare CI
 * skips the live path without touching the filesystem.
 */
export function withTempDirs(
	...domainsToCopy: string[]
): (
	fn: (
		dirs: TempDirs,
		ctx?: { skip: (note?: string) => void },
	) => Promise<void>,
) => (...args: unknown[]) => Promise<void> {
	const HOST_INTEGRATION = process.env["HOST_INTEGRATION"] === "1";
	return (fn) => {
		return async (...args: unknown[]) => {
			if (!HOST_INTEGRATION) return;
			const guidesDir = mkdtempSync(join(tmpdir(), "pi-host-smoke-guides-"));
			try {
				copyDomains(guidesDir, ...domainsToCopy);
				await (fn as (...a: unknown[]) => Promise<void>)(
					{ guidesDir },
					...args,
				);
			} finally {
				rmSync(guidesDir, { recursive: true, force: true });
			}
		};
	};
}

/**
 * Run a test body against a download destination: a throwaway directory plus
 * a file path inside it (the file itself is not created — the executor writes
 * it). Tears the directory down when the body settles. For use inside a
 * `withTempDirs` body, which already gates on HOST_INTEGRATION.
 */
export async function withTempFile(
	prefix: string,
	fileName: string,
	fn: (dest: string) => Promise<void>,
): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	const dest = join(dir, fileName);
	try {
		await fn(dest);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
