import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/vue-3";
import type { DOMOutputSpec, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { contractWordExtensions, contractWordToolbar } from "./contract-word-editor-extensions";

function createHeadlessEditor(content?: Record<string, unknown>) {
  return new Editor({
    element: null,
    extensions: contractWordExtensions(),
    content: content ?? {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "甲方与乙方确认合同条款" }] }]
    }
  });
}

function makeFakeElement(tagName: string, textAlign = "", styles: Record<string, string> = {}): HTMLElement {
  const normalizedStyles: Record<string, string> = { ...styles };
  return {
    tagName: tagName.toUpperCase(),
    children: [],
    childNodes: [],
    textContent: "",
    closest: () => null,
    classList: { contains: () => false },
    style: {
      textAlign,
      verticalAlign: normalizedStyles["vertical-align"] ?? "",
      getPropertyValue: (name: string) => normalizedStyles[name] ?? ""
    },
    getAttribute: (name: string) => (name === "style" && textAlign ? `text-align: ${textAlign}` : null),
    hasAttribute: (name: string) => name === "style" && Boolean(textAlign)
  } as unknown as HTMLElement;
}

function parseNodeAttrs(editor: Editor, nodeName: string, element: HTMLElement): Record<string, unknown> {
  const nodeType = editor.schema.nodes[nodeName];
  const parseRules = nodeType?.spec.parseDOM ?? [];
  for (const rule of parseRules) {
    if (typeof rule.getAttrs === "function") {
      const attrs = rule.getAttrs(element);
      if (attrs !== false) {
        const created = nodeType.createAndFill((attrs ?? {}) as Record<string, unknown>);
        if (!created) throw new Error(`Failed to create node for ${nodeName}`);
        return created.attrs as Record<string, unknown>;
      }
    }
  }
  throw new Error(`No matching parseDOM rule for ${nodeName}`);
}

function renderNodeDomSpec(node: ProseMirrorNode): DOMOutputSpec {
  const toDOM = node.type.spec.toDOM;
  if (!toDOM) throw new Error(`Missing toDOM on ${node.type.name}`);
  return toDOM(node);
}

