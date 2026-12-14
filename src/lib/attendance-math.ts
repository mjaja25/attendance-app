import type {
  AbsenteesGroupItem,
  AttendanceRecord,
  AttendanceSessionRecord,
  AttendanceStatus,
  AttendanceSummary,
  ClassRecord,
  DailyAbsenteesGrouped,
  MonthlyStudentSummary,
  ParsedBulkStudentRow,
  PeriodRecord,
  StudentRecord,
  SubjectRecord,
} from "./types";

/**
 * Natural numeric sorting for college roll numbers (e.g. 112A001, 112A002, 112A010, CS-2, CS-10).
 */
export function compareRollNumbers(a: string, b: string): number {
  const normA = a.trim().toUpperCase();
  const normB = b.trim().toUpperCase();
  if (normA === normB) return 0;

  const partsA = normA.split(/(\d+)/).filter((part) => part.length > 0);
  const partsB = normB.split(/(\d+)/).filter((part) => part.length > 0);
  const maxLen = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < maxLen; i++) {
    const segA = partsA[i];
    const segB = partsB[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;

    const isNumA = /^\d+$/.test(segA);
    const isNumB = /^\d+$/.test(segB);

    if (isNumA && isNumB) {
      const numA = parseInt(segA, 10);
      const numB = parseInt(segB, 10);
      if (numA !== numB) return numA - numB;
      if (segA.length !== segB.length) return segA.length - segB.length;
    } else if (segA !== segB) {
      return segA < segB ? -1 : 1;
    }
  }

  return a.localeCompare(b);
}

export function sortStudentsByRoll<
  T extends { roll_no: string; name?: string }
>(students: readonly T[]): T[] {
  return [...students].sort((a, b) => {
    const rollCmp = compareRollNumbers(a.roll_no, b.roll_no);
    if (rollCmp !== 0) return rollCmp;
    return (a.name ?? "").localeCompare(b.name ?? "");
  });
}

/**
 * Enforces unique active roll numbers per class (case-insensitive, trimmed).
 * Archived students do not block reuse of a roll number by a new active student.
 */
export function isRollNumberUnique(
  students: readonly Pick<
    StudentRecord,
    "id" | "class_id" | "roll_no" | "is_archived"
  >[],
  classId: string,
  rollNo: string,
  excludeStudentId?: string
): boolean {
  const normalized = rollNo.trim().toUpperCase();
  if (!normalized) return false;

  return !students.some(
    (s) =>
      !s.is_archived &&
      s.class_id === classId &&
      s.id !== excludeStudentId &&
      s.roll_no.trim().toUpperCase() === normalized
  );
}

/**
 * Core attendance calculation rule: Leave (L) is counted as Present.
 * Percentage = ((P + L) / (P + A + L)) * 100 rounded to 1 decimal place.
 */
export function calculateAttendanceSummary(counts: {
  present: number;
  absent: number;
  leave: number;
}): AttendanceSummary {
  const present = Math.max(0, counts.present);
  const absent = Math.max(0, counts.absent);
  const leave = Math.max(0, counts.leave);

  const held = present + absent + leave;
  const attended = present + leave;

  if (held === 0) {
    return {
      held: 0,
      present: 0,
      absent: 0,
      leave: 0,
      attended: 0,
      percentage: 0,
      isShortage: false,
    };
  }

  const rawPct = (attended / held) * 100;
  const percentage = Math.round(rawPct * 10) / 10;

  return {
    held,
    present,
    absent,
    leave,
    attended,
    percentage,
    isShortage: percentage < 75,
  };
}

export function calculateSummaryFromStatuses(
  statuses: readonly AttendanceStatus[]
): AttendanceSummary {
  let present = 0;
  let absent = 0;
  let leave = 0;

  for (const status of statuses) {
    if (status === "P") present++;
    else if (status === "A") absent++;
    else if (status === "L") leave++;
  }

  return calculateAttendanceSummary({ present, absent, leave });
}

