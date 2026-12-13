import { DOMParser, type Element } from "@xmldom/xmldom";
import { inflateRawSync } from "node:zlib";

export type OoxmlKind = "docx" | "xlsx";

export type OoxmlSecurityViolationCode =
  | "INVALID_BUFFER"
  | "ARCHIVE_TOO_LARGE"
  | "INVALID_ZIP_MAGIC"
  | "INVALID_ZIP_STRUCTURE"
  | "TOO_MANY_ENTRIES"
  | "ENTRY_TOO_LARGE"
  | "TOTAL_UNCOMPRESSED_TOO_LARGE"
  | "TOTAL_XML_TOO_LARGE"
  | "UNSAFE_ENTRY_PATH"
  | "FORBIDDEN_PACKAGE_PART"
  | "MISSING_REQUIRED_PART"
  | "INVALID_XML"
  | "XXE_DETECTED"
  | "EXTERNAL_RELATIONSHIP"
  | "ACTIVE_FIELD_OR_EXTERNAL_CONTENT";

export interface OoxmlSecurityLimits {
  maxArchiveBytes?: number;
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalUncompressedBytes?: number;
  maxTotalXmlBytes?: number;
  errorMessage?: string;
}

export interface InspectedOoxmlEntry {
  name: string;
  data: Buffer;
}

export interface InspectedOoxmlArchive {
  entries: InspectedOoxmlEntry[];
  entryByName: Map<string, Buffer>;
  totalUncompressedBytes: number;
  totalXmlBytes: number;
}

export class OoxmlSecurityError extends Error {
  constructor(
    readonly code: OoxmlSecurityViolationCode,
    message: string
  ) {
    super(message);
    this.name = "OoxmlSecurityError";
  }
}

export const DEFAULT_OOXML_SECURITY_LIMITS = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxEntries: 512,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalUncompressedBytes: 50 * 1024 * 1024,
  maxTotalXmlBytes: 16 * 1024 * 1024
} as const;

const ZIP_LOCAL_FILE_HEADER = 0x04034b50;
const ZIP_CENTRAL_DIRECTORY_HEADER = 0x02014b50;
const ZIP_END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const MAX_ZIP_END_RECORD_BYTES = 65_557;

const WORD_NAMESPACE = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const OFFICE_RELATIONSHIPS_NAMESPACE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

// Covers Word field instructions capable of local file disclosure, SSRF, DDE/RCE, or external fetch.
const DOCX_ACTIVE_FIELD_PATTERN =
  /INCLUDETEXT|INCLUDEPICTURE|DDEAUTO|WEBSERVICE|HYPERLINK|DATABASE|\b(?:DDE|LINK|IMPORT)\b/iu;

// Covers Excel formulas and definedNames capable of external network/file/DDE access.
const XLSX_DANGEROUS_FORMULA_PATTERN =
  /\b(?:WEBSERVICE|DDE|FILTERXML|RTD|HYPERLINK|CALL|REGISTER\.ID|IMPORTDATA|IMPORTXML|IMPORTHTML|IMPORTRANGE)\s*\(|(?:https?|ftp|file):\/\/|\\\\|\[[^\]]+\]/iu;

const FORBIDDEN_COMMON_PART_PATTERN =
  /(?:^|\/)(?:vbaProject[^/]*|activeX\/|embeddings\/)/iu;
const FORBIDDEN_XLSX_PART_PATTERN =
  /^xl\/(?:externalLinks\/|connections\.xml$|queryTables\/)/iu;

const FORBIDDEN_RELATIONSHIP_TYPE_PATTERN =
  /(?:^|\/)(?:attachedTemplate|subDocument|frame|oleObject|externalLink|externalLinkPath|control|vbaProject|aFChunk|hyperlink)$/iu;

const FORBIDDEN_DOCX_ELEMENTS = new Set([
  "altChunk",
  "attachedTemplate",
  "subDoc",
  "sourceFileName",
  "OLEObject",
  "oleObject",
  "control",
  "object",
  "frame"
]);

const FORBIDDEN_XLSX_ELEMENTS = new Set([
  "externalReferences",
  "externalReference",
  "externalLink",
  "externalBook",
  "oleObject",
  "oleObjects",
  "webPr",
  "connections",
  "connection",
  "ddeLink",
  "ddeItems",
  "queryTable",
  "control",
  "controls"
]);

