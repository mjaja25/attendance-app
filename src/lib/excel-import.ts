import type { CellObject, WorkBook, WorkSheet } from "xlsx";
import { normalizeRollComparisonKey } from "./attendance-math";
import type { ParsedBulkStudentRow, StudentRecord } from "./types";

export const MAX_EXCEL_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_EXCEL_ROWS = 5000;
export const MAX_EXCEL_COLS = 100;
export const MAX_EXCEL_SHEETS = 50;
export const MAX_EXCEL_MERGES = 5000;
export const MAX_ROLL_NO_LENGTH = 50;
export const MAX_STUDENT_NAME_LENGTH = 120;

export const SUPPORTED_EXCEL_EXTENSIONS = [".xlsx", ".xls"] as const;
export type SupportedExcelExtension = (typeof SUPPORTED_EXCEL_EXTENSIONS)[number];

export type ExcelImportErrorCode =
  | "EMPTY_FILE"
  | "FILE_TOO_LARGE"
  | "UNSUPPORTED_TYPE"
  | "PASSWORD_PROTECTED"
  | "INVALID_FORMAT"
  | "CORRUPT_FILE"
  | "EMPTY_WORKBOOK"
  | "TOO_MANY_ROWS"
  | "MODULE_LOAD_FAILED"
  | "READ_FAILED";

export class ExcelImportError extends Error {
  readonly code: ExcelImportErrorCode;

  constructor(code: ExcelImportErrorCode, message: string) {
    super(message);
    this.name = "ExcelImportError";
    this.code = code;
  }
}

export interface ParsedExcelCell {
  text: string;
  isFormulaError: boolean;
  formulaErrorText?: string;
}

export interface ParsedExcelRow {
  excelRowNumber: number; // 1-based row number matching Excel UI
  cells: ParsedExcelCell[];
}

export interface ParsedExcelSheet {
  name: string;
  rows: ParsedExcelRow[]; // Only non-empty rows, preserving exact excelRowNumber
  columnCount: number;
  maxColIndex: number; // 0-based inclusive
  isHidden: boolean;
}

export interface ParsedExcelWorkbook {
  fileName: string;
  fileFormat: "xlsx" | "xls";
  sheets: ParsedExcelSheet[];
  defaultSheetIndex: number;
  warnings: string[];
}

export interface DetectedSheetMapping {
  headerRowNumber: number | null; // 1-based excelRowNumber, or null if no header row
  rollColIndex: number; // 0-based, or -1 if unavailable
  nameColIndex: number; // 0-based, or -1 if unavailable
  confidence: "high" | "medium" | "low";
}

export interface ExcelValidationSummary {
  total: number;
  valid: number;
  duplicateExisting: number;
  duplicateBatch: number;
  invalid: number;
}

export interface ExcelStudentValidationRow extends ParsedBulkStudentRow {
  firstSeenLineNumber?: number;
}

const MAX_SHEET_READ_ROWS = MAX_EXCEL_ROWS + 200;
const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 32 * 1024 * 1024; // 32 MiB
const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 20 * 1024 * 1024; // 20 MiB
const MAX_ZIP_COMPRESSION_RATIO = 100;
const FORMULA_INJECTION_PREFIX_RE =
  /^[\s\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]*[=+\-@\t\r]/;
const SCIENTIFIC_NOTATION_RE = /^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i;
const EMPTY_CELL: ParsedExcelCell = Object.freeze({
  text: "",
  isFormulaError: false,
});

type FileSignatureKind =
  | "zip"
  | "ole2"
  | "biff"
  | "xml"
  | "html"
  | "mhtml"
  | "rtf"
  | "pdf"
  | "image"
  | "unknown";

const EXCEL_ERROR_LITERALS = new Set([
  "#REF!",
  "#DIV/0!",
  "#VALUE!",
  "#NAME?",
  "#N/A",
  "#NUM!",
  "#NULL!",
  "#ERROR!",
  "#GETTING_DATA",
  "#SPILL!",
  "#CALC!",
  "#BUSY!",
  "#CONNECT!",
  "#FIELD!",
  "#BLOCKED!",
  "#UNKNOWN!",
]);

const SERIAL_HEADER_KEYS = new Set([
  "slno",
  "sno",
  "srno",
  "serialno",
  "serialnumber",
  "serial",
  "sl",
  "sr",
  "no",
  "num",
  "number",
  "index",
  "idx",
  "seq",
  "seqno",
]);

const HIGH_CONFIDENCE_ROLL_KEYS = new Set([
  "roll",
  "rollno",
  "rollnumber",
  "rollnum",
  "univroll",
  "univrollno",
  "univrollnumber",
  "universityroll",
  "universityrollno",
  "universityrollnumber",
  "classroll",
  "classrollno",
  "classrollnumber",
  "collegeroll",
  "collegerollno",
  "collegerollnumber",
  "examroll",
  "examrollno",
  "examrollnumber",
  "urollno",
  "uroll",
  "rollcode",
]);

const MEDIUM_CONFIDENCE_ROLL_KEYS = new Set([
  "regno",
  "regnum",
  "regnumber",
  "registrationno",
  "registrationnumber",
  "enrollno",
  "enrolmentno",
  "enrollmentno",
  "enrollmentnumber",
  "enrolmentnumber",
  "studentid",
  "collegeid",
  "admnno",
  "admissionno",
  "rno",
  "id",
]);

const HIGH_CONFIDENCE_NAME_KEYS = new Set([
  "studentname",
  "nameofthestudent",
  "nameofthestudents",
  "nameofstudent",
  "nameofstudents",
  "nameofcandidate",
  "studentfullname",
  "studentsname",
  "fullname",
  "candidatename",
  "pupilname",
]);

const NAME_EXCLUSION_TOKENS = [
  "father",
  "mother",
  "guardian",
  "parent",
  "spouse",
  "husband",
  "wife",
  "college",
  "school",
  "university",
  "institution",
  "class",
  "dept",
  "department",
  "subject",
  "paper",
  "course",
  "teacher",
  "faculty",
  "mentor",
  "hod",
  "principal",
  "branch",
  "stream",
  "section",
  "semester",
  "sem",
  "file",
  "sheet",
  "bank",
  "village",
  "town",
  "city",
  "district",
  "state",
  "hostel",
];

