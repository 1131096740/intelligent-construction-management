import {
  MAX_CONTRACT_PAGE_BREAKS,
  MAX_CONTRACT_TABLE_DEPTH,
  sanitizeContractHtml
} from "./contract-html-sanitizer";

describe("合同正文清理", () => {
  it("移除可执行内容、外部资源和权限无关的属性", () => {
    const result = sanitizeContractHtml(`
      <SCRIPT>alert(1)</SCRIPT><style>@import url(https://example.test)</style>
      <iframe src="file:///sensitive">内嵌页面</iframe><object data="http://local">对象内容</object>
      <link href="//example.test"><meta http-equiv="refresh" content="0;url=http://local">
      <embed src="file:///sensitive"><img src="http://local" onerror="alert(1)">
      <svg><foreignObject><p>外部文档</p></foreignObject></svg>
      <a href="java&#x73;cript:alert(1)">确认</a>
      <p onclick="alert(1)" src="file:///sensitive" style="background: url(http://local); width: expression(1); color:red; text-align: CENTER">条款</p>
    `);
    expect(result.html).toContain('确认\n      <p style="text-align: center">条款</p>');
    expect(result.html).not.toMatch(/script|alert|local|file:|style>|example|iframe|外部文档|对象内容/i);
    expect(result.plainText).toBe("确认 条款");
  });

  it("仅序列化允许的结构，保留中文、实体和表格布局，并且重复清理稳定", () => {
    const result = sanitizeContractHtml(
      '<h1 class="ignored contract-title" style="text-align:center">材料 &amp; 配件</h1>' +
      '<table class="bill-table"><thead><tr><th colspan="2">明细</th></tr></thead>' +
      '<tbody><tr><td rowspan="2" style="vertical-align:top; width:45mm">钢材</td><td>&lt;约定&gt;</td></tr></tbody></table>'
    );
    expect(result.html).toContain('<h1 class="contract-title" style="text-align: center">材料 &amp; 配件</h1>');
    expect(result.html).toContain('<th colspan="2">明细</th>');
    expect(result.html).toContain('<td rowspan="2" style="vertical-align: top; width: 45mm">');
    expect(result.plainText).toBe("材料 & 配件 明细 钢材 <约定>");
    expect(sanitizeContractHtml(result.html)).toEqual(result);
  });

  it("拒绝通过空白占位或隐藏方向控制符形成正文", () => {
    expect(sanitizeContractHtml("<p>&nbsp;&#x200b;<br></p>").plainText).toBe("");
    expect(sanitizeContractHtml('<p title=">"><x><strong>正文</p>').html).toBe("<p><strong>正文</strong></p>");
  });

  it("限制强制分页符数量为 50 个，剥离超限分页样式/类名且保持幂等", () => {
    const html = [
      '<div class="contract-page-break"></div>'.repeat(25),
      '<p style="page-break-before: always; text-align: center">段1</p>'.repeat(20),
      '<p style="break-before: page; font-weight: bold">段2</p>'.repeat(15)
    ].join("");
    const result = sanitizeContractHtml(html);
    const classBreaks = (result.html.match(/contract-page-break/g) ?? []).length;
    const styleBreaks = (result.html.match(/(?:page-break-before:\s*always|break-before:\s*page)/g) ?? []).length;
    expect(classBreaks + styleBreaks).toBe(MAX_CONTRACT_PAGE_BREAKS);
    expect(result.html).toContain("text-align: center");
    expect(result.html).toContain("font-weight: bold");
    expect(result.plainText).toContain("段1");
    expect(result.plainText).toContain("段2");
    expect(sanitizeContractHtml(result.html)).toEqual(result);
  });

  it("限制 table 最大嵌套深度为 3 层，裁除深层嵌套表防止 Chromium 布局挂死", () => {
    const deep = [
      "<table><tr><td>L1",
      "<table><tr><td>L2",
      "<table><tr><td>L3",
      "<table><tr><td>L4-DROP</td></tr></table>",
      "</td></tr></table>",
      "</td></tr></table>",
      "</td></tr></table>",
      "<p>尾款条款</p>"
    ].join("");
    const result = sanitizeContractHtml(deep);
    expect(MAX_CONTRACT_TABLE_DEPTH).toBe(3);
    expect((result.html.match(/<table\b/g) ?? []).length).toBe(3);
    expect(result.html).toContain("L1");
    expect(result.html).toContain("L2");
    expect(result.html).toContain("L3");
    expect(result.html).not.toContain("L4-DROP");
    expect(result.html).toContain("<p>尾款条款</p>");
    expect(sanitizeContractHtml(result.html)).toEqual(result);
  });
});