function defaultErrorMessage(kind: OoxmlKind): string {
  return kind === "docx"
    ? "合同正文文件无法安全转换，请核对文件内容"
    : "结算模板文件无法安全转换，请核对文件内容";
}

function fail(
  code: OoxmlSecurityViolationCode,
  kind: OoxmlKind,
  customMessage?: string
): never {
  throw new OoxmlSecurityError(code, customMessage ?? defaultErrorMessage(kind));
}

export function hasZipMagicHeader(buffer: Uint8Array): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

function findZipEndRecord(buffer: Buffer): number {
  const firstCandidate = Math.max(0, buffer.length - MAX_ZIP_END_RECORD_BYTES);
  for (let offset = buffer.length - 22; offset >= firstCandidate; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_END_OF_CENTRAL_DIRECTORY) {
      return offset;
    }
  }
  return -1;
}

function isXmlOrRelsEntry(name: string): boolean {
  return /\.(xml|rels)$/iu.test(name);
}

function relsOwnerDirSegments(relsEntryName: string): string[] {
  const normalized = relsEntryName.replace(/^\/+/u, "");
  const segments = normalized.split("/");
  // OPC rels live at "<dir>/_rels/<file>.rels" or "_rels/.rels".
  const relsDirIndex = segments.lastIndexOf("_rels");
  if (relsDirIndex >= 0) {
    return segments.slice(0, relsDirIndex).filter(Boolean);
  }
  return segments.slice(0, -1).filter(Boolean);
}