export function formatPercentage(summary: Pick<AttendanceSummary, "held" | "percentage">): string {
  if (summary.held === 0) return "0.0%";
  return `${summary.percentage.toFixed(1)}%`;
}

export function getMonogramInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  return trimmed.charAt(0).toUpperCase();
}

export function buildBaselineStatusMap(
  students: readonly Pick<StudentRecord, "id">[],
  existingRecords: readonly Pick<AttendanceRecord, "student_id" | "status">[]
): Record<string, AttendanceStatus> {
  const recordMap = new Map(existingRecords.map((r) => [r.student_id, r.status]));
  const result: Record<string, AttendanceStatus> = {};
  for (const s of students) {
    result[s.id] = recordMap.get(s.id) ?? "P";
  }
  return result;
}

export function mergeNewStudentsIntoStatusMap(
  prevMap: Readonly<Record<string, AttendanceStatus>>,
  students: readonly Pick<StudentRecord, "id">[],
  existingRecords: readonly Pick<AttendanceRecord, "student_id" | "status">[] = []
): Record<string, AttendanceStatus> {
  let next: Record<string, AttendanceStatus> | null = null;
  let recordMap: Map<string, AttendanceStatus> | null = null;

  for (const s of students) {
    if (!(s.id in prevMap)) {
      if (!next) {
        next = { ...prevMap };
        recordMap = new Map(existingRecords.map((r) => [r.student_id, r.status]));
      }
      next[s.id] = recordMap!.get(s.id) ?? "P";
    }
  }

  return next ?? (prevMap as Record<string, AttendanceStatus>);
}

export function buildBaselineNoteMap(
  students: readonly Pick<StudentRecord, "id">[],
  existingRecords: readonly Pick<AttendanceRecord, "student_id" | "note">[]
): Record<string, string> {
  const noteByStudent = new Map(
    existingRecords.map((r) => [r.student_id, (r.note ?? "").trim()])
  );
  const result: Record<string, string> = {};
  for (const s of students) {
    result[s.id] = noteByStudent.get(s.id) ?? "";
  }
  return result;
}

export function mergeNewStudentsIntoNoteMap(
  prevMap: Readonly<Record<string, string>>,
  students: readonly Pick<StudentRecord, "id">[],
  existingRecords: readonly Pick<AttendanceRecord, "student_id" | "note">[] = []
): Record<string, string> {
  let next: Record<string, string> | null = null;
  let noteByStudent: Map<string, string> | null = null;

  for (const s of students) {
    if (!(s.id in prevMap)) {
      if (!next) {
        next = { ...prevMap };
        noteByStudent = new Map(
          existingRecords.map((r) => [r.student_id, (r.note ?? "").trim()])
        );
      }
      next[s.id] = noteByStudent!.get(s.id) ?? "";
    }
  }

  return next ?? (prevMap as Record<string, string>);
}

export function hasUnsavedRegisterChanges(params: {
  students: readonly Pick<StudentRecord, "id">[];
  statusMap: Readonly<Record<string, AttendanceStatus>>;
  noteMap?: Readonly<Record<string, string>>;
  existingRecords: readonly Pick<AttendanceRecord, "student_id" | "status" | "note">[];
}): boolean {
  const { students, statusMap, noteMap, existingRecords } = params;
  if (students.length === 0) return false;
  const baseline = buildBaselineStatusMap(students, existingRecords);
  const baselineNotes = noteMap
    ? buildBaselineNoteMap(students, existingRecords)
    : null;
  for (const s of students) {
    const curr = statusMap[s.id] ?? "P";
    const base = baseline[s.id] ?? "P";
    if (curr !== base) return true;
    if (baselineNotes && noteMap) {
      const currNote = curr === "L" ? (noteMap[s.id] ?? "").trim() : "";
      const baseNote = base === "L" ? (baselineNotes[s.id] ?? "").trim() : "";
      if (currNote !== baseNote) return true;
    }
  }
  return false;
}

