/**
 * Interactive op probe — exercise a live operation through the REAL shared
 * execution sequence (`resolveOpForExecution` from `core/resolve-op.js` —
 * the same guide→helper→transform→auth→dispatch path `api-fetch` uses)
 * without writing a test. Routing through the shared sequence (not bare
 * `restGet`/`paginate`) means store secrets and oauth2 tokens resolve
 * exactly as they will in production.
 *
 * Reads the guide from the REPO's `api-guides/<domain>/guide.md`, resolves
 * the named operation, and runs it against the live endpoint — printing the
 * actual request URLs (incl. every pagination page) and the parsed result.
 * This is how an agent verifies a candidate op (via, itemsPath, pagination
 * style, params) before committing the YAML, and — for the DNB
 * (Deutsche Nationalbibliothek) guide —
 * directly inspects the per-page URLs to confirm or refute the strict-OAI
 * `resumptionToken` risk in that guide.
 *
 * Dev tooling, not shipped (api-guides/ is excluded from the npm tarball).
 *
 * Usage:
 *   npx tsx api-guides/_shared/probe-op.ts <domain> <operation> \
 *     [--params '{"owner":"octocat","per_page":30}'] [--gatherAll] [--saveTo <path>]
 *
 * `--gatherAll` walks every page (paginate ops only); default is a single page.
 * `--saveTo` (space or `=` form) writes a download-class response body to the
 * given path instead of context; required on `download: true` ops.
 */

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	findGuidesByDomain,
	invalidateCache,
	setUserGuidesDir,
} from "pi-lean-host/core/guide-store.js";
import { resolveOpForExecution } from "pi-lean-host/core/resolve-op.js";

const _dirname = dirname(fileURLToPath(import.meta.url));
// _shared/ lives one level under api-guides/, so the guides root is its parent.
const REPO_API_GUIDES = join(_dirname, "..");

function trunc(s: string, n: number): string {
	return s.length > n ? `${s.slice(0, n)}\n…` : s;
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const domain = args[0];
	const operation = args[1];
	if (!domain || !operation) {
		console.log(
			"usage: npx tsx api-guides/_shared/probe-op.ts <domain> <operation> " +
				"[--params '{\"k\":v}'] [--gatherAll] [--saveTo <path>]",
		);
		process.exit(1);
	}
	const gatherAll = args.includes("--gatherAll");
	// Accept both --saveTo <path> and --saveTo=<path>; reject a missing value
	// and a following flag (a filesystem destination must never be a flag).
	let saveTo: string | undefined;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === "--saveTo") {
			const value = args[i + 1];
			if (!value || value.startsWith("-")) {
				console.log("--saveTo requires a path argument");
				process.exit(1);
			}
			saveTo = value;
			i++;
		} else if (arg.startsWith("--saveTo=")) {
			const value = arg.slice("--saveTo=".length);
			if (!value) {
				console.log("--saveTo requires a path argument");
				process.exit(1);
			}
			saveTo = value;
		}
	}
	let params: Record<string, unknown> = {};
	const pi = args.indexOf("--params");
	if (pi !== -1 && args[pi + 1]) {
		try {
			params = JSON.parse(args[pi + 1]!);
		} catch {
			console.log(`--params must be valid JSON: ${args[pi + 1]}`);
			process.exit(1);
		}
	}

	setUserGuidesDir(REPO_API_GUIDES);
	invalidateCache();

	const matches = findGuidesByDomain(domain);
	if (matches.length === 0) {
		console.log(`no guide for '${domain}' under ${REPO_API_GUIDES}`);
		process.exit(1);
	}
	// Resolve like the real api-fetch tool: the op by name across all guides
	// claiming `domain` (multi-recipe safe — e.g. three guides claim
	// archive.org).
	const hit = matches.find(({ guide }) =>
		guide.operations.some((o) => o.name === operation),
	);
	if (!hit) {
		console.log(
			`no operation '${operation}' in '${domain}' (have: ${matches
				.flatMap(({ guide }) => guide.operations.map((o) => o.name))
				.join(", ")})`,
		);
		process.exit(1);
	}
	const guide = hit.guide;
	const op = guide.operations.find((o) => o.name === operation)!;

	console.log(`🔬 ${domain} › ${operation} · ${guide.apiHost}${op.path}`);
	// saveTo is executor vocabulary for download-class calls; the paginate
	// executor has no single body to save and would silently ignore it.
	if (saveTo !== undefined && op.via === "paginate") {
		console.log(
			`--saveTo cannot be combined with paginated operation '${operation}' — a paginate walk has no single body to save`,
		);
		process.exit(1);
	}
	// The executor's destination error carries its fix as a separate field;
	// surface the remedy here where the --saveTo flag is discoverable.
	if (op.download === true && saveTo === undefined) {
		console.log(`--saveTo <path> is required for download op '${operation}'`);
		process.exit(1);
	}
	try {
		const outcome = await resolveOpForExecution(guide, op, hit.dirName, {
			userParams: params,
			gatherAll,
			saveTo,
		});
		if (!outcome.ok) {
			const reason =
				outcome.reason === "helper_disabled"
					? `helper disabled: ${outcome.message}`
					: outcome.reason === "auth_required_not_provisioned"
						? `missing required secret(s): ${outcome.missing.join(", ")}`
						: `oauth token missing: ${outcome.message}`;
			console.log(`probe SKIPPED: ${reason}`);
			process.exit(1);
		}
		if (outcome.authFooter) console.log(`  auth: ${outcome.authFooter}`);
		if ("urls" in outcome.result) {
			const r = outcome.result;
			const lines = [
				`  via: paginate · ${r.pages} page(s) · ${r.totalFetched} item(s)${r.ceilingHit ? " · CEILING" : ""}${r.serverTotal === undefined ? "" : ` · serverTotal: ${r.serverTotal}`}`,
			];
			r.urls.forEach((u, i) => lines.push(`  url[${i}]: ${u}`));
			lines.push(`  items: ${trunc(JSON.stringify(r.items), 2000)}`);
			console.log(lines.join("\n"));
		} else {
			const r = outcome.result;
			console.log(`  via: ${outcome.via}`);
			console.log(`  url: ${r.url}`);
			if (r.finalUrl) console.log(`  finalUrl: ${r.finalUrl}`);
			if (r.transformWarning)
				console.log(`  ⚠ transform: ${r.transformWarning}`);
			if (r.downloadWarning) console.log(`  ⚠ download: ${r.downloadWarning}`);
			if (r.file) {
				console.log(
					`  📥 wrote ${r.file.bytes} bytes → ${r.file.path} (${r.file.contentType})`,
				);
			} else {
				console.log(`  data: ${trunc(JSON.stringify(r.data, null, 2), 2000)}`);
			}
		}
	} catch (err) {
		console.log(
			`probe FAILED: ${err instanceof Error ? err.message : String(err)}`,
		);
		process.exit(1);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	void main();
}
