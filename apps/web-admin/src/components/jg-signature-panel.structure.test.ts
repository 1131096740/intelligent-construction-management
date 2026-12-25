import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./JgSignaturePanel.vue", import.meta.url), "utf8");

describe("JgSignaturePanel", () => {
  it("captures pointer handwriting and crops the PNG before saving", () => {
    expect(source).toContain("@pointerdown.prevent=\"startStroke\"");
    expect(source).toContain("@pointermove.prevent=\"continueStroke\"");
    expect(source).toContain("output.toBlob");
    expect(source).toContain('new File([blob], "手写签名.png", { type: "image/png" })');
  });

  it("makes clear that old snapshots are not overwritten", () => {
    expect(source).toContain("仅影响之后的审批；已办结单据继续使用原快照");
    expect(source).toContain("历史上传签名，仅作只读预览");
  });

  it("supports undo stroke, quadratic bezier smoothing, and pure black ink", () => {
    expect(source).toContain("撤销上一笔");
    expect(source).toContain("undoStroke");
    expect(source).toContain("quadraticCurveTo");
    expect(source).toContain('ctx.strokeStyle = "black"');
  });

  it("attaches the full-screen signature dialog to body so ancestor backdrop-filter cannot clip it", () => {
    expect(source).toContain('mode="full-screen"');
    expect(source).toContain('attach="body"');
    expect(source).toContain("var(--jg-visible-height, 100dvh)");
    expect(source).not.toContain("calc(var(--jg-space-xxl) * 2)");
    expect(source).toContain("minmax(112px, max-content)");
  });

  it("keeps QR handoff unfolded with countdown, regenerate button, copy link, and matching guide copy", () => {
    const handoffSource = readFileSync(new URL("./JgSignatureHandoff.vue", import.meta.url), "utf8");
    const settingsSource = readFileSync(new URL("../pages/settings/SettingsPage.vue", import.meta.url), "utf8");
    const mobileGuideSource = readFileSync(new URL("../pages/settings/HandwrittenSignaturePage.vue", import.meta.url), "utf8");

    expect(settingsSource).not.toContain('<details class="signature-handoff-option">');
    expect(settingsSource).toContain("<JgSignatureHandoff");
    expect(handoffSource).toContain("有效倒计时：");
    expect(handoffSource).toContain("重新生成二维码");
    expect(handoffSource).toContain("复制签名链接");
    expect(mobileGuideSource).toContain("点击「生成手写签名二维码」");
  });
});
