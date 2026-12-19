import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import JgDateText from "./JgDateText.vue";

describe("JgDateText", () => {
  it("formats UTC timestamps in Asia/Shanghai timezone without exposing T00:00:00.000Z", async () => {
    const crossDayDate = await renderToString(
      createSSRApp(JgDateText, { value: "2026-12-19T16:00:00.000Z", mode: "date" })
    );
    expect(crossDayDate).toContain(">2026-12-20</time>");
    expect(crossDayDate).not.toContain("T16:00:00.000Z</time>");
    expect(crossDayDate).toContain('title="北京时间 2026-12-20（UTC+8）"');

    const midnightDate = await renderToString(
      createSSRApp(JgDateText, { value: "2026-06-05T00:00:00.000Z", mode: "date" })
    );
    expect(midnightDate).toContain(">2026-06-05</time>");
    expect(midnightDate).not.toContain("T00:00:00.000Z</time>");

    const dateTime = await renderToString(
      createSSRApp(JgDateText, { value: "2026-06-05T00:00:00.000Z", mode: "datetime" })
    );
    expect(dateTime).toContain(">2026-06-05 08:00</time>");
    expect(dateTime).not.toContain("T00:00:00.000Z</time>");

    const dateTimeSec = await renderToString(
      createSSRApp(JgDateText, { value: "2026-12-19T16:05:09.000Z", mode: "datetime-seconds" })
    );
    expect(dateTimeSec).toContain(">2026-12-20 00:05:09</time>");
  });

  it("renders em-dash for empty/null/undefined inputs and hides utc tooltip when disabled", async () => {
    for (const emptyValue of [null, undefined, "", "   "]) {
      const html = await renderToString(createSSRApp(JgDateText, { value: emptyValue }));
      expect(html).toContain(">—</span>");
      expect(html).toContain("jg-date-text--empty");
    }

    const noTitle = await renderToString(
      createSSRApp(JgDateText, { value: "2026-06-05", showUtcTitle: false })
    );
    expect(noTitle).toContain(">2026-06-05</time>");
    expect(noTitle).not.toContain("title=");
  });
});