/**
 * Resolves students to show in Daily Roll Call:
 * - Filters active students in the selected class.
 * - If Subject has Elective custom subset enabled, filters to enrolled student IDs.
 * - When editing a saved session, retains any archived student who already has a record in that session.
 */
export function getEffectiveStudentsForSession(params: {
  allClassStudents: readonly StudentRecord[];
  subject?: SubjectRecord | null;
  existingRecords?: readonly AttendanceRecord[];
}): StudentRecord[] {
  const { allClassStudents, subject, existingRecords = [] } = params;
  const existingIds = new Set(existingRecords.map((r) => r.student_id));
  const electiveSet =
    subject?.is_elective ? new Set(subject.elective_student_ids) : null;

  const filtered = allClassStudents.filter((student) => {
    if (existingIds.has(student.id)) return true;
    if (student.is_archived) return false;
    if (electiveSet) {
      return electiveSet.has(student.id);
    }
    return true;
  });

  return sortStudentsByRoll(filtered);
}

/**
 * Builds Monthly Consolidation rows with strict historical archived-student retention:
 * - Includes active students belonging to the class (or elective subset).
 * - Also retains archived students if they have >= 1 attendance record in the period's sessions.
 */
export function buildMonthlyConsolidation(params: {
  students: readonly StudentRecord[];
  classId: string;
  sessions: readonly AttendanceSessionRecord[];
  records: readonly AttendanceRecord[];
  subject?: SubjectRecord | null;
}): MonthlyStudentSummary[] {
  const { students, classId, sessions, records, subject } = params;
  const sessionIds = new Set(sessions.map((s) => s.id));

  // Map student_id -> { session_id -> status }
  const studentStatusMap = new Map<string, Record<string, AttendanceStatus>>();
  for (const record of records) {
    if (!sessionIds.has(record.session_id)) continue;
    let mapForStudent = studentStatusMap.get(record.student_id);
    if (!mapForStudent) {
      mapForStudent = {};
      studentStatusMap.set(record.student_id, mapForStudent);
    }
    mapForStudent[record.session_id] = record.status;
  }

  const electiveSet =
    subject?.is_elective ? new Set(subject.elective_student_ids) : null;

  const eligibleStudents = students.filter((student) => {
    const hasHistoricalRecord = studentStatusMap.has(student.id);
    if (hasHistoricalRecord) return true;
    if (student.class_id !== classId) return false;
    if (student.is_archived) return false;
    if (electiveSet) {
      return electiveSet.has(student.id);
    }
    return true;
  });

  const sortedStudents = sortStudentsByRoll(eligibleStudents);

  return sortedStudents.map((student) => {
    const bySessionId = studentStatusMap.get(student.id) ?? {};
    const statuses = Object.values(bySessionId);
    const summary = calculateSummaryFromStatuses(statuses);

    return {
      student,
      ...summary,
      bySessionId,
    };
  });
}

/**
 * Aggregates Absent (A) and On Leave (L) lists for Daily Absentees view and PDF.
 */
