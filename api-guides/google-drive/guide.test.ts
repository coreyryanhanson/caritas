/**
 * Bare-CI recipe contract pin for Google Drive: the OAuth2 store namespace
 * (`domains[0]`) and the human-facing discovery alias.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseApiGuide } from "pi-lean-host/core/parse-api-guide.js";
import { expect, it } from "vitest";

const guidePath = join(dirname(fileURLToPath(import.meta.url)), "guide.md");

it("google-drive claims its namespace domain and discovery alias", () => {
	const result = parseApiGuide(readFileSync(guidePath, "utf-8"), {
		file: guidePath,
		filename: "google-drive",
	});
	if (!result.ok) throw new Error(result.error.field);
	expect(result.guide.domains).toEqual(["google-drive", "drive.google.com"]);
});
