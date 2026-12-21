import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const drawerSource = readFileSync(
  new URL("./CompanyEntityFormDrawer.vue", import.meta.url),
  "utf8"
);

describe("CompanyEntityFormDrawer dirty-form cancel guard", () => {
  it("routes cancel button through JgSlideDrawer requestClose instead of bypassing dirty confirmation", () => {
    expect(drawerSource).toContain('ref="drawerRef"');
    expect(drawerSource).toContain('@click="handleCancel"');
    expect(drawerSource).toContain("drawerRef.value.requestClose()");
    expect(drawerSource).not.toContain('@click="visible = false"');
  });
});