export function buildDailyAbsenteesReport(params: {
  mode: "class" | "period";
  sessions: readonly AttendanceSessionRecord[];
  records: readonly AttendanceRecord[];
  students: readonly StudentRecord[];
  classes: readonly ClassRecord[];
  subjects: readonly SubjectRecord[];
  periods: readonly PeriodRecord[];
}): DailyAbsenteesGrouped {
  const { mode, sessions, records, students, classes, subjects, periods } = params;

  const studentById = new Map(students.map((s) => [s.id, s]));
  const classById = new Map(classes.map((c) => [c.id, c]));
  const subjectById = new Map(subjects.map((sub) => [sub.id, sub]));
  const periodById = new Map(periods.map((p) => [p.id, p]));
  const sessionById = new Map(sessions.map((s) => [s.id, s]));

  const buildForStatus = (targetStatus: "A" | "L"): AbsenteesGroupItem[] => {
    const grouped = new Map<
      string,
      {
        student: StudentRecord;
        periodOrders: Map<string, number>;
        subjects: Set<string>;
        classLabel: string;
        groupKey: string;
        groupTitle: string;
        sectionKey: string;
        sectionOrder: number;
      }
    >();

    for (const rec of records) {
      if (rec.status !== targetStatus) continue;
      const session = sessionById.get(rec.session_id);
      if (!session) continue;
      const student = studentById.get(rec.student_id);
      if (!student) continue;

      const cls = classById.get(session.class_id);
      const subj = subjectById.get(session.subject_id);
      const period = periodById.get(session.period_id);

      const classLabel = cls?.name ?? "Unknown Class";
      const classOrder = cls?.sort_order ?? 999;
      const periodLabel = period?.name ?? "P?";
      const periodOrder = period?.sort_order ?? 999;
      const subjectLabel = subj?.name ?? "Unknown Subject";

      const groupKey =
        mode === "class"
          ? `${session.class_id}__${student.id}`
          : `${session.period_id}__${session.class_id}__${student.id}`;
      const groupTitle =
        mode === "class"
          ? classLabel
          : `${periodLabel}${period?.time_label ? ` (${period.time_label})` : ""}`;
      const sectionKey =
        mode === "class" ? session.class_id : session.period_id;
      const sectionOrder = mode === "class" ? classOrder : periodOrder;

      let entry = grouped.get(groupKey);
      if (!entry) {
        entry = {
          student,
          periodOrders: new Map(),
          subjects: new Set(),
          classLabel,
          groupKey,
          groupTitle,
          sectionKey,
          sectionOrder,
        };
        grouped.set(groupKey, entry);
      }

      entry.periodOrders.set(periodLabel, periodOrder);
      entry.subjects.add(subjectLabel);
    }

    const items: AbsenteesGroupItem[] = Array.from(grouped.values()).map((entry) => {
      const sortedPeriods = Array.from(entry.periodOrders.entries())
        .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
        .map(([label]) => label);

      return {
        student: entry.student,
        periodLabels: sortedPeriods,
        subjectLabels: Array.from(entry.subjects),
        classLabel: entry.classLabel,
        groupKey: entry.groupKey,
        groupTitle: entry.groupTitle,
        sectionKey: entry.sectionKey,
        sectionOrder: entry.sectionOrder,
      };
    });

    return items.sort((a, b) => {
      const secCmp = (a.sectionOrder ?? 999) - (b.sectionOrder ?? 999);
      if (secCmp !== 0) return secCmp;
      const titleCmp = a.groupTitle.localeCompare(b.groupTitle);
      if (titleCmp !== 0) return titleCmp;
      const clsCmp = a.classLabel.localeCompare(b.classLabel);
      if (clsCmp !== 0) return clsCmp;
      return compareRollNumbers(a.student.roll_no, b.student.roll_no);
    });
  };

  return {
    absentItems: buildForStatus("A"),
    leaveItems: buildForStatus("L"),
  };
}

