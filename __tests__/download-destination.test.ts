/**
 * Bare-CI pin: the host's pre-dispatch missing-`saveTo` refusal reached
 * through `createResolveOpFn` (no network, no secrets) — the same
 * structured `HelperError` api-fetch surfaces.
 */

import { loadApiGuidesFromDir } from "pi-lean-host/core/guide-catalog.js";
import { expect, it, vi } from "vitest";
import {
	createResolveOpFn,
	withTempGuideDir,
} from "../api-guides/_shared/test-harness.js";

// The refusal must fire before dispatch; if the op's download declaration
// regresses, the stubbed transport fails the test without a live request.
vi.mock("pi-lean-host/core/transport.js", async () => ({
	...(await vi.importActual<typeof import("pi-lean-host/core/transport.js")>(
		"pi-lean-host/core/transport.js",
	)),
	fetchUrl: () => {
		throw new Error("network called in bare-CI download refusal pin");
	},
}));

it("download op without saveTo is refused before dispatch", async () => {
	// internet-archive is the no-auth download guide: the destination check
	// must fire without any secret provisioning or network.
	await withTempGuideDir("internet-archive")(async ({ guidesDir }) => {
		const { guides } = loadApiGuidesFromDir(guidesDir);
		const op = guides["internet-archive"]?.operations.find(
			(o) => o.name === "downloadItemFile",
		);
		expect(op?.download).toBe(true);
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
