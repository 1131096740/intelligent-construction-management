import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const indexSource = readFileSync(
  fileURLToPath(new URL("../../index.html", import.meta.url)),
  "utf8"
);
const svgFaviconPath = fileURLToPath(new URL("../../public/favicon.svg", import.meta.url));
const brandMarkSource = readFileSync(
  fileURLToPath(new URL("../components/JgBrandMark.vue", import.meta.url)),
  "utf8"
);

describe("site favicon structure", () => {
  it("uses the bundled pure-vector SVG and PNG construction-management favicons aligned with JgBrandMark", () => {
    expect(indexSource).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    expect(indexSource).toContain(
      '<link rel="icon" type="image/png" sizes="512x512" href="/favicon-512.png" />'
    );
    expect(indexSource).not.toContain('href="data:,"');
    expect(existsSync(svgFaviconPath)).toBe(true);

    const svgFavicon = readFileSync(svgFaviconPath, "utf8");
    const faviconPolygons = [...svgFavicon.matchAll(/points="([^"]+)"/g)].map((m) => m[1]);
    const brandMarkPolygons = [...brandMarkSource.matchAll(/points="([^"]+)"/g)].map((m) => m[1]);
    expect(faviconPolygons.length).toBeGreaterThan(0);
    expect(brandMarkPolygons).toEqual(faviconPolygons);
  });
});
