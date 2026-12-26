/**
 * caritas parse-validity — every bundled recipe parses cleanly against the
 * `pi-lean-host` parser (package import, resolving the local devDep's
 * `exports` map). No network. This is caritas's per-PR parse gate;
 * recipe-correctness mock-transport
 * tests (`transform.test.ts`, `helper.test.ts`) live alongside each recipe.
 */

import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadApiGuidesFromDir } from "pi-lean-host/core/guide-catalog.js";
import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GUIDES_DIR = join(__dirname, "..", "api-guides");

function discoverGuides(): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(GUIDES_DIR)) {
		const guidePath = join(GUIDES_DIR, entry, "guide.md");
		try {
			if (statSync(guidePath).isFile()) out.push(entry);
		} catch {
			// not a directory or no guide.md — skip
		}
	}
	return out.sort();
}

const guideDomains = discoverGuides();
const { guides, malformed } = loadApiGuidesFromDir(GUIDES_DIR);

describe("all caritas recipes parse against pi-lean-host", () => {
	it(`discovers ${guideDomains.length} recipes in api-guides/`, () => {
		expect(guideDomains.length).toBeGreaterThan(0);
	});

	// The real loader catches folder-identity divergence (folder ≠
	// slug(shortName)) and quarantines malformed guides — a parse-refused guide
	// silently vanishes from api-fetch, so that must fail here, not at call time.
	it("every guide loads through the real loader (nothing malformed)", () => {
		expect(
			malformed.map(
				({ filename, error }) =>
					`${filename}: ${error.field} — expected ${error.expected}, found ${error.found}${error.fix ? `\n  Fix: ${error.fix}` : ""}`,
			),
			"malformed guides (they silently vanish from api-fetch)",
		).toEqual([]);
		expect(Object.keys(guides).sort()).toEqual(guideDomains);
	});

	for (const [domain, guide] of Object.entries(guides)) {
		it(`${domain} parses cleanly`, () => {
			expect(guide.apiHost).toBeTruthy();
			expect(guide.operations.length).toBeGreaterThan(0);
			expect(["none", "static-key", "oauth2"]).toContain(guide.auth.kind);
			for (const op of guide.operations) {
				expect(["restGet", "paginate"]).toContain(op.via);
				expect(op.path).toMatch(/^\//);
			}
		});
	}
});
