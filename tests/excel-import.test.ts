import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  CollegeAttendanceDB,
  bulkImportStudents,
} from "../src/lib/db";
import { seedDatabaseWithSample } from "./fixtures/sample-data";
import {
  ExcelImportError,
  MAX_EXCEL_FILE_BYTES,
  MAX_EXCEL_ROWS,
  columnIndexToExcelLetter,
  detectSheetMapping,
  extractCellValue,
  formatFileSize,
  getFileExtension,
  parseExcelWorkbook,
  validateExcelFileMeta,
  validateExcelStudentRows,
} from "../src/lib/excel-import";
import { hasDraggedFiles } from "../src/components/manage/ImportExcelModal";
import type { StudentRecord } from "../src/lib/types";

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

function makeStudent(overrides: Partial<StudentRecord>): StudentRecord {
  return {
    id: overrides.id ?? "stu-1",
    class_id: overrides.class_id ?? "cls-1",
    roll_no: overrides.roll_no ?? "112A001",
    name: overrides.name ?? "Existing Student",
    is_archived: overrides.is_archived ?? false,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    updated_by: "Prof",
  };
}

describe("Excel Import Helpers", () => {
  it("formats column letters, file extensions, and file sizes", () => {
    expect(columnIndexToExcelLetter(0)).toBe("A");
    expect(columnIndexToExcelLetter(25)).toBe("Z");
    expect(columnIndexToExcelLetter(26)).toBe("AA");
    expect(columnIndexToExcelLetter(27)).toBe("AB");
    expect(columnIndexToExcelLetter(-1)).toBe("?");

    expect(getFileExtension("roster.XLSX")).toBe(".xlsx");
    expect(getFileExtension("my.class.list.xls")).toBe(".xls");
    expect(getFileExtension("noext")).toBe("");
    expect(getFileExtension(".hidden")).toBe("");

    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(formatFileSize(2 * 1024 * 1024)).toBe("2.0 MB");
  });

  it("validates file extension, empty size, and max size", () => {
    expect(validateExcelFileMeta({ name: "list.xlsx", size: 100 })).toBe(".xlsx");
    expect(validateExcelFileMeta({ name: "LIST.XLS", size: 100 })).toBe(".xls");

    expect(() => validateExcelFileMeta({ name: "list.csv", size: 100 })).toThrow(
      ExcelImportError
    );
    for (const badName of [
      "list.csv",
      "list.tsv",
      "list.txt",
      "list.xlsm",
      "list.xlsb",
      "list.ods",
      "list.pdf",
      "list.docx",
      "photo.png",
      "noextension",
    ]) {
      try {
        validateExcelFileMeta({ name: badName, size: 100 });
        expect.unreachable(`Expected ${badName} to be rejected`);
      } catch (err) {
        expect(err).toBeInstanceOf(ExcelImportError);
        expect((err as ExcelImportError).code).toBe("UNSUPPORTED_TYPE");
      }
    }

    try {
      validateExcelFileMeta({ name: "empty.xlsx", size: 0 });
      expect.unreachable("Expected 0-byte file to be rejected");
    } catch (err) {
      expect((err as ExcelImportError).code).toBe("EMPTY_FILE");
    }

    try {
      validateExcelFileMeta({
        name: "huge.xlsx",
        size: MAX_EXCEL_FILE_BYTES + 1,
      });
      expect.unreachable("Expected oversized file to be rejected");
    } catch (err) {
      expect((err as ExcelImportError).code).toBe("FILE_TOO_LARGE");
    }
  });
});

