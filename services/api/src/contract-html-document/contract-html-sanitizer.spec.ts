import { sanitizeContractHtml } from "./contract-html-sanitizer";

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
});