describe("contract-word-editor-extensions", () => {
  const editors: Editor[] = [];

  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
  });

  afterEach(() => {
    while (editors.length) editors.pop()?.destroy();
    vi.unstubAllGlobals();
  });

  function mountEditor(content?: Record<string, unknown>) {
    const editor = createHeadlessEditor(content);
    editors.push(editor);
    return editor;
  }

  it("enables StarterKit built-in Underline mark and supports toggleUnderline + isActive", () => {
    const editor = mountEditor();
    expect(editor.schema.marks.underline).toBeDefined();
    expect(editor.isActive("underline")).toBe(false);

    editor.commands.selectAll();
    expect(editor.commands.toggleUnderline()).toBe(true);
    expect(editor.isActive("underline")).toBe(true);

    const paragraph = editor.state.doc.firstChild!;
    const textNode = paragraph.firstChild!;
    expect(textNode.marks.some((mark) => mark.type.name === "underline")).toBe(true);

    expect(editor.commands.toggleUnderline()).toBe(true);
    expect(editor.isActive("underline")).toBe(false);
  });

  it("registers Table, TableRow, TableHeader, TableCell from @tiptap/extension-table and supports all table commands", () => {
    const editor = mountEditor();
    expect(editor.schema.nodes.table).toBeDefined();
    expect(editor.schema.nodes.tableRow).toBeDefined();
    expect(editor.schema.nodes.tableHeader).toBeDefined();
    expect(editor.schema.nodes.tableCell).toBeDefined();

    expect(editor.can().addRowAfter()).toBe(false);
    expect(editor.can().deleteTable()).toBe(false);

    expect(editor.commands.insertTable({ rows: 3, cols: 3, withHeaderRow: true })).toBe(true);

    const getTableShape = () => {
      let table: ProseMirrorNode | null = null;
      editor.state.doc.forEach((node) => {
        if (node.type.name === "table") table = node;
      });
      if (!table) return null;
      const found = table as ProseMirrorNode;
      const rowCellTypes = (rowIndex: number) => {
        const types: string[] = [];
        found.child(rowIndex).forEach((cell) => {
          types.push(cell.type.name);
        });
        return types;
      };
      return {
        rows: found.childCount,
        cols: found.child(0).childCount,
        firstRowCellTypes: rowCellTypes(0),
        secondRowCellTypes: rowCellTypes(1)
      };
    };

    expect(getTableShape()).toEqual({
      rows: 3,
      cols: 3,
      firstRowCellTypes: ["tableHeader", "tableHeader", "tableHeader"],
      secondRowCellTypes: ["tableCell", "tableCell", "tableCell"]
    });

    expect(editor.can().addRowAfter()).toBe(true);
    expect(editor.can().addColumnAfter()).toBe(true);
    expect(editor.can().deleteRow()).toBe(true);
    expect(editor.can().deleteColumn()).toBe(true);
    expect(editor.can().deleteTable()).toBe(true);

    expect(editor.commands.addRowAfter()).toBe(true);
    expect(getTableShape()?.rows).toBe(4);

    expect(editor.commands.addColumnAfter()).toBe(true);
    expect(getTableShape()?.cols).toBe(4);

    expect(editor.commands.deleteRow()).toBe(true);
    expect(getTableShape()?.rows).toBe(3);

    expect(editor.commands.deleteColumn()).toBe(true);
    expect(getTableShape()?.cols).toBe(3);

    expect(editor.commands.deleteTable()).toBe(true);
    expect(getTableShape()).toBeNull();
  });

  it("supports setTextAlign, unsetTextAlign, toggleTextAlign and isActive across paragraph and heading", () => {
    const editor = mountEditor({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "合同标题" }] },
        { type: "paragraph", content: [{ type: "text", text: "第一条 正文" }] }
      ]
    });

    // Cursor in heading (pos 1)
    editor.commands.setTextSelection(1);
    expect(editor.isActive({ textAlign: "left" })).toBe(false);
    expect(editor.isActive({ textAlign: "center" })).toBe(false);

    for (const alignment of ["left", "center", "right", "justify"] as const) {
      expect(editor.commands.setTextAlign(alignment)).toBe(true);
      expect(editor.isActive({ textAlign: alignment })).toBe(true);
      expect(editor.state.doc.child(0).attrs.textAlign).toBe(alignment);
    }

    expect(editor.commands.setTextAlign("invalid")).toBe(false);
    expect(editor.state.doc.child(0).attrs.textAlign).toBe("justify");

    expect(editor.commands.toggleTextAlign("justify")).toBe(true);
    expect(editor.state.doc.child(0).attrs.textAlign).toBeNull();
    expect(editor.isActive({ textAlign: "justify" })).toBe(false);

    // Cursor in paragraph (second node)
    const paragraphPos = editor.state.doc.child(0).nodeSize + 1;
    editor.commands.setTextSelection(paragraphPos);
    expect(editor.commands.setTextAlign("right")).toBe(true);
    expect(editor.isActive({ textAlign: "right" })).toBe(true);
    expect(editor.state.doc.child(1).attrs.textAlign).toBe("right");

    expect(editor.commands.unsetTextAlign()).toBe(true);
    expect(editor.isActive({ textAlign: "right" })).toBe(false);
    expect(editor.state.doc.child(1).attrs.textAlign).toBeNull();
  });

  it("supports setTextAlign and unsetTextAlign on tableHeader and tableCell", () => {
    const editor = mountEditor({
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "项目" }] }] }
              ]
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "100.00" }] }] }
              ]
            }
          ]
        }
      ]
    });

    const tableNode = editor.state.doc.child(0);
    const headerRow = tableNode.child(0);
    // Position inside tableHeader > paragraph: table(1) + row(1) + header(1) + paragraph(1) = 4
    editor.commands.setTextSelection(4);
    expect(editor.commands.setTextAlign("center")).toBe(true);
    expect(editor.isActive({ textAlign: "center" })).toBe(true);
    expect(editor.state.doc.child(0).child(0).child(0).attrs.textAlign).toBe("center");

    // Position inside tableCell > paragraph
    const cellParagraphPos = 1 + headerRow.nodeSize + 1 + 1 + 1;
    editor.commands.setTextSelection(cellParagraphPos);
    expect(editor.commands.setTextAlign("right")).toBe(true);
    expect(editor.isActive({ textAlign: "right" })).toBe(true);
    expect(editor.state.doc.child(0).child(1).child(0).attrs.textAlign).toBe("right");

    expect(editor.commands.unsetTextAlign()).toBe(true);
    expect(editor.state.doc.child(0).child(1).child(0).attrs.textAlign).toBeNull();
  });

  it("parses and renders text-align faithfully for paragraph, heading, tableCell, and tableHeader", () => {
    const editor = mountEditor();

    // parseHTML checks (including case normalization and invalid fallback to null)
    expect(parseNodeAttrs(editor, "paragraph", makeFakeElement("p", "center")).textAlign).toBe("center");
    expect(parseNodeAttrs(editor, "paragraph", makeFakeElement("p", " LEFT ")).textAlign).toBe("left");
    expect(parseNodeAttrs(editor, "heading", makeFakeElement("h2", "right")).textAlign).toBe("right");
    expect(parseNodeAttrs(editor, "tableCell", makeFakeElement("td", "justify")).textAlign).toBe("justify");
    expect(parseNodeAttrs(editor, "tableHeader", makeFakeElement("th", "center")).textAlign).toBe("center");
    expect(parseNodeAttrs(editor, "paragraph", makeFakeElement("p", "")).textAlign).toBeNull();
    expect(parseNodeAttrs(editor, "paragraph", makeFakeElement("p", "start")).textAlign).toBeNull();

    // renderHTML omits style when textAlign is null (default) so CSS alignment rules apply cleanly
    const defaultParagraph = editor.schema.nodes.paragraph.create();
    const defaultSpec = renderNodeDomSpec(defaultParagraph) as [string, Record<string, string>, number];
    expect(defaultSpec[0]).toBe("p");
    expect(defaultSpec[1].style).toBeUndefined();

    // renderHTML outputs style="text-align: ..." for each valid alignment including explicit "left"
    for (const alignment of ["left", "center", "right", "justify"] as const) {
      const node = editor.schema.nodes.paragraph.create({ textAlign: alignment });
      const spec = renderNodeDomSpec(node) as [string, Record<string, string>, number];
      expect(spec[1].style).toBe(`text-align: ${alignment}`);
    }

    // renderHTML works on heading, tableCell, and tableHeader as well
    const headingSpec = renderNodeDomSpec(
      editor.schema.nodes.heading.create({ level: 2, textAlign: "center" })
    ) as [string, Record<string, string>, number];
    expect(headingSpec[0]).toBe("h2");
    expect(headingSpec[1].style).toBe("text-align: center");

    const cellSpec = renderNodeDomSpec(
      editor.schema.nodes.tableCell.create({ textAlign: "right" }, editor.schema.nodes.paragraph.create())
    ) as [string, Record<string, string>, number];
    expect(cellSpec[0]).toBe("td");
    expect(cellSpec[1].style).toBe("text-align: right");

    const headerSpec = renderNodeDomSpec(
      editor.schema.nodes.tableHeader.create({ textAlign: "center" }, editor.schema.nodes.paragraph.create())
    ) as [string, Record<string, string>, number];
    expect(headerSpec[0]).toBe("th");
    expect(headerSpec[1].style).toBe("text-align: center");

    // Merges cleanly with ContractLayout contractStyle without clobbering either style
    const combined = editor.schema.nodes.paragraph.create({
      textAlign: "center",
      contractStyle: "text-indent: 2em"
    });
    const combinedSpec = renderNodeDomSpec(combined) as [string, Record<string, string>, number];
    expect(combinedSpec[1].style).toContain("text-align: center");
    expect(combinedSpec[1].style).toContain("text-indent: 2em");
  });

  it("wires toolbar controls for underline, text alignment, and tables cleanly", () => {
    const editor = mountEditor();
    editor.commands.selectAll();

    const findControl = (label: string) => contractWordToolbar(editor).flat().find((item) => item.label === label);

    expect(findControl("下划线")?.active).toBe(false);
    findControl("下划线")?.run();
    expect(findControl("下划线")?.active).toBe(true);

    expect(findControl("居中")?.active).toBe(false);
    findControl("居中")?.run();
    expect(findControl("居中")?.active).toBe(true);
    expect(findControl("左对齐")?.active).toBe(false);

    findControl("左对齐")?.run();
    expect(findControl("左对齐")?.active).toBe(true);
    expect(findControl("居中")?.active).toBe(false);
  });
});
