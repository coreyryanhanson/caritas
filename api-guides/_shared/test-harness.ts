/**
 * Shared recipe-setup harness for co-located guide tests.
 *
 * Layer 1 — temp-dir plumbing: copies guide folders into a throwaway dir so
 * the real `apiFetch` pipeline runs against an isolated user-guides dir.
 *
 * Layer 1.5 — the resolve-op seam: `createFetchOp` and `createResolveOpFn`
 * resolve the op and run it through the canonical `resolveOpForExecution`
 * pipeline (the exact path api-fetch and /api verify ride), so auth
 * resolution, helper dispatch and transform wiring are never re-implemented
 * per-file. `createFetchOp` is the no-auth bootstrap; `createResolveOpFn` is
 * used by keyed, oauth2 and download guides.
 *
 * Layer 2 — the `fetchOp` wrapper (delay, 503-retry) and per-op assertions
 * stay per-file; compose them around the helpers here.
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
import type { ApiGuide, Operation } from "pi-lean-host/core/api-guide-types.js";
import type { ResolveOpOptions } from "pi-lean-host/core/resolve-op.js";
import { it } from "vitest";

const _dirname = dirname(fileURLToPath(import.meta.url));
// _shared/ lives one level under api-guides/, so the guides root is its parent.
const REPO_API_GUIDES = join(_dirname, "..");

function copyDir(src: string, dest: string): void {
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

/** Load the guide by domain and find the op by name across all matches
 *  (multi-recipe safe, like api-fetch). Explicit throw instead of `!` so a
 *  typo'd op name reads as a message, not a context-free undefined deref. */
async function findGuideOp(
	guidesDir: string,
	domain: string,
	name: string,
): Promise<{ guide: ApiGuide; op: Operation; dirName: string }> {
	const { setUserGuidesDir, findGuidesByDomain } = await import(
		"pi-lean-host/core/guide-store.js"
	);
	setUserGuidesDir(guidesDir);
	const match = findGuidesByDomain(domain).find(({ guide }) =>
		guide.operations.some((o) => o.name === name),
	);
	if (!match) throw new Error(`op ${name} not found for ${domain}`);
	return {
		guide: match.guide,
		op: match.guide.operations.find((o) => o.name === name)!,
		dirName: match.dirName,
	};
}

/** Run one op through `resolveOpForExecution` and unwrap the failure
 *  envelope into a throw. */
async function runPipeline(
	guide: ApiGuide,
	op: Operation,
	dirName: string,
	opts: ResolveOpOptions,
): Promise<unknown> {
	const { resolveOpForExecution } = await import(
		"pi-lean-host/core/resolve-op.js"
	);
	const res = await resolveOpForExecution(guide, op, dirName, opts);
	if (!res.ok) {
		// The structured failure payload: which secrets the store lacks for
		// auth_required_not_provisioned, the human-readable nudge otherwise.
		const detail =
			res.reason === "auth_required_not_provisioned"
				? res.missing.join(", ")
				: res.message;
		throw new Error(`${op.name}: pipeline rejected — ${res.reason}: ${detail}`);
	}
	return res.result;
}

/**
 * Generic fetchOp bootstrap: load the recipe from `guidesDir`, find the named
 * op, and run it through the canonical resolve-op pipeline. Encodes no domain
 * shape; for delay/retry, compose a per-file wrapper around the returned
 * function — do NOT add options here.
 *
 * OAuth2 guides are refused: their ops always need resolved auth, so the
 * no-auth bootstrap would send unauthenticated requests that read like
 * server-side rate limiting. Static-key guides warn once and still run
 * through the pipeline (optional keys resolve when provisioned).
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
		const match = await findGuideOp(guidesDir, domain, name);
		if (match.guide.auth.kind === "oauth2") {
			throw new Error(
				`op ${name} on oauth2 guide ${domain} went through the no-auth createFetchOp bootstrap — use createResolveOpFn`,
			);
		}
		if (match.guide.auth.kind === "static-key" && !keyedWarned) {
			keyedWarned = true;
			console.warn(
				`⚠ createFetchOp dispatched op ${name} on keyed guide ${domain} — optional keys resolve through the pipeline when provisioned`,
			);
		}
		return runPipeline(match.guide, match.op, match.dirName, {
			userParams: params,
			// Live tier is always fresh — a module-level transport cache
			// could otherwise feed this test a ≤60s-stale body warmed by
			// an earlier test in the same vitest process.
			fresh: true,
		});
	};
}

/**
 * Run one op through the canonical resolve-op pipeline (the exact path
 * api-fetch and /api verify ride): load the guide by domain, resolve the op
 * by name across all matches, execute — auth resolution, helper dispatch and
 * transform wiring all happen inside the pipeline. Throws on every failure
 * mode — pipeline rejection (helper_disabled / auth_required_not_provisioned
 * / oauth_token_missing) and executor throw (HTTP >= 400 HelperError) alike.
 *
 * The optional fourth argument threads executor call options: `saveTo` is
 * the caller's download destination (executor vocabulary, never a param) and
 * `gatherAll` walks every page of a paginate op. A paginate op with `saveTo`
 * is rejected by the pipeline.
 */
export function createResolveOpFn(
	domain: string,
): (
	guidesDir: string,
	name: string,
	params?: Record<string, unknown>,
	opts?: Pick<ResolveOpOptions, "saveTo" | "gatherAll">,
) => Promise<unknown> {
	return async (guidesDir, name, params = {}, opts = {}) => {
		const match = await findGuideOp(guidesDir, domain, name);
		return runPipeline(match.guide, match.op, match.dirName, {
			userParams: params,
			saveTo: opts.saveTo,
			...(opts.gatherAll === undefined ? {} : { gatherAll: opts.gatherAll }),
			fresh: true,
		});
	};
}

type TempBody = (
	dirs: TempDirs,
	ctx?: { skip: (note?: string) => void },
) => Promise<void>;

/**
 * Run a test body against temp copies of the given guide folders. Always
 * runs (no HOST_INTEGRATION gate) — use for bare-CI pins that exercise the
 * harness plumbing without network. Live tests use `withTempDirs`.
 * Vitest's test context (e.g. for `ctx.skip()`) is forwarded as the second
 * argument when the harness runs the body.
 */
export function withTempGuideDir(
	...domainsToCopy: string[]
): (fn: TempBody) => (...args: unknown[]) => Promise<void> {
	return (fn) => {
		return async (...args: unknown[]) => {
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
 * Live-gated temp-dir wrapper: same as `withTempGuideDir`, but a no-op when
 * `HOST_INTEGRATION !== "1"`, so bare CI skips the live path without touching
 * the filesystem.
 */
export function withTempDirs(
	...domainsToCopy: string[]
): (fn: TempBody) => (...args: unknown[]) => Promise<void> {
	if (!HOST_INTEGRATION) return () => async () => {};
	return withTempGuideDir(...domainsToCopy);
}

/**
 * Run a test body against a download destination: a throwaway directory plus
 * a file path inside it (the file itself is not created — the executor writes
 * it). Tears the directory down when the body settles. For use inside a
 * `withTempDirs`/`withTempGuideDir` body.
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
