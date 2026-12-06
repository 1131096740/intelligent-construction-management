import { Extension, Mark, Node, type Editor } from "@tiptap/vue-3";
import { StarterKit } from "@tiptap/starter-kit";
import { Underline } from "@tiptap/extension-underline";
import { TextAlign } from "@tiptap/extension-text-align";
import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableRow } from "@tiptap/extension-table-row";

const layoutClasses = ["signature-table", "info-table", "bill-table", "notion-bill-table", "contract-title", "contract-meta", "num-col", "center-col"];
const layoutStyles = {
  "text-indent": /^(?:0|\d{1,2}(?:\.\d{1,2})?(?:em|px|pt|mm))$/u,
  width: /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|pt|mm|%))$/u,
  "min-width": /^(?:0|\d{1,4}(?:\.\d{1,2})?(?:px|pt|mm|%))$/u,
  "vertical-align": /^(?:top|middle|bottom|baseline)$/u,
  "page-break-before": /^(?:auto|always)$/u,
  "break-before": /^(?:auto|page)$/u
};
type LayoutStyle = keyof typeof layoutStyles;

function layoutAttributes(keys: readonly LayoutStyle[]) {
  return {
    contractClass: {
      default: null,
      parseHTML: (element: HTMLElement) => layoutClasses.filter((name) => element.classList.contains(name)).join(" ") || null,
      renderHTML: ({ contractClass }: Record<string, unknown>) => contractClass ? { class: contractClass } : {}
    },
    contractStyle: {
      default: null,
      parseHTML: (element: HTMLElement) => keys.flatMap((name) => {
        const value = element.style.getPropertyValue(name).trim().toLowerCase();
        return layoutStyles[name].test(value) ? [`${name}: ${value}`] : [];
      }).join("; ") || null,
      renderHTML: ({ contractStyle }: Record<string, unknown>) => contractStyle ? { style: contractStyle } : {}
    }
  };
}

const ContractLayout = Extension.create({
  name: "contractLayout",
  addGlobalAttributes() {
    return [
      { types: ["paragraph", "heading", "blockquote", "orderedList", "bulletList", "listItem", "table", "tableRow", "tableCell", "tableHeader", "horizontalRule"],
        attributes: layoutAttributes(["text-indent", "width", "min-width", "vertical-align", "page-break-before", "break-before"]) }
    ];
  }
});

const ContractSpan = Mark.create({
  name: "contractSpan",
  addAttributes: () => layoutAttributes(["vertical-align"]),
  parseHTML() {
    return [{ tag: "span[class],span[style]", getAttrs: (element) =>
      element instanceof HTMLElement && (layoutClasses.some((name) => element.classList.contains(name)) ||
        layoutStyles["vertical-align"].test(element.style.verticalAlign)) ? {} : false }];
  },
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0]
});

const ContractPageBreak = Node.create({
  name: "contractPageBreak",
  group: "block",
  atom: true,
  parseHTML: () => [{ tag: "div.contract-page-break:empty" }],
  renderHTML: () => ["div", { class: "contract-page-break" }]
});

export const contractWordExtensions = () => [
  StarterKit.configure({ link: false, underline: false, code: false, codeBlock: false, heading: { levels: [1, 2, 3, 4] } }),
  Underline, TextAlign.configure({ types: ["heading", "paragraph", "tableCell", "tableHeader"] }),
  Table.configure({ resizable: false }), TableRow, TableHeader, TableCell,
  ContractLayout, ContractSpan, ContractPageBreak
];

export function contractWordToolbar(editor?: Editor) {
  const chain = () => editor?.chain().focus(undefined, { scrollIntoView: false });
  return [
    [
      { label: "撤销", run: () => chain()?.undo().run(), available: editor?.can().undo() },
      { label: "重做", run: () => chain()?.redo().run(), available: editor?.can().redo() }
    ],
    [
      { label: "加粗", run: () => chain()?.toggleBold().run(), active: editor?.isActive("bold") },
      { label: "斜体", run: () => chain()?.toggleItalic().run(), active: editor?.isActive("italic") },
      { label: "下划线", run: () => chain()?.toggleUnderline().run(), active: editor?.isActive("underline") }
    ],
    [
      { label: "左对齐", action: "left" }, { label: "居中", action: "center" },
      { label: "右对齐", action: "right" }, { label: "两端对齐", action: "justify" }
    ].map(({ label, action }) => ({
      label, run: () => chain()?.setTextAlign(action).run(), active: editor?.isActive({ textAlign: action })
    })),
    [
      { label: "有序列表", run: () => chain()?.toggleOrderedList().run(), active: editor?.isActive("orderedList") },
      { label: "无序列表", run: () => chain()?.toggleBulletList().run(), active: editor?.isActive("bulletList") }
    ],
    [
      { label: "插入表格", run: () => chain()?.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
      { label: "插入行", run: () => chain()?.addRowAfter().run(), available: editor?.can().addRowAfter() },
      { label: "插入列", run: () => chain()?.addColumnAfter().run(), available: editor?.can().addColumnAfter() },
      { label: "删除行", run: () => chain()?.deleteRow().run(), available: editor?.can().deleteRow() },
      { label: "删除列", run: () => chain()?.deleteColumn().run(), available: editor?.can().deleteColumn() },
      { label: "删除表格", run: () => chain()?.deleteTable().run(), available: editor?.can().deleteTable() }
    ]
  ] as { label: string; run: () => boolean | undefined; available?: boolean; active?: boolean }[][];
}
