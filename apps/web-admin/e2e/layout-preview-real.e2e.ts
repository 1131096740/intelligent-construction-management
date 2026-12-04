import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
const fixtures = JSON.parse(process.env.LAYOUT_PREVIEW_FIXTURES ?? "[]") as Array<{ templateId: string; name: string; sha: string; pages: number }>;
test("四类版式真实预览、下载及 V1 历史只读回读", async ({ page }, testInfo) => {
  expect(fixtures).toHaveLength(4);
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill(process.env.LAYOUT_PREVIEW_PHONE!);
  await page.getByPlaceholder("请输入密码").fill(process.env.LAYOUT_PREVIEW_PASSWORD!);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect.poll(() => decodeURI(new URL(page.url()).pathname)).toBe("/首页");
  for (const fixture of fixtures) {
    await page.goto(`/合同模板库/版式/${fixture.templateId}`);
    await expect(page.getByRole("heading", { name: fixture.name, exact: true })).toBeVisible();
    const version = (label: string) => testInfo.project.name === "mobile"
      ? page.locator(".t-card").filter({ has: page.getByText(label, { exact: true }) })
      : page.locator("tbody tr").filter({ has: page.getByText(label, { exact: true }) });
    const v2 = version("V2");
    await expect(v2).toBeVisible();
    for (const mode of ["preview", "download"] as const) {
      const [response, download] = await Promise.all([
        page.waitForResponse(response => response.request().method() === "GET" &&
          /\/api\/files\/[^/]+\/download$/.test(new URL(response.url()).pathname)),
        mode === "download" ? page.waitForEvent("download") : Promise.resolve(null),
        v2.getByRole("button", { name: mode === "preview" ? "预览样张" : "下载样张", exact: true }).click(),
      ]);
      expect(response.status()).toBe(200);
      expect(new URL(response.url()).searchParams.get("accessMode")).toBe(mode);
      expect(response.headers()["content-disposition"]).toMatch(mode === "preview" ? /^inline/ : /^attachment/);
      if (mode === "preview") {
        const preview = page.locator(".t-dialog").filter({ hasText: "版式样张预览" });
        const canvas = preview.getByRole("img", { name: "版式样张第 1 页", exact: true });
        await expect(canvas).toBeVisible();
        await expect(canvas).toHaveAttribute("data-page", "1");
        const blobUrl = await preview.locator(".pdf-preview").getAttribute("data-pdf-source");
        // The viewer reads the exact fetched Blob; validate its bytes independently of CDP PDF body capture.
        expect(blobUrl).toBeTruthy();
        const blobSha = await page.evaluate(async (url) => {
          const bytes = await (await fetch(url!)).arrayBuffer();
          const hash = await crypto.subtle.digest("SHA-256", bytes);
          return [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, "0")).join("");
        }, blobUrl);
        expect(blobSha).toBe(fixture.sha);
        for (let number = 1; number <= fixture.pages; number += 1) {
          const currentCanvas = preview.getByRole("img", { name: `版式样张第 ${number} 页`, exact: true });
          await expect(currentCanvas).toHaveAttribute("data-page", String(number));
          const painted = await currentCanvas.evaluate((element) => {
            const image = element as HTMLCanvasElement;
            const pixels = image.getContext("2d")!.getImageData(0, 0, image.width, image.height).data;
            let dark = 0;
            for (let i = 0; i < pixels.length; i += 16) if (pixels[i] < 180 && pixels[i + 3] > 0) dark += 1;
            return dark;
          });
          expect(painted).toBeGreaterThan(100);
          expect((await preview.locator(".pdf-page-text").textContent())?.trim().length).toBeGreaterThan(10);
          if (number === 1) {
            expect((await preview.locator(".pdf-page-text").textContent())?.replace(/\s/g, "")).toContain("样张");
            await page.screenshot({ path: testInfo.outputPath(`${fixture.templateId.split("-").slice(0, 2).join("-")}-preview.png`) });
          }
          if (number < fixture.pages) await preview.getByRole("button", { name: "下一页", exact: true }).click();
        }
        await preview.locator(".t-dialog__close").click();
        await expect(preview).toBeHidden();
      } else {
        const saved = download!;
        expect(saved.suggestedFilename()).toMatch(/\.pdf$/);
        expect(await saved.failure()).toBeNull();
        expect(createHash("sha256").update(readFileSync((await saved.path())!)).digest("hex")).toBe(fixture.sha);
      }
    }
    await expect(version("V1")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
