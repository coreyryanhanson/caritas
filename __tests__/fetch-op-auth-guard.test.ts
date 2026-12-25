/**
 * Bare-CI guard tests for `createFetchOp` (the no-auth bootstrap): it refuses
 * to dispatch an op of an oauth2 guide — such a call would send
 * unauthenticated requests that read like server-side rate-limiting — and it
 * accepts a static-key guide with a single warn. Both arms run with the
 * transport module stubbed, so no request ever leaves the process.
 */

import { expect, it, vi } from "vitest";
import {
	createFetchOp,
	withTempGuideDir,
} from "../api-guides/_shared/test-harness.js";

// The static-key arm's dispatch would otherwise hit the network; the guard
// runs before dispatch, so stubbing the transport module makes both of its
// arms deterministic without any request leaving the process.
vi.mock("pi-lean-host/core/helpers.js", () => ({
	restGet: () => {
		throw new Error("mock-network");
	},
	paginate: () => {
		throw new Error("mock-network");
	},
}));

it("createFetchOp accepts a static-key guide and warns exactly once", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		await withTempGuideDir("gitlab")(async ({ guidesDir }) => {
			const fetchOp = createFetchOp("gitlab.com");
			// Both dispatches reach the (stubbed) transport — the guard itself
			// passes for a static-key guide — and only the first emits the warn.
			await expect(fetchOp(guidesDir, "listProjects", {})).rejects.toThrow(
				"mock-network",
			);
			await expect(fetchOp(guidesDir, "getProject", {})).rejects.toThrow(
				"mock-network",
			);
			expect(warn).toHaveBeenCalledTimes(1);
		})();
	} finally {
		warn.mockRestore();
	}
});

it("createFetchOp refuses ops of an oauth2 guide", async () => {
	await withTempGuideDir("google-drive")(async ({ guidesDir }) => {
		const fetchOp = createFetchOp("google-drive");
		await expect(fetchOp(guidesDir, "aboutGet", {})).rejects.toThrow(
			/createResolveOpFn/,
		);
	})();
});