describe("Excel Import Format Support (.xlsx and .xls variants)", () => {
  it("parses standard .xlsx, BIFF8 .xls, BIFF5 .xls, and BIFF2 .xls smoothly", async () => {
    const aoa = [
      ["Roll No", "Student Name"],
      ["112A001", "Alem Jamir"],
      ["112A002", "Bendang Lotha"],
    ];

    for (const [bookType, fileName, expectedFmt] of [
      ["xlsx", "roster.xlsx", "xlsx"],
      ["biff8", "roster-97.xls", "xls"],
      ["biff5", "roster-95.xls", "xls"],
      ["biff2", "roster-old.xls", "xls"],
    ] as const) {
      const bytes = makeWorkbookBytes([{ name: "Students", aoa }], bookType);
      const wb = await parseExcelWorkbook(bytes, fileName);
      expect(wb.fileFormat).toBe(expectedFmt);
      expect(wb.sheets.length).toBeGreaterThanOrEqual(1);
      const sheet = wb.sheets[wb.defaultSheetIndex]!;
      const mapping = detectSheetMapping(sheet);
      expect(mapping.headerRowNumber).toBe(1);
      expect(mapping.rollColIndex).toBe(0);
      expect(mapping.nameColIndex).toBe(1);
      expect(mapping.confidence).toBe("high");

      const { rows, summary } = validateExcelStudentRows({
        sheet,
        ...mapping,
        existingActiveStudentsInClass: [],
      });
      expect(summary).toEqual({
        total: 2,
        valid: 2,
        duplicateExisting: 0,
        duplicateBatch: 0,
        invalid: 0,
      });
      expect(rows.map((r) => ({ roll: r.roll_no, name: r.name }))).toEqual([
        { roll: "112A001", name: "Alem Jamir" },
        { roll: "112A002", name: "Bendang Lotha" },
      ]);
    }
  });

  it("reads SpreadsheetML XML, HTML-table .xls, misnamed .xlsx/.xls with helpful warnings", async () => {
    const aoa = [
      ["Roll No", "Student Name"],
      ["112A010", "Kezia Ao"],
    ];

    // XML 2003 SpreadsheetML saved as .xls
    const xmlBytes = makeWorkbookBytes([{ name: "Sheet1", aoa }], "xlml");
    const xmlWb = await parseExcelWorkbook(xmlBytes, "portal-export.xls");
    expect(xmlWb.warnings.some((w) => /SpreadsheetML/i.test(w))).toBe(true);
    expect(xmlWb.sheets[0]!.rows).toHaveLength(2);

    // HTML table exported by college ERP as .xls
    const htmlBytes = new TextEncoder().encode(
      "<html><body><table><tr><th>Roll No</th><th>Student Name</th></tr><tr><td>112A011</td><td>Imti Longkumer</td></tr></table></body></html>"
    );
    const htmlWb = await parseExcelWorkbook(htmlBytes, "erp.xls");
    expect(htmlWb.warnings.some((w) => /HTML/i.test(w))).toBe(true);
    expect(htmlWb.sheets[0]!.rows).toHaveLength(2);

    // HTML table with leading UTF-8 BOM, whitespace, PHPExcel comment, div/style/body wrappers
    const bomCommentHtml = new Uint8Array([
      0xef, 0xbb, 0xbf,
      ...new TextEncoder().encode(
        "  \r\n<!-- Generator: PHPExcel -->\r\n<TABLE border='1'><tr><td>Roll No</td><td>Name</td></tr><tr><td>00123</td><td>Priya</td></tr><tr><td>2026-01</td><td>Alem</td></tr></TABLE>"
      ),
    ]);
    const bomHtmlWb = await parseExcelWorkbook(bomCommentHtml, "phpexcel.xls");
    expect(bomHtmlWb.warnings.some((w) => /HTML/i.test(w))).toBe(true);
    expect(bomHtmlWb.sheets[0]!.rows).toHaveLength(3);
    expect(bomHtmlWb.sheets[0]!.rows[1]!.cells[0]!.text).toBe("00123");
    expect(bomHtmlWb.sheets[0]!.rows[2]!.cells[0]!.text).toBe("2026-01");

    for (const wrapper of [
      "<div><table><tr><th>Roll No</th><th>Name</th></tr><tr><td>112A012</td><td>Bina</td></tr></table></div>",
      "<style>td{border:1px solid}</style><table><tr><th>Roll No</th><th>Name</th></tr><tr><td>112A013</td><td>Cara</td></tr></table>",
      "<body><table><tr><th>Roll No</th><th>Name</th></tr><tr><td>112A014</td><td>Dan</td></tr></table></body>",
    ]) {
      const wrappedWb = await parseExcelWorkbook(new TextEncoder().encode(wrapper), "wrapped.xls");
      expect(wrappedWb.sheets[0]!.rows).toHaveLength(2);
    }

    // UTF-16LE XML SpreadsheetML .xls
    const utf16XmlStr =
      '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S1" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Table><Row><Cell><Data ss:Type="String">Roll No</Data></Cell><Cell><Data ss:Type="String">Name</Data></Cell></Row><Row><Cell><Data ss:Type="String">112A015</Data></Cell><Cell><Data ss:Type="String">Esha</Data></Cell></Row></Table></Worksheet></Workbook>';
    const utf16XmlBytes = new Uint8Array(2 + utf16XmlStr.length * 2);
    utf16XmlBytes[0] = 0xff;
    utf16XmlBytes[1] = 0xfe;
    for (let i = 0; i < utf16XmlStr.length; i++) {
      const code = utf16XmlStr.charCodeAt(i);
      utf16XmlBytes[2 + i * 2] = code & 0xff;
      utf16XmlBytes[3 + i * 2] = code >> 8;
    }
    const utf16Wb = await parseExcelWorkbook(utf16XmlBytes, "utf16.xls");
    expect(utf16Wb.sheets[0]!.rows).toHaveLength(2);

    // UTF-16BE XML SpreadsheetML .xls with encoding="UTF-16BE" and Unicode name
    const utf16BeXmlStr =
      '<?xml version="1.0" encoding="UTF-16BE"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S1" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Table><Row><Cell><Data ss:Type="String">Roll No</Data></Cell><Cell><Data ss:Type="String">Name</Data></Cell></Row><Row><Cell><Data ss:Type="String">112A016</Data></Cell><Cell><Data ss:Type="String">प्रिया शर्मा</Data></Cell></Row></Table></Worksheet></Workbook>';
    const utf16BeXmlBytes = new Uint8Array(2 + utf16BeXmlStr.length * 2);
    utf16BeXmlBytes[0] = 0xfe;
    utf16BeXmlBytes[1] = 0xff;
    for (let i = 0; i < utf16BeXmlStr.length; i++) {
      const code = utf16BeXmlStr.charCodeAt(i);
      utf16BeXmlBytes[2 + i * 2] = code >> 8;
      utf16BeXmlBytes[3 + i * 2] = code & 0xff;
    }
    const utf16BeWb = await parseExcelWorkbook(utf16BeXmlBytes, "utf16be.xls");
    expect(utf16BeWb.warnings.some((w) => /SpreadsheetML/i.test(w))).toBe(true);
    expect(utf16BeWb.sheets[0]!.rows).toHaveLength(2);
    expect(utf16BeWb.sheets[0]!.rows[1]!.cells[0]!.text).toBe("112A016");
    expect(utf16BeWb.sheets[0]!.rows[1]!.cells[1]!.text).toBe("प्रिया शर्मा");

    // UTF-16BE HTML-exported .xls
    const utf16BeHtmlStr =
      "<html><body><table><tr><th>Roll No</th><th>Name</th></tr><tr><td>112A017</td><td>Rina</td></tr></table></body></html>";
    const utf16BeHtmlBytes = new Uint8Array(2 + utf16BeHtmlStr.length * 2);
    utf16BeHtmlBytes[0] = 0xfe;
    utf16BeHtmlBytes[1] = 0xff;
    for (let i = 0; i < utf16BeHtmlStr.length; i++) {
      const code = utf16BeHtmlStr.charCodeAt(i);
      utf16BeHtmlBytes[2 + i * 2] = code >> 8;
      utf16BeHtmlBytes[3 + i * 2] = code & 0xff;
    }
    const utf16BeHtmlWb = await parseExcelWorkbook(utf16BeHtmlBytes, "utf16be-html.xls");
    expect(utf16BeHtmlWb.warnings.some((w) => /HTML/i.test(w))).toBe(true);
    expect(utf16BeHtmlWb.sheets[0]!.rows).toHaveLength(2);
    expect(utf16BeHtmlWb.sheets[0]!.rows[1]!.cells[0]!.text).toBe("112A017");

    // Real .xlsx saved with .xls extension
    const xlsxBytes = makeWorkbookBytes([{ name: "Students", aoa }], "xlsx");
    const misnamedXls = await parseExcelWorkbook(xlsxBytes, "renamed.xls");
    expect(misnamedXls.warnings.some((w) => /\.xlsx workbook saved with a \.xls/i.test(w))).toBe(true);
    expect(misnamedXls.sheets[0]!.rows).toHaveLength(2);

    // Real BIFF8 .xls saved with .xlsx extension
    const xlsBytes = makeWorkbookBytes([{ name: "Students", aoa }], "biff8");
    const misnamedXlsx = await parseExcelWorkbook(xlsBytes, "renamed.xlsx");
    expect(misnamedXlsx.warnings.some((w) => /legacy \.xls workbook saved with a \.xlsx/i.test(w))).toBe(true);
    expect(misnamedXlsx.sheets[0]!.rows).toHaveLength(2);
  });

  it("auto-selects the first non-empty visible sheet and falls back to hidden sheet with warning", async () => {
    const bytes = makeWorkbookBytes([
      { name: "CoverBlank", aoa: [] },
      { name: "HiddenData", aoa: [["Roll No", "Name"], ["H-1", "Hidden One"]], hidden: true },
      {
        name: "Roster",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A020", "Visible Student"],
        ],
      },
    ]);
    const wb = await parseExcelWorkbook(bytes, "multi.xlsx");
    expect(wb.sheets[wb.defaultSheetIndex]!.name).toBe("Roster");
    expect(wb.warnings.some((w) => /hidden worksheet/i.test(w))).toBe(false);

    const hiddenOnly = makeWorkbookBytes([
      { name: "Blank", aoa: [] },
      { name: "Secret", aoa: [["Roll No", "Name"], ["H-2", "Only Hidden"]], hidden: true },
    ]);
    const hiddenWb = await parseExcelWorkbook(hiddenOnly, "hidden.xlsx");
    expect(hiddenWb.sheets[hiddenWb.defaultSheetIndex]!.name).toBe("Secret");
    expect(hiddenWb.warnings.some((w) => /hidden worksheet/i.test(w))).toBe(true);
  });
});

