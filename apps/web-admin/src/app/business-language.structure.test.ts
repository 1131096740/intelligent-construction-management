import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const projectOperatingSource = readFileSync(
  fileURLToPath(new URL("../pages/projects/ProjectOperatingOverviewPage.vue", import.meta.url)),
  "utf8"
);

describe("business-facing Chinese fallbacks", () => {
  it("does not expose unknown project expense status codes", () => {
    expect(projectOperatingSource).toContain('labels[status] ?? "状态待确认"');
    expect(projectOperatingSource).not.toContain("labels[status] ?? status");
  });
});
