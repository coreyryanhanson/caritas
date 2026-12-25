/**
 * Shared recipe-test harness: temp-dir plumbing, the canonical resolve-op
 * seam (`createResolveOpFn` / `createResolveOpOutcomeFn`), and the live gate
 * (`itWhen`). Peer test plumbing, not framework code — guides import it via
 * `../_shared/test-harness.js`. Harness contract and per-file rules live in
 * `api-guides/CONTRIBUTING.md`.
 */

import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ApiGuide, Operation } from "pi-lean-host/core/api-guide-types.js";
import type {
	ResolveOpOptions,
	ResolveOpResult,
} from "pi-lean-host/core/resolve-op.js";
import { expect, it } from "vitest";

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
	 *  is the test body's SECOND argument, not a member here. */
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

export type ResolveOpCallOptions = Pick<
	ResolveOpOptions,
	"saveTo" | "gatherAll"
>;

type ResolveOpOutcomeFn = (
	guidesDir: string,
	name: string,
	params?: Record<string, unknown>,
	opts?: ResolveOpCallOptions,
) => Promise<ResolveOpResult>;

export type ResolveOpFn = (
	guidesDir: string,
	name: string,
	params?: Record<string, unknown>,
	opts?: ResolveOpCallOptions,
) => Promise<unknown>;

/**
 * Run one op through the canonical resolve-op pipeline and return the full
 * `ResolveOpResult` (including `authOpts`/`authFooter` for output-channel
 * audits). Executor throws propagate; pipeline rejections stay in the returned
 * envelope. Always fresh so live tests never read a cached body.
 */
export function createResolveOpOutcomeFn(domain: string): ResolveOpOutcomeFn {
	return async (guidesDir, name, params = {}, opts = {}) => {
		const match = await findGuideOp(guidesDir, domain, name);
		const { resolveOpForExecution } = await import(
			"pi-lean-host/core/resolve-op.js"
		);
		return resolveOpForExecution(match.guide, match.op, match.dirName, {
			userParams: params,
			saveTo: opts.saveTo,
			...(opts.gatherAll === undefined ? {} : { gatherAll: opts.gatherAll }),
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
export function createResolveOpFn(domain: string): ResolveOpFn {
	const runOutcome = createResolveOpOutcomeFn(domain);
	return async (guidesDir, name, params = {}, opts = {}) => {
		const res = await runOutcome(guidesDir, name, params, opts);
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

type TempBody = (
	dirs: TempDirs,
	ctx?: { skip: (note?: string) => void },
) => Promise<void>;

/**
 * Run a test body against temp copies of the given guide folders. Always
 * runs when invoked; `itWhen` skips live tests in bare CI before the wrapper
 * is called. Vitest's test context (e.g. for `ctx.skip()`) is forwarded as
 * the second argument when the harness runs the body.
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
 * Run a test body against a download destination: a throwaway directory plus
 * a file path inside it (the file itself is not created — the executor writes
 * it). Tears the directory down when the body settles. For use inside a
 * `withTempGuideDir` body.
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

/** Assert a download op rejected with an HTTP-status HelperError and wrote no file. */
export async function expectDownloadHttpError(
	run: () => Promise<unknown>,
	dest: string,
	status: number,
): Promise<void> {
	const err = (await run().catch((e: unknown) => e)) as {
		name?: string;
		field?: string;
		message?: string;
	};
	expect(err.name).toBe("HelperError");
	expect(err.field).toBe("response");
	expect(err.message).toContain(String(status));
	expect(existsSync(dest)).toBe(false);
}

function fileMd5(path: string): string {
	return createHash("md5").update(readFileSync(path)).digest("hex");
}

/** Assert a downloaded file's path and any expected byte count and md5. */
export function expectDownloadedFile(
	file: { path?: string; bytes?: number } | undefined,
	dest: string,
	expected: { bytes?: number; md5?: string } = {},
): void {
	expect(file).toBeTruthy();
	expect(file?.path).toBe(dest);
	if (expected.bytes !== undefined) expect(file?.bytes).toBe(expected.bytes);
	if (expected.md5 !== undefined) expect(fileMd5(dest)).toBe(expected.md5);
}