describe("Excel Header Detection, Cell Normalization & Validation", () => {
  it("skips title rows, ignores Sl. No. and Father's Name, and handles reversed columns", async () => {
    const bytes = makeWorkbookBytes([
      {
        name: "BA Sem III",
        aoa: [
          ["MOUNT TIYI COLLEGE, WOKHA"],
          ["B.A. 3rd Semester Student Roster"],
          [],
          ["Sl. No.", "Student Name", "Father's Name", "University Roll No", "Remarks"],
          [1, "Alem\u00A0Jamir\u200B", "S. Jamir", "20261120001", "OK"],
          [2, "Priya   Das", "R. Das", "00123", ""],
        ],
      },
    ]);
    const wb = await parseExcelWorkbook(bytes, "college.xlsx");
    const sheet = wb.sheets[0]!;
    const mapping = detectSheetMapping(sheet);

    expect(mapping).toEqual({
      headerRowNumber: 4,
      rollColIndex: 3,
      nameColIndex: 1,
      confidence: "high",
    });

    const { rows, summary } = validateExcelStudentRows({
      sheet,
      ...mapping,
      existingActiveStudentsInClass: [],
    });
    expect(summary.valid).toBe(2);
    expect(rows[0]!.lineNumber).toBe(5);
    expect(rows[0]!.roll_no).toBe("20261120001");
    expect(rows[0]!.name).toBe("Alem Jamir");
    expect(rows[1]!.lineNumber).toBe(6);
    expect(rows[1]!.roll_no).toBe("00123");
    expect(rows[1]!.name).toBe("Priya Das");
  });

  it("handles large integer roll numbers without scientific notation", async () => {
    const bytes = makeWorkbookBytes([
      {
        name: "BigInts",
        aoa: [
          ["Roll No", "Student Name"],
          [202611200001, "Big Roll Student"],
          [123456789012, "Text Format Numeric Roll"],
          [123456789012, "Blue General"],
          [123456789012, "Multi Section General"],
        ],
        mutate: (ws) => {
          // Force Excel-style scientific formatted display string under General format
          ws["A2"] = { t: "n", v: 202611200001, z: "General", w: "2.02611E+11" };
          ws["A3"] = { t: "n", v: 123456789012, z: "@" };
          ws["A4"] = { t: "n", v: 123456789012, z: "[Blue]General" };
          ws["A5"] = {
            t: "n",
            v: 123456789012,
            z: "General;General;General;General",
          };
        },
      },
    ]);
    const wb = await parseExcelWorkbook(bytes, "big.xlsx");
    const sheet = wb.sheets[0]!;
    expect(sheet.rows[1]!.cells[0]!.text).toBe("202611200001");
    expect(sheet.rows[2]!.cells[0]!.text).toBe("123456789012");
    expect(sheet.rows[3]!.cells[0]!.text).toBe("123456789012");
    expect(sheet.rows[4]!.cells[0]!.text).toBe("123456789012");

    // BIFF8 .xls round-trip with large integer roll number
    const xlsBytes = makeWorkbookBytes(
      [
        {
          name: "BigIntsXls",
          aoa: [
            ["Roll No", "Student Name"],
            [123456789012, "Legacy Big Roll"],
          ],
        },
      ],
      "biff8"
    );
    const xlsWb = await parseExcelWorkbook(xlsBytes, "big.xls");
    expect(xlsWb.sheets[0]!.rows[1]!.cells[0]!.text).toBe("123456789012");

    // Direct extractCellValue coverage when cell.w is absent
    expect(
      extractCellValue({ t: "n", v: 123456789012 }, XLSX.utils.format_cell).text
    ).toBe("123456789012");
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, z: "General" },
        XLSX.utils.format_cell
      ).text
    ).toBe("123456789012");
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, z: "@" },
        XLSX.utils.format_cell
      ).text
    ).toBe("123456789012");
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, z: 0 },
        XLSX.utils.format_cell
      ).text
    ).toBe("123456789012");
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, z: 49 },
        XLSX.utils.format_cell
      ).text
    ).toBe("123456789012");
    expect(
      extractCellValue(
        { t: "n", v: -123456789012, z: "General" },
        XLSX.utils.format_cell
      ).text
    ).toBe("-123456789012");
    expect(
      extractCellValue(
        { t: "n", v: Number.MAX_SAFE_INTEGER },
        XLSX.utils.format_cell
      ).text
    ).toBe(String(Number.MAX_SAFE_INTEGER));
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, w: "" },
        XLSX.utils.format_cell
      ).text
    ).toBe("123456789012");
    // Pure formatter returning scientific notation without setting cell.w
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, z: "General" },
        () => "1.23457E+11"
      ).text
    ).toBe("123456789012");
    // Preserve leading zeros, explicit scientific formats, and string cells
    expect(
      extractCellValue({ t: "n", v: 123, w: "00123" }, XLSX.utils.format_cell)
        .text
    ).toBe("00123");
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, z: "0.00E+00" },
        XLSX.utils.format_cell
      ).text
    ).toBe("1.23E+11");
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, z: "[Red]0.00E+00" },
        XLSX.utils.format_cell
      ).text
    ).toBe("1.23E+11");
    expect(
      extractCellValue(
        { t: "n", v: 123456789012, z: "0.00E+00;General" },
        XLSX.utils.format_cell
      ).text
    ).toBe("1.23E+11");
    expect(
      extractCellValue(
        { t: "n", v: -123456789012, z: "0.00E+00;General" },
        XLSX.utils.format_cell
      ).text
    ).toBe("-123456789012");
    expect(
      extractCellValue(
        { t: "n", v: -123456789012, z: "[<0]0.00E+00;General" },
        XLSX.utils.format_cell
      ).text
    ).toBe("-1.23E+11");
    expect(
      extractCellValue({ t: "s", v: "1E+11" }, XLSX.utils.format_cell).text
    ).toBe("1E+11");
    // Error cell without cell.w falls back to formatCell(), handles non-string return (e.g. 99), and then "#ERROR!"
    expect(extractCellValue({ t: "e", v: 23 }, XLSX.utils.format_cell)).toEqual({
      text: "#REF!",
      isFormulaError: true,
      formulaErrorText: "#REF!",
    });
    expect(extractCellValue({ t: "e", v: 99 }, XLSX.utils.format_cell)).toEqual({
      text: "#ERROR!",
      isFormulaError: true,
      formulaErrorText: "#ERROR!",
    });
    expect(
      extractCellValue({ t: "e", v: 99 }, () => {
        throw new Error("bad err");
      })
    ).toEqual({
      text: "#ERROR!",
      isFormulaError: true,
      formulaErrorText: "#ERROR!",
    });
    expect(
      extractCellValue({ t: "n", v: 99 }, (() => 99) as unknown as (c: XLSX.CellObject) => string)
    ).toEqual({
      text: "99",
      isFormulaError: false,
    });
  });

  it("guesses columns when no header row exists (including serial column and swapped Name/Roll)", async () => {
    const withSerial = makeWorkbookBytes([
      {
        name: "NoHeader",
        aoa: [
          [1, "Alok Sharma", "112A001"],
          [2, "Megha Sen", "112A002"],
          [3, "Rahul Roy", "112A003"],
        ],
      },
    ]);
    const wb = await parseExcelWorkbook(withSerial, "noheader.xlsx");
    const mapping = detectSheetMapping(wb.sheets[0]!);
    expect(mapping.headerRowNumber).toBeNull();
    expect(mapping.confidence).toBe("low");
    expect(mapping.rollColIndex).toBe(2);
    expect(mapping.nameColIndex).toBe(1);

    const singleCol = makeWorkbookBytes([
      {
        name: "OneCol",
        aoa: [["Only Roll"], ["112A001"]],
      },
    ]);
    const wb1 = await parseExcelWorkbook(singleCol, "onecol.xlsx");
    const m1 = detectSheetMapping(wb1.sheets[0]!);
    expect(m1.nameColIndex).toBe(-1);

    // Headerless swapped columns with single-word & Unicode names
    const unicodeSwapped = makeWorkbookBytes([
      {
        name: "Unicode",
        aoa: [
          ["Alem", "112A001"],
          ["प्रिया शर्मा", "112A002"],
          ["Ālem Jamir", "112A003"],
          ["René", "112A004"],
        ],
      },
    ]);
    const wbUni = await parseExcelWorkbook(unicodeSwapped, "unicode.xlsx");
    const mUni = detectSheetMapping(wbUni.sheets[0]!);
    expect(mUni.headerRowNumber).toBeNull();
    expect(mUni.rollColIndex).toBe(1);
    expect(mUni.nameColIndex).toBe(0);

    // "Name of Student" and "R. No." header variations
    const altHeaders = makeWorkbookBytes([
      {
        name: "Alt",
        aoa: [
          ["Name of Student", "R. No."],
          ["Alem Jamir", "112A001"],
        ],
      },
    ]);
    const wbAlt = await parseExcelWorkbook(altHeaders, "alt.xlsx");
    const mAlt = detectSheetMapping(wbAlt.sheets[0]!);
    expect(mAlt).toEqual({
      headerRowNumber: 1,
      rollColIndex: 1,
      nameColIndex: 0,
      confidence: "high",
    });
  });

  it("flags duplicates, archived reuse, blank cells, formula errors, and max lengths with real Excel row numbers", async () => {
    const bytes = makeWorkbookBytes([
      {
        name: "Issues",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Already Active"],
          ["112A002", "Previously Archived Reuse"],
          ["112A003", "Valid First"],
          [],
          ["112A003", "Duplicate In Sheet"],
          ["", "Missing Roll"],
          ["112A004", ""],
          ["#N/A", "Bad Formula Literal"],
          ["112A005", "Formula Error Cell"],
          ["X".repeat(55), "Long Roll"],
          ["112A006", "N".repeat(125)],
        ],
        mutate: (ws) => {
          ws["B10"] = { t: "e", v: 23, w: "#REF!" };
        },
      },
    ]);

    const wb = await parseExcelWorkbook(bytes, "issues.xlsx");
    const sheet = wb.sheets[0]!;
    const mapping = detectSheetMapping(sheet);
    const { rows, summary } = validateExcelStudentRows({
      sheet,
      ...mapping,
      existingActiveStudentsInClass: [
        makeStudent({ id: "s1", roll_no: " 112a001 ", is_archived: false }),
        makeStudent({ id: "s2", roll_no: "112A002", is_archived: true }),
      ],
    });

    expect(summary).toEqual({
      total: 10,
      valid: 2,
      duplicateExisting: 1,
      duplicateBatch: 1,
      invalid: 6,
    });

    expect(rows.map((r) => ({ row: r.lineNumber, status: r.status }))).toEqual([
      { row: 2, status: "duplicate_existing" },
      { row: 3, status: "valid" },
      { row: 4, status: "valid" },
      { row: 6, status: "duplicate_batch" },
      { row: 7, status: "invalid" },
      { row: 8, status: "invalid" },
      { row: 9, status: "invalid" },
      { row: 10, status: "invalid" },
      { row: 11, status: "invalid" },
      { row: 12, status: "invalid" },
    ]);

    expect(rows[3]!.error).toContain("Row 4");
    expect(rows[6]!.error).toContain("#N/A");
    expect(rows[7]!.error).toContain("#REF!");
  });

  it("handles inflated !ref, ignores columns beyond limit, and enforces max rows", async () => {
    const inflated = makeWorkbookBytes([
      {
        name: "Inflated",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Safe Student"],
        ],
        mutate: (ws) => {
          ws["!ref"] = "A1:EA2";
          ws["DZ2"] = { t: "s", v: "Far Note" };
        },
      },
    ]);
    const wb = await parseExcelWorkbook(inflated, "inflated.xlsx");
    expect(wb.sheets[0]!.rows).toHaveLength(2);
    expect(wb.warnings.some((w) => /beyond column/i.test(w))).toBe(true);

    // Blank / whitespace-only far-column cells do not emit a false warning
    const blankFar = makeWorkbookBytes([
      {
        name: "BlankFar",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Safe Student"],
        ],
        mutate: (ws) => {
          ws["!ref"] = "A1:EA2";
          ws["DZ1"] = { t: "z" };
          ws["DZ2"] = { t: "s", v: "   " };
        },
      },
    ]);
    const wbBlankFar = await parseExcelWorkbook(blankFar, "blank-far.xlsx");
    expect(wbBlankFar.warnings.some((w) => /beyond column/i.test(w))).toBe(false);

    const inflatedDimXml = new TextEncoder().encode(
      `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="HugeDim" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Table ss:ExpandedColumnCount="16384" ss:ExpandedRowCount="1048576"><Row><Cell><Data ss:Type="String">Roll No</Data></Cell><Cell><Data ss:Type="String">Student Name</Data></Cell></Row><Row><Cell><Data ss:Type="String">112A001</Data></Cell><Cell><Data ss:Type="String">Safe Student</Data></Cell></Row></Table></Worksheet></Workbook>`
    );
    const wbDim = await parseExcelWorkbook(inflatedDimXml, "hugedim.xls");
    expect(wbDim.sheets[0]!.rows).toHaveLength(2);

    // Real .xlsx ZIP with inflated <dimension ref="A1:XFD1048576"/>
    const baseZipBytes = makeWorkbookBytes([
      {
        name: "RealDim",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Real Zip Student"],
        ],
      },
    ]);
    const cfb = XLSX.CFB.read(baseZipBytes, { type: "array" });
    const sheetEntry = cfb.FileIndex.find(
      (f: { name: string }) => f.name === "sheet1.xml"
    );
    expect(sheetEntry).toBeDefined();
    const origXml = new TextDecoder().decode(new Uint8Array(sheetEntry!.content));
    const patchedXml = origXml.replace(
      /<dimension ref="[^"]*"\/>/,
      '<dimension ref="A1:XFD1048576"/>'
    );
    const patchedBytes = new TextEncoder().encode(patchedXml);
    sheetEntry!.content = patchedBytes;
    sheetEntry!.size = patchedBytes.length;
    const inflatedZipBytes = new Uint8Array(XLSX.CFB.write(cfb, { fileType: "zip" }));
    const wbZipDim = await parseExcelWorkbook(inflatedZipBytes, "real-hugedim.xlsx");
    expect(wbZipDim.sheets[0]!.rows).toHaveLength(2);
    expect(wbZipDim.warnings.some((w) => /only rows 1–/i.test(w))).toBe(false);

    // Exactly MAX_EXCEL_ROWS succeeds; MAX_EXCEL_ROWS + 1 fails with TOO_MANY_ROWS
    const exactRows: Array<Array<string>> = [["Roll No", "Student Name"]];
    for (let i = 1; i <= MAX_EXCEL_ROWS - 1; i++) {
      exactRows.push([`R${i}`, `Student ${i}`]);
    }
    const exactBytes = makeWorkbookBytes([{ name: "Exact", aoa: exactRows }]);
    const exactWb = await parseExcelWorkbook(exactBytes, "exact.xlsx");
    expect(exactWb.sheets[0]!.rows).toHaveLength(MAX_EXCEL_ROWS);

    const tooManyRows = [...exactRows, [`R${MAX_EXCEL_ROWS}`, `Student ${MAX_EXCEL_ROWS}`]];
    const bigBytes = makeWorkbookBytes([{ name: "Huge", aoa: tooManyRows }]);
    await expect(parseExcelWorkbook(bigBytes, "huge.xlsx")).rejects.toMatchObject({
      code: "TOO_MANY_ROWS",
    });

    // Multi-sheet workbook: skip oversized sheet with warning (no leaked sheet warnings) and keep valid sheet
    const mixedBytes = makeWorkbookBytes([
      {
        name: "HugeDump",
        aoa: tooManyRows,
        mutate: (ws) => {
          ws["!ref"] = `A1:EA${tooManyRows.length}`;
          ws["DZ2"] = { t: "s", v: "Far Note" };
        },
      },
      {
        name: "ValidClass",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Kept Student"],
        ],
      },
    ]);
    const mixedWb = await parseExcelWorkbook(mixedBytes, "mixed.xlsx");
    expect(mixedWb.sheets.map((s) => s.name)).toEqual(["ValidClass"]);
    expect(mixedWb.defaultSheetIndex).toBe(0);
    expect(mixedWb.sheets[0]!.rows).toHaveLength(2);
    expect(
      mixedWb.warnings.some((w) => /HugeDump.*skipped.*5,000/i.test(w))
    ).toBe(true);
    expect(mixedWb.warnings.some((w) => /beyond column/i.test(w))).toBe(false);

    // Multi-sheet workbook: oversized visible sheet + valid hidden sheet selects hidden sheet with accurate warnings
    const oversizedAndHiddenBytes = makeWorkbookBytes([
      { name: "HugeVisible", aoa: tooManyRows },
      {
        name: "HiddenValid",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A002", "Hidden Kept"],
        ],
        hidden: true,
      },
    ]);
    const oversizedHiddenWb = await parseExcelWorkbook(
      oversizedAndHiddenBytes,
      "huge-hidden.xlsx"
    );
    expect(oversizedHiddenWb.sheets.map((s) => s.name)).toEqual(["HiddenValid"]);
    expect(
      oversizedHiddenWb.warnings.some((w) => /HugeVisible.*skipped/i.test(w))
    ).toBe(true);
    expect(
      oversizedHiddenWb.warnings.some((w) =>
        /Selected hidden worksheet "HiddenValid".*no usable visible sheet/i.test(w)
      )
    ).toBe(true);

    // Multi-sheet workbook: oversized sheet + empty sheet throws TOO_MANY_ROWS (not EMPTY_WORKBOOK)
    const oversizedAndEmptyBytes = makeWorkbookBytes([
      { name: "HugeOnly", aoa: tooManyRows },
      { name: "Blank", aoa: [] },
    ]);
    await expect(
      parseExcelWorkbook(oversizedAndEmptyBytes, "huge-empty.xlsx")
    ).rejects.toMatchObject({
      code: "TOO_MANY_ROWS",
      message: expect.stringContaining("HugeOnly"),
    });

    // Multi-sheet workbook: all non-empty sheets oversized throws TOO_MANY_ROWS listing them
    const allOversizedBytes = makeWorkbookBytes([
      { name: "HugeOne", aoa: tooManyRows },
      { name: "HugeTwo", aoa: tooManyRows },
    ]);
    await expect(
      parseExcelWorkbook(allOversizedBytes, "all-huge.xlsx")
    ).rejects.toMatchObject({
      code: "TOO_MANY_ROWS",
      message: expect.stringMatching(/HugeOne.*HugeTwo/),
    });

    // Multi-sheet BIFF8 .xls workbook: skip oversized sheet and keep valid sheet
    const mixedBiffBytes = makeWorkbookBytes(
      [
        { name: "HugeBiff", aoa: tooManyRows },
        {
          name: "ValidBiff",
          aoa: [
            ["Roll No", "Student Name"],
            ["112A099", "Kept Legacy Student"],
          ],
        },
      ],
      "biff8"
    );
    const mixedBiffWb = await parseExcelWorkbook(mixedBiffBytes, "mixed.xls");
    expect(mixedBiffWb.sheets.map((s) => s.name)).toEqual(["ValidBiff"]);
    expect(mixedBiffWb.defaultSheetIndex).toBe(0);
    expect(mixedBiffWb.warnings.some((w) => /HugeBiff.*skipped/i.test(w))).toBe(
      true
    );

    // More than 5 oversized sheets truncates the list with "and N more"
    const sixOversizedBytes = makeWorkbookBytes(
      Array.from({ length: 6 }, (_, i) => ({
        name: `Huge${i + 1}`,
        aoa: tooManyRows,
      }))
    );
    await expect(
      parseExcelWorkbook(sixOversizedBytes, "six-huge.xlsx")
    ).rejects.toMatchObject({
      code: "TOO_MANY_ROWS",
      message: expect.stringMatching(
        /"Huge1", "Huge2", "Huge3", "Huge4", "Huge5" and 1 more/
      ),
    });

    // Leading blank rows pushing data past MAX_SHEET_READ_ROWS emits a truncation warning
    const sparseFarWs: XLSX.WorkSheet = {
      "!ref": "A1:B5305",
      A5200: { t: "s", v: "112A001" },
      B5200: { t: "s", v: "Boundary Row" },
      A5305: { t: "s", v: "112A002" },
      B5305: { t: "s", v: "Past Limit" },
    };
    const sparseFarWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(sparseFarWb, sparseFarWs, "SparseFar");
    const sparseFarBytes = new Uint8Array(
      XLSX.write(sparseFarWb, { type: "array", bookType: "xlsx" })
    );
    const parsedSparseFar = await parseExcelWorkbook(sparseFarBytes, "sparse-far.xlsx");
    expect(parsedSparseFar.warnings.some((w) => /only rows 1–/i.test(w))).toBe(true);
  });

  it("returns empty validation rows safely if header-only or identical columns mapped", async () => {
    const headerOnly = makeWorkbookBytes([
      { name: "HeaderOnly", aoa: [["Roll No", "Student Name"]] },
    ]);
    const wb = await parseExcelWorkbook(headerOnly, "headeronly.xlsx");
    const sheet = wb.sheets[0]!;
    const res = validateExcelStudentRows({
      sheet,
      headerRowNumber: 1,
      rollColIndex: 0,
      nameColIndex: 1,
      existingActiveStudentsInClass: [],
    });
    expect(res.summary.total).toBe(0);
    expect(res.rows).toEqual([]);

    const sameCol = validateExcelStudentRows({
      sheet,
      headerRowNumber: null,
      rollColIndex: 0,
      nameColIndex: 0,
      existingActiveStudentsInClass: [],
    });
    expect(sameCol.rows).toEqual([]);
  });

  it("imports validated Excel rows directly into Dexie via bulkImportStudents", async () => {
    const testDb = new CollegeAttendanceDB(`excel_import_${Math.random().toString(36).slice(2)}`);
    await seedDatabaseWithSample(testDb, "2026-12-12");

    const bytes = makeWorkbookBytes([
      {
        name: "NewStudents",
        aoa: [
          ["Roll No", "Student Name"],
          ["112A001", "Existing Active Duplicate"],
          ["112A901", "Excel Imported One"],
          ["112A902", "Excel Imported Two"],
        ],
      },
    ], "biff8");

    const wb = await parseExcelWorkbook(bytes, "new.xls");
    const sheet = wb.sheets[wb.defaultSheetIndex]!;
    const existing = await testDb.students
      .where("class_id")
      .equals("cls-sem-3-ba-general")
      .toArray();
    const mapping = detectSheetMapping(sheet);
    const { rows } = validateExcelStudentRows({
      sheet,
      ...mapping,
      existingActiveStudentsInClass: existing,
    });
    const valid = rows.filter((r) => r.status === "valid");
    expect(valid).toHaveLength(2);

    const added = await bulkImportStudents(
      {
        class_id: "cls-sem-3-ba-general",
        rows: valid.map((r) => ({ roll_no: r.roll_no, name: r.name })),
        faculty_name: "Prof Test",
      },
      testDb
    );
    expect(added).toHaveLength(2);
    expect(added.map((s) => s.roll_no)).toEqual(["112A901", "112A902"]);
    await testDb.delete();
  });
});

