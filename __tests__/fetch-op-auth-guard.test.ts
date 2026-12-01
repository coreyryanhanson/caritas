/**
 * Bare-CI guard test: `createFetchOp` (the no-auth bootstrap) refuses to
 * dispatch an op of an oauth2 guide — such a call would send unauthenticated
 * requests that read like server-side rate-limiting. Copies a real guide
 * folder into a temp dir; no network.
 */

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createFetchOp } from "../api-guides/_shared/test-harness.js";

const REPO_API_GUIDES = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"api-guides",
);

it("createFetchOp refuses ops of an oauth2 guide", async () => {
	const guidesDir = mkdtempSync(join(tmpdir(), "fetchop-guard-"));
	try {
		cpSync(
			join(REPO_API_GUIDES, "google-drive-v3"),
			join(guidesDir, "google-drive-v3"),
			{ recursive: true },
		);
		const fetchOp = createFetchOp("gdrive");
		await expect(fetchOp(guidesDir, "aboutGet", {})).rejects.toThrow(
			/createResolveOpFn/,
		);
	} finally {
		rmSync(guidesDir, { recursive: true, force: true });
	}
});
