import type {
  Content,
  CustomTableLayout,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import {
  calculateSummaryFromStatuses,
  formatPercentage,
} from "./attendance-math";
import { formatFullMonthLabel, formatLongDate } from "./date-utils";
import type {
  AbsenteesGroupItem,
  AttendanceSessionRecord,
  AttendanceStatus,
  ClassRecord,
  InstitutionSettings,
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
    rows: Array<{
      student: StudentRecord;
      status: AttendanceStatus;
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
const PORTRAIT_CONTENT_WIDTH = 527; // 595.28 - 68
const LANDSCAPE_CONTENT_WIDTH = 773; // 841.89 - 68

const COLOR_NAVY = "#103778";
const COLOR_HEADER_BG = "#EDF2F9";
const COLOR_ZEBRA = "#F8FAFC";
const COLOR_SHORTAGE_BG = "#FDECEC";
const COLOR_BORDER = "#CBD5E1";
const COLOR_INK = "#1A2233";
const COLOR_MUTED = "#475569";

const STATUS_STYLE_MAP: Record<
  AttendanceStatus,
  { color: string; bold: boolean }
> = {
  P: { color: "#2B8A62", bold: false },
  A: { color: "#C93636", bold: true },
  L: { color: "#C27816", bold: true },
};

const ACADEMIC_GRID_LAYOUT: CustomTableLayout = {
  hLineWidth: () => 0.5,
  vLineWidth: () => 0.5,
  hLineColor: () => COLOR_BORDER,
  vLineColor: () => COLOR_BORDER,
  paddingLeft: () => 5,
  paddingRight: () => 5,
  paddingTop: () => 4,
  paddingBottom: () => 4,
};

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

function buildInstitutionHeader(params: {
  settings: InstitutionSettings;
  title: string;
  width: number;
  metaRows: Array<[string, string, string, string, string, string]>;
}): Content[] {
  const { settings, title, width, metaRows } = params;
  return [
    buildAccentRule(width),
    {
      columns: [
        {
          width: "*",
          stack: [
            {
              text: settings.college_name.toUpperCase(),
              fontSize: 13,
              bold: true,
              color: COLOR_NAVY,
            },
            {
              text: settings.department_name,
              fontSize: 9,
              color: COLOR_MUTED,
              margin: [0, 1, 0, 0],
            },
          ],
        },
        {
          width: "auto",
          alignment: "right",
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
  })} ${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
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

  const content: Content[] = [
    ...buildInstitutionHeader({
      settings: input.settings,
      title: "DAILY ATTENDANCE REGISTER",
      width: PORTRAIT_CONTENT_WIDTH,
      metaRows: [
        [
          "Semester",
          input.semester?.name ?? firstSession.semesterName,
          "Class",
          input.mode === "period-wise"
            ? `${input.sessions.length} Classes`
            : input.classItem?.name ?? firstSession.className,
          "Date",
          formattedDate,
        ],
        [
          "Subject",
          input.mode === "class-wise"
            ? input.subject?.name ?? firstSession.subjectName
            : modeLabel,
          "Period",
          input.mode === "date-wise"
            ? `${input.sessions.length} Periods`
            : input.period?.name ?? firstSession.periodName,
          "Faculty",
          input.settings.faculty_name,
        ],
      ],
    }),
  ];

  input.sessions.forEach((block, sIdx) => {
    const summary = calculateSummaryFromStatuses(block.rows.map((r) => r.status));

    if (input.sessions.length > 1) {
      content.push({
        text: `${block.className}  •  ${block.subjectName}${block.subjectCode ? ` (${block.subjectCode})` : ""}  •  ${block.periodName}  •  Faculty: ${block.session.faculty_name}`,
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
        const remarkText = row.student.is_archived
          ? "Archived student"
          : row.status === "L"
            ? "Counted Present"
            : "";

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
        widths: [30, 74, "*", 68, 95],
        body,
      },
      layout: ACADEMIC_GRID_LAYOUT,
    });

    content.push({
      text: `Session Tally: Total ${summary.held}  |  Present (P): ${summary.present}  |  Leave (L): ${summary.leave}  |  Absent (A): ${summary.absent}  |  Attendance: ${formatPercentage(summary)}`,
      fontSize: 8.5,
      bold: true,
      color: COLOR_INK,
      margin: [0, 4, 0, 4],
    });
  });

  return {
    pageSize: "A4",
    pageOrientation: "portrait",
    pageMargins: [MARGIN_12MM, MARGIN_12MM, MARGIN_12MM, 48],
    content,
    footer: buildOfficialFooter(makeGeneratedTimestamp()),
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

    return [
      header,
      ...items.map((item, idx): TableCell[] => {
        const zebra = idx % 2 === 1 ? COLOR_ZEBRA : undefined;
        return [
          { text: String(idx + 1), fontSize: 8.5, color: COLOR_MUTED, alignment: "center", fillColor: zebra },
          { text: item.student.roll_no, fontSize: 8.5, color: COLOR_INK, fillColor: zebra },
          {
            text: item.student.name,
            fontSize: 8.5,
            bold: true,
            color: statusCode === "A" ? "#C93636" : "#C27816",
            fillColor: zebra,
          },
          { text: item.classLabel, fontSize: 8.5, color: COLOR_INK, fillColor: zebra },
          { text: item.periodLabels.join(", "), fontSize: 8.5, bold: true, color: COLOR_INK, fillColor: zebra },
          { text: item.subjectLabels.join(", "), fontSize: 8, color: COLOR_MUTED, fillColor: zebra },
        ];
      }),
    ];
  };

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
          input.settings.faculty_name,
        ],
        [
          "Scope",
          input.scopeLabel,
          "Absent (A)",
          String(input.absentItems.length),
          "On Leave (L)",
          String(input.leaveItems.length),
        ],
      ],
    }),
    {
      text: `ABSENT (A) — ${input.absentItems.length} ${input.absentItems.length === 1 ? "STUDENT" : "STUDENTS"}`,
      fontSize: 9.5,
      bold: true,
      color: "#C93636",
      margin: [0, 0, 0, 4],
    },
    {
      table: {
        headerRows: 1,
        widths: [28, 70, "*", 75, 65, 115],
        body: buildRows(input.absentItems, "A"),
      },
      layout: ACADEMIC_GRID_LAYOUT,
      margin: [0, 0, 0, 14],
    },
    {
      text: `ON LEAVE (L) — COUNTED AS PRESENT (${input.leaveItems.length})`,
      fontSize: 9.5,
      bold: true,
      color: "#C27816",
      margin: [0, 0, 0, 4],
    },
    {
      table: {
        headerRows: 1,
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
    pageMargins: [MARGIN_12MM, MARGIN_12MM, MARGIN_12MM, 48],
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
    ? `Locked (${input.lockedBy ?? "Faculty"})`
    : "Open / Unlocked";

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
            : "Class-wise (All Subjects)",
          "Register Status",
          lockText,
          "Prepared By",
          input.settings.faculty_name,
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
          margin: [0, chunkIdx === 0 ? 0 : 8, 0, 3],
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
            fillColor: rowBg,
          };
        });

        const summaryCells: TableCell[] = isLastChunk
          ? [
              { text: String(row.held), fontSize: 8, alignment: "right", fillColor: rowBg },
              { text: String(row.present), fontSize: 8, alignment: "right", fillColor: rowBg },
              { text: String(row.leave), fontSize: 8, color: "#C27816", alignment: "right", fillColor: rowBg },
              { text: String(row.absent), fontSize: 8, color: "#C93636", alignment: "right", fillColor: rowBg },
              {
                text: formatPercentage(row),
                fontSize: 8,
                bold: true,
                color: row.held === 0 ? COLOR_MUTED : row.isShortage ? "#C93636" : "#2B8A62",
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

      const widths: Array<number | string> = [
        58,
        "*",
        ...sessionChunk.map(() => 24),
        ...(isLastChunk ? [28, 22, 22, 22, 38] : []),
      ];

      content.push({
        table: {
          headerRows: 1,
          widths,
          body: [headerRow, ...bodyRows],
        },
        layout: ACADEMIC_GRID_LAYOUT,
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
          row.held === 0 ? COLOR_MUTED : row.isShortage ? "#C93636" : "#2B8A62";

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
          { text: String(row.leave), fontSize: 8.5, color: "#C27816", alignment: "right", fillColor: rowBg },
          { text: String(row.absent), fontSize: 8.5, color: "#C93636", alignment: "right", fillColor: rowBg },
          {
            text: formatPercentage(row),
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

    content.push({
      table: {
        headerRows: 1,
        widths: [32, 82, "*", 48, 62, 58, 62, 72, 92],
        body,
      },
      layout: ACADEMIC_GRID_LAYOUT,
    });
  }

  // Shortage Summary (< 75%)
  content.push({
    margin: [0, 10, 0, 0],
    stack: [
      {
        text: `SHORTAGE SUMMARY (< 75.0%): ${shortageRows.length} ${shortageRows.length === 1 ? "STUDENT" : "STUDENTS"}`,
        fontSize: 8.5,
        bold: true,
        color: shortageRows.length > 0 ? "#C93636" : "#2B8A62",
      },
      ...(shortageRows.length > 0
        ? [
            {
              text: shortageRows
                .map(
                  (r) =>
                    `${r.student.roll_no} ${r.student.name} (${formatPercentage(r)}, ${r.attended}/${r.held})`
                )
                .join("  •  "),
              fontSize: 8,
              color: COLOR_INK,
              margin: [0, 2, 0, 0] as [number, number, number, number],
            },
          ]
        : [
            {
              text: "All students meet the >= 75.0% attendance requirement.",
              fontSize: 8,
              color: COLOR_MUTED,
              margin: [0, 2, 0, 0] as [number, number, number, number],
            },
          ]),
      {
        text: "Note: Leave (L) is counted as Present in % calculation (Attendance % = ((P + L) / Held) * 100).",
        fontSize: 8,
        italics: true,
        color: COLOR_MUTED,
        margin: [0, 4, 0, 0],
      },
    ],
  });

  return {
    pageSize: "A4",
    pageOrientation: "landscape",
    pageMargins: [MARGIN_12MM, MARGIN_12MM, MARGIN_12MM, 48],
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

async function deliverPdf(
  docDefinition: TDocumentDefinitions,
  filename: string
): Promise<void> {
  const { pdfMake, vfs } = await getPdfMakeClient();
  const pdfDoc = pdfMake.createPdf(docDefinition, undefined, undefined, vfs);

  const blob = await new Promise<Blob>((resolve) => {
    pdfDoc.getBlob((result) => resolve(result));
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
      } catch {
        // User dismissed share sheet or share unavailable; fall back to opening Blob URL
      }
    }
    const url = URL.createObjectURL(blob);
    const opened = window.open(url, "_blank");
    if (!opened) {
      window.location.assign(url);
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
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

function sanitizeFilenameSegment(str: string): string {
  return str
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

export async function generateDailyAttendancePdf(
  input: DailyRegisterPdfInput
): Promise<void> {
  const docDef = buildDailyAttendanceDocDef(input);
  const tag = sanitizeFilenameSegment(
    input.classItem?.name ?? input.period?.name ?? input.mode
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
  const clsTag = sanitizeFilenameSegment(input.className);
  await deliverPdf(docDef, `monthly-attendance-${clsTag}-${input.month}.pdf`);
}