describe("Excel Import Error Handling (Corrupt & Spoofed Files)", () => {
  it("rejects empty workbooks", async () => {
    const blank = makeWorkbookBytes([{ name: "Empty", aoa: [] }]);
    await expect(parseExcelWorkbook(blank, "empty.xlsx")).rejects.toMatchObject({
      code: "EMPTY_WORKBOOK",
    });
  });

  it("rejects PDF, image, HTML-as-xlsx, XML-as-xlsx, plain CSV, and garbage binary", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\nfake pdf");
    await expect(parseExcelWorkbook(pdfBytes, "fake.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });
    await expect(parseExcelWorkbook(pdfBytes, "fake.xls")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    await expect(parseExcelWorkbook(pngBytes, "img.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    const htmlBytes = new TextEncoder().encode("<html><body><table><tr><td>A</td></tr></table></body></html>");
    await expect(parseExcelWorkbook(htmlBytes, "portal.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    const xmlBytes = new TextEncoder().encode('<?xml version="1.0"?><Workbook></Workbook>');
    await expect(parseExcelWorkbook(xmlBytes, "sheet.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    const csvBytes = new TextEncoder().encode("Roll,Name\n112A001,Alice\n");
    await expect(parseExcelWorkbook(csvBytes, "renamed.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });
    await expect(parseExcelWorkbook(csvBytes, "renamed.xls")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    const garbageBytes = new Uint8Array([0xff, 0xfe, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    await expect(parseExcelWorkbook(garbageBytes, "garbage.xls")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });
    await expect(parseExcelWorkbook(garbageBytes, "garbage.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });
  });

  it("rejects truncated/corrupted ZIP (.xlsx) and OLE2 (.xls) containers", async () => {
    const truncZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    await expect(parseExcelWorkbook(truncZip, "broken.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    const truncOle = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    await expect(parseExcelWorkbook(truncOle, "broken.xls")).rejects.toMatchObject({
      code: "CORRUPT_FILE",
    });

    const halfTruncatedXlsx = makeWorkbookBytes(
      [{ name: "S", aoa: [["Roll", "Name"], ["1", "A"]] }],
      "xlsx"
    ).slice(0, 200);
    await expect(parseExcelWorkbook(halfTruncatedXlsx, "trunc.xlsx")).rejects.toBeInstanceOf(
      ExcelImportError
    );
  });

  it("classifies spoofed Office docs, non-SpreadsheetML XML, HTML without table, MHTML, RTF, and encrypted files clearly", async () => {
    // HTML with no <table> renamed to .xls
    const htmlNoTable = new TextEncoder().encode("<html><body><p>Not a table</p></body></html>");
    await expect(parseExcelWorkbook(htmlNoTable, "note.xls")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    // Non-SpreadsheetML XML (SVG / Word XML / generic XML) renamed to .xls
    for (const xml of [
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
      '<?xml version="1.0"?><root><item>1</item></root>',
    ]) {
      await expect(
        parseExcelWorkbook(new TextEncoder().encode(xml), "fake.xls")
      ).rejects.toMatchObject({ code: "INVALID_FORMAT" });
    }

    // MHTML web archive and RTF renamed to .xls
    const mhtml = new TextEncoder().encode(
      'MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="B"\r\n\r\n--B\r\n'
    );
    await expect(parseExcelWorkbook(mhtml, "archive.xls")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    const rtf = new TextEncoder().encode("{\\rtf1\\ansi Hello}");
    await expect(parseExcelWorkbook(rtf, "doc.xls")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    // TIFF image renamed to .xlsx
    const tiff = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0]);
    await expect(parseExcelWorkbook(tiff, "scan.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    // Fake .docx ZIP renamed to .xlsx -> INVALID_FORMAT (not CORRUPT_FILE)
    const docxCfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(
      docxCfb,
      "[Content_Types].xml",
      new TextEncoder().encode(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      )
    );
    XLSX.CFB.utils.cfb_add(
      docxCfb,
      "word/document.xml",
      new TextEncoder().encode('<?xml version="1.0"?><w:document/>')
    );
    const docxZip = new Uint8Array(XLSX.CFB.write(docxCfb, { fileType: "zip" }));
    await expect(parseExcelWorkbook(docxZip, "word.xlsx")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    // Fake .doc OLE2 renamed to .xls -> INVALID_FORMAT (not CORRUPT_FILE)
    const docCfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(docCfb, "WordDocument", new TextEncoder().encode("fake doc"));
    const docOle = new Uint8Array(XLSX.CFB.write(docCfb, { fileType: "cfb" }));
    await expect(parseExcelWorkbook(docOle, "word.xls")).rejects.toMatchObject({
      code: "INVALID_FORMAT",
    });

    // Simulated encrypted OOXML .xlsx -> PASSWORD_PROTECTED
    const encXlsxCfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(
      encXlsxCfb,
      "EncryptionInfo",
      new Uint8Array([4, 0, 4, 0, 0x40, 0, 0, 0, 1, 2, 3, 4])
    );
    XLSX.CFB.utils.cfb_add(
      encXlsxCfb,
      "EncryptedPackage",
      new Uint8Array(24)
    );
    const encXlsx = new Uint8Array(XLSX.CFB.write(encXlsxCfb, { fileType: "cfb" }));
    await expect(parseExcelWorkbook(encXlsx, "locked.xlsx")).rejects.toMatchObject({
      code: "PASSWORD_PROTECTED",
    });

    // Simulated password-protected BIFF8 .xls (XOR FILEPASS) -> PASSWORD_PROTECTED
    const bof = new Uint8Array([
      0x09, 0x08, 0x10, 0x00, 0x00, 0x06, 0x05, 0x00,
      0xbb, 0x0d, 0xcc, 0x07, 0x00, 0x00, 0x00, 0x00,
      0x06, 0x00, 0x00, 0x00,
    ]);
    const filepassXor = new Uint8Array([
      0x2f, 0x00, 0x06, 0x00, 0x00, 0x00, 0x12, 0x34, 0x56, 0x78,
    ]);
    const eof = new Uint8Array([0x0a, 0x00, 0x00, 0x00]);
    const workbookStream = new Uint8Array(bof.length + filepassXor.length + eof.length);
    workbookStream.set(bof, 0);
    workbookStream.set(filepassXor, bof.length);
    workbookStream.set(eof, bof.length + filepassXor.length);
    const encXlsCfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(encXlsCfb, "Workbook", workbookStream);
    const encXls = new Uint8Array(XLSX.CFB.write(encXlsCfb, { fileType: "cfb" }));
    await expect(parseExcelWorkbook(encXls, "locked.xls")).rejects.toMatchObject({
      code: "PASSWORD_PROTECTED",
    });
  });

  it("handles leading zero custom numeric format and Excel 365 error literals", async () => {
    const bytes = makeWorkbookBytes([
      {
        name: "Formats",
        aoa: [
          ["Roll No", "Student Name"],
          [123, "Formatted Zero"],
          ["#SPILL!", "Spill Error"],
          ["#BUSY!", "Busy Error"],
        ],
        mutate: (ws) => {
          ws["A2"] = { t: "n", v: 123, z: "00000" };
        },
      },
    ]);
    const wb = await parseExcelWorkbook(bytes, "formats.xlsx");
    const sheet = wb.sheets[0]!;
    const { rows, summary } = validateExcelStudentRows({
      sheet,
      ...detectSheetMapping(sheet),
      existingActiveStudentsInClass: [],
    });
    expect(summary).toEqual({
      total: 3,
      valid: 1,
      duplicateExisting: 0,
      duplicateBatch: 0,
      invalid: 2,
    });
    expect(rows[0]!.roll_no).toBe("00123");
    expect(rows[1]!.error).toContain("#SPILL!");
    expect(rows[2]!.error).toContain("#BUSY!");
  });

  it("recognizes file drags strictly via dataTransfer.types", () => {
    expect(hasDraggedFiles({ types: ["Files"] })).toBe(true);
    expect(hasDraggedFiles({ types: ["text/plain", "Files"] })).toBe(true);
    expect(hasDraggedFiles({ types: ["text/plain"] })).toBe(false);
    expect(hasDraggedFiles({ types: ["text/uri-list", "text/html"] })).toBe(false);
    expect(hasDraggedFiles({ types: [] })).toBe(false);
    expect(hasDraggedFiles(null)).toBe(false);
    expect(hasDraggedFiles(undefined)).toBe(false);
  });
});
