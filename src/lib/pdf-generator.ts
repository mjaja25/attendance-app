import type {
  Content,
  ContextPageSize,
  CustomTableLayout,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import {
  calculateAttendanceSummary,
  calculateSummaryFromStatuses,
  formatPercentage,
  formatPercentageOrDash,
} from "./attendance-math";
import {
  MTC_CREST_DATA_URL,
  MTC_LOGO_ASPECT_RATIO,
  MTC_WATERMARK_DATA_URL,
} from "./college-logo";
import { formatFullMonthLabel, formatLongDate } from "./date-utils";
import type {
  AbsenteesGroupItem,
  AttendanceSessionRecord,
  AttendanceStatus,
  ClassRecord,
  InstitutionSettings,
  MonthlyPaperScope,
  MonthlyStudentSummary,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
} from "./types";

export interface DailyRegisterPdfInput {
  mode: "class-wise" | "period-wise" | "date-wise";
  date: string;
  settings: InstitutionSettings;
  semester?: SemesterRecord | null;
  classItem?: ClassRecord | null;
  subject?: SubjectRecord | null;
  period?: PeriodRecord | null;
  sessions: Array<{
    session: AttendanceSessionRecord;
    className: string;
    semesterName: string;
    subjectName: string;
    subjectCode: string;
    periodName: string;
    periodTimeLabel?: string;
    rows: Array<{
      student: StudentRecord;
      status: AttendanceStatus;
      note?: string;
    }>;
  }>;
}

export interface DailyAbsenteesPdfInput {
  date: string;
  mode: "class" | "period";
  scopeLabel: string;
  settings: InstitutionSettings;
  absentItems: AbsenteesGroupItem[];
  leaveItems: AbsenteesGroupItem[];
}

export interface MonthlyStatementPdfInput {
  month: string;
  mode: "class-wise" | "subject-wise";
  paperScope?: MonthlyPaperScope;
  settings: InstitutionSettings;
  semesterName: string;
  className: string;
  subjectName?: string;
  isLocked: boolean;
  lockedBy?: string;
  rows: MonthlyStudentSummary[];
  sessions: Array<{
    session: AttendanceSessionRecord;
    dateLabel: string;
    periodLabel: string;
    subjectCode: string;
  }>;
}

// 12mm margins in points (~34.02pt)
const MARGIN_12MM = 34;
const BOTTOM_MARGIN_SAFE = 56;
const PORTRAIT_CONTENT_WIDTH = 527; // 595.28 - 68
const LANDSCAPE_CONTENT_WIDTH = 773; // 841.89 - 68

const COLOR_NAVY = "#103778";
// Base tints calibrated for 0.6 fillOpacity over white so the centered watermark stays continuous across zebra rows
const COLOR_HEADER_BG = "#E1E9F5";
const COLOR_ZEBRA = "#F3F7FA";
const COLOR_SHORTAGE_BG = "#FCDFDF";
const COLOR_SECTION_BG = "#F0F3F8";
const COLOR_BORDER = "#CBD5E1";
const COLOR_INK = "#1A2233";
const COLOR_MUTED = "#475569";

const PDF_BRAND_IMAGES = {
  mtcCrest: MTC_CREST_DATA_URL,
  mtcWatermark: MTC_WATERMARK_DATA_URL,
};

const STATUS_STYLE_MAP: Record<
  AttendanceStatus,
  { color: string; bold: boolean }
> = {
  P: { color: "#1E7E57", bold: false },
  A: { color: "#C93636", bold: true },
  L: { color: "#B45309", bold: true },
};

const ACADEMIC_GRID_LAYOUT: CustomTableLayout = {
  hLineWidth: () => 0.5,
  vLineWidth: () => 0.5,
  hLineColor: () => COLOR_BORDER,
  vLineColor: () => COLOR_BORDER,
  fillOpacity: () => 0.6,
  paddingLeft: () => 5,
  paddingRight: () => 5,
  paddingTop: () => 4,
  paddingBottom: () => 4,
};

const COMPACT_GRID_LAYOUT: CustomTableLayout = {
  hLineWidth: () => 0.5,
  vLineWidth: () => 0.5,
  hLineColor: () => COLOR_BORDER,
  vLineColor: () => COLOR_BORDER,
  fillOpacity: () => 0.6,
  paddingLeft: () => 2,
  paddingRight: () => 2,
  paddingTop: () => 3,
  paddingBottom: () => 3,
};

function buildWatermarkBackground(
  orientation: "portrait" | "landscape"
): TDocumentDefinitions["background"] {
  return (_currentPage: number, pageSize: ContextPageSize): Content => {
    const wmWidth = orientation === "landscape" ? 230 : 245;
    const wmHeight = Math.round(wmWidth / MTC_LOGO_ASPECT_RATIO);
    const x = Math.round((pageSize.width - wmWidth) / 2);
    const y = Math.round((pageSize.height - wmHeight) / 2 + 28);
    return {
      image: "mtcWatermark",
      width: wmWidth,
      absolutePosition: { x, y },
    };
  };
}

function buildAccentRule(width: number): Content {
  return {
    canvas: [
      {
        type: "line",
        x1: 0,
        y1: 0,
        x2: width,
        y2: 0,
        lineWidth: 1.5,
        lineColor: COLOR_NAVY,
      },
    ],
    margin: [0, 0, 0, 8],
  };
}

type MetaCellText = string | string[];

function buildInstitutionHeader(params: {
  settings: InstitutionSettings;
  title: string;
  width: number;
  metaRows: Array<
    [MetaCellText, MetaCellText, MetaCellText, MetaCellText, MetaCellText, MetaCellText]
  >;
}): Content[] {
  const { settings, title, width, metaRows } = params;
  return [
    buildAccentRule(width),
    {
      columns: [
        {
          width: 40,
          image: "mtcCrest",
          fit: [34, 34],
          margin: [0, 0, 6, 0],
        },
        {
          width: "*",
          margin: [0, 2, 0, 0],
          stack: [
            {
              text: settings.college_name.toUpperCase(),
              fontSize: 13,
              bold: true,
              color: COLOR_NAVY,
            },
            ...(settings.department_name.trim()
              ? [
                  {
                    text: settings.department_name.trim(),
                    fontSize: 9,
                    color: COLOR_MUTED,
                    margin: [0, 1, 0, 0] as [number, number, number, number],
                  },
                ]
              : []),
          ],
        },
        {
          width: "auto",
          alignment: "right",
          margin: [0, 2, 0, 0],
          stack: [
            {
              text: title,
              fontSize: 11,
              bold: true,
              color: COLOR_NAVY,
            },
            {
              text: "Leave (L) counted as Present",
              fontSize: 7.5,
              italics: true,
              color: COLOR_MUTED,
              margin: [0, 2, 0, 0],
            },
          ],
        },
      ],
      margin: [0, 0, 0, 8],
    },
    {
      table: {
        dontBreakRows: true,
        widths: ["auto", "*", "auto", "*", "auto", "*"],
        body: metaRows.map(([l1, v1, l2, v2, l3, v3]): TableCell[] => [
          { text: l1, fontSize: 8, bold: true, color: COLOR_MUTED, fillColor: COLOR_ZEBRA },
          { text: v1, fontSize: 8.5, bold: true, color: COLOR_INK },
          { text: l2, fontSize: 8, bold: true, color: COLOR_MUTED, fillColor: COLOR_ZEBRA },
          { text: v2, fontSize: 8.5, bold: true, color: COLOR_INK },
          { text: l3, fontSize: 8, bold: true, color: COLOR_MUTED, fillColor: COLOR_ZEBRA },
          { text: v3, fontSize: 8.5, bold: true, color: COLOR_INK },
        ]),
      },
      layout: ACADEMIC_GRID_LAYOUT,
      margin: [0, 0, 0, 10],
    },
  ];
}

function buildSignatureBlock(): Content {
  return {
    unbreakable: true,
    margin: [0, 22, 0, 0],
    columns: [
      { width: "*", text: "" },
      {
        width: "auto",
        columns: [
          {
            width: 130,
            stack: [
              {
                canvas: [
                  {
                    type: "line",
                    x1: 0,
                    y1: 18,
                    x2: 118,
                    y2: 18,
                    lineWidth: 0.5,
                    lineColor: COLOR_MUTED,
                  },
                ],
              },
              {
                text: "Faculty Signature",
                fontSize: 8,
                color: COLOR_MUTED,
                alignment: "center",
                margin: [0, 3, 0, 0],
              },
            ],
          },
          {
            width: 150,
            stack: [
              {
                canvas: [
                  {
                    type: "line",
                    x1: 0,
                    y1: 18,
                    x2: 140,
                    y2: 18,
                    lineWidth: 0.5,
                    lineColor: COLOR_MUTED,
                  },
                ],
              },
              {
                text: "HOD / Principal Verification",
                fontSize: 8,
                color: COLOR_MUTED,
                alignment: "center",
                margin: [0, 3, 0, 0],
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildPageTimestampFooter(
  generatedAt: string
): TDocumentDefinitions["footer"] {
  return (currentPage: number, pageCount: number) => ({
    margin: [MARGIN_12MM, 8, MARGIN_12MM, 12],
    columns: [
      {
        width: "*",
        text: `Page ${currentPage} of ${pageCount}  •  Generated ${generatedAt}`,
        fontSize: 7.5,
        color: COLOR_MUTED,
      },
    ],
  });
}

function buildOfficialFooter(
  generatedAt: string
): TDocumentDefinitions["footer"] {
  return (currentPage: number, pageCount: number) => ({
    margin: [MARGIN_12MM, 6, MARGIN_12MM, 10],
    columns: [
      {
        width: "*",
        text: `Page ${currentPage} of ${pageCount}  •  Generated ${generatedAt}`,
        fontSize: 7.5,
        color: COLOR_MUTED,
        margin: [0, 10, 0, 0],
      },
      {
        width: "auto",
        columns: [
          {
            width: 120,
            stack: [
              {
                canvas: [
                  {
                    type: "line",
                    x1: 0,
                    y1: 12,
                    x2: 112,
                    y2: 12,
                    lineWidth: 0.5,
                    lineColor: COLOR_MUTED,
                  },
                ],
              },
              {
                text: "Faculty Signature",
                fontSize: 7.5,
                color: COLOR_MUTED,
                alignment: "center",
                margin: [0, 2, 0, 0],
              },
            ],
          },
          {
            width: 140,
            stack: [
              {
                canvas: [
                  {
                    type: "line",
                    x1: 0,
                    y1: 12,
                    x2: 132,
                    y2: 12,
                    lineWidth: 0.5,
                    lineColor: COLOR_MUTED,
                  },
                ],
              },
              {
                text: "HOD / Principal Verification",
                fontSize: 7.5,
                color: COLOR_MUTED,
                alignment: "center",
                margin: [0, 2, 0, 0],
              },
            ],
          },
        ],
      },
    ],
  });
}

function makeGeneratedTimestamp(): string {
  const now = new Date();
  return `${now.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  })} ${now.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  })}`;
}

export function buildDailyAttendanceDocDef(
  input: DailyRegisterPdfInput
): TDocumentDefinitions {
  if (input.sessions.length === 0) {
    throw new Error(
      `No saved attendance sessions found for ${input.mode} on ${formatLongDate(input.date)}.`
    );
  }

  const formattedDate = formatLongDate(input.date);
  const firstSession = input.sessions[0]!;
  const modeLabel =
    input.mode === "class-wise"
      ? "Class-wise Register"
      : input.mode === "date-wise"
        ? "Date-wise All Periods"
        : "Period-wise All Classes";

  const subjectName = input.subject?.name ?? firstSession.subjectName;
  const subjectCode = input.subject?.code ?? firstSession.subjectCode;
  const subjectMeta =
    input.mode === "class-wise"
      ? subjectCode
        ? `${subjectName} (${subjectCode})`
        : subjectName
      : modeLabel;

  const periodName = input.period?.name ?? firstSession.periodName;
  const periodTime =
    input.period?.time_label || firstSession.periodTimeLabel || "";
  const distinctPeriods = Array.from(
    new Set(
      input.sessions
        .map((s) => s.session.period_id || s.periodName.trim())
        .filter(Boolean)
    )
  );
  const periodMeta =
    input.mode === "date-wise"
      ? `${distinctPeriods.length} ${distinctPeriods.length === 1 ? "Period" : "Periods"}`
      : periodTime
        ? `${periodName} (${periodTime})`
        : periodName;

  const distinctSemesters = Array.from(
    new Set(input.sessions.map((s) => s.semesterName.trim()).filter(Boolean))
  );
  const semesterMeta =
    input.mode === "period-wise" && distinctSemesters.length > 1
      ? distinctSemesters.length <= 3
        ? distinctSemesters.join(", ")
        : `${distinctSemesters.length} Semesters`
      : distinctSemesters[0] ?? input.semester?.name ?? firstSession.semesterName;

  const distinctClasses = Array.from(
    new Set(
      input.sessions
        .map((s) => s.session.class_id || s.className.trim())
        .filter(Boolean)
    )
  );
  const classMeta =
    input.mode === "period-wise"
      ? distinctClasses.length === 1
        ? firstSession.className
        : `${distinctClasses.length} Classes`
      : input.classItem?.name ?? firstSession.className;

  const distinctFaculties = Array.from(
    new Set(
      input.sessions
        .map((s) => s.session.faculty_name.trim())
        .filter(Boolean)
    )
  );
  const fallbackFaculty = input.settings.faculty_name.trim() || "Faculty";
  const facultyMeta =
    distinctFaculties.length === 0
      ? fallbackFaculty
      : distinctFaculties.length === 1
        ? distinctFaculties[0]!
        : distinctFaculties.length <= 3
          ? distinctFaculties.join(", ")
          : `${distinctFaculties.length} Faculty (${distinctFaculties.slice(0, 2).join(", ")})`;

  const content: Content[] = [
    ...buildInstitutionHeader({
      settings: input.settings,
      title: "DAILY ATTENDANCE REGISTER",
      width: PORTRAIT_CONTENT_WIDTH,
      metaRows: [
        [
          "Semester",
          semesterMeta,
          "Class",
          classMeta,
          "Date",
          formattedDate,
        ],
        [
          "Subject",
          subjectMeta,
          "Period",
          periodMeta,
          "Faculty",
          facultyMeta,
        ],
      ],
    }),
  ];

  input.sessions.forEach((block, sIdx) => {
    const summary = calculateSummaryFromStatuses(block.rows.map((r) => r.status));
    const perLabel = block.periodTimeLabel
      ? `${block.periodName} (${block.periodTimeLabel})`
      : block.periodName;
    const blockFaculty =
      block.session.faculty_name.trim() || fallbackFaculty;

    if (input.sessions.length > 1) {
      content.push({
        text: `${block.className}  •  ${block.subjectName}${block.subjectCode ? ` (${block.subjectCode})` : ""}  •  ${perLabel}  •  Faculty: ${blockFaculty}`,
        fontSize: 9,
        bold: true,
        color: COLOR_NAVY,
        margin: [0, sIdx === 0 ? 0 : 10, 0, 4],
      });
    }

    const body: TableCell[][] = [
      [
        { text: "S.No", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "center" },
        { text: "Roll No", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
        { text: "Student Name", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
        { text: "Status", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "center" },
        { text: "Remarks", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
      ],
      ...block.rows.map((row, idx): TableCell[] => {
        const zebra = idx % 2 === 1 ? COLOR_ZEBRA : undefined;
        const stStyle = STATUS_STYLE_MAP[row.status];
        const statusLabel =
          row.status === "P"
            ? "P"
            : row.status === "A"
              ? "A (Absent)"
              : "L (Leave)";
        const trimmedNote = row.note?.trim();
        const leaveRemark =
          row.status === "L"
            ? trimmedNote
              ? `${trimmedNote} (Counted Present)`
              : "Counted Present"
            : "";
        const remarkText = row.student.is_archived
          ? leaveRemark
            ? `Archived student • ${leaveRemark}`
            : "Archived student"
          : leaveRemark;

        return [
          { text: String(idx + 1), fontSize: 8.5, color: COLOR_MUTED, alignment: "center", fillColor: zebra },
          { text: row.student.roll_no, fontSize: 8.5, color: COLOR_INK, fillColor: zebra },
          { text: row.student.name, fontSize: 8.5, bold: row.status === "A", color: COLOR_INK, fillColor: zebra },
          {
            text: statusLabel,
            fontSize: 8.5,
            bold: stStyle.bold,
            color: stStyle.color,
            alignment: "center",
            fillColor: row.status === "A" ? COLOR_SHORTAGE_BG : zebra,
          },
          { text: remarkText, fontSize: 8, color: COLOR_MUTED, fillColor: zebra },
        ];
      }),
    ];

    content.push({
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: [30, 74, "*", 68, 95],
        body,
      },
      layout: ACADEMIC_GRID_LAYOUT,
    });

    content.push({
      table: {
        dontBreakRows: true,
        widths: ["*"],
        body: [
          [
            {
              text: `Session Tally: Total ${summary.held}  |  Present (P): ${summary.present}  |  Leave (L): ${summary.leave}  |  Absent (A): ${summary.absent}  |  Attendance: ${formatPercentageOrDash(summary)}`,
              fontSize: 8.5,
              bold: true,
              color: COLOR_NAVY,
              fillColor: COLOR_HEADER_BG,
            },
          ],
        ],
      },
      layout: ACADEMIC_GRID_LAYOUT,
      margin: [0, 4, 0, 6],
    });
  });

  // Signatures placed cleanly once at document end
  content.push(buildSignatureBlock());

  return {
    pageSize: "A4",
    pageOrientation: "portrait",
    pageMargins: [MARGIN_12MM, MARGIN_12MM, MARGIN_12MM, BOTTOM_MARGIN_SAFE],
    images: PDF_BRAND_IMAGES,
    background: buildWatermarkBackground("portrait"),
    content,
    footer: buildPageTimestampFooter(makeGeneratedTimestamp()),
    defaultStyle: {
      font: "Roboto",
      fontSize: 9,
      color: COLOR_INK,
    },
  };
}

export function buildDailyAbsenteesDocDef(
  input: DailyAbsenteesPdfInput
): TDocumentDefinitions {
  const formattedDate = formatLongDate(input.date);

  const distinctSectionKeys = new Set(
    [...input.absentItems, ...input.leaveItems].map(
      (item) => item.sectionKey ?? item.groupTitle
    )
  );
  const hasMultipleSections = distinctSectionKeys.size > 1;

  const groupBySection = (items: AbsenteesGroupItem[]) => {
    const sections: Array<{
      key: string;
      title: string;
      items: AbsenteesGroupItem[];
    }> = [];
    const byKey = new Map<string, AbsenteesGroupItem[]>();
    for (const item of items) {
      const key = item.sectionKey ?? item.groupTitle;
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = [];
        byKey.set(key, bucket);
        sections.push({ key, title: item.groupTitle, items: bucket });
      }
      bucket.push(item);
    }
    return sections;
  };

  const buildRows = (
    items: AbsenteesGroupItem[],
    statusCode: "A" | "L"
  ): TableCell[][] => {
    const header: TableCell[] = [
      { text: "S.No", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "center" },
      { text: "Roll No", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
      { text: "Student Name", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
      { text: "Class", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
      { text: "Periods", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
      { text: "Subject(s)", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
    ];

    if (items.length === 0) {
      return [
        header,
        [
          {
            text:
              statusCode === "A"
                ? "Zero absentees recorded for this selection."
                : "No students marked On Leave (L) for this selection.",
            colSpan: 6,
            fontSize: 8.5,
            italics: true,
            color: COLOR_MUTED,
            alignment: "center",
          },
          {},
          {},
          {},
          {},
          {},
        ],
      ];
    }

    const sections = groupBySection(items);
    const showSectionSubheaders =
      hasMultipleSections || sections.length > 1;
    const bodyRows: TableCell[][] = [header];
    let serial = 0;

    for (const section of sections) {
      if (showSectionSubheaders) {
        bodyRows.push([
          {
            text: section.title.toUpperCase(),
            colSpan: 6,
            fontSize: 8.5,
            bold: true,
            color: COLOR_NAVY,
            fillColor: COLOR_SECTION_BG,
          },
          {},
          {},
          {},
          {},
          {},
        ]);
      }

      section.items.forEach((item, secRowIdx) => {
        serial += 1;
        const zebra = secRowIdx % 2 === 1 ? COLOR_ZEBRA : undefined;
        bodyRows.push([
          { text: String(serial), fontSize: 8.5, color: COLOR_MUTED, alignment: "center", fillColor: zebra },
          { text: item.student.roll_no, fontSize: 8.5, color: COLOR_INK, fillColor: zebra },
          {
            text: item.student.name,
            fontSize: 8.5,
            bold: true,
            color: statusCode === "A" ? "#C93636" : "#B45309",
            fillColor: zebra,
          },
          { text: item.classLabel, fontSize: 8.5, color: COLOR_INK, fillColor: zebra },
          { text: item.periodLabels.join(", "), fontSize: 8.5, bold: true, color: COLOR_INK, fillColor: zebra },
          {
            text:
              statusCode === "L" && item.leaveNotes && item.leaveNotes.length > 0
                ? `${item.subjectLabels.join(", ")} (${item.leaveNotes.join(", ")})`
                : item.subjectLabels.join(", "),
            fontSize: 8,
            color: COLOR_MUTED,
            fillColor: zebra,
          },
        ]);
      });
    }

    return bodyRows;
  };

  const uniqueAbsentCount = new Set(
    input.absentItems.map((item) => item.student.id)
  ).size;
  const uniqueLeaveCount = new Set(
    input.leaveItems.map((item) => item.student.id)
  ).size;
  const formatUniqueCount = (unique: number, entries: number): string =>
    entries > unique ? `${unique} (${entries} entries)` : String(unique);

  const content: Content[] = [
    ...buildInstitutionHeader({
      settings: input.settings,
      title: "DAILY ABSENTEES STATEMENT",
      width: PORTRAIT_CONTENT_WIDTH,
      metaRows: [
        [
          "Date",
          formattedDate,
          "Grouping",
          input.mode === "class" ? "Class-wise" : "Period-wise",
          "Faculty",
          input.settings.faculty_name.trim() || "Faculty",
        ],
        [
          "Scope",
          input.scopeLabel,
          ["Absent", " (A)"],
          formatUniqueCount(uniqueAbsentCount, input.absentItems.length),
          ["On ", "Leave (L)"],
          formatUniqueCount(uniqueLeaveCount, input.leaveItems.length),
        ],
      ],
    }),
    {
      text: `ABSENT (A) — ${formatUniqueCount(uniqueAbsentCount, input.absentItems.length)}`,
      fontSize: 9.5,
      bold: true,
      color: "#C93636",
      margin: [0, 0, 0, 4],
    },
    {
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: [28, 70, "*", 75, 65, 115],
        body: buildRows(input.absentItems, "A"),
      },
      layout: ACADEMIC_GRID_LAYOUT,
      margin: [0, 0, 0, 14],
    },
    {
      text: `ON LEAVE (L, COUNTED PRESENT) — ${formatUniqueCount(uniqueLeaveCount, input.leaveItems.length)}`,
      fontSize: 9.5,
      bold: true,
      color: "#B45309",
      margin: [0, 0, 0, 4],
    },
    {
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: [28, 70, "*", 75, 65, 115],
        body: buildRows(input.leaveItems, "L"),
      },
      layout: ACADEMIC_GRID_LAYOUT,
    },
    {
      text: "Note: Leave (L) is counted as Present in % calculation.",
      fontSize: 8,
      italics: true,
      color: COLOR_MUTED,
      margin: [0, 8, 0, 0],
    },
  ];

  return {
    pageSize: "A4",
    pageOrientation: "portrait",
    pageMargins: [MARGIN_12MM, MARGIN_12MM, MARGIN_12MM, BOTTOM_MARGIN_SAFE],
    images: PDF_BRAND_IMAGES,
    background: buildWatermarkBackground("portrait"),
    content,
    footer: buildOfficialFooter(makeGeneratedTimestamp()),
    defaultStyle: {
      font: "Roboto",
      fontSize: 9,
      color: COLOR_INK,
    },
  };
}

export function buildMonthlyStatementDocDef(
  input: MonthlyStatementPdfInput
): TDocumentDefinitions {
  const monthLabel = formatFullMonthLabel(input.month);
  const shortageRows = input.rows.filter((r) => r.isShortage);
  const lockText = input.isLocked
    ? `LOCKED & FINALIZED (${input.lockedBy ?? "Faculty"})`
    : "DRAFT (UNLOCKED)";

  let totalHeld = 0;
  let totalPresent = 0;
  let totalLeave = 0;
  let totalAbsent = 0;
  let minHeld = input.rows.length > 0 ? Number.POSITIVE_INFINITY : 0;
  let maxHeld = 0;

  for (const r of input.rows) {
    totalHeld += r.held;
    totalPresent += r.present;
    totalLeave += r.leave;
    totalAbsent += r.absent;
    if (r.held < minHeld) minHeld = r.held;
    if (r.held > maxHeld) maxHeld = r.held;
  }
  if (!Number.isFinite(minHeld)) minHeld = 0;

  const aggregateSummary = calculateAttendanceSummary({
    present: totalPresent,
    absent: totalAbsent,
    leave: totalLeave,
  });

  const content: Content[] = [
    ...buildInstitutionHeader({
      settings: input.settings,
      title: "MONTHLY CONSOLIDATED ATTENDANCE",
      width: LANDSCAPE_CONTENT_WIDTH,
      metaRows: [
        [
          "Month",
          monthLabel,
          "Semester",
          input.semesterName,
          "Class",
          input.className,
        ],
        [
          "Report Type",
          input.mode === "subject-wise"
            ? `Subject-wise: ${input.subjectName ?? "Subject"}`
            : input.paperScope === "core"
              ? "Class-wise (Core & Whole-Class Papers)"
              : input.paperScope === "custom"
                ? "Class-wise (Elective / Custom Papers)"
                : "Class-wise (All Subjects)",
          "Register Status",
          lockText,
          "Prepared By",
          input.settings.faculty_name || "Faculty",
        ],
      ],
    }),
  ];

  if (input.mode === "subject-wise" && input.sessions.length > 0) {
    // Chunk session columns (max 14 date columns per grid block) so A4 Landscape never overflows horizontally
    const MAX_COLS = 14;
    const chunks: MonthlyStatementPdfInput["sessions"][] = [];
    for (let i = 0; i < input.sessions.length; i += MAX_COLS) {
      chunks.push(input.sessions.slice(i, i + MAX_COLS));
    }

    chunks.forEach((sessionChunk, chunkIdx) => {
      const isLastChunk = chunkIdx === chunks.length - 1;
      if (chunks.length > 1) {
        content.push({
          text: `Session Grid Part ${chunkIdx + 1} of ${chunks.length}`,
          fontSize: 8.5,
          bold: true,
          color: COLOR_NAVY,
          pageBreak: chunkIdx > 0 ? "before" : undefined,
          margin: [0, 0, 0, 4],
        });
      }

      const headerRow: TableCell[] = [
        { text: "Roll No", fontSize: 7.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
        { text: "Student Name", fontSize: 7.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
        ...sessionChunk.map(
          (s): TableCell => ({
            text: `${s.dateLabel.replace(" ", "\n")}\n${s.periodLabel}`,
            fontSize: 6.5,
            bold: true,
            color: COLOR_NAVY,
            fillColor: COLOR_HEADER_BG,
            alignment: "center",
          })
        ),
        ...(isLastChunk
          ? [
              { text: "Held", fontSize: 7.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" as const },
              { text: "P", fontSize: 7.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" as const },
              { text: "L", fontSize: 7.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" as const },
              { text: "A", fontSize: 7.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" as const },
              { text: "%", fontSize: 7.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" as const },
            ]
          : []),
      ];

      const bodyRows: TableCell[][] = input.rows.map((row, rIdx) => {
        const rowBg = row.isShortage
          ? COLOR_SHORTAGE_BG
          : rIdx % 2 === 1
            ? COLOR_ZEBRA
            : undefined;

        const sessionCells: TableCell[] = sessionChunk.map((s) => {
          const st = row.bySessionId[s.session.id];
          if (!st) {
            return {
              text: "-",
              fontSize: 7.5,
              color: COLOR_MUTED,
              alignment: "center",
              fillColor: rowBg,
            };
          }
          const stStyle = STATUS_STYLE_MAP[st];
          return {
            text: st,
            fontSize: 7.5,
            bold: stStyle.bold,
            color: stStyle.color,
            alignment: "center",
            fillColor: st === "A" ? COLOR_SHORTAGE_BG : rowBg,
          };
        });

        const summaryCells: TableCell[] = isLastChunk
          ? [
              { text: String(row.held), fontSize: 8, alignment: "right", fillColor: rowBg },
              { text: String(row.present), fontSize: 8, alignment: "right", fillColor: rowBg },
              { text: String(row.leave), fontSize: 8, color: "#B45309", alignment: "right", fillColor: rowBg },
              { text: String(row.absent), fontSize: 8, color: "#C93636", alignment: "right", fillColor: rowBg },
              {
                text: formatPercentageOrDash(row),
                fontSize: 8,
                bold: true,
                color: row.held === 0 ? COLOR_MUTED : row.isShortage ? "#C93636" : "#1E7E57",
                alignment: "right",
                fillColor: rowBg,
              },
            ]
          : [];

        return [
          { text: row.student.roll_no, fontSize: 7.5, fillColor: rowBg },
          {
            text: row.student.is_archived ? `${row.student.name} (Arch.)` : row.student.name,
            fontSize: 8,
            bold: row.isShortage,
            fillColor: rowBg,
          },
          ...sessionCells,
          ...summaryCells,
        ];
      });

      if (isLastChunk && input.rows.length > 0) {
        const spanLen = 2 + sessionChunk.length;
        const closingRow: TableCell[] = [
          {
            text: `CLASS TOTAL / AVERAGE (${input.rows.length} Students)`,
            colSpan: spanLen,
            fontSize: 8,
            bold: true,
            color: COLOR_NAVY,
            fillColor: COLOR_HEADER_BG,
            alignment: "right",
          },
          ...Array.from({ length: spanLen - 1 }, () => ({})),
          { text: String(totalHeld), fontSize: 8, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" },
          { text: String(totalPresent), fontSize: 8, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" },
          { text: String(totalLeave), fontSize: 8, bold: true, color: "#B45309", fillColor: COLOR_HEADER_BG, alignment: "right" },
          { text: String(totalAbsent), fontSize: 8, bold: true, color: "#C93636", fillColor: COLOR_HEADER_BG, alignment: "right" },
          { text: formatPercentageOrDash(aggregateSummary), fontSize: 8, bold: true, color: aggregateSummary.held === 0 ? COLOR_MUTED : COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" },
        ];
        bodyRows.push(closingRow);
      }

      const widths: Array<number | string> = [
        58,
        "*",
        ...sessionChunk.map(() => 24),
        ...(isLastChunk ? [30, 26, 26, 26, 42] : []),
      ];

      content.push({
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths,
          body: [headerRow, ...bodyRows],
        },
        layout: COMPACT_GRID_LAYOUT,
      });
    });
  } else {
    // Class-wise Consolidated Summary Table
    const body: TableCell[][] = [
      [
        { text: "S.No", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "center" },
        { text: "Roll No", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
        { text: "Student Name", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
        { text: "Held", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" },
        { text: "Present (P)", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" },
        { text: "Leave (L)", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" },
        { text: "Absent (A)", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" },
        { text: "Attendance %", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG, alignment: "right" },
        { text: "Status", fontSize: 8.5, bold: true, color: COLOR_NAVY, fillColor: COLOR_HEADER_BG },
      ],
      ...input.rows.map((row, idx): TableCell[] => {
        const rowBg = row.isShortage
          ? COLOR_SHORTAGE_BG
          : idx % 2 === 1
            ? COLOR_ZEBRA
            : undefined;
        const pctColor =
          row.held === 0 ? COLOR_MUTED : row.isShortage ? "#C93636" : "#1E7E57";

        return [
          { text: String(idx + 1), fontSize: 8.5, color: COLOR_MUTED, alignment: "center", fillColor: rowBg },
          { text: row.student.roll_no, fontSize: 8.5, color: COLOR_INK, fillColor: rowBg },
          {
            text: row.student.is_archived ? `${row.student.name} (Archived)` : row.student.name,
            fontSize: 8.5,
            bold: row.isShortage,
            color: COLOR_INK,
            fillColor: rowBg,
          },
          { text: String(row.held), fontSize: 8.5, alignment: "right", fillColor: rowBg },
          { text: String(row.present), fontSize: 8.5, alignment: "right", fillColor: rowBg },
          { text: String(row.leave), fontSize: 8.5, color: "#B45309", alignment: "right", fillColor: rowBg },
          { text: String(row.absent), fontSize: 8.5, color: "#C93636", alignment: "right", fillColor: rowBg },
          {
            text: formatPercentageOrDash(row),
            fontSize: 8.5,
            bold: true,
            color: pctColor,
            alignment: "right",
            fillColor: rowBg,
          },
          {
            text: row.isShortage ? "SHORTAGE (<75%)" : row.held === 0 ? "No Sessions" : "Satisfactory",
            fontSize: 8,
            bold: row.isShortage,
            color: row.isShortage ? "#C93636" : COLOR_MUTED,
            fillColor: rowBg,
          },
        ];
      }),
    ];

    if (input.rows.length > 0) {
      body.push([
        { text: "", fillColor: COLOR_HEADER_BG },
        { text: "", fillColor: COLOR_HEADER_BG },
        {
          text: `CLASS TOTAL / AVERAGE (${input.rows.length} Students)`,
          fontSize: 8.5,
          bold: true,
          color: COLOR_NAVY,
          fillColor: COLOR_HEADER_BG,
        },
        { text: String(totalHeld), fontSize: 8.5, bold: true, color: COLOR_NAVY, alignment: "right", fillColor: COLOR_HEADER_BG },
        { text: String(totalPresent), fontSize: 8.5, bold: true, color: COLOR_NAVY, alignment: "right", fillColor: COLOR_HEADER_BG },
        { text: String(totalLeave), fontSize: 8.5, bold: true, color: "#B45309", alignment: "right", fillColor: COLOR_HEADER_BG },
        { text: String(totalAbsent), fontSize: 8.5, bold: true, color: "#C93636", alignment: "right", fillColor: COLOR_HEADER_BG },
        {
          text: formatPercentageOrDash(aggregateSummary),
          fontSize: 8.5,
          bold: true,
          color:
            aggregateSummary.held === 0
              ? COLOR_MUTED
              : aggregateSummary.isShortage
                ? "#C93636"
                : "#1E7E57",
          alignment: "right",
          fillColor: COLOR_HEADER_BG,
        },
        {
          text:
            aggregateSummary.held === 0
              ? "No Sessions"
              : shortageRows.length > 0
                ? `${shortageRows.length} Shortage`
                : "All >= 75%",
          fontSize: 8,
          bold: true,
          color:
            aggregateSummary.held === 0
              ? COLOR_MUTED
              : shortageRows.length > 0
                ? "#C93636"
                : "#1E7E57",
          fillColor: COLOR_HEADER_BG,
        },
      ]);
    }

    content.push({
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: [32, 82, "*", 48, 62, 58, 62, 72, 92],
        body,
      },
      layout: ACADEMIC_GRID_LAYOUT,
    });
  }

  // Shortage Summary (< 75%) as a clean 2-column table with unbreakable header
  if (shortageRows.length > 0) {
    const shortageTableBody: TableCell[][] = [
      [
        {
          text: `SHORTAGE SUMMARY (< 75.0%): ${shortageRows.length} ${shortageRows.length === 1 ? "STUDENT" : "STUDENTS"}`,
          colSpan: 2,
          fontSize: 8.5,
          bold: true,
          color: "#C93636",
          fillColor: COLOR_SHORTAGE_BG,
          unbreakable: true,
        },
        {},
      ],
    ];

    for (let i = 0; i < shortageRows.length; i += 2) {
      const left = shortageRows[i]!;
      const right = shortageRows[i + 1];
      const fmtItem = (idx: number, r: MonthlyStudentSummary) =>
        `${idx + 1}. ${r.student.roll_no} — ${r.student.name} (${formatPercentage(r)}, ${r.attended}/${r.held})`;

      shortageTableBody.push([
        { text: fmtItem(i, left), fontSize: 8, color: COLOR_INK },
        right
          ? { text: fmtItem(i + 1, right), fontSize: 8, color: COLOR_INK }
          : { text: "", fontSize: 8 },
      ]);
    }

    content.push({
      margin: [0, 10, 0, 0],
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: ["*", "*"],
        body: shortageTableBody,
      },
      layout: ACADEMIC_GRID_LAYOUT,
    });
  } else {
    content.push({
      margin: [0, 10, 0, 0],
      unbreakable: true,
      stack: [
        {
          text: "SHORTAGE SUMMARY (< 75.0%): 0 STUDENTS",
          fontSize: 8.5,
          bold: true,
          color: "#1E7E57",
        },
        {
          text: "All students meet the >= 75.0% attendance requirement.",
          fontSize: 8,
          color: COLOR_MUTED,
          margin: [0, 2, 0, 0],
        },
      ],
    });
  }

  // Dynamic notes
  if (input.rows.length > 1 && minHeld !== maxHeld) {
    content.push({
      text: `Note: Total Held sessions vary across students (${minHeld}–${maxHeld}) due to elective subject enrollment.`,
      fontSize: 8,
      italics: true,
      color: COLOR_MUTED,
      margin: [0, 6, 0, 0],
    });
  }

  content.push({
    text: "Note: Leave (L) is counted as Present in % calculation (Attendance % = ((P + L) / Held) * 100).",
    fontSize: 8,
    italics: true,
    color: COLOR_MUTED,
    margin: [0, 3, 0, 0],
  });

  return {
    pageSize: "A4",
    pageOrientation: "landscape",
    pageMargins: [MARGIN_12MM, MARGIN_12MM, MARGIN_12MM, BOTTOM_MARGIN_SAFE],
    images: PDF_BRAND_IMAGES,
    background: buildWatermarkBackground("landscape"),
    content,
    footer: buildOfficialFooter(makeGeneratedTimestamp()),
    defaultStyle: {
      font: "Roboto",
      fontSize: 8.5,
      color: COLOR_INK,
    },
  };
}

async function getPdfMakeClient() {
  const pdfMakeImport = await import("pdfmake/build/pdfmake");
  const vfsFontsImport = await import("pdfmake/build/vfs_fonts");

  const pdfMake = (
    (pdfMakeImport as unknown as { default?: typeof pdfMakeImport }).default ??
    pdfMakeImport
  ) as typeof import("pdfmake/build/pdfmake") & {
    addVirtualFileSystem?: (vfs: Record<string, string>) => void;
    vfs?: Record<string, string>;
  };

  const vfsCandidate = vfsFontsImport as unknown as {
    default?: Record<string, string> & { pdfMake?: { vfs?: Record<string, string> } };
    pdfMake?: { vfs?: Record<string, string> };
  } & Record<string, string>;

  const vfs: Record<string, string> =
    vfsCandidate.pdfMake?.vfs ??
    vfsCandidate.default?.pdfMake?.vfs ??
    (vfsCandidate.default as Record<string, string>) ??
    (vfsCandidate as Record<string, string>);

  if (typeof pdfMake.addVirtualFileSystem === "function") {
    pdfMake.addVirtualFileSystem(vfs);
  }
  pdfMake.vfs = vfs;

  return { pdfMake, vfs };
}

function isIosBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const nav = typeof navigator !== "undefined" ? (navigator as { standalone?: boolean }) : null;
  if (nav?.standalone) return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(display-mode: standalone)").matches;
  }
  return false;
}

const PDF_SHEET_ID = "mtc-pdf-fallback-sheet";
let activeSheetBlobUrl: string | null = null;
let activeSheetEscListener: ((e: KeyboardEvent) => void) | null = null;

function removeExistingPdfSheet(): void {
  if (typeof document === "undefined") return;
  if (activeSheetEscListener) {
    document.removeEventListener("keydown", activeSheetEscListener);
    activeSheetEscListener = null;
  }
  const existing = document.getElementById(PDF_SHEET_ID);
  if (existing) {
    if (document.body.contains(existing)) {
      document.body.removeChild(existing);
    } else {
      existing.remove();
    }
  }
  if (activeSheetBlobUrl) {
    try {
      URL.revokeObjectURL(activeSheetBlobUrl);
    } catch {
      // Ignore revoke errors
    }
    activeSheetBlobUrl = null;
  }
}

function mountIosPdfFallbackSheet(
  blob: Blob,
  url: string,
  filename: string
): void {
  if (typeof document === "undefined" || !document.body) return;
  removeExistingPdfSheet();
  activeSheetBlobUrl = url;

  const backdrop = document.createElement("div");
  backdrop.id = PDF_SHEET_ID;
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-labelledby", "mtc-pdf-sheet-title");
  Object.assign(backdrop.style, {
    position: "fixed",
    inset: "0",
    zIndex: "9999",
    backgroundColor: "rgba(15, 23, 42, 0.45)",
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "center",
    padding: "16px",
  });

  const panel = document.createElement("div");
  Object.assign(panel.style, {
    width: "100%",
    maxWidth: "420px",
    backgroundColor: "#FFFFFF",
    borderRadius: "8px",
    border: "1px solid #CBD5E1",
    padding: "16px",
    boxShadow: "0 10px 25px rgba(15, 23, 42, 0.18)",
    fontFamily: "system-ui, -apple-system, sans-serif",
  });

  const titleEl = document.createElement("h2");
  titleEl.id = "mtc-pdf-sheet-title";
  titleEl.textContent = "PDF Ready";
  Object.assign(titleEl.style, {
    margin: "0 0 4px 0",
    fontSize: "15px",
    fontWeight: "700",
    color: "#103778",
  });

  const fileEl = document.createElement("p");
  fileEl.textContent = filename;
  Object.assign(fileEl.style, {
    margin: "0 0 12px 0",
    fontSize: "12px",
    color: "#475569",
    wordBreak: "break-all",
  });

  const actions = document.createElement("div");
  Object.assign(actions.style, {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  });

  const closeSheet = () => {
    removeExistingPdfSheet();
  };

  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.textContent = "Share / Save to Files";
    Object.assign(shareBtn.style, {
      height: "42px",
      borderRadius: "4px",
      border: "none",
      backgroundColor: "#103778",
      color: "#FFFFFF",
      fontSize: "13px",
      fontWeight: "700",
      cursor: "pointer",
    });
    shareBtn.addEventListener("click", () => {
      const file = new File([blob], filename, { type: "application/pdf" });
      void navigator
        .share({ files: [file], title: filename })
        .catch(() => undefined);
    });
    actions.appendChild(shareBtn);
  }

  const downloadLink = document.createElement("a");
  downloadLink.href = url;
  downloadLink.download = filename;
  downloadLink.rel = "noopener";
  downloadLink.textContent = "Download PDF";
  Object.assign(downloadLink.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    height: "42px",
    borderRadius: "4px",
    border: "1px solid #CBD5E1",
    backgroundColor: "#F8FAFC",
    color: "#103778",
    fontSize: "13px",
    fontWeight: "600",
    textDecoration: "none",
  });
  actions.appendChild(downloadLink);

  const openLink = document.createElement("a");
  openLink.href = url;
  openLink.target = "_blank";
  openLink.rel = "noopener noreferrer";
  openLink.textContent = "Open in New Tab";
  Object.assign(openLink.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    height: "40px",
    borderRadius: "4px",
    border: "1px solid #E5E9F0",
    backgroundColor: "#FFFFFF",
    color: "#475569",
    fontSize: "13px",
    fontWeight: "600",
    textDecoration: "none",
  });
  actions.appendChild(openLink);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "Close";
  Object.assign(closeBtn.style, {
    height: "40px",
    borderRadius: "4px",
    border: "none",
    backgroundColor: "transparent",
    color: "#475569",
    fontSize: "13px",
    fontWeight: "600",
    cursor: "pointer",
  });
  closeBtn.addEventListener("click", closeSheet);
  actions.appendChild(closeBtn);

  panel.appendChild(titleEl);
  panel.appendChild(fileEl);
  panel.appendChild(actions);
  backdrop.appendChild(panel);

  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) closeSheet();
  });

  activeSheetEscListener = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") closeSheet();
  };
  document.addEventListener("keydown", activeSheetEscListener);
  document.body.appendChild(backdrop);
  closeBtn.focus();
}

async function deliverPdf(
  docDefinition: TDocumentDefinitions,
  filename: string
): Promise<void> {
  const { pdfMake, vfs } = await getPdfMakeClient();
  const pdfDoc = pdfMake.createPdf(docDefinition, undefined, undefined, vfs);

  const blob = await new Promise<Blob>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("PDF generation timed out. Please try again."));
    }, 20_000);
    try {
      pdfDoc.getBlob((result) => {
        clearTimeout(timer);
        if (!result || result.size === 0) {
          reject(new Error("Generated PDF document was empty."));
          return;
        }
        resolve(result);
      });
    } catch (err) {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error("Failed to render PDF."));
    }
  });

  // Mobile iOS Safari / standalone PWA safe delivery
  if (isIosBrowser()) {
    const file = new File([blob], filename, { type: "application/pdf" });
    if (
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [file] })
    ) {
      try {
        await navigator.share({ files: [file], title: filename });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        // Expired activation (NotAllowedError) or share block -> safe fallback sheet/window
      }
    }
    const url = URL.createObjectURL(blob);
    if (!isStandalonePwa()) {
      const opened = window.open(url, "_blank");
      if (opened) {
        setTimeout(() => URL.revokeObjectURL(url), 300_000);
        return;
      }
    }
    mountIosPdfFallbackSheet(blob, url, filename);
    return;
  }

  // Desktop & Android Chrome direct offline Blob download
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function sanitizeFilenameSegment(str: string, fallback = "report"): string {
  const cleaned = str
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  return cleaned || fallback;
}

export async function generateDailyAttendancePdf(
  input: DailyRegisterPdfInput
): Promise<void> {
  const docDef = buildDailyAttendanceDocDef(input);
  const tag = sanitizeFilenameSegment(
    input.classItem?.name ?? input.period?.name ?? input.mode,
    sanitizeFilenameSegment(input.mode, "register")
  );
  await deliverPdf(docDef, `daily-register-${tag}-${input.date}.pdf`);
}

export async function generateDailyAbsenteesPdf(
  input: DailyAbsenteesPdfInput
): Promise<void> {
  const docDef = buildDailyAbsenteesDocDef(input);
  await deliverPdf(docDef, `daily-absentees-${input.mode}-${input.date}.pdf`);
}

export async function generateMonthlyStatementPdf(
  input: MonthlyStatementPdfInput
): Promise<void> {
  const docDef = buildMonthlyStatementDocDef(input);
  const clsTag = sanitizeFilenameSegment(input.className, "class");
  await deliverPdf(docDef, `monthly-attendance-${clsTag}-${input.month}.pdf`);
}
