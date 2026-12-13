export const MAX_CONTRACT_PAGE_BREAKS = 50;
export const MAX_CONTRACT_TABLE_DEPTH = 3;

const TAGS = new Set("h1 h2 h3 h4 p br strong b em i u s blockquote ul ol li table thead tbody tfoot tr th td colgroup col hr div span".split(" "));
const VOID_TAGS = new Set(["br", "col", "hr"]);
const BREAK_TAGS = new Set("h1 h2 h3 h4 p br blockquote ul ol li table tr th td hr div".split(" "));
const CLASSES = new Set("contract-page-break signature-table info-table bill-table notion-bill-table contract-title contract-meta num-col center-col".split(" "));
const DROP_TAGS = new Set(["script", "style", "iframe", "object", "svg", "math", "template", "noscript", "textarea", "title", "xmp"]);
const RAW_TAGS = new Set(["script", "style", "iframe", "textarea", "title", "xmp"]);
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  ensp: "\u2002", emsp: "\u2003", ndash: "–", mdash: "—", hellip: "…",
  ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", yen: "¥", middot: "·"
};
const STYLE_VALUES: Record<string, RegExp> = {
  "text-align": /^(?:left|right|center|justify)$/u,
  "font-weight": /^(?:normal|bold|[1-9]00)$/u,
  "font-style": /^(?:normal|italic|oblique)$/u,
  "text-decoration": /^(?:none|underline|line-through|underline line-through|line-through underline)$/u,
  "text-indent": /^(?:0|\d{1,2}(?:\.\d{1,2})?(?:em|px|pt|mm))$/u,
  width: /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|pt|mm|%))$/u,
  "min-width": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|pt|mm|%))$/u,
  "vertical-align": /^(?:top|middle|bottom|baseline)$/u,
  "page-break-before": /^(?:auto|always)$/u,
  "break-before": /^(?:auto|page)$/u
};

export function escapeContractHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]!);
}

function decodeEntities(value: string) {
  return value.replace(/&#(?:x([\da-f]{1,8})|(\d{1,10}));?|&([a-z]+);/giu, (match, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (name) return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : match;
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : "\ufffd";
  });
}

function safeAttributes(source: string, tag: string, allowPageBreak: boolean) {
  const allowed = new Map<string, string>();
  let usedPageBreak = false;
  const attributes = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
  for (const [, rawName, double, single, bare] of source.matchAll(attributes)) {
    const name = rawName.toLowerCase();
    if (allowed.has(name)) continue;
    const value = decodeEntities(double ?? single ?? bare ?? "").trim();
    if (name === "class") {
      const classes = [...new Set(value.split(/\s+/u).filter((entry) => {
        if (!CLASSES.has(entry)) return false;
        if (entry === "contract-page-break") {
          if (!allowPageBreak) return false;
          usedPageBreak = true;
        }
        return true;
      }))].sort();
      if (classes.length) allowed.set(name, classes.join(" "));
    }
    if ((tag === "td" || tag === "th") && (name === "colspan" || name === "rowspan") &&
        /^[1-9]\d?$/u.test(value)) {
      allowed.set(name, value);
    }
    if (name === "style") {
      const declarations = new Map<string, string>();
      for (const declaration of value.split(";")) {
        const colon = declaration.indexOf(":");
        if (colon < 0) continue;
        const property = declaration.slice(0, colon).trim().toLowerCase();
        const setting = declaration.slice(colon + 1).trim().toLowerCase().replace(/\s+/gu, " ");
        if (Object.hasOwn(STYLE_VALUES, property) && STYLE_VALUES[property].test(setting)) {
          const isExplicitPageBreak =
            (property === "page-break-before" && setting === "always") ||
            (property === "break-before" && setting === "page");
          if (isExplicitPageBreak) {
            if (!allowPageBreak) continue;
            usedPageBreak = true;
          }
          declarations.set(property, setting);
        }
      }
      if (declarations.size) {
        allowed.set(name, [...declarations].sort().map(([property, setting]) => `${property}: ${setting}`).join("; "));
      }
    }
  }
  return {
    attributes: [...allowed].sort().map(([name, value]) => ` ${name}="${escapeContractHtml(value)}"`).join(""),
    usedPageBreak
  };
}

export function sanitizeContractHtml(input: string) {
  // Tokenize quoted attributes before filtering. Only the serializer emits markup.
  const tokens = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z][a-z0-9:-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>|<![^>]*>|[^<]+|</giu;
  const html: string[] = [];
  const text: string[] = [];
  const open: string[] = [];
  const dropped: string[] = [];
  let tableDepth = 0;
  let pageBreakCount = 0;
  const popOpenElement = () => {
    const element = open.pop()!;
    if (element === "table") tableDepth = Math.max(0, tableDepth - 1);
    html.push(`</${element}>`);
  };
  for (const token of input.matchAll(tokens)) {
    const part = token[0];
    if (part.startsWith("<!")) continue;
    const tag = /^<(\/?)([a-z][a-z0-9:-]*)([\s\S]*)>$/iu.exec(part);
    if (!tag) {
      if (dropped.length) continue;
      // eslint-disable-next-line no-control-regex -- Remove control characters from serialized content.
      const value = decodeEntities(part).replace(/[\u0000\u000b\u000c]/gu, "");
      html.push(escapeContractHtml(value));
      text.push(value);
      continue;
    }
    const [, closing, name, attributes] = tag;
    const key = name.toLowerCase();
    const selfClosingTag = !closing && attributes.trimEnd().endsWith("/");
    if (dropped.length) {
      const current = dropped[dropped.length - 1];
      if (closing && key === current) dropped.pop();
      else if (
        !closing &&
        !selfClosingTag &&
        ((current === "table" && key === "table") ||
          (!RAW_TAGS.has(current) && DROP_TAGS.has(key)))
      ) {
        dropped.push(key);
      }
      continue;
    }
    if (DROP_TAGS.has(key) && !closing) {
      if (!((key === "svg" || key === "math") && selfClosingTag)) dropped.push(key);
      continue;
    }
    if (!TAGS.has(key)) continue;
    if (closing) {
      const index = open.lastIndexOf(key);
      if (index < 0) continue;
      while (open.length > index) popOpenElement();
    } else {
      if (key === "table" && tableDepth >= MAX_CONTRACT_TABLE_DEPTH) {
        if (!selfClosingTag) dropped.push("table");
        continue;
      }
      if (open.length >= 128) continue;
      const sanitizedAttrs = safeAttributes(attributes, key, pageBreakCount < MAX_CONTRACT_PAGE_BREAKS);
      if (sanitizedAttrs.usedPageBreak) pageBreakCount += 1;
      html.push(`<${key}${sanitizedAttrs.attributes}>`);
      if (!VOID_TAGS.has(key)) {
        open.push(key);
        if (key === "table") tableDepth += 1;
      }
    }
    if (BREAK_TAGS.has(key)) text.push(" ");
  }
  while (open.length > 0) popOpenElement();
  return {
    html: html.join("").trim(),
    plainText: text.join("").replace(/[\s\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/gu, " ").trim()
  };
}
