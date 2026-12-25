/**
 * Bare-CI pin: the host's pre-dispatch missing-`saveTo` refusal reached
 * through `createResolveOpFn` (no network, no secrets) — the same
 * structured `HelperError` api-fetch surfaces.
 */

import { expect, it } from "vitest";
import {
	createResolveOpFn,
	withTempGuideDir,
} from "../api-guides/_shared/test-harness.js";

it("download op without saveTo is refused before dispatch", async () => {
	// internet-archive is the no-auth download guide: the destination check
	// must fire without any secret provisioning or network.
	await withTempGuideDir("internet-archive")(async ({ guidesDir }) => {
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
	})();
});
