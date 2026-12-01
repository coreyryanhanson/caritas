/**
 * Bare-CI pin: a download-class op called without `saveTo` is refused
 * before dispatch (no network, no secrets). Exercises the harness's
 * `opts.saveTo` seam against the host's pre-dispatch destination check —
 * the same structured `HelperError` api-fetch surfaces. Also a parse pin:
 * the guide's `download: true` only parses on a host that carries the
 * download axis.
 */

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createResolveOpFn } from "../api-guides/_shared/test-harness.js";

const REPO_API_GUIDES = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"api-guides",
);

it("download op without saveTo is refused before dispatch", async () => {
	const guidesDir = mkdtempSync(join(tmpdir(), "download-destination-"));
	try {
		// internet-archive is the no-auth download guide: the destination
		// check must fire without any secret provisioning or network.
		cpSync(
			join(REPO_API_GUIDES, "internet-archive"),
			join(guidesDir, "internet-archive"),
			{ recursive: true },
		);
		const resolveFn = createResolveOpFn("archive.org");
		await expect(
			resolveFn(guidesDir, "downloadItemFile", {
				identifier: "nasa",
				fileName: "globe_west_540.jpg",
			}),
		).rejects.toMatchObject({
			name: "HelperError",
			field: "saveTo",
		});
	} finally {
		rmSync(guidesDir, { recursive: true, force: true });
	}
});