function isExternalOrEscapingTarget(rawTarget: string, entryName: string): boolean {
  const target = rawTarget.trim();
  if (!target) return false;
  if (
    target.includes("\0") ||
    target.includes(":") ||
    target.includes("\\") ||
    target.startsWith("//")
  ) {
    return true;
  }
  const pathOnly = target.split(/[?#]/u, 1)[0] ?? "";
  if (!pathOnly) return false;
  const stack = pathOnly.startsWith("/") ? [] : relsOwnerDirSegments(entryName);
  const parts = pathOnly.replace(/^\/+/u, "").split("/");
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return true;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return false;
}

function decodeSafeXmlUtf8(
  data: Buffer,
  kind: OoxmlKind,
  customMessage?: string
): string {
  // Reject UTF-16/UTF-32 BOM or embedded NUL bytes to prevent encoding-confusion smuggling.
  if (
    (data.length >= 2 &&
      ((data[0] === 0xff && data[1] === 0xfe) ||
        (data[0] === 0xfe && data[1] === 0xff))) ||
    data.includes(0x00)
  ) {
    fail("INVALID_XML", kind, customMessage);
  }
  let text = data.toString("utf8");
  if (text.startsWith("\uFEFF")) {
    text = text.slice(1);
  }
  const trimmedStart = text.trimStart();
  if (/^<\?xml[^>]*encoding\s*=\s*["'](?!utf-?8|us-ascii|ascii|iso-8859-1)[^"']+["']/iu.test(trimmedStart)) {
    fail("INVALID_XML", kind, customMessage);
  }
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(text)) {
    fail("XXE_DETECTED", kind, customMessage);
  }
  return text;
}

function checkDocxActiveInstruction(
  instruction: string,
  kind: OoxmlKind,
  customMessage?: string
): void {
  if (DOCX_ACTIVE_FIELD_PATTERN.test(instruction)) {
    fail("ACTIVE_FIELD_OR_EXTERNAL_CONTENT", kind, customMessage);
  }
}

function inspectXmlEntry(
  entryName: string,
  data: Buffer,
  kind: OoxmlKind,
  customMessage?: string
): void {
  const text = decodeSafeXmlUtf8(data, kind, customMessage);
  let parsed: ReturnType<DOMParser["parseFromString"]>;
  try {
    parsed = new DOMParser({
      onError: () => {
        throw new Error("Malformed OOXML XML");
      }
    }).parseFromString(text, "application/xml");
  } catch {
    fail("INVALID_XML", kind, customMessage);
  }
  if (!parsed?.documentElement) {
    fail("INVALID_XML", kind, customMessage);
  }

  const elements = Array.from(parsed.getElementsByTagName("*")) as Element[];
  const fieldStack: Array<{ instruction: string; readingInstruction: boolean }> = [];
  const paragraphInstrText = new Map<Element | null, string>();

  const nearestParagraph = (node: Element): Element | null => {
    let cursor = node.parentNode;
    while (cursor) {
      if (
        cursor.nodeType === 1 &&
        (cursor as Element).localName === "p" &&
        (cursor as Element).namespaceURI === WORD_NAMESPACE
      ) {
        return cursor as Element;
      }
      cursor = cursor.parentNode;
    }
    return null;
  };

  for (const element of elements) {
    const localName = element.localName ?? "";
    const namespaceURI = element.namespaceURI ?? "";

    // 1. Relationship elements anywhere in .rels or .xml
    if (localName === "Relationship") {
      const targetMode = (element.getAttribute("TargetMode") ?? "").trim().toLowerCase();
      if (targetMode !== "" && targetMode !== "internal") {
        fail("EXTERNAL_RELATIONSHIP", kind, customMessage);
      }
      const target = element.getAttribute("Target") ?? "";
      if (isExternalOrEscapingTarget(target, entryName)) {
        fail("EXTERNAL_RELATIONSHIP", kind, customMessage);
      }
      const relType = (element.getAttribute("Type") ?? "").trim();
      if (FORBIDDEN_RELATIONSHIP_TYPE_PATTERN.test(relType)) {
        fail("EXTERNAL_RELATIONSHIP", kind, customMessage);
      }
    }

    // 2. External link attributes (r:link, o:href, xlink:href, href)
    const attributes = Array.from(element.attributes ?? []);
    for (const attribute of attributes) {
      const attrLocal = attribute.localName ?? "";
      const attrNs = attribute.namespaceURI ?? "";
      const attrValue = attribute.value ?? "";
      if (attrLocal === "link" && attrNs === OFFICE_RELATIONSHIPS_NAMESPACE) {
        fail("EXTERNAL_RELATIONSHIP", kind, customMessage);
      }
      if (attrLocal === "href" && isExternalOrEscapingTarget(attrValue, entryName)) {
        fail("EXTERNAL_RELATIONSHIP", kind, customMessage);
      }
    }

    // 3. Kind-specific dangerous elements & active fields/formulas
    if (kind === "docx") {
      if (FORBIDDEN_DOCX_ELEMENTS.has(localName)) {
        fail("ACTIVE_FIELD_OR_EXTERNAL_CONTENT", kind, customMessage);
      }
      if (namespaceURI === WORD_NAMESPACE) {
        if (localName === "fldSimple") {
          const instr =
            element.getAttributeNS(WORD_NAMESPACE, "instr") ||
            element.getAttribute("w:instr") ||
            element.getAttribute("instr") ||
            "";
          checkDocxActiveInstruction(instr, kind, customMessage);
        } else if (localName === "fldChar") {
          const charType = (
            element.getAttributeNS(WORD_NAMESPACE, "fldCharType") ||
            element.getAttribute("w:fldCharType") ||
            element.getAttribute("fldCharType") ||
            ""
          ).toLowerCase();
          if (charType === "begin") {
            fieldStack.push({ instruction: "", readingInstruction: true });
          } else if (charType === "separate" || charType === "end") {
            const top = fieldStack.at(-1);
            if (top) {
              checkDocxActiveInstruction(top.instruction, kind, customMessage);
              top.readingInstruction = false;
            }
            if (charType === "end") {
              fieldStack.pop();
            }
          }
        } else if (localName === "instrText" || localName === "delInstrText") {
          const chunk = element.textContent ?? "";
          checkDocxActiveInstruction(chunk, kind, customMessage);
          const top = fieldStack.at(-1);
          if (top?.readingInstruction) {
            top.instruction += chunk;
            checkDocxActiveInstruction(top.instruction, kind, customMessage);
          }
          const paragraph = nearestParagraph(element);
          const combinedParagraph = (paragraphInstrText.get(paragraph) ?? "") + chunk;
          paragraphInstrText.set(paragraph, combinedParagraph);
          checkDocxActiveInstruction(combinedParagraph, kind, customMessage);
        }
      }
    } else {
      if (FORBIDDEN_XLSX_ELEMENTS.has(localName)) {
        fail("ACTIVE_FIELD_OR_EXTERNAL_CONTENT", kind, customMessage);
      }
      if (localName === "f" || localName === "definedName") {
        const formulaText = element.textContent ?? "";
        if (XLSX_DANGEROUS_FORMULA_PATTERN.test(formulaText)) {
          fail("ACTIVE_FIELD_OR_EXTERNAL_CONTENT", kind, customMessage);
        }
      }
    }
  }

  for (const field of fieldStack) {
    checkDocxActiveInstruction(field.instruction, kind, customMessage);
  }
}

export function extractBoundedOoxmlEntries(
  source: Buffer | Uint8Array,
  kind: OoxmlKind,
  options: OoxmlSecurityLimits = {}
): InspectedOoxmlArchive {
  const maxArchiveBytes = options.maxArchiveBytes ?? DEFAULT_OOXML_SECURITY_LIMITS.maxArchiveBytes;
  const maxEntries = options.maxEntries ?? DEFAULT_OOXML_SECURITY_LIMITS.maxEntries;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_OOXML_SECURITY_LIMITS.maxEntryBytes;
  const maxTotalUncompressedBytes =
    options.maxTotalUncompressedBytes ?? DEFAULT_OOXML_SECURITY_LIMITS.maxTotalUncompressedBytes;
  const maxTotalXmlBytes = options.maxTotalXmlBytes ?? DEFAULT_OOXML_SECURITY_LIMITS.maxTotalXmlBytes;
  const customMessage = options.errorMessage;

  if (!(source instanceof Uint8Array) || source.length === 0) {
    fail("INVALID_BUFFER", kind, customMessage);
  }
  const buffer = Buffer.isBuffer(source)
    ? source
    : Buffer.from(source.buffer, source.byteOffset, source.byteLength);

  if (buffer.length > maxArchiveBytes) {
    fail("ARCHIVE_TOO_LARGE", kind, customMessage);
  }
  if (buffer.length < 22 || !hasZipMagicHeader(buffer)) {
    fail("INVALID_ZIP_MAGIC", kind, customMessage);
  }

  const eocdOffset = findZipEndRecord(buffer);
  if (eocdOffset < 0 || eocdOffset + 22 > buffer.length) {
    fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
  }
  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const centralDirectoryDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirectoryBytes = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirectoryOffset = buffer.readUInt32LE(eocdOffset + 16);
  const commentBytes = buffer.readUInt16LE(eocdOffset + 20);

  if (
    diskNumber !== 0 ||
    centralDirectoryDisk !== 0 ||
    entriesOnDisk !== entryCount ||
    entryCount === 0 ||
    eocdOffset + 22 + commentBytes !== buffer.length ||
    centralDirectoryOffset + centralDirectoryBytes > eocdOffset
  ) {
    fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
  }
  if (entryCount > maxEntries) {
    fail("TOO_MANY_ENTRIES", kind, customMessage);
  }

  const seenLowerNames = new Set<string>();
  const entries: InspectedOoxmlEntry[] = [];
  const entryByName = new Map<string, Buffer>();
  let cursor = centralDirectoryOffset;
  let totalUncompressedBytes = 0;
  let totalXmlBytes = 0;

  for (let index = 0; index < entryCount; index += 1) {
    if (
      cursor + 46 > eocdOffset ||
      buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_DIRECTORY_HEADER
    ) {
      fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedBytes = buffer.readUInt32LE(cursor + 20);
    const declaredUncompressedBytes = buffer.readUInt32LE(cursor + 24);
    const nameBytes = buffer.readUInt16LE(cursor + 28);
    const extraBytes = buffer.readUInt16LE(cursor + 30);
    const entryCommentBytes = buffer.readUInt16LE(cursor + 32);
    const entryDisk = buffer.readUInt16LE(cursor + 34);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const nextCursor = cursor + 46 + nameBytes + extraBytes + entryCommentBytes;

    if (
      nextCursor > centralDirectoryOffset + centralDirectoryBytes ||
      entryDisk !== 0 ||
      (flags & 0x0001) !== 0 ||
      (compressionMethod !== 0 && compressionMethod !== 8)
    ) {
      fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
    }
    if (declaredUncompressedBytes > maxEntryBytes) {
      fail("ENTRY_TOO_LARGE", kind, customMessage);
    }

    const nameBuffer = buffer.subarray(cursor + 46, cursor + 46 + nameBytes);
    const name = nameBuffer.toString("utf8");
    const lowerName = name.toLowerCase();
    if (
      !name ||
      name.includes("\0") ||
      name.startsWith("/") ||
      name.includes("\\") ||
      name.split("/").includes("..")
    ) {
      fail("UNSAFE_ENTRY_PATH", kind, customMessage);
    }
    if (seenLowerNames.has(lowerName)) {
      fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
    }
    seenLowerNames.add(lowerName);

    if (
      localHeaderOffset + 30 > centralDirectoryOffset ||
      buffer.readUInt32LE(localHeaderOffset) !== ZIP_LOCAL_FILE_HEADER ||
      buffer.readUInt16LE(localHeaderOffset + 8) !== compressionMethod
    ) {
      fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
    }
    const localNameBytes = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraBytes = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + localNameBytes + localExtraBytes;
    const dataEnd = dataOffset + compressedBytes;
    if (
      dataEnd > centralDirectoryOffset ||
      !buffer
        .subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localNameBytes)
        .equals(nameBuffer)
    ) {
      fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
    }

    const isDirectory = name.endsWith("/");
    if (isDirectory) {
      if (compressedBytes !== 0 || declaredUncompressedBytes !== 0) {
        fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
      }
      cursor = nextCursor;
      continue;
    }

    const compressed = buffer.subarray(dataOffset, dataEnd);
    let data: Buffer;
    if (compressionMethod === 0) {
      if (compressed.length !== declaredUncompressedBytes) {
        fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
      }
      data = compressed;
    } else {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: maxEntryBytes + 1 });
      } catch (error) {
        const errorCode =
          error && typeof error === "object" && "code" in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (errorCode === "ERR_BUFFER_TOO_LARGE") {
          fail("ENTRY_TOO_LARGE", kind, customMessage);
        }
        fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
      }
      if (data.length > maxEntryBytes) {
        fail("ENTRY_TOO_LARGE", kind, customMessage);
      }
      // Reject spoofed ZIP header uncompressedSize values that diverge from real inflated bytes.
      if (data.length !== declaredUncompressedBytes) {
        fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
      }
    }

    totalUncompressedBytes += data.length;
    if (totalUncompressedBytes > maxTotalUncompressedBytes) {
      fail("TOTAL_UNCOMPRESSED_TOO_LARGE", kind, customMessage);
    }

    if (
      FORBIDDEN_COMMON_PART_PATTERN.test(name) ||
      (kind === "xlsx" && FORBIDDEN_XLSX_PART_PATTERN.test(name))
    ) {
      fail("FORBIDDEN_PACKAGE_PART", kind, customMessage);
    }

    if (isXmlOrRelsEntry(name)) {
      totalXmlBytes += data.length;
      if (totalXmlBytes > maxTotalXmlBytes) {
        fail("TOTAL_XML_TOO_LARGE", kind, customMessage);
      }
    }

    entries.push({ name, data });
    entryByName.set(name, data);
    cursor = nextCursor;
  }

  if (cursor !== centralDirectoryOffset + centralDirectoryBytes) {
    fail("INVALID_ZIP_STRUCTURE", kind, customMessage);
  }

  return {
    entries,
    entryByName,
    totalUncompressedBytes,
    totalXmlBytes
  };
}