const ROLL_EXCLUSION_TOKENS = [
  "payroll",
  "scroll",
  "troll",
  "control",
];

function normalizeCellText(raw: string): string {
  return raw
    .replace(
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g,
      ""
    )
    .replace(/[\u00A0\t\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeHeaderToken(raw: string): string {
  return normalizeCellText(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function getFileExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return "";
  return trimmed.slice(lastDot).toLowerCase();
}

export function columnIndexToExcelLetter(index: number): string {
  if (index < 0 || !Number.isFinite(index)) return "?";
  let n = Math.floor(index);
  let result = "";
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function validateExcelFileMeta(file: {
  name: string;
  size: number;
}): SupportedExcelExtension {
  const ext = getFileExtension(file.name);
  if (ext !== ".xlsx" && ext !== ".xls") {
    if (ext === ".csv" || ext === ".tsv" || ext === ".txt") {
      throw new ExcelImportError(
        "UNSUPPORTED_TYPE",
        `Unsupported file type (${ext}). Please save the student list as a Microsoft Excel (.xlsx or .xls) file and upload it again.`
      );
    }
    if (ext === ".xlsm" || ext === ".xlsb" || ext === ".ods") {
      throw new ExcelImportError(
        "UNSUPPORTED_TYPE",
        `Unsupported spreadsheet format (${ext}). Please save it as standard Excel (.xlsx or .xls) and upload it again.`
      );
    }
    throw new ExcelImportError(
      "UNSUPPORTED_TYPE",
      `Unsupported file type${ext ? ` (${ext})` : ""}. Please select a Microsoft Excel (.xlsx or .xls) file.`
    );
  }

  if (file.size <= 0) {
    throw new ExcelImportError(
      "EMPTY_FILE",
      "The selected Excel file is empty (0 bytes). Please choose a valid .xlsx or .xls file."
    );
  }

  if (file.size > MAX_EXCEL_FILE_BYTES) {
    throw new ExcelImportError(
      "FILE_TOO_LARGE",
      `File is too large (${formatFileSize(file.size)}). Maximum supported size is ${formatFileSize(MAX_EXCEL_FILE_BYTES)}.`
    );
  }

  return ext;
}

function bytesMatch(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return false;
  }
  return true;
}

function decodeLeadingAsciiLower(bytes: Uint8Array, maxBytes = 512): string {
  const sliceLen = Math.min(bytes.length, maxBytes);
  if (bytesMatch(bytes, [0xef, 0xbb, 0xbf])) {
    return new TextDecoder("utf-8")
      .decode(bytes.subarray(3, sliceLen))
      .trimStart()
      .toLowerCase();
  }
  if (bytesMatch(bytes, [0xff, 0xfe])) {
    const end = 2 + Math.floor((sliceLen - 2) / 2) * 2;
    return new TextDecoder("utf-16le")
      .decode(bytes.subarray(2, end))
      .trimStart()
      .toLowerCase();
  }
  if (bytesMatch(bytes, [0xfe, 0xff])) {
    const end = 2 + Math.floor((sliceLen - 2) / 2) * 2;
    return new TextDecoder("utf-16be")
      .decode(bytes.subarray(2, end))
      .trimStart()
      .toLowerCase();
  }

  let out = "";
  for (let i = 0; i < sliceLen; i++) {
    const code = bytes[i] ?? 0;
    if (code === 0) continue;
    out += String.fromCharCode(code);
  }
  return out.trimStart().toLowerCase();
}

function inspectFileSignature(bytes: Uint8Array): FileSignatureKind {
  // ZIP container (.xlsx)
  if (
    bytesMatch(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
    bytesMatch(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
    bytesMatch(bytes, [0x50, 0x4b, 0x07, 0x08])
  ) {
    return "zip";
  }

  // OLE2 Compound Document (.xls BIFF8/BIFF5 or password-protected .xlsx)
  if (bytesMatch(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return "ole2";
  }

  // PDF (%PDF-)
  if (bytesMatch(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "pdf";
  }

  // RTF ({\rtf)
  if (bytesMatch(bytes, [0x7b, 0x5c, 0x72, 0x74, 0x66])) {
    return "rtf";
  }

  // Common image signatures (PNG, JPEG, GIF, WebP, TIFF, BMP)
  if (
    bytesMatch(bytes, [0x89, 0x50, 0x4e, 0x47]) ||
    bytesMatch(bytes, [0xff, 0xd8, 0xff]) ||
    bytesMatch(bytes, [0x47, 0x49, 0x46, 0x38]) ||
    bytesMatch(bytes, [0x49, 0x49, 0x2a, 0x00]) ||
    bytesMatch(bytes, [0x4d, 0x4d, 0x00, 0x2a]) ||
    (bytesMatch(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      bytes.length >= 12 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50)
  ) {
    return "image";
  }

  // Legacy bare BIFF BOF records (BIFF2 / BIFF3 / BIFF4 / BIFF5+)
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x09 &&
    (bytes[1] === 0x00 ||
      bytes[1] === 0x02 ||
      bytes[1] === 0x04 ||
      bytes[1] === 0x08) &&
    (bytes[2] ?? 0) <= 0x40 &&
    bytes[3] === 0x00
  ) {
    return "biff";
  }

  // XML SpreadsheetML 2003 / HTML-exported .xls / MHTML web archive
  const leading = decodeLeadingAsciiLower(bytes, 4096);
  if (
    leading.startsWith("mime-version:") &&
    /content-type:\s*multipart\//.test(leading)
  ) {
    return "mhtml";
  }
  if (
    leading.startsWith("<?xml") ||
    leading.startsWith("<workbook") ||
    leading.startsWith("<ss:workbook") ||
    /^<[a-z0-9_-]+:workbook\b/.test(leading)
  ) {
    return "xml";
  }
  if (
    leading.startsWith("<!doctype html") ||
    leading.startsWith("<html") ||
    leading.startsWith("<table") ||
    leading.startsWith("<meta") ||
    leading.startsWith("<head") ||
    leading.startsWith("<body") ||
    leading.startsWith("<div") ||
    leading.startsWith("<style") ||
    leading.startsWith("<script") ||
    (leading.startsWith("<!--") && /<(?:html|table|head|body)\b/.test(leading))
  ) {
    return "html";
  }

  return "unknown";
}

function isSpreadsheetXml(bytes: Uint8Array): boolean {
  const sample = decodeLeadingAsciiLower(bytes, 4096);
  return (
    sample.includes("urn:schemas-microsoft-com:office:spreadsheet") ||
    sample.includes("schemas-microsoft-com:office:excel") ||
    /<(?:[a-z0-9_-]+:)?workbook\b/.test(sample) ||
    /<(?:[a-z0-9_-]+:)?worksheet\b/.test(sample)
  );
}

function normalizeTextSpreadsheetBytes(bytes: Uint8Array): Uint8Array {
  // Keep UTF-16LE BOM untouched because SheetJS handles UTF-16LE XML/HTML directly.
  if (bytesMatch(bytes, [0xff, 0xfe])) {
    return bytes;
  }

  // SheetJS 0.20.3 does not parse UTF-16BE XML/HTML (it falls back to raw PRN text).
  if (bytesMatch(bytes, [0xfe, 0xff])) {
    const decoded = new TextDecoder("utf-16be")
      .decode(bytes.subarray(2))
      .trimStart()
      .replace(
        /^(<\?xml[^>]*encoding\s*=\s*["'])utf-16(?:be)?(["'])/i,
        "$1UTF-8$2"
      );
    return new TextEncoder().encode(decoded);
  }

  let offset = 0;
  if (bytesMatch(bytes, [0xef, 0xbb, 0xbf])) {
    offset = 3;
  }
  while (offset < bytes.length) {
    const b = bytes[offset];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c) {
      offset++;
    } else {
      break;
    }
  }
  return offset > 0 ? bytes.subarray(offset) : bytes;
}

function validateSignatureForExtension(
  kind: FileSignatureKind,
  ext: SupportedExcelExtension,
  bytes: Uint8Array,
  warnings: string[]
): void {
  if (kind === "pdf") {
    throw new ExcelImportError(
      "INVALID_FORMAT",
      "This file is a PDF, not an Excel spreadsheet. Please export or save the student list as .xlsx or .xls."
    );
  }
  if (kind === "image") {
    throw new ExcelImportError(
      "INVALID_FORMAT",
      "This file is an image, not an Excel spreadsheet. Please select a valid .xlsx or .xls workbook."
    );
  }
  if (kind === "rtf") {
    throw new ExcelImportError(
      "INVALID_FORMAT",
      "This file is a Rich Text (RTF) document, not an Excel spreadsheet. Please save the student list as .xlsx or .xls."
    );
  }
  if (kind === "mhtml") {
    throw new ExcelImportError(
      "INVALID_FORMAT",
      "This file is a saved web archive (MHTML) rather than a standard Excel file. Open it in Excel and re-save as .xlsx, then upload it again."
    );
  }

  if (ext === ".xlsx") {
    if (kind === "zip") return;
    if (kind === "ole2") {
      // Encrypted .xlsx OR legacy .xls misnamed as .xlsx; SheetJS distinguishes them.
      return;
    }
    if (kind === "html") {
      throw new ExcelImportError(
        "INVALID_FORMAT",
        "This file contains HTML table data rather than a real .xlsx workbook. Re-save it as .xlsx in Excel (or keep its original .xls extension)."
      );
    }
    if (kind === "xml") {
      throw new ExcelImportError(
        "INVALID_FORMAT",
        "This file is an XML file rather than a real .xlsx workbook. Re-save it as .xlsx in Excel."
      );
    }
    throw new ExcelImportError(
      "INVALID_FORMAT",
      "This file is not a valid .xlsx Excel workbook. It may be corrupted or renamed from another format."
    );
  }

  // ext === ".xls"
  if (kind === "ole2" || kind === "biff") return;
  if (kind === "zip") {
    warnings.push(
      "This file is actually an .xlsx workbook saved with a .xls extension; it was read automatically."
    );
    return;
  }
  if (kind === "html") {
    warnings.push(
      "This .xls file is an HTML spreadsheet export (common from college portals). Please double-check the preview rows before importing."
    );
    return;
  }
  if (kind === "xml") {
    if (!isSpreadsheetXml(bytes)) {
      throw new ExcelImportError(
        "INVALID_FORMAT",
        "This XML file is not a SpreadsheetML Excel workbook. Please open the student list in Excel and save it as .xlsx or .xls."
      );
    }
    warnings.push(
      "This .xls file uses SpreadsheetML (XML 2003) format. Please double-check the preview rows before importing."
    );
    return;
  }
  throw new ExcelImportError(
    "INVALID_FORMAT",
    "This file is not a valid .xls Excel spreadsheet. It may be corrupted, plain text, or renamed from another format."
  );
}

function translateSheetJsError(err: unknown): ExcelImportError {
  if (err instanceof ExcelImportError) return err;
  const raw = err instanceof Error ? err.message : String(err ?? "");

  if (/password|encrypt/i.test(raw)) {
    return new ExcelImportError(
      "PASSWORD_PROTECTED",
      "This Excel file is password-protected. Please remove the password in Excel and upload it again."
    );
  }
  if (/workbook is empty/i.test(raw)) {
    return new ExcelImportError(
      "EMPTY_WORKBOOK",
      "This Excel file contains no worksheets. Please upload a workbook with student rows."
    );
  }
  if (/could not find <table>/i.test(raw)) {
    return new ExcelImportError(
      "INVALID_FORMAT",
      "This HTML file does not contain a spreadsheet table. Please export or save the student list as .xlsx or .xls."
    );
  }
  if (
    /could not find workbook|cannot find workbook stream|cannot find file|\[content_types\]\.xml|unsupported zip|invalid workbook/i.test(
      raw
    )
  ) {
    return new ExcelImportError(
      "INVALID_FORMAT",
      "This file is not a valid Excel workbook (it may be a Word document, archive, or other format renamed to .xlsx/.xls). Please open it in Excel and re-save as .xlsx."
    );
  }
  if (
    /bad uncompressed|crc|corrupt|truncated|end of data|unexpected eof|cfb|ole|sector|fat|invalid signature|magic/i.test(
      raw
    )
  ) {
    return new ExcelImportError(
      "CORRUPT_FILE",
      "This Excel file appears corrupted or incomplete. Please open it in Excel, re-save it as .xlsx or .xls, and try again."
    );
  }
  if (/unsupported file|unrecognized|not a|cannot read properties of undefined/i.test(raw)) {
    return new ExcelImportError(
      "INVALID_FORMAT",
      "This Excel format could not be recognized. Please re-save the sheet as standard Excel (.xlsx or .xls)."
    );
  }

  return new ExcelImportError(
    "CORRUPT_FILE",
    "Could not read this Excel file. It may be damaged or saved in an unsupported format. Try re-saving it as .xlsx in Excel."
  );
}

function isGeneralOrTextNumFmt(
  z: CellObject["z"],
  value?: CellObject["v"]
): boolean {
  if (z === undefined || z === null || z === "" || z === 0 || z === 49) {
    return true;
  }
  const raw = String(z).trim().toLowerCase();
  if (raw === "general" || raw === "@") {
    return true;
  }
  // Avoid misclassifying quoted literals or conditional formats like "[<0]0.00E+00;General".
  if (raw.includes('"') || /\[\s*(?:[<>]=?|=)/.test(raw)) {
    return false;
  }
  const sections = raw
    .split(";")
    .map((part) => part.replace(/\[[^\]]*\]/g, "").trim());
  const sectionIdx =
    typeof value === "number"
      ? value < 0 && sections.length > 1
        ? 1
        : value === 0 && sections.length > 2
          ? 2
          : 0
      : 0;
  const activeSection = sections[sectionIdx] ?? sections[0] ?? "";
  return activeSection === "general" || activeSection === "@";
}

export function extractCellValue(
  cell: CellObject | undefined,
  formatCell: (c: CellObject) => string
): ParsedExcelCell {
  if (!cell || cell.t === "z") {
    return { text: "", isFormulaError: false };
  }

  if (cell.t === "e") {
    let errText =
      typeof cell.w === "string" && cell.w.trim() ? cell.w.trim() : "";
    if (!errText) {
      try {
        const formattedErr: unknown = formatCell(cell);
        errText = typeof formattedErr === "string" ? formattedErr.trim() : "";
      } catch {
        errText = "";
      }
    }
    if (!errText) errText = "#ERROR!";
    return {
      text: errText,
      isFormulaError: true,
      formulaErrorText: errText,
    };
  }

  const isSafeInt =
    cell.t === "n" &&
    typeof cell.v === "number" &&
    Number.isSafeInteger(cell.v);
  const isGeneralOrText = isGeneralOrTextNumFmt(cell.z, cell.v);

  let formatted = "";
  try {
    const rawFormatted: unknown = formatCell(cell);
    formatted =
      typeof rawFormatted === "string"
        ? rawFormatted
        : rawFormatted !== undefined && rawFormatted !== null
          ? String(rawFormatted)
          : "";
  } catch {
    formatted =
      typeof cell.w === "string"
        ? cell.w
        : cell.v !== undefined && cell.v !== null
          ? String(cell.v)
          : "";
  }

  const cleaned = normalizeCellText(formatted);
  if (!cleaned && cell.v !== undefined && cell.v !== null && cell.v !== "") {
    return { text: normalizeCellText(String(cell.v)), isFormulaError: false };
  }

  // Avoid scientific notation for safe integer roll numbers under General/@ format,
  // whether cell.w was pre-populated or generated by formatCell().
  if (
    isSafeInt &&
    isGeneralOrText &&
    SCIENTIFIC_NOTATION_RE.test(cleaned)
  ) {
    return { text: String(cell.v), isFormulaError: false };
  }

  return { text: cleaned, isFormulaError: false };
}

function extractSheetData(
  sheet: WorkSheet | undefined,
  sheetName: string,
  isHidden: boolean,
  decodeCell: (addr: string) => { r: number; c: number },
  decodeRange: (range: string) => { s: { r: number; c: number }; e: { r: number; c: number } },
  formatCell: (c: CellObject) => string,
  warnings: string[]
): ParsedExcelSheet {
  if (!sheet) {
    return {
      name: sheetName,
      rows: [],
      columnCount: 0,
      maxColIndex: -1,
      isHidden,
    };
  }

  const merges = sheet["!merges"];
  if (Array.isArray(merges) && merges.length > MAX_EXCEL_MERGES) {
    throw new ExcelImportError(
      "INVALID_FORMAT",
      `Worksheet "${sheetName}" contains too many merged cell ranges (${merges.length.toLocaleString()}; max ${MAX_EXCEL_MERGES.toLocaleString()}). Please simplify the spreadsheet and try again.`
    );
  }

  const rowMap = new Map<number, Map<number, ParsedExcelCell>>();
  let maxColIndex = -1;
  let maxRowIndex = -1;
  let skippedFarColumn = false;

  for (const key of Object.keys(sheet)) {
    if (key.startsWith("!")) continue;
    let addr: { r: number; c: number };
    try {
      addr = decodeCell(key);
    } catch {
      continue;
    }
    if (addr.r < 0 || addr.c < 0) continue;

    const rawCell = sheet[key] as CellObject | undefined;
    if (!rawCell || rawCell.t === "z") continue;

    if (addr.c >= MAX_EXCEL_COLS) {
      if (!skippedFarColumn) {
        const parsedFar = extractCellValue(rawCell, formatCell);
        if (parsedFar.text || parsedFar.isFormulaError) {
          skippedFarColumn = true;
        }
      }
      continue;
    }

    const parsed = extractCellValue(rawCell, formatCell);
    if (!parsed.text && !parsed.isFormulaError) continue;

    let colMap = rowMap.get(addr.r);
    if (!colMap) {
      if (rowMap.size >= MAX_EXCEL_ROWS) {
        throw new ExcelImportError(
          "TOO_MANY_ROWS",
          `Worksheet "${sheetName}" exceeds the maximum limit of ${MAX_EXCEL_ROWS.toLocaleString()} non-empty rows. Please split the file into smaller class lists.`
        );
      }
      colMap = new Map();
      rowMap.set(addr.r, colMap);
    }
    colMap.set(addr.c, parsed);
    if (addr.c > maxColIndex) maxColIndex = addr.c;
    if (addr.r > maxRowIndex) maxRowIndex = addr.r;
  }

  if (skippedFarColumn) {
    warnings.push(
      `Some cells beyond column ${columnIndexToExcelLetter(MAX_EXCEL_COLS - 1)} in "${sheetName}" were ignored.`
    );
  }

  const fullRef = sheet["!fullref"];
  if (typeof fullRef === "string" && maxRowIndex >= MAX_SHEET_READ_ROWS - 2) {
    try {
      const range = decodeRange(fullRef);
      if (range.e.r >= MAX_SHEET_READ_ROWS) {
        warnings.push(
          `Worksheet "${sheetName}" has rows beyond row ${MAX_SHEET_READ_ROWS.toLocaleString()}; only rows 1–${MAX_SHEET_READ_ROWS.toLocaleString()} were read.`
        );
      }
    } catch {
      // Ignore malformed fullref metadata.
    }
  }

  const columnCount = maxColIndex + 1;
  const sortedRowIndices = Array.from(rowMap.keys()).sort((a, b) => a - b);
  const rows: ParsedExcelRow[] = sortedRowIndices.map((rowIdx) => {
    const colMap = rowMap.get(rowIdx)!;
    const cells: ParsedExcelCell[] = Array.from(
      { length: columnCount },
      (_, colIdx) => colMap.get(colIdx) ?? EMPTY_CELL
    );
    return {
      excelRowNumber: rowIdx + 1,
      cells,
    };
  });

  return {
    name: sheetName,
    rows,
    columnCount,
    maxColIndex,
    isHidden,
  };
}

function inspectZipContainerLimits(bytes: Uint8Array): void {
  if (bytes.length < 22) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minSearch = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let pos = bytes.length - 22; pos >= minSearch; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) return;

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new ExcelImportError(
      "FILE_TOO_LARGE",
      `This workbook contains too many archive entries (${totalEntries.toLocaleString()}). Please save only the student roster in a fresh .xlsx file.`
    );
  }

  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > bytes.length) return;

  const decoder = new TextDecoder("utf-8", { fatal: false });
  let pos = cdOffset;
  let totalUncompressed = 0;
  let worksheetEntryCount = 0;

  for (let i = 0; i < totalEntries && pos + 46 <= cdOffset + cdSize; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const cdComp = view.getUint32(pos + 20, true);
    const cdUncomp = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    if (pos + 46 + nameLen > bytes.length) break;
    const entryName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    if (/^xl\/worksheets\/[^/]+\.xml$/i.test(entryName)) {
      worksheetEntryCount += 1;
      if (worksheetEntryCount > MAX_EXCEL_SHEETS) {
        throw new ExcelImportError(
          "TOO_MANY_ROWS",
          `This workbook contains too many worksheets (>${MAX_EXCEL_SHEETS}). Please split it into smaller files.`
        );
      }
    }

    let lhComp = 0;
    let lhUncomp = 0;
    if (
      localHeaderOffset + 30 <= bytes.length &&
      view.getUint32(localHeaderOffset, true) === 0x04034b50
    ) {
      lhComp = view.getUint32(localHeaderOffset + 18, true);
      lhUncomp = view.getUint32(localHeaderOffset + 22, true);
    }

    const effectiveUncomp = Math.max(cdUncomp, lhUncomp);
    const effectiveComp = Math.max(cdComp, lhComp);

    if (
      cdUncomp === 0xffffffff ||
      lhUncomp === 0xffffffff ||
      effectiveUncomp > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES
    ) {
      throw new ExcelImportError(
        "FILE_TOO_LARGE",
        "This Excel file expands past the safe size limit and cannot be imported."
      );
    }

    if (
      effectiveUncomp > 1024 * 1024 &&
      (effectiveComp === 0 ||
        effectiveUncomp / effectiveComp > MAX_ZIP_COMPRESSION_RATIO)
    ) {
      throw new ExcelImportError(
        "FILE_TOO_LARGE",
        "This Excel file has an unsafe compression ratio and was rejected for safety."
      );
    }

    totalUncompressed += effectiveUncomp;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new ExcelImportError(
        "FILE_TOO_LARGE",
        "This Excel workbook expands beyond the safe 32 MB limit and was rejected."
      );
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }
}

export async function parseExcelWorkbook(
  input: ArrayBuffer | Uint8Array,
  fileName: string
): Promise<ParsedExcelWorkbook> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const ext = validateExcelFileMeta({ name: fileName, size: bytes.byteLength });
  const warnings: string[] = [];

  const signature = inspectFileSignature(bytes);
  validateSignatureForExtension(signature, ext, bytes, warnings);

  if (signature === "zip") {
    inspectZipContainerLimits(bytes);
  }
  if (signature === "xml") {
    const sample = decodeLeadingAsciiLower(bytes, 16_384);
    if (sample.includes("<!entity")) {
      throw new ExcelImportError(
        "INVALID_FORMAT",
        "XML entity declarations are not permitted in uploaded spreadsheets."
      );
    }
  }

  // Strip leading UTF-8 BOM/whitespace and transcode UTF-16BE for HTML/XML .xls
  // exports so SheetJS routes them to its HTML/XML parser instead of CSV/PRN.
  const readBytes =
    signature === "html" || signature === "xml"
      ? normalizeTextSpreadsheetBytes(bytes)
      : bytes;

  let xlsxMod: typeof import("xlsx");
  try {
    xlsxMod = await import("xlsx");
  } catch {
    throw new ExcelImportError(
      "MODULE_LOAD_FAILED",
      "The Excel reader failed to load. Please refresh the page while online and try again."
    );
  }

  let workbook: WorkBook;
  try {
    workbook = xlsxMod.read(readBytes, {
      type: "array",
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
      cellNF: true,
      cellDates: false,
      sheetRows: MAX_SHEET_READ_ROWS,
    });
  } catch (err) {
    throw translateSheetJsError(err);
  }

  if (ext === ".xlsx" && signature === "ole2") {
    warnings.push(
      "This file is actually a legacy .xls workbook saved with a .xlsx extension; it was read automatically."
    );
  }

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new ExcelImportError(
      "EMPTY_WORKBOOK",
      "This Excel file contains no worksheets. Please upload a workbook with student rows."
    );
  }

  if (workbook.SheetNames.length > MAX_EXCEL_SHEETS) {
    throw new ExcelImportError(
      "TOO_MANY_ROWS",
      `This workbook has ${workbook.SheetNames.length} worksheets (max ${MAX_EXCEL_SHEETS}). Please save only the needed class sheets in a smaller file.`
    );
  }

  const sheetMeta = workbook.Workbook?.Sheets ?? [];
  const sheets: ParsedExcelSheet[] = [];
  const oversizedErrors: ExcelImportError[] = [];
  const oversizedSheetNames: string[] = [];

  for (let idx = 0; idx < workbook.SheetNames.length; idx++) {
    const name = workbook.SheetNames[idx]!;
    const hiddenFlag = sheetMeta[idx]?.Hidden ?? 0;
    const isHidden = hiddenFlag === 1 || hiddenFlag === 2;
    const sheetWarnings: string[] = [];
    try {
      const parsedSheet = extractSheetData(
        workbook.Sheets[name],
        name,
        isHidden,
        xlsxMod.utils.decode_cell,
        xlsxMod.utils.decode_range,
        xlsxMod.utils.format_cell,
        sheetWarnings
      );
      sheets.push(parsedSheet);
      warnings.push(...sheetWarnings);
    } catch (err) {
      if (err instanceof ExcelImportError && err.code === "TOO_MANY_ROWS") {
        oversizedErrors.push(err);
        oversizedSheetNames.push(name);
        warnings.push(
          `Worksheet "${name}" was skipped because it exceeds the maximum limit of ${MAX_EXCEL_ROWS.toLocaleString()} non-empty rows.`
        );
        continue;
      }
      throw err;
    }
  }

  const firstVisibleNonEmpty = sheets.findIndex(
    (s) => !s.isHidden && s.rows.length > 0
  );
  const firstAnyNonEmpty = sheets.findIndex((s) => s.rows.length > 0);

  if (firstAnyNonEmpty === -1) {
    if (oversizedErrors.length === 1) {
      throw oversizedErrors[0]!;
    }
    if (oversizedErrors.length > 1) {
      const shown = oversizedSheetNames
        .slice(0, 5)
        .map((n) => `"${n}"`)
        .join(", ");
      const extra =
        oversizedSheetNames.length > 5
          ? ` and ${oversizedSheetNames.length - 5} more`
          : "";
      throw new ExcelImportError(
        "TOO_MANY_ROWS",
        `No worksheets could be imported because the following worksheets exceed the maximum limit of ${MAX_EXCEL_ROWS.toLocaleString()} non-empty rows: ${shown}${extra}. Please split the file into smaller class lists.`
      );
    }
    throw new ExcelImportError(
      "EMPTY_WORKBOOK",
      "No student data was found in this Excel file. All worksheets are empty."
    );
  }

  const defaultSheetIndex =
    firstVisibleNonEmpty >= 0 ? firstVisibleNonEmpty : firstAnyNonEmpty;

  if (firstVisibleNonEmpty === -1 && firstAnyNonEmpty >= 0) {
    warnings.push(
      oversizedSheetNames.length > 0
        ? `Selected hidden worksheet "${sheets[defaultSheetIndex]?.name ?? "Sheet"}" because no usable visible sheet had data.`
        : `Selected hidden worksheet "${sheets[defaultSheetIndex]?.name ?? "Sheet"}" because all visible sheets were empty.`
    );
  }

  return {
    fileName: fileName.trim(),
    fileFormat: ext === ".xlsx" ? "xlsx" : "xls",
    sheets,
    defaultSheetIndex,
    warnings,
  };
}

export async function parseExcelFile(file: File): Promise<ParsedExcelWorkbook> {
  validateExcelFileMeta({ name: file.name, size: file.size });
  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    throw new ExcelImportError(
      "READ_FAILED",
      "Could not read the selected file. Make sure it is saved on your device and not open exclusively in another app, then try again."
    );
  }
  return parseExcelWorkbook(buffer, file.name);
}

function scoreRollHeader(rawText: string): number {
  const token = normalizeHeaderToken(rawText);
  if (!token || SERIAL_HEADER_KEYS.has(token)) return 0;
  if (ROLL_EXCLUSION_TOKENS.some((bad) => token.includes(bad))) {
    return 0;
  }
  if (HIGH_CONFIDENCE_ROLL_KEYS.has(token)) return 100;
  if (MEDIUM_CONFIDENCE_ROLL_KEYS.has(token)) return 70;
  if (token.includes("roll")) return 60;
  if (token.includes("regno") || token.includes("registration")) return 40;
  return 0;
}

function scoreNameHeader(rawText: string): number {
  const token = normalizeHeaderToken(rawText);
  if (!token || SERIAL_HEADER_KEYS.has(token)) return 0;
  if (NAME_EXCLUSION_TOKENS.some((bad) => token.includes(bad))) return 0;
  if (HIGH_CONFIDENCE_NAME_KEYS.has(token)) return 110;
  if (token === "name" || token === "candidate") return 100;
  if (token.includes("name")) return 50;
  return 0;
}

function isSerialColumn(
  rows: readonly ParsedExcelRow[],
  colIndex: number
): boolean {
  const samples = rows
    .slice(0, 10)
    .map((r) => r.cells[colIndex]?.text ?? "")
    .filter((t) => t.length > 0);
  if (samples.length < 2) return false;
  let prev = 0;
  for (let i = 0; i < samples.length; i++) {
    const val = samples[i] ?? "";
    if (!/^\d+$/.test(val)) return false;
    const num = Number.parseInt(val, 10);
    if (i === 0) {
      if (num !== 1 && num !== 0) return false;
      prev = num;
    } else if (num === prev + 1) {
      prev = num;
    } else {
      return false;
    }
  }
  return true;
}

function columnLooksLikeNames(
  rows: readonly ParsedExcelRow[],
  colIndex: number
): boolean {
  const samples = rows
    .slice(0, 12)
    .map((r) => r.cells[colIndex]?.text ?? "")
    .filter((t) => t.length > 0);
  if (samples.length === 0) return false;
  const nameLike = samples.filter(
    (s) =>
      !/\d/.test(s) &&
      (s.includes(" ") || s.length >= 3) &&
      /^[\p{L}][\p{L}.\s'-]*$/u.test(s)
  ).length;
  return nameLike / samples.length >= 0.75;
}

function columnLooksLikeRolls(
  rows: readonly ParsedExcelRow[],
  colIndex: number
): boolean {
  const samples = rows
    .slice(0, 12)
    .map((r) => r.cells[colIndex]?.text ?? "")
    .filter((t) => t.length > 0);
  if (samples.length === 0) return false;
  const rollLike = samples.filter((s) => /\d/.test(s) && !/\s{2,}/.test(s)).length;
  return rollLike / samples.length >= 0.75;
}

export function detectSheetMapping(sheet: ParsedExcelSheet): DetectedSheetMapping {
  if (sheet.rows.length === 0 || sheet.columnCount === 0) {
    return {
      headerRowNumber: null,
      rollColIndex: -1,
      nameColIndex: -1,
      confidence: "low",
    };
  }

  const scanLimit = Math.min(60, sheet.rows.length);
  let bestRowNumber: number | null = null;
  let bestRollCol = -1;
  let bestNameCol = -1;
  let bestRollScore = 0;
  let bestNameScore = 0;
  let bestCombined = 0;

  for (let i = 0; i < scanLimit; i++) {
    const row = sheet.rows[i];
    if (!row) continue;

    // Pick best distinct (roll, name) pair inside this candidate header row.
    const rollScores = row.cells.map((c) =>
      c.isFormulaError ? 0 : scoreRollHeader(c.text)
    );
    const nameScores = row.cells.map((c) =>
      c.isFormulaError ? 0 : scoreNameHeader(c.text)
    );

    let rowBestRoll = -1;
    let rowBestName = -1;
    let rowBestRollScore = 0;
    let rowBestNameScore = 0;
    let rowBestCombined = 0;

    for (let r = 0; r < row.cells.length; r++) {
      const rScore = rollScores[r] ?? 0;
      if (rScore > rowBestCombined) {
        rowBestRoll = r;
        rowBestName = -1;
        rowBestRollScore = rScore;
        rowBestNameScore = 0;
        rowBestCombined = rScore;
      }
      for (let n = 0; n < row.cells.length; n++) {
        if (n === r) continue;
        const nScore = nameScores[n] ?? 0;
        if (rScore === 0 && nScore === 0) continue;
        const combo = rScore + nScore + (rScore > 0 && nScore > 0 ? 50 : 0);
        if (combo > rowBestCombined) {
          rowBestRoll = rScore > 0 ? r : -1;
          rowBestName = nScore > 0 ? n : -1;
          rowBestRollScore = rScore;
          rowBestNameScore = nScore;
          rowBestCombined = combo;
        }
      }
    }

    if (rowBestCombined > bestCombined) {
      bestCombined = rowBestCombined;
      bestRowNumber = row.excelRowNumber;
      bestRollCol = rowBestRoll;
      bestNameCol = rowBestName;
      bestRollScore = rowBestRollScore;
      bestNameScore = rowBestNameScore;
    }
  }

  if (bestRowNumber !== null && bestRollScore > 0 && bestNameScore > 0) {
    return {
      headerRowNumber: bestRowNumber,
      rollColIndex: bestRollCol,
      nameColIndex: bestNameCol,
      confidence: "high",
    };
  }

  const dataRowsAfterHeader =
    bestRowNumber !== null
      ? sheet.rows.filter((r) => r.excelRowNumber > bestRowNumber)
      : sheet.rows;

  const findNextAvailableCol = (exclude: number): number => {
    for (let c = 0; c < sheet.columnCount; c++) {
      if (c === exclude) continue;
      if (sheet.columnCount >= 3 && isSerialColumn(dataRowsAfterHeader, c)) {
        continue;
      }
      const hasAnyValue = dataRowsAfterHeader.some(
        (r) => (r.cells[c]?.text ?? "").length > 0
      );
      if (hasAnyValue) return c;
    }
    for (let c = 0; c < sheet.columnCount; c++) {
      if (c !== exclude) return c;
    }
    return -1;
  };

  if (bestRowNumber !== null && (bestRollScore > 0 || bestNameScore > 0)) {
    const rollCol =
      bestRollCol >= 0 ? bestRollCol : findNextAvailableCol(bestNameCol);
    const nameCol =
      bestNameCol >= 0 ? bestNameCol : findNextAvailableCol(rollCol);
    return {
      headerRowNumber: bestRowNumber,
      rollColIndex: rollCol,
      nameColIndex: nameCol,
      confidence: "medium",
    };
  }

  // No header row recognized: guess from data shape.
  if (sheet.columnCount === 1) {
    return {
      headerRowNumber: null,
      rollColIndex: 0,
      nameColIndex: -1,
      confidence: "low",
    };
  }

  const populatedCols: number[] = [];
  for (let c = 0; c < sheet.columnCount; c++) {
    if (sheet.rows.some((r) => (r.cells[c]?.text ?? "").length > 0)) {
      populatedCols.push(c);
    }
  }

  const startIdx =
    populatedCols.length >= 3 &&
    populatedCols[0] !== undefined &&
    isSerialColumn(sheet.rows, populatedCols[0])
      ? 1
      : 0;

  let rollCol = populatedCols[startIdx] ?? 0;
  let nameCol = populatedCols[startIdx + 1] ?? -1;

  if (
    nameCol >= 0 &&
    columnLooksLikeNames(sheet.rows, rollCol) &&
    columnLooksLikeRolls(sheet.rows, nameCol)
  ) {
    const tmp = rollCol;
    rollCol = nameCol;
    nameCol = tmp;
  }

  return {
    headerRowNumber: null,
    rollColIndex: rollCol,
    nameColIndex: nameCol,
    confidence: "low",
  };
}

export function validateExcelStudentRows(params: {
  sheet: ParsedExcelSheet;
  headerRowNumber: number | null;
  rollColIndex: number;
  nameColIndex: number;
  existingActiveStudentsInClass: readonly StudentRecord[];
}): { rows: ExcelStudentValidationRow[]; summary: ExcelValidationSummary } {
  const {
    sheet,
    headerRowNumber,
    rollColIndex,
    nameColIndex,
    existingActiveStudentsInClass,
  } = params;

  const emptySummary: ExcelValidationSummary = {
    total: 0,
    valid: 0,
    duplicateExisting: 0,
    duplicateBatch: 0,
    invalid: 0,
  };

  if (
    rollColIndex < 0 ||
    nameColIndex < 0 ||
    rollColIndex === nameColIndex
  ) {
    return { rows: [], summary: emptySummary };
  }

  const existingRolls = new Set(
    existingActiveStudentsInClass
      .filter((s) => !s.is_archived)
      .map((s) => normalizeRollComparisonKey(s.roll_no))
  );
  const firstSeenRowByRoll = new Map<string, number>();

  const rows: ExcelStudentValidationRow[] = [];
  const summary: ExcelValidationSummary = { ...emptySummary };

  for (const row of sheet.rows) {
    if (headerRowNumber !== null && row.excelRowNumber <= headerRowNumber) {
      continue;
    }

    const rollCell = row.cells[rollColIndex] ?? {
      text: "",
      isFormulaError: false,
    };
    const nameCell = row.cells[nameColIndex] ?? {
      text: "",
      isFormulaError: false,
    };

    const rollNo = normalizeCellText(rollCell.text);
    const name = normalizeCellText(nameCell.text);

    // Ignore rows where both mapped columns are completely blank (e.g. side notes/footers in other columns).
    if (
      !rollNo &&
      !name &&
      !rollCell.isFormulaError &&
      !nameCell.isFormulaError
    ) {
      continue;
    }

    summary.total++;

    if (
      FORMULA_INJECTION_PREFIX_RE.test(rollCell.text) ||
      FORMULA_INJECTION_PREFIX_RE.test(rollNo)
    ) {
      summary.invalid++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "invalid",
        error:
          "Roll No cannot begin with a spreadsheet formula character (=, +, -, @).",
      });
      continue;
    }

    if (
      FORMULA_INJECTION_PREFIX_RE.test(nameCell.text) ||
      FORMULA_INJECTION_PREFIX_RE.test(name)
    ) {
      summary.invalid++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "invalid",
        error:
          "Student Name cannot begin with a spreadsheet formula character (=, +, -, @).",
      });
      continue;
    }

    if (rollCell.isFormulaError || EXCEL_ERROR_LITERALS.has(rollNo.toUpperCase())) {
      summary.invalid++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "invalid",
        error: `Excel formula error (${rollCell.formulaErrorText ?? rollNo}) in Roll No`,
      });
      continue;
    }

    if (nameCell.isFormulaError || EXCEL_ERROR_LITERALS.has(name.toUpperCase())) {
      summary.invalid++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "invalid",
        error: `Excel formula error (${nameCell.formulaErrorText ?? name}) in Student Name`,
      });
      continue;
    }

    if (!rollNo || !name) {
      summary.invalid++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "invalid",
        error: !rollNo
          ? "Missing Roll No"
          : "Missing Student Name",
      });
      continue;
    }

    if (rollNo.length > MAX_ROLL_NO_LENGTH) {
      summary.invalid++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "invalid",
        error: `Roll No is too long (${rollNo.length} chars; max ${MAX_ROLL_NO_LENGTH})`,
      });
      continue;
    }

    if (name.length > MAX_STUDENT_NAME_LENGTH) {
      summary.invalid++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "invalid",
        error: `Student Name is too long (${name.length} chars; max ${MAX_STUDENT_NAME_LENGTH})`,
      });
      continue;
    }

    const normRoll = normalizeRollComparisonKey(rollNo);

    if (existingRolls.has(normRoll)) {
      summary.duplicateExisting++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "duplicate_existing",
        error: `Roll ${rollNo} already exists in this class`,
      });
      continue;
    }

    const firstRow = firstSeenRowByRoll.get(normRoll);
    if (firstRow !== undefined) {
      summary.duplicateBatch++;
      rows.push({
        lineNumber: row.excelRowNumber,
        roll_no: rollNo,
        name,
        status: "duplicate_batch",
        firstSeenLineNumber: firstRow,
        error: `Duplicate roll ${rollNo} (first seen on Row ${firstRow})`,
      });
      continue;
    }

    firstSeenRowByRoll.set(normRoll, row.excelRowNumber);
    summary.valid++;
    rows.push({
      lineNumber: row.excelRowNumber,
      roll_no: rollNo,
      name,
      status: "valid",
    });
  }

  return { rows, summary };
}

export async function downloadStudentImportTemplate(): Promise<void> {
  let xlsxMod: typeof import("xlsx");
  try {
    xlsxMod = await import("xlsx");
  } catch {
    throw new ExcelImportError(
      "MODULE_LOAD_FAILED",
      "Could not load Excel generator. Please refresh while online and try again."
    );
  }

  const ws = xlsxMod.utils.aoa_to_sheet([
    ["Roll No", "Student Name"],
    ["112A001", "Example Student One"],
    ["112A002", "Example Student Two"],
    ["112A003", "Example Student Three"],
  ]);
  ws["!cols"] = [{ wch: 16 }, { wch: 28 }];

  const wb = xlsxMod.utils.book_new();
  xlsxMod.utils.book_append_sheet(wb, ws, "Students");

  const buffer = xlsxMod.write(wb, {
    type: "array",
    bookType: "xlsx",
  }) as ArrayBuffer;
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "student-import-template.xlsx";
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
