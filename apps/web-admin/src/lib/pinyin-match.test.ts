import { describe, expect, it } from "vitest";
import {
  createPinyinSelectFilter,
  getCharPinyinInitial,
  matchesPinyinQuery,
  toPinyinInitials
} from "./pinyin-match";

describe("pinyin-match", () => {
  it("extracts pinyin initials with zero external dependencies", () => {
    expect(getCharPinyinInitial("昆")).toBe("k");
    expect(getCharPinyinInitial("明")).toBe("m");
    expect(getCharPinyinInitial("市")).toBe("s");
    expect(getCharPinyinInitial("H")).toBe("h");
    expect(getCharPinyinInitial("6")).toBe("6");
    expect(getCharPinyinInitial("-")).toBe("");

    expect(toPinyinInitials("昆明市")).toBe("kms");
    expect(toPinyinInitials("建工智管")).toBe("jgzg");
    expect(toPinyinInitials("合同工作台")).toBe("htgzt");
    expect(toPinyinInitials("付款台账")).toBe("fktz");
    expect(toPinyinInitials("HT-2026-018")).toBe("ht2026018");
  });

  it("matches Chinese text, pinyin initials, ASCII codes, case-insensitive, and multi-token queries", () => {
    expect(matchesPinyinQuery("昆明市某市政工程项目", "kms")).toBe(true);
    expect(matchesPinyinQuery("昆明市某市政工程项目", "KMS")).toBe(true);
    expect(matchesPinyinQuery("建工智管", "jgzg")).toBe(true);
    expect(matchesPinyinQuery("合同工作台", "ht")).toBe(true);
    expect(matchesPinyinQuery("付款台账", "fk")).toBe(true);
    expect(matchesPinyinQuery("HT-2026-018 钢筋供应合同", "ht2026")).toBe(true);
    expect(matchesPinyinQuery("HT-2026-018 钢筋供应合同", "gj ht")).toBe(true);
    expect(matchesPinyinQuery("昆明市工程项目", "昆明gc")).toBe(true);
    expect(matchesPinyinQuery("合同工作台", "fk")).toBe(false);
    expect(matchesPinyinQuery("合同工作台", "")).toBe(true);
    expect(matchesPinyinQuery(null, "ht")).toBe(false);
    expect(matchesPinyinQuery(undefined, "")).toBe(true);
  });

  it("provides a safe TDesign <t-select :filter> adapter", () => {
    const filter = createPinyinSelectFilter();
    expect(filter("kms", { label: "昆明市道路改造项目", value: "p-1" })).toBe(true);
    expect(filter("KMS", { label: "昆明市道路改造项目", value: "p-1" })).toBe(true);
    expect(filter("jgzg", { label: "建工智管科技有限公司", value: "c-1" })).toBe(true);
    expect(filter("dl", { label: "昆明市道路改造项目", value: "p-1" })).toBe(true);
    expect(filter("zz", { label: "昆明市道路改造项目", value: "p-1" })).toBe(false);
    expect(filter("", { label: "任意项目", value: "p-2" })).toBe(true);
    expect(filter("kms", {})).toBe(false);
    expect(filter("2026", { value: "HT-2026-001" })).toBe(true);

    const customFilter = createPinyinSelectFilter({
      getText: (option) => `${String(option.code ?? "")} ${String(option.label ?? "")}`
    });
    expect(customFilter("xm01", { code: "XM-01", label: "二期工程" })).toBe(true);
    expect(customFilter("eqgc", { code: "XM-01", label: "二期工程" })).toBe(true);
  });
});
