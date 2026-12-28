import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import type { TableCell, TDocumentDefinitions } from "pdfmake/interfaces";
import { buildDailyAbsenteesReport, buildMonthlyConsolidation } from "../src/lib/attendance-math";
import { CollegeAttendanceDB, bulkImportStudents } from "../src/lib/db";
import {
  ExcelImportError,
  MAX_EXCEL_COLS,
  detectSheetMapping,
  parseExcelWorkbook,
  validateExcelStudentRows,
  type ParsedExcelSheet,
} from "../src/lib/excel-import";
import {
  buildDailyAttendanceDocDef,
  buildMonthlyStatementDocDef,
  generateDailyAbsenteesPdf,
  generateDailyAttendancePdf,
  generateMonthlyStatementPdf,
} from "../src/lib/pdf-generator";
import { DEFAULT_INSTITUTION_SETTINGS } from "../src/lib/settings";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  ClassRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
} from "../src/lib/types";

const pdfMakeMocks = vi.hoisted(() => {
  const capturedDocDefs: TDocumentDefinitions[] = [];
  let nextBlob: Blob | null = new Blob(["%PDF-1.4\n%mock-pdf\n"], {
    type: "application/pdf",
  });
  let getBlobError: Error | null = null;

  const getBlobSpy = vi.fn((callback: (blob: Blob) => void) => {
    if (getBlobError) throw getBlobError;
    callback(nextBlob as Blob);
  });

  const createPdfSpy = vi.fn((docDef: TDocumentDefinitions) => {
    capturedDocDefs.push(docDef);
    return {
      getBlob: getBlobSpy,
      getBuffer: vi.fn((cb: (buf: Buffer) => void) => cb(Buffer.from("%PDF-1.4\n"))),
    };
  });

  const addVirtualFileSystemSpy = vi.fn();

  return {
    capturedDocDefs,
    createPdfSpy,
    getBlobSpy,
    addVirtualFileSystemSpy,
    setNextBlob(blob: Blob | null) {
      nextBlob = blob;
    },
    setGetBlobError(err: Error | null) {
      getBlobError = err;
    },
    reset() {
      capturedDocDefs.length = 0;
      nextBlob = new Blob(["%PDF-1.4\n%mock-pdf\n"], { type: "application/pdf" });
      getBlobError = null;
      createPdfSpy.mockClear();
      getBlobSpy.mockClear();
      addVirtualFileSystemSpy.mockClear();
    },
  };
});

vi.mock("pdfmake/build/pdfmake", () => {
  const client = {
    createPdf: pdfMakeMocks.createPdfSpy,
    addVirtualFileSystem: pdfMakeMocks.addVirtualFileSystemSpy,
    vfs: {} as Record<string, string>,
  };
  return {
    default: client,
    ...client,
  };
});

vi.mock("pdfmake/build/vfs_fonts", () => {
  const vfs = { "Roboto-Regular.ttf": "AA==" };
  return {
    default: vfs,
    pdfMake: { vfs },
  };
});

const tempDbs: CollegeAttendanceDB[] = [];

function createTempDb(label: string): CollegeAttendanceDB {
  const instance = new CollegeAttendanceDB(
    `audit_${label}_${Math.random().toString(36).slice(2)}`
  );
  tempDbs.push(instance);
  return instance;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  pdfMakeMocks.reset();
  while (tempDbs.length > 0) {
    const dbInst = tempDbs.pop()!;
    try {
      await dbInst.delete();
    } catch {
      // Ignore already-closed test DBs
    }
  }
});

// ---------------------------------------------------------------------------
// Excel & Zip Test Helpers
// ---------------------------------------------------------------------------

function makeWorkbookBytes(
  sheets: Array<{
    name: string;
    aoa: Array<Array<string | number | boolean | null>>;
    hidden?: boolean;
    mutate?: (ws: XLSX.WorkSheet) => void;
  }>,
  bookType: XLSX.BookType = "xlsx"
): Uint8Array {
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Sheets: [] };
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.aoa);
    if (s.mutate) s.mutate(ws);
    XLSX.utils.book_append_sheet(wb, ws, s.name);
    wb.Workbook.Sheets!.push({ Hidden: s.hidden ? 1 : 0 });
  }
  const out = XLSX.write(wb, { type: "array", bookType });
  return new Uint8Array(out);
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c = (c >>> 8) ^ CRC32_TABLE[(c ^ buf[i]!) & 0xff]!;
  }
  return (c ^ -1) >>> 0;
}