export function formatWhatsAppAbsenteesText(params: {
  date: string;
  collegeName: string;
  departmentName: string;
  scopeLabel: string;
  absentList: readonly AbsenteesGroupItem[];
  leaveList: readonly AbsenteesGroupItem[];
}): string {
  const { date, collegeName, departmentName, scopeLabel, absentList, leaveList } = params;
  const uniqueAbsentCount = new Set(absentList.map((i) => i.student.id)).size;
  const uniqueLeaveCount = new Set(leaveList.map((i) => i.student.id)).size;
  const absentCountLabel =
    absentList.length > uniqueAbsentCount
      ? `${uniqueAbsentCount} ${uniqueAbsentCount === 1 ? "Student" : "Students"} (${absentList.length} Entries)`
      : `${uniqueAbsentCount} ${uniqueAbsentCount === 1 ? "Student" : "Students"}`;
  const leaveCountLabel =
    leaveList.length > uniqueLeaveCount
      ? `${uniqueLeaveCount} ${uniqueLeaveCount === 1 ? "Student" : "Students"}, ${leaveList.length} Entries`
      : String(uniqueLeaveCount);

  const lines: string[] = [`*${collegeName}*`];
  if (departmentName.trim()) {
    lines.push(departmentName.trim());
  }
  lines.push(
    `*Daily Attendance Notice — ${date}*`,
    `Scope: ${scopeLabel}`,
    "",
    `*ABSENT (A) — ${absentCountLabel}*`
  );

  if (absentList.length === 0) {
    lines.push("None (0 absent)");
  } else {
    absentList.forEach((item, idx) => {
      const periods = item.periodLabels.join(", ");
      lines.push(
        `${idx + 1}. ${item.student.roll_no} — ${item.student.name} [${item.classLabel} | ${periods}]`
      );
    });
  }

  lines.push("");
  lines.push(
    `*ON LEAVE (L) — Counted as Present (${leaveCountLabel})*`
  );

  if (leaveList.length === 0) {
    lines.push("None");
  } else {
    leaveList.forEach((item, idx) => {
      const periods = item.periodLabels.join(", ");
      lines.push(
        `${idx + 1}. ${item.student.roll_no} — ${item.student.name} [${item.classLabel} | ${periods}]`
      );
    });
  }

  lines.push("");
  lines.push("_Note: Leave (L) is counted as Present in % calculation._");

  return lines.join("\n");
}

/**
 * Parses pasted "Roll, Name" or "Roll\tName" CSV lines for Bulk Student Import.
 */
export function parseBulkCsvStudents(
  rawText: string,
  existingActiveStudentsInClass: readonly StudentRecord[]
): ParsedBulkStudentRow[] {
  const existingRolls = new Set(
    existingActiveStudentsInClass
      .filter((s) => !s.is_archived)
      .map((s) => s.roll_no.trim().toUpperCase())
  );
  const seenInBatch = new Set<string>();
  const lines = rawText.split(/\r?\n/);
  const rows: ParsedBulkStudentRow[] = [];

  lines.forEach((rawLine, index) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    // Skip obvious CSV header row
    if (
      index === 0 &&
      /^(roll(\s*no|\s*number)?|id)\s*[,;\t]\s*(student\s*)?name$/i.test(trimmed)
    ) {
      return;
    }

    const parts = trimmed.includes("\t")
      ? trimmed.split("\t")
      : trimmed.includes(";")
        ? trimmed.split(";")
        : trimmed.split(",");

    const rollNo = (parts[0] ?? "").trim().replace(/^["']|["']$/g, "");
    const name = parts.slice(1).join(",").trim().replace(/^["']|["']$/g, "");
    const normRoll = rollNo.toUpperCase();

    if (!rollNo || !name) {
      rows.push({
        lineNumber: index + 1,
        roll_no: rollNo,
        name,
        status: "invalid",
        error: "Expected format: Roll No, Full Name",
      });
      return;
    }

    if (existingRolls.has(normRoll)) {
      rows.push({
        lineNumber: index + 1,
        roll_no: rollNo,
        name,
        status: "duplicate_existing",
        error: `Roll ${rollNo} already exists in this class`,
      });
      return;
    }

    if (seenInBatch.has(normRoll)) {
      rows.push({
        lineNumber: index + 1,
        roll_no: rollNo,
        name,
        status: "duplicate_batch",
        error: `Duplicate roll ${rollNo} in pasted list`,
      });
      return;
    }

    seenInBatch.add(normRoll);
    rows.push({
      lineNumber: index + 1,
      roll_no: rollNo,
      name,
      status: "valid",
    });
  });

  return rows;
}