export function inspectOoxmlEntrySecurity(
  entryName: string,
  data: Buffer,
  kind: OoxmlKind,
  customMessage?: string
): void {
  if (!isXmlOrRelsEntry(entryName)) return;
  inspectXmlEntry(entryName, data, kind, customMessage);
}

/**
 * Parses and validates an OOXML (.docx / .xlsx) ZIP archive without trusting
 * spoofable ZIP header `uncompressedSize` values.
 *
 * Step 1: ZIP magic (`PK\x03\x04`), Central Directory & Local File Header
 *         integrity, and real bounded `inflateRawSync` decompression checks.
 * Step 2: Required OOXML root part presence (`word/document.xml` or `xl/workbook.xml`).
 * Step 3: XXE, external `.rels` / URI, dangerous embedded/OLE/VBA parts, and
 *         concatenated active field / formula inspection across every `*.xml` and `*.rels`.
 */
export function inspectSafeOoxmlArchive(
  source: Buffer | Uint8Array,
  kind: OoxmlKind,
  options: OoxmlSecurityLimits = {}
): InspectedOoxmlArchive {
  const archive = extractBoundedOoxmlEntries(source, kind, options);
  const customMessage = options.errorMessage;

  const requiredPart = kind === "docx" ? "word/document.xml" : "xl/workbook.xml";
  if (!archive.entryByName.has(requiredPart)) {
    fail("MISSING_REQUIRED_PART", kind, customMessage);
  }

  for (const entry of archive.entries) {
    inspectOoxmlEntrySecurity(entry.name, entry.data, kind, customMessage);
  }

  return archive;
}

export function assertSafeOoxmlArchive(
  source: Buffer | Uint8Array,
  kind: OoxmlKind,
  options: OoxmlSecurityLimits = {}
): void {
  inspectSafeOoxmlArchive(source, kind, options);
}
