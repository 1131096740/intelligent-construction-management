import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const filterBar = readFileSync(new URL("./JgFilterBar.vue", import.meta.url), "utf8");
const pageHeader = readFileSync(new URL("./JgPageHeader.vue", import.meta.url), "utf8");
const responsiveCss = readFileSync(new URL("../app/responsive-layout.css", import.meta.url), "utf8");

describe("stage 1 standard action and filter controls", () => {
  it("uses TDesign card composition and keeps filters/actions as caller-owned slots", () => {
    expect(filterBar).toContain("<t-card");
    expect(filterBar).toContain('<slot name="actions" />');
    expect(filterBar).toContain("<slot />");
  });
  it("keeps actions responsive via JgPageHeader #actions and .jg-responsive-actions without redefining buttons", () => {
    expect(pageHeader).toContain('<slot name="actions" />');
    expect(responsiveCss).toContain(".jg-responsive-actions");
  });
});