function buildDeflatedXlsxFromMutatedXml(
  baseBytes: Uint8Array,
  mutateSheet1Xml: (origXml: string) => string
): Uint8Array {
  const cfb = XLSX.CFB.read(baseBytes, { type: "array" });
  const entries: Array<{ name: string; data: Buffer }> = [];

  for (let i = 0; i < cfb.FileIndex.length; i++) {
    const f = cfb.FileIndex[i]!;
    const full = cfb.FullPaths[i] ?? "";
    if (f.type !== 2) continue;
    const name = full.replace(/^Root Entry\//, "");
    let data = Buffer.from(f.content as Uint8Array);
    if (name === "xl/worksheets/sheet1.xml") {
      const xml = data.toString("utf8");
      data = Buffer.from(mutateSheet1Xml(xml), "utf8");
    }
    entries.push({ name, data });
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const comp = zlib.deflateRawSync(e.data);
    const crc = crc32(e.data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    centralParts.push(cd, nameBuf);

    offset += 30 + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

function makeStudent(overrides: Partial<StudentRecord>): StudentRecord {
  return {
    id: overrides.id ?? "stu-1",
    class_id: overrides.class_id ?? "cls-1",
    roll_no: overrides.roll_no ?? "112A001",
    name: overrides.name ?? "Test Student",
    is_archived: overrides.is_archived ?? false,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    updated_by: "Prof",
  };
}

// ---------------------------------------------------------------------------
// PDF Inspection & Mock Environment Helpers
// ---------------------------------------------------------------------------

function extractCellText(cell: TableCell | undefined): string {
  if (cell === undefined || cell === null) return "";
  if (typeof cell === "string" || typeof cell === "number") return String(cell);
  if (typeof cell === "object" && "text" in cell) {
    const t = (cell as { text?: unknown }).text;
    if (typeof t === "string" || typeof t === "number") return String(t);
    if (Array.isArray(t)) return t.map((x) => extractCellText(x as TableCell)).join("");
  }
  return "";
}

function collectTables(node: unknown, out: Array<{ layout?: unknown; body: TableCell[][] }> = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectTables(item, out);
    return out;
  }
  const obj = node as Record<string, unknown>;
  if (obj.table && typeof obj.table === "object") {
    const tbl = obj.table as { body?: TableCell[][] };
    if (Array.isArray(tbl.body)) {
      out.push({ layout: obj.layout, body: tbl.body });
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") collectTables(val, out);
  }
  return out;
}

function collectTexts(node: unknown, out: string[] = []): string[] {
  if (node === null || node === undefined) return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectTexts(item, out);
    return out;
  }
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if ("text" in obj) {
      collectTexts(obj.text, out);
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k === "text" || k === "images") continue;
      if (v && typeof v === "object") collectTexts(v, out);
    }
  }
  return out;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function blendOverWhite(hex: string, opacity: number): [number, number, number] {
  const [r, g, b] = parseHexRgb(hex);
  return [
    Math.round(255 - opacity * (255 - r)),
    Math.round(255 - opacity * (255 - g)),
    Math.round(255 - opacity * (255 - b)),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(fgHex: string, bgRgb: [number, number, number]): number {
  const l1 = relativeLuminance(parseHexRgb(fgHex));
  const l2 = relativeLuminance(bgRgb);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

interface MockDomElement {
  tagName: string;
  id: string;
  href: string;
  download: string;
  rel: string;
  target: string;
  type: string;
  textContent: string;
  innerHTML: string;
  className: string;
  style: Record<string, string>;
  attributes: Record<string, string>;
  children: MockDomElement[];
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  appendChild: (child: MockDomElement) => MockDomElement;
  removeChild: (child: MockDomElement) => MockDomElement;
  remove: () => void;
  addEventListener: (ev: string, fn: (...args: unknown[]) => void) => void;
  removeEventListener: (ev: string, fn: (...args: unknown[]) => void) => void;
  click: () => void;
  focus: () => void;
  querySelector: (sel: string) => MockDomElement | null;
  querySelectorAll: (sel: string) => MockDomElement[];
}

function setupBrowserEnv(opts: {
  ios?: boolean;
  standalone?: boolean;
  canShare?: boolean;
  shareImpl?: (data?: ShareData) => Promise<void>;
  openImpl?: (url?: string | URL, target?: string) => unknown;
}) {
  const createdElements: MockDomElement[] = [];
  const clickedAnchors: MockDomElement[] = [];
  const bodyChildren: MockDomElement[] = [];
  const locationAssign = vi.fn();
  const windowOpen = vi.fn(opts.openImpl ?? (() => null));

  const createMockElement = (tag: string): MockDomElement => {
    const el: MockDomElement = {
      tagName: tag.toUpperCase(),
      id: "",
      href: "",
      download: "",
      rel: "",
      target: "",
      type: "",
      textContent: "",
      innerHTML: "",
      className: "",
      style: {},
      attributes: {},
      children: [],
      setAttribute(k: string, v: string) {
        el.attributes[k] = v;
        if (k === "id") el.id = v;
        if (k === "href") el.href = v;
        if (k === "download") el.download = v;
        if (k === "target") el.target = v;
      },
      getAttribute(k: string) {
        return el.attributes[k] ?? null;
      },
      appendChild(child: MockDomElement) {
        el.children.push(child);
        return child;
      },
      removeChild(child: MockDomElement) {
        const idx = el.children.indexOf(child);
        if (idx >= 0) el.children.splice(idx, 1);
        return child;
      },
      remove() {
        const idx = bodyChildren.indexOf(el);
        if (idx >= 0) bodyChildren.splice(idx, 1);
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      click: vi.fn(() => {
        if (el.tagName === "A") {
          clickedAnchors.push(el);
        }
      }),
      focus: vi.fn(),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    createdElements.push(el);
    return el;
  };

  const mockBody = {
    appendChild: vi.fn((child: MockDomElement) => {
      bodyChildren.push(child);
      return child;
    }),
    removeChild: vi.fn((child: MockDomElement) => {
      const idx = bodyChildren.indexOf(child);
      if (idx >= 0) bodyChildren.splice(idx, 1);
      return child;
    }),
    contains: vi.fn((child: MockDomElement) => bodyChildren.includes(child)),
  };

  const mockDocument = {
    body: mockBody,
    head: { appendChild: vi.fn(), removeChild: vi.fn() },
    createElement: vi.fn((tag: string) => createMockElement(tag)),
    getElementById: vi.fn(
      (id: string) => bodyChildren.find((el) => el.id === id) ?? null
    ),
    querySelector: vi.fn(() => null),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };

  const mockNavigator: Record<string, unknown> = opts.ios
    ? {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
        platform: "iPhone",
        maxTouchPoints: 5,
        standalone: Boolean(opts.standalone),
      }
    : {
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
        platform: "Win32",
        maxTouchPoints: 0,
      };

  if (opts.canShare !== undefined) {
    mockNavigator.canShare = vi.fn(() => opts.canShare);
  }
  if (opts.shareImpl) {
    mockNavigator.share = vi.fn(opts.shareImpl);
  }

  const mockWindow = {
    open: windowOpen,
    location: { assign: locationAssign },
    matchMedia: vi.fn((q: string) => ({
      matches: Boolean(opts.standalone && q.includes("standalone")),
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
    navigator: mockNavigator,
    document: mockDocument,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };

  vi.stubGlobal("window", mockWindow);
  vi.stubGlobal("navigator", mockNavigator);
  vi.stubGlobal("document", mockDocument);

  const createObjectUrlSpy = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:https://mtc-app.local/mock-pdf-1");
  const revokeObjectUrlSpy = vi
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(() => {});

  return {
    locationAssign,
    windowOpen,
    createObjectUrlSpy,
    revokeObjectUrlSpy,
    createdElements,
    clickedAnchors,
    bodyChildren,
    mockNavigator,
  };
}

// ===========================================================================
// 1. M17 — Excel Import Security & Edge Cases
// ===========================================================================

describe("M17: Excel Import Security, DoS Guards & Normalization", () => {
  it("neutralizes or rejects CWE-1236 formula-injection strings in roll_no and name without corrupting legitimate hyphenated values", async () => {
    const bytes = makeWorkbookBytes([
      {
        name: "Injection",
        aoa: [
          ["Roll No", "Student Name"],
          ["=1+1", "Formula Roll"],
          ["112A001", '=HYPERLINK("https://evil.test","Click")'],
          ["112A002", "+cmd|'/C calc'!A0"],
          ["112A003", "-2+3"],
          ["112A004", "@SUM(1+1)*cmd|'/C calc'!A0"],
          ["112A005", "\t=1+1"],
          ["112A006", "\r+1+1"],
          ["112A007", "  \u00A0=cmd|'/C calc'!A0"],
          ["112A008", "\u202E=1+1"],
          // Legitimate hyphenated/numeric college values that MUST stay valid & uncorrupted
          ["CS-101", "Alem-Ao"],
          ["2026-01", "Jean-Luc Picard"],
          ["00123", "Priya Sharma"],
        ],
      },
    ]);

    const wb = await parseExcelWorkbook(bytes, "injection.xlsx");
    const sheet = wb.sheets[0]!;
    const mapping = detectSheetMapping(sheet);
    const { rows } = validateExcelStudentRows({
      sheet,
      ...mapping,
      existingActiveStudentsInClass: [],
    });

    // Also test direct ParsedExcelSheet rows containing leading tab/CR/plus/minus
    const directSheet: ParsedExcelSheet = {
      name: "Direct",
      columnCount: 2,
      maxColIndex: 1,
      isHidden: false,
      rows: [
        {
          excelRowNumber: 1,
          cells: [
            { text: "Roll No", isFormulaError: false },
            { text: "Student Name", isFormulaError: false },
          ],
        },
        {
          excelRowNumber: 2,
          cells: [
            { text: "\t=2+2", isFormulaError: false },
            { text: "Tab Formula", isFormulaError: false },
          ],
        },
        {
          excelRowNumber: 3,
          cells: [
            { text: "112B001", isFormulaError: false },
            { text: "  -SUM(A1:A2)", isFormulaError: false },
          ],
        },
      ],
    };
    const directValidation = validateExcelStudentRows({
      sheet: directSheet,
      headerRowNumber: 1,
      rollColIndex: 0,
      nameColIndex: 1,
      existingActiveStudentsInClass: [],
    });

    const dangerousPrefixRe =
      /^(?:[\s\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF])*[=+\-@\t\r]/;

    const allRows = [...rows, ...directValidation.rows];
    const dangerousValid = allRows.filter(
      (r) =>
        r.status === "valid" &&
        (dangerousPrefixRe.test(r.roll_no) || dangerousPrefixRe.test(r.name))
    );
    expect(dangerousValid).toEqual([]);

    // Legitimate hyphenated & numeric roll numbers / names MUST stay valid and uncorrupted
    const legit = rows.filter((r) =>
      ["CS-101", "2026-01", "00123"].includes(r.roll_no)
    );
    expect(legit).toHaveLength(3);
    expect(legit.map((r) => ({ roll: r.roll_no, name: r.name, status: r.status }))).toEqual([
      { roll: "CS-101", name: "Alem-Ao", status: "valid" },
      { roll: "2026-01", name: "Jean-Luc Picard", status: "valid" },
      { roll: "00123", name: "Priya Sharma", status: "valid" },
    ]);
  });

  it("rejects ZIP decompression-bomb .xlsx workbooks with tiny compressed size but huge inflated XML", async () => {
    const baseBytes = makeWorkbookBytes([
      {
        name: "S1",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Normal Row"],
        ],
      },
    ]);
    // 60 MiB of spaces inside an XML comment compresses to ~65 KB (~940:1 ratio)
    const pad = " ".repeat(60 * 1024 * 1024);
    const bombBytes = buildDeflatedXlsxFromMutatedXml(baseBytes, (xml) =>
      xml.replace("<sheetData>", `<!--${pad}--><sheetData>`)
    );
    expect(bombBytes.byteLength).toBeLessThan(200 * 1024);

    await expect(parseExcelWorkbook(bombBytes, "bomb.xlsx")).rejects.toBeInstanceOf(
      ExcelImportError
    );
  });

  it("bounds or rejects workbooks with huge worksheet counts (120 sheets)", async () => {
    const manySheets = Array.from({ length: 120 }, (_, idx) => ({
      name: `Sheet${idx + 1}`,
      aoa: [
        ["Roll No", "Student Name"],
        [`112A${String(idx + 1).padStart(3, "0")}`, `Student ${idx + 1}`],
      ],
    }));
    const bytes = makeWorkbookBytes(manySheets);

    let result: Awaited<ReturnType<typeof parseExcelWorkbook>> | null = null;
    let caught: unknown = null;
    try {
      result = await parseExcelWorkbook(bytes, "many-sheets.xlsx");
    } catch (err) {
      caught = err;
    }

    if (caught) {
      expect(caught).toBeInstanceOf(ExcelImportError);
    } else {
      expect(result).not.toBeNull();
      expect(result!.sheets.length).toBeLessThan(120);
      expect(result!.warnings.length).toBeGreaterThan(0);
    }
  });

  it("bounds or warns/rejects excessive worksheet !merges (25,000 mergeCell entries) instead of accepting silently", async () => {
    const baseBytes = makeWorkbookBytes([
      {
        name: "S1",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Alem Jamir"],
        ],
      },
    ]);
    const merges = Array.from(
      { length: 25_000 },
      (_, i) => `<mergeCell ref="A${i + 10}:B${i + 10}"/>`
    ).join("");
    const manyMergesBytes = buildDeflatedXlsxFromMutatedXml(baseBytes, (xml) =>
      xml.replace(
        "</worksheet>",
        `<mergeCells count="25000">${merges}</mergeCells></worksheet>`
      )
    );

    let result: Awaited<ReturnType<typeof parseExcelWorkbook>> | null = null;
    let caught: unknown = null;
    try {
      result = await parseExcelWorkbook(manyMergesBytes, "many-merges.xlsx");
    } catch (err) {
      caught = err;
    }

    if (caught) {
      expect(caught).toBeInstanceOf(ExcelImportError);
    } else {
      expect(result).not.toBeNull();
      expect(result!.warnings.length).toBeGreaterThan(0);
    }
  });

  it("bounds huge sparse !ref (A1:XFD1048576) cleanly without hanging or exceeding MAX_EXCEL_COLS", async () => {
    const baseBytes = makeWorkbookBytes([
      {
        name: "SparseRef",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Alem Jamir"],
        ],
      },
    ]);
    const sparseZip = buildDeflatedXlsxFromMutatedXml(baseBytes, (xml) =>
      xml.replace(/<dimension ref="[^"]*"\/>/, '<dimension ref="A1:XFD1048576"/>')
    );

    const t0 = Date.now();
    const wb = await parseExcelWorkbook(sparseZip, "sparse-ref.xlsx");
    const elapsedMs = Date.now() - t0;

    expect(elapsedMs).toBeLessThan(3000);
    expect(wb.sheets[0]!.columnCount).toBeLessThanOrEqual(MAX_EXCEL_COLS);
    expect(wb.sheets[0]!.rows).toHaveLength(2);
  });

  it("strips control characters and bidi override characters (\\u202E, \\u2066-\\u2069, \\u200F, \\x00-\\x1F, \\x7F) during import", async () => {
    const rawSheet: ParsedExcelSheet = {
      name: "BidiControl",
      columnCount: 2,
      maxColIndex: 1,
      isHidden: false,
      rows: [
        {
          excelRowNumber: 1,
          cells: [
            { text: "Roll No", isFormulaError: false },
            { text: "Student Name", isFormulaError: false },
          ],
        },
        {
          excelRowNumber: 2,
          cells: [
            { text: " 112A\u202E001\x00\x07\u200B ", isFormulaError: false },
            { text: "Alem \u202EJamir\x1B\x7F\u200F", isFormulaError: false },
          ],
        },
        {
          excelRowNumber: 3,
          cells: [
            { text: "112A\u2066002\u2069", isFormulaError: false },
            { text: "Kezia\u00A0\u00A0Ao\u000B", isFormulaError: false },
          ],
        },
      ],
    };

    const { rows, summary } = validateExcelStudentRows({
      sheet: rawSheet,
      headerRowNumber: 1,
      rollColIndex: 0,
      nameColIndex: 1,
      existingActiveStudentsInClass: [],
    });

    expect(summary.valid).toBe(2);
    expect(rows[0]!.roll_no).toBe("112A001");
    expect(rows[0]!.name).toBe("Alem Jamir");
    expect(rows[1]!.roll_no).toBe("112A002");
    expect(rows[1]!.name).toBe("Kezia Ao");
    for (const r of rows) {
      expect(r.roll_no).not.toMatch(/[\x00-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/);
      expect(r.name).not.toMatch(/[\x00-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/);
    }
  });

  it("maintains duplicate detection parity between preview (validateExcelStudentRows) and commit (bulkImportStudents) across messy whitespace/NBSP/zero-width rolls", async () => {
    const db = createTempDb("dup_parity");
    const classId = "cls-dup-parity";

    const existingStudents: StudentRecord[] = [
      makeStudent({ id: "ex-1", class_id: classId, roll_no: "CS  01", name: "Existing Double Space" }),
      makeStudent({ id: "ex-2", class_id: classId, roll_no: "112A\u00A0002", name: "Existing NBSP" }),
      makeStudent({ id: "ex-3", class_id: classId, roll_no: "112A\u200B003", name: "Existing ZWSP" }),
    ];
    await db.students.bulkPut(existingStudents);

    const bytes = makeWorkbookBytes([
      {
        name: "Roster",
        aoa: [
          ["Roll No", "Student Name"],
          ["CS 01", "Incoming Single Space"],
          ["112A 002", "Incoming Space For NBSP"],
          ["112A003", "Incoming Clean For ZWSP"],
          ["BT 09", "Batch First"],
          ["BT  09", "Batch Double Space Dup"],
          ["112A004", "Truly New Student"],
        ],
      },
    ]);

    const wb = await parseExcelWorkbook(bytes, "dup-parity.xlsx");
    const sheet = wb.sheets[0]!;
    const mapping = detectSheetMapping(sheet);

    const { rows, summary } = validateExcelStudentRows({
      sheet,
      ...mapping,
      existingActiveStudentsInClass: existingStudents,
    });

    expect(summary).toEqual({
      total: 6,
      valid: 2,
      duplicateExisting: 3,
      duplicateBatch: 1,
      invalid: 0,
    });
    expect(rows[0]!.status).toBe("duplicate_existing");
    expect(rows[1]!.status).toBe("duplicate_existing");
    expect(rows[2]!.status).toBe("duplicate_existing");
    expect(rows[3]!.status).toBe("valid");
    expect(rows[4]!.status).toBe("duplicate_batch");
    expect(rows[5]!.status).toBe("valid");

    // Commit parity: even if bulkImportStudents receives messy spacing variants,
    // it must reject duplicates consistently with preview and only insert new rolls.
    const committed = await bulkImportStudents(
      {
        class_id: classId,
        rows: [
          { roll_no: "CS 01", name: "Incoming Single Space" },
          { roll_no: "112A 002", name: "Incoming Space For NBSP" },
          { roll_no: "112A003", name: "Incoming Clean For ZWSP" },
          { roll_no: "112A004", name: "Truly New Student" },
        ],
        faculty_name: "Prof Test",
      },
      db
    );
    expect(committed.map((s) => s.roll_no)).toEqual(["112A004"]);
  });

  it("detects column headers located beyond row 20 (e.g., row 25 after institutional preamble rows)", async () => {
    const aoa: Array<Array<string | number>> = [];
    for (let i = 1; i <= 24; i++) {
      aoa.push([`Institutional Preamble Line ${i}`]);
    }
    aoa.push(["Sl. No.", "Roll No", "Student Name"]);
    aoa.push([1, "112A001", "Alem Jamir"]);
    aoa.push([2, "112A002", "Kezia Ao"]);

    const bytes = makeWorkbookBytes([{ name: "DeepHeader", aoa }]);
    const wb = await parseExcelWorkbook(bytes, "deep-header.xlsx");
    const sheet = wb.sheets[0]!;
    const mapping = detectSheetMapping(sheet);

    expect(mapping).toEqual({
      headerRowNumber: 25,
      rollColIndex: 1,
      nameColIndex: 2,
      confidence: "high",
    });

    const { rows, summary } = validateExcelStudentRows({
      sheet,
      ...mapping,
      existingActiveStudentsInClass: [],
    });
    expect(summary.valid).toBe(2);
    expect(rows.map((r) => r.roll_no)).toEqual(["112A001", "112A002"]);
  });
});

// ===========================================================================
// 2. M18 & Low PDF Bugs + H14 Delivery (src/lib/pdf-generator.ts)
// ===========================================================================

describe("M18 & Low PDF DocDef / Metadata / Contrast Bugs (mocked pdfmake)", () => {
  beforeEach(() => {
    pdfMakeMocks.reset();
  });

  const sem3: SemesterRecord = {
    id: "sem-3",
    name: "Sem III",
    sort_order: 1,
    is_archived: false,
    created_at: "",
    updated_at: "",
    updated_by: "Admin",
  };
  const sem5: SemesterRecord = {
    id: "sem-5",
    name: "Sem V",
    sort_order: 2,
    is_archived: false,
    created_at: "",
    updated_at: "",
    updated_by: "Admin",
  };
  const clsBa3: ClassRecord = {
    id: "cls-ba3",
    semester_id: "sem-3",
    name: "B.A Sem III",
    sort_order: 1,
    is_archived: false,
    created_at: "",
    updated_at: "",
    updated_by: "Admin",
  };
  const clsBcom5: ClassRecord = {
    id: "cls-bcom5",
    semester_id: "sem-5",
    name: "B.Com Sem V",
    sort_order: 2,
    is_archived: false,
    created_at: "",
    updated_at: "",
    updated_by: "Admin",
  };
  const periods: PeriodRecord[] = [
    { id: "p1", name: "P1", time_label: "09:00–09:50", sort_order: 1, is_archived: false, created_at: "", updated_at: "", updated_by: "Admin" },
    { id: "p2", name: "P2", time_label: "10:00–10:50", sort_order: 2, is_archived: false, created_at: "", updated_at: "", updated_by: "Admin" },
    { id: "p3", name: "P3", time_label: "11:00–11:50", sort_order: 3, is_archived: false, created_at: "", updated_at: "", updated_by: "Admin" },
  ];
  const subjects: SubjectRecord[] = [
    { id: "sub-eco", semester_id: "sem-3", class_id: "cls-ba3", name: "Economics", code: "ECO-301", is_elective: false, elective_student_ids: [], sort_order: 1, is_archived: false, created_at: "", updated_at: "", updated_by: "Admin" },
    { id: "sub-his", semester_id: "sem-3", class_id: "cls-ba3", name: "History Elective", code: "HIS-301E", is_elective: true, elective_student_ids: [], sort_order: 2, is_archived: false, created_at: "", updated_at: "", updated_by: "Admin" },
    { id: "sub-com", semester_id: "sem-5", class_id: "cls-bcom5", name: "Accounting", code: "COM-501", is_elective: false, elective_student_ids: [], sort_order: 3, is_archived: false, created_at: "", updated_at: "", updated_by: "Admin" },
  ];

  it("Daily Absentees PDF reports unique absent/on-leave student count (not inflated period-row count) and preserves actorName", async () => {
    const env = setupBrowserEnv({ ios: false });
    const stu1 = makeStudent({ id: "stu-1", class_id: "cls-ba3", roll_no: "112A001", name: "Alem Jamir" });
    const stu2 = makeStudent({ id: "stu-2", class_id: "cls-ba3", roll_no: "112A002", name: "Kezia Ao" });
    const stu3 = makeStudent({ id: "stu-3", class_id: "cls-ba3", roll_no: "112A003", name: "Bendang Lotha" });

    const sessions: AttendanceSessionRecord[] = [
      { id: "s1", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-eco", period_id: "p1", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "s2", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-his", period_id: "p2", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "s3", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-eco", period_id: "p3", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
    ];
    // stu-1 is Absent in 3 periods (3 items, 1 unique); stu-2 is Absent in 1 period (total 4 items, 2 unique);
    // stu-3 is On Leave in 2 periods (2 items, 1 unique).
    const records: AttendanceRecord[] = [
      { id: "r1", session_id: "s1", student_id: "stu-1", status: "A", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "r2", session_id: "s2", student_id: "stu-1", status: "A", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "r3", session_id: "s3", student_id: "stu-1", status: "A", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "r4", session_id: "s1", student_id: "stu-2", status: "A", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "r5", session_id: "s1", student_id: "stu-3", status: "L", note: "NSS", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "r6", session_id: "s2", student_id: "stu-3", status: "L", note: "NSS", updated_at: "", updated_by: "Dr. M. Lotha" },
    ];

    const report = buildDailyAbsenteesReport({
      mode: "period",
      sessions,
      records,
      students: [stu1, stu2, stu3],
      classes: [clsBa3],
      subjects,
      periods,
      semesters: [sem3],
    });
    expect(report.absentItems).toHaveLength(4);
    expect(report.leaveItems).toHaveLength(2);

    await generateDailyAbsenteesPdf({
      date: "2026-12-15",
      mode: "period",
      scopeLabel: "All Semesters • All Classes • All Periods (Period-wise)",
      settings: { ...DEFAULT_INSTITUTION_SETTINGS, faculty_name: "Dr. T. Jamir" },
      absentItems: report.absentItems,
      leaveItems: report.leaveItems,
    });

    expect(pdfMakeMocks.createPdfSpy).toHaveBeenCalledTimes(1);
    const docDef = pdfMakeMocks.capturedDocDefs[0]!;
    const tables = collectTables(docDef.content);
    const metaTable = tables[0]!;
    const metaFlat = metaTable.body.flat().map(extractCellText);

    const absentIdx = metaFlat.indexOf("Absent (A)");
    const leaveIdx = metaFlat.indexOf("On Leave (L)");
    const facultyIdx = metaFlat.indexOf("Faculty");

    expect(absentIdx).toBeGreaterThanOrEqual(0);
    expect(leaveIdx).toBeGreaterThanOrEqual(0);
    expect(facultyIdx).toBeGreaterThanOrEqual(0);

    // Unique student counts: 2 absent (NOT 4), 1 on leave (NOT 2)
    expect(metaFlat[absentIdx + 1]).toMatch(/^2\b/);
    expect(metaFlat[absentIdx + 1]).not.toBe("4");
    expect(metaFlat[leaveIdx + 1]).toMatch(/^1\b/);
    expect(metaFlat[leaveIdx + 1]).not.toBe("2");
    expect(metaFlat[facultyIdx + 1]).toBe("Dr. T. Jamir");

    const allTexts = collectTexts(docDef.content);
    const absentHeading = allTexts.find((t) => /^ABSENT \(A\)/i.test(t)) ?? "";
    const leaveHeading = allTexts.find((t) => /^ON LEAVE/i.test(t)) ?? "";
    expect(absentHeading).toMatch(/^ABSENT \(A\)\s*—\s*2\b/i);
    expect(absentHeading).not.toMatch(/^ABSENT \(A\)\s*—\s*4\b/i);
    expect(leaveHeading).toMatch(/^ON LEAVE.*—\s*1\b/i);
    expect(leaveHeading).not.toMatch(/^ON LEAVE.*—\s*2\b/i);
    expect(env.clickedAnchors[0]?.download).toBe("daily-absentees-period-2026-12-15.pdf");
  });

  it("Daily Register PDF period-wise & date-wise modes display accurate Semester, unique Class/Period counts, and multi-faculty metadata", () => {
    const stu1 = makeStudent({ id: "stu-1", class_id: "cls-ba3", roll_no: "112A001", name: "Alem Jamir" });
    const stu2 = makeStudent({ id: "stu-2", class_id: "cls-bcom5", roll_no: "501", name: "Bina Rai" });

    // Period-wise: 3 sessions in P1 across 2 semesters (Sem III & Sem V), 2 distinct classes (2 parallel electives in cls-ba3), and 2 distinct faculty
    const periodWiseDoc = buildDailyAttendanceDocDef({
      mode: "period-wise",
      date: "2026-12-15",
      settings: { ...DEFAULT_INSTITUTION_SETTINGS, faculty_name: "Exporter Prof" },
      semester: sem3, // UI dropdown value should not misrepresent multi-semester period-wise output
      period: periods[0]!,
      sessions: [
        {
          session: { id: "s1", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-eco", period_id: "p1", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
          className: clsBa3.name,
          semesterName: sem3.name,
          subjectName: "Economics",
          subjectCode: "ECO-301",
          periodName: "P1",
          periodTimeLabel: "09:00–09:50",
          rows: [{ student: stu1, status: "P" }],
        },
        {
          session: { id: "s2", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-his", period_id: "p1", faculty_name: "Prof. K. Ao", is_archived: false, created_at: "", updated_at: "", updated_by: "Prof. K. Ao" },
          className: clsBa3.name,
          semesterName: sem3.name,
          subjectName: "History Elective",
          subjectCode: "HIS-301E",
          periodName: "P1",
          periodTimeLabel: "09:00–09:50",
          rows: [{ student: stu1, status: "P" }],
        },
        {
          session: { id: "s3", date: "2026-12-15", semester_id: "sem-5", class_id: "cls-bcom5", subject_id: "sub-com", period_id: "p1", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
          className: clsBcom5.name,
          semesterName: sem5.name,
          subjectName: "Accounting",
          subjectCode: "COM-501",
          periodName: "P1",
          periodTimeLabel: "09:00–09:50",
          rows: [{ student: stu2, status: "A" }],
        },
      ],
    });

    const pwMetaFlat = collectTables(periodWiseDoc.content)[0]!.body.flat().map(extractCellText);
    const pwSemVal = pwMetaFlat[pwMetaFlat.indexOf("Semester") + 1]!;
    const pwClassVal = pwMetaFlat[pwMetaFlat.indexOf("Class") + 1]!;
    const pwFacultyVal = pwMetaFlat[pwMetaFlat.indexOf("Faculty") + 1]!;

    // Must not claim only "Sem III" when both Sem III and Sem V are in the export
    expect(pwSemVal).not.toBe("Sem III");
    // Must count 2 distinct classes, NOT 3 sessions as "3 Classes"
    expect(pwClassVal).toMatch(/\b2\s+Classes\b/i);
    expect(pwClassVal).not.toMatch(/^3\s+Classes$/i);
    // Must reflect both faculty / multiple faculty, NOT only first session's "Dr. M. Lotha"
    expect(pwFacultyVal).not.toBe("Dr. M. Lotha");
    expect(
      pwFacultyVal.includes("Prof. K. Ao") || /multiple|2\s+faculty/i.test(pwFacultyVal)
    ).toBe(true);

    // Date-wise: 2 parallel elective sessions in the SAME period P1 -> must report 1 Period, not "2 Periods"
    const dateWiseDoc = buildDailyAttendanceDocDef({
      mode: "date-wise",
      date: "2026-12-15",
      settings: { ...DEFAULT_INSTITUTION_SETTINGS, faculty_name: "Dr. T. Jamir" },
      semester: sem3,
      classItem: clsBa3,
      sessions: [
        {
          session: { id: "s4", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-eco", period_id: "p1", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
          className: clsBa3.name,
          semesterName: sem3.name,
          subjectName: "Economics",
          subjectCode: "ECO-301",
          periodName: "P1",
          rows: [{ student: stu1, status: "P" }],
        },
        {
          session: { id: "s5", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-his", period_id: "p1", faculty_name: "Prof. K. Ao", is_archived: false, created_at: "", updated_at: "", updated_by: "Prof. K. Ao" },
          className: clsBa3.name,
          semesterName: sem3.name,
          subjectName: "History Elective",
          subjectCode: "HIS-301E",
          periodName: "P1",
          rows: [{ student: stu1, status: "P" }],
        },
      ],
    });
    const dwMetaFlat = collectTables(dateWiseDoc.content)[0]!.body.flat().map(extractCellText);
    const dwPeriodVal = dwMetaFlat[dwMetaFlat.indexOf("Period") + 1]!;
    expect(dwPeriodVal).not.toBe("2 Periods");

    // Fallback to settings.faculty_name (actorName) when session.faculty_name is blank
    const blankFacDoc = buildDailyAttendanceDocDef({
      mode: "class-wise",
      date: "2026-12-15",
      settings: { ...DEFAULT_INSTITUTION_SETTINGS, faculty_name: "Dr. T. Jamir" },
      semester: sem3,
      classItem: clsBa3,
      subject: subjects[0]!,
      period: periods[0]!,
      sessions: [
        {
          session: { id: "s6", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-eco", period_id: "p1", faculty_name: "", is_archived: false, created_at: "", updated_at: "", updated_by: "" },
          className: clsBa3.name,
          semesterName: sem3.name,
          subjectName: "Economics",
          subjectCode: "ECO-301",
          periodName: "P1",
          rows: [{ student: stu1, status: "P" }],
        },
      ],
    });
    const bfMetaFlat = collectTables(blankFacDoc.content)[0]!.body.flat().map(extractCellText);
    expect(bfMetaFlat[bfMetaFlat.indexOf("Faculty") + 1]).toBe("Dr. T. Jamir");
  });

  it("Daily Register PDF displays '—' (not '0.0%') when held === 0 and preserves archived student Leave remarks", () => {
    const archivedLeaveNoteStu = makeStudent({
      id: "stu-arch-1",
      roll_no: "112A001",
      name: "Archived With Note",
      is_archived: true,
    });
    const archivedLeaveBareStu = makeStudent({
      id: "stu-arch-2",
      roll_no: "112A002",
      name: "Archived Bare Leave",
      is_archived: true,
    });
    const archivedPresentStu = makeStudent({
      id: "stu-arch-3",
      roll_no: "112A003",
      name: "Archived Present",
      is_archived: true,
    });

    const docWithArchived = buildDailyAttendanceDocDef({
      mode: "class-wise",
      date: "2026-12-15",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semester: sem3,
      classItem: clsBa3,
      subject: subjects[0]!,
      period: periods[0]!,
      sessions: [
        {
          session: { id: "s-arch", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-eco", period_id: "p1", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
          className: clsBa3.name,
          semesterName: sem3.name,
          subjectName: "Economics",
          subjectCode: "ECO-301",
          periodName: "P1",
          rows: [
            { student: archivedLeaveNoteStu, status: "L", note: "Medical Leave" },
            { student: archivedLeaveBareStu, status: "L", note: "" },
            { student: archivedPresentStu, status: "P", note: "" },
          ],
        },
      ],
    });

    const archTables = collectTables(docWithArchived.content);
    const registerBody = archTables[1]!.body;
    const row1Remark = extractCellText(registerBody[1]![4]);
    const row2Remark = extractCellText(registerBody[2]![4]);
    const row3Remark = extractCellText(registerBody[3]![4]);

    expect(row1Remark).toContain("Archived");
    expect(row1Remark).toContain("Medical Leave");
    expect(row1Remark).toContain("Counted Present");

    expect(row2Remark).toContain("Archived");
    expect(row2Remark).toContain("Counted Present");

    expect(row3Remark).toContain("Archived student");

    // Zero-held session tally must render "—" rather than "0.0%"
    const zeroHeldDoc = buildDailyAttendanceDocDef({
      mode: "class-wise",
      date: "2026-12-15",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semester: sem3,
      classItem: clsBa3,
      subject: subjects[0]!,
      period: periods[0]!,
      sessions: [
        {
          session: { id: "s-zero", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-ba3", subject_id: "sub-eco", period_id: "p1", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
          className: clsBa3.name,
          semesterName: sem3.name,
          subjectName: "Economics",
          subjectCode: "ECO-301",
          periodName: "P1",
          rows: [],
        },
      ],
    });
    const zeroSerialized = JSON.stringify(zeroHeldDoc.content);
    expect(zeroSerialized).toContain("Attendance: —");
    expect(zeroSerialized).not.toContain("0.0%");
  });

  it("handles non-ASCII class & student names without producing an empty filename slug", async () => {
    const env = setupBrowserEnv({ ios: false });
    const nonAsciiStudent = makeStudent({
      id: "stu-nonascii",
      class_id: "cls-nonascii",
      roll_no: "112A001",
      name: "प्रिया शर्मा",
    });
    const nonAsciiClass: ClassRecord = {
      ...clsBa3,
      id: "cls-nonascii",
      name: "बी.ए. प्रथम वर्ष",
    };

    await generateDailyAttendancePdf({
      mode: "class-wise",
      date: "2026-12-15",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semester: sem3,
      classItem: nonAsciiClass,
      subject: subjects[0]!,
      period: periods[0]!,
      sessions: [
        {
          session: { id: "s-na", date: "2026-12-15", semester_id: "sem-3", class_id: "cls-nonascii", subject_id: "sub-eco", period_id: "p1", faculty_name: "Dr. M. Lotha", is_archived: false, created_at: "", updated_at: "", updated_by: "Dr. M. Lotha" },
          className: nonAsciiClass.name,
          semesterName: sem3.name,
          subjectName: "Economics",
          subjectCode: "ECO-301",
          periodName: "P1",
          rows: [{ student: nonAsciiStudent, status: "P" }],
        },
      ],
    });

    await generateMonthlyStatementPdf({
      month: "2026-12",
      mode: "class-wise",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: sem3.name,
      className: "日本語クラス",
      isLocked: false,
      rows: [],
      sessions: [],
    });

    const dailyFilename = env.clickedAnchors[0]?.download ?? "";
    const monthlyFilename = env.clickedAnchors[1]?.download ?? "";

    expect(dailyFilename).not.toContain("--");
    expect(dailyFilename).toMatch(/^daily-register-.+-2026-12-15\.pdf$/);
    const dailySlug = dailyFilename
      .replace(/^daily-register-/, "")
      .replace(/-2026-12-15\.pdf$/, "");
    expect(dailySlug.trim().length).toBeGreaterThan(0);

    expect(monthlyFilename).not.toContain("--");
    expect(monthlyFilename).toMatch(/^monthly-attendance-.+-2026-12\.pdf$/);
    const monthlySlug = monthlyFilename
      .replace(/^monthly-attendance-/, "")
      .replace(/-2026-12\.pdf$/, "");
    expect(monthlySlug.trim().length).toBeGreaterThan(0);

    // Non-ASCII names are preserved intact in generated docDefinition
    const dailyDocJson = JSON.stringify(pdfMakeMocks.capturedDocDefs[0]);
    expect(dailyDocJson).toContain("प्रिया शर्मा");
    expect(dailyDocJson).toContain("बी.ए. प्रथम वर्ष");
  });

  it("Monthly Consolidation PDF uses high-contrast #FDECEC tint (not #CFD9E6 / #E2E8F0) on <75% shortage rows and absent cells, with exact Leave=Present math", () => {
    const stuHealthy = makeStudent({
      id: "stu-ok",
      class_id: "cls-ba3",
      roll_no: "112A001",
      name: "Healthy Via Leave",
    });
    const stuShortage = makeStudent({
      id: "stu-short",
      class_id: "cls-ba3",
      roll_no: "112A002",
      name: "Shortage Student",
    });

    const monthSessions: AttendanceSessionRecord[] = Array.from({ length: 5 }, (_, idx) => ({
      id: `ms-${idx + 1}`,
      date: `2026-12-0${idx + 1}`,
      semester_id: "sem-3",
      class_id: "cls-ba3",
      subject_id: "sub-eco",
      period_id: "p1",
      faculty_name: "Dr. M. Lotha",
      is_archived: false,
      created_at: "",
      updated_at: "",
      updated_by: "Dr. M. Lotha",
    }));

    // stuHealthy: 3 P + 1 L + 1 A -> attended 4 / 5 = 80.0% (>= 75% because Leave = Present)
    // stuShortage: 2 P + 1 L + 2 A -> attended 3 / 5 = 60.0% (< 75% shortage)
    const monthRecords: AttendanceRecord[] = [
      ...(["P", "P", "P", "L", "A"] as const).map((status, idx) => ({
        id: `ms-${idx + 1}__stu-ok`,
        session_id: `ms-${idx + 1}`,
        student_id: "stu-ok",
        status,
        updated_at: "",
        updated_by: "Dr. M. Lotha",
      })),
      ...(["P", "P", "L", "A", "A"] as const).map((status, idx) => ({
        id: `ms-${idx + 1}__stu-short`,
        session_id: `ms-${idx + 1}`,
        student_id: "stu-short",
        status,
        updated_at: "",
        updated_by: "Dr. M. Lotha",
      })),
    ];

    const summaryRows = buildMonthlyConsolidation({
      students: [stuHealthy, stuShortage],
      classId: "cls-ba3",
      sessions: monthSessions,
      records: monthRecords,
    });

    expect(summaryRows[0]).toMatchObject({
      held: 5,
      present: 3,
      leave: 1,
      absent: 1,
      attended: 4,
      percentage: 80,
      isShortage: false,
    });
    expect(summaryRows[1]).toMatchObject({
      held: 5,
      present: 2,
      leave: 1,
      absent: 2,
      attended: 3,
      percentage: 60,
      isShortage: true,
    });

    const subjectWiseDoc = buildMonthlyStatementDocDef({
      month: "2026-12",
      mode: "subject-wise",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: sem3.name,
      className: clsBa3.name,
      subjectName: "Economics",
      isLocked: false,
      rows: summaryRows,
      sessions: monthSessions.map((s, i) => ({
        session: s,
        dateLabel: `${i + 1} Dec`,
        periodLabel: "P1",
        subjectCode: "ECO-301",
      })),
    });

    // Ensure no cell anywhere uses #CFD9E6 or #E2E8F0
    const docJson = JSON.stringify(subjectWiseDoc);
    expect(docJson.toUpperCase()).not.toContain("#CFD9E6");
    expect(docJson.toUpperCase()).not.toContain("#E2E8F0");

    const tables = collectTables(subjectWiseDoc.content);
    const gridTable = tables[1]!;
    const layout = gridTable.layout as { fillOpacity?: () => number } | undefined;
    const fillOpacity =
      typeof layout?.fillOpacity === "function" ? layout.fillOpacity() : 1;

    const shortageRowCells = gridTable.body[2]! as Array<Record<string, unknown>>;
    // Verify <75% row background blends to #FDECEC family and every "A" cell meets >= 4.5:1 WCAG AA contrast
    for (const cell of shortageRowCells) {
      const fill = typeof cell.fillColor === "string" ? cell.fillColor : "#FFFFFF";
      const blended = blendOverWhite(fill, fillOpacity);
      // Light red tint: R > G && R > B (e.g., #FCDFDF @ 0.6 => #FDECEC)
      expect(blended[0]).toBeGreaterThan(blended[1]);
      expect(blended[0]).toBeGreaterThan(blended[2]);
      if (cell.text === "A" || cell.color === "#C93636") {
        expect(contrastRatio("#C93636", blended)).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Even on the healthy student's row, the single "A" cell must meet >= 4.5:1 contrast with #C93636
    const healthyRowCells = gridTable.body[1]! as Array<Record<string, unknown>>;
    const healthyAbsentCells = healthyRowCells.filter((c) => c.text === "A");
    expect(healthyAbsentCells).toHaveLength(1);
    for (const cell of healthyAbsentCells) {
      const fill = typeof cell.fillColor === "string" ? cell.fillColor : "#FFFFFF";
      const blended = blendOverWhite(fill, fillOpacity);
      expect(contrastRatio("#C93636", blended)).toBeGreaterThanOrEqual(4.5);
    }

    // Verify class-wise monthly math & shortage highlighting too
    const classWiseDoc = buildMonthlyStatementDocDef({
      month: "2026-12",
      mode: "class-wise",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: sem3.name,
      className: clsBa3.name,
      isLocked: true,
      lockedBy: "Dr. M. Lotha",
      rows: summaryRows,
      sessions: monthSessions.map((s, i) => ({
        session: s,
        dateLabel: `${i + 1} Dec`,
        periodLabel: "P1",
        subjectCode: "ECO-301",
      })),
    });
    const cwJson = JSON.stringify(classWiseDoc.content);
    expect(cwJson).toContain("80.0%");
    expect(cwJson).toContain("60.0%");
    expect(cwJson).toContain("70.0%"); // Aggregate (5P+2L)/10 = 70.0%
    expect(cwJson).toContain("SHORTAGE (<75%)");
    expect(cwJson).not.toContain("Healthy Via Leave (80.0%");
    expect(cwJson).toContain("112A002 — Shortage Student (60.0%, 3/5)");
  });
});

describe("H14: PDF Delivery & Standalone iOS PWA Fallback", () => {
  beforeEach(() => {
    pdfMakeMocks.reset();
  });

  const absenteesInput = {
    date: "2026-12-15",
    mode: "class" as const,
    scopeLabel: "All Classes",
    settings: DEFAULT_INSTITUTION_SETTINGS,
    absentItems: [],
    leaveItems: [],
  };

  it("does NOT call window.location.assign(blobUrl) in standalone iOS PWA when navigator.share is unavailable and window.open is blocked", async () => {
    const env = setupBrowserEnv({
      ios: true,
      standalone: true,
      canShare: false,
      openImpl: () => null,
    });

    await generateDailyAbsenteesPdf(absenteesInput);

    expect(pdfMakeMocks.createPdfSpy).toHaveBeenCalledTimes(1);
    expect(env.locationAssign).not.toHaveBeenCalled();
    expect(env.bodyChildren.length > 0 || env.clickedAnchors.length > 0).toBe(true);
  });

  it("does NOT hijack standalone PWA via window.location.assign(blobUrl) when navigator.share rejects with NotAllowedError (expired user activation)", async () => {
    const env = setupBrowserEnv({
      ios: true,
      standalone: true,
      canShare: true,
      shareImpl: async () => {
        throw new DOMException(
          "Must be handling a user gesture to perform a share request.",
          "NotAllowedError"
        );
      },
      openImpl: () => null,
    });

    await expect(generateDailyAbsenteesPdf(absenteesInput)).resolves.toBeUndefined();

    expect(env.mockNavigator.share).toHaveBeenCalledTimes(1);
    expect(env.locationAssign).not.toHaveBeenCalled();
    expect(env.bodyChildren.length > 0 || env.clickedAnchors.length > 0).toBe(true);
  });

  it("resolves silently on user-cancelled AbortError without opening or redirecting", async () => {
    const env = setupBrowserEnv({
      ios: true,
      standalone: true,
      canShare: true,
      shareImpl: async () => {
        throw new DOMException("Share canceled", "AbortError");
      },
    });

    await expect(generateDailyAbsenteesPdf(absenteesInput)).resolves.toBeUndefined();

    expect(env.windowOpen).not.toHaveBeenCalled();
    expect(env.locationAssign).not.toHaveBeenCalled();
    expect(env.createObjectUrlSpy).not.toHaveBeenCalled();
  });

  it("uses direct blob anchor download on Desktop / Android Chrome without invoking location.assign", async () => {
    const env = setupBrowserEnv({ ios: false });

    await generateDailyAbsenteesPdf(absenteesInput);

    expect(env.createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(env.clickedAnchors).toHaveLength(1);
    expect(env.clickedAnchors[0]!.download).toBe("daily-absentees-class-2026-12-15.pdf");
    expect(env.locationAssign).not.toHaveBeenCalled();
  });
});
