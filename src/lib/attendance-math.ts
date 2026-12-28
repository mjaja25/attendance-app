import {
  getClassDisplayLabel,
  getSubjectEnrollmentMode,
  getSubjectPaperType,
  isWholeClassSubject,
  resolveEnrolledStudentIdsForSubject,
} from "./academic";
import type {
  AbsenteesGroupItem,
  AttendanceRecord,
  AttendanceSessionRecord,
  AttendanceStatus,
  AttendanceSummary,
  ClassRecord,
  DailyAbsenteesGrouped,
  MonthlyPaperScope,
  MonthlyStudentSummary,
  MonthlySubjectBreakdownItem,
  ParsedBulkStudentRow,
  PeriodRecord,
  PeriodSessionConflict,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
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
      const trimA = segA.replace(/^0+/, "") || "0";
      const trimB = segB.replace(/^0+/, "") || "0";
      if (trimA.length !== trimB.length) return trimA.length - trimB.length;
      if (trimA !== trimB) return trimA < trimB ? -1 : 1;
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
 * Normalizes roll numbers consistently across preview, duplicate checks, and commits
 * (strips control/bidi/zero-width characters, turns NBSP into spaces, collapses whitespace).
 */
export function normalizeRollComparisonKey(raw: string): string {
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/[\u00A0\t\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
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
  const normalized = normalizeRollComparisonKey(rollNo);
  if (!normalized) return false;

  return !students.some(
    (s) =>
      !s.is_archived &&
      s.class_id === classId &&
      s.id !== excludeStudentId &&
      normalizeRollComparisonKey(s.roll_no) === normalized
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

export function formatPercentageOrDash(
  summary: Pick<AttendanceSummary, "held" | "percentage">
): string {
  if (summary.held === 0) return "—";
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
 * - For whole-class subjects (`enrollment_mode === "class"`): active students in the selected class.
 * - For custom-enrollment subjects (`enrollment_mode === "custom"` / legacy `is_elective`):
 *   active enrolled students from `subject_enrollments` (or legacy `elective_student_ids`),
 *   drawing across classes when `allStudents` is provided (NEP/CBCS cross-class pools).
 * - When editing a saved session, always retains any archived/unenrolled/transferred student
 *   who already has a record in that session so historical records are never hidden.
 */
export function getEffectiveStudentsForSession(params: {
  allClassStudents: readonly StudentRecord[];
  allStudents?: readonly StudentRecord[];
  subject?: SubjectRecord | null;
  enrollments?: readonly SubjectEnrollmentRecord[];
  existingRecords?: readonly AttendanceRecord[];
}): StudentRecord[] {
  const {
    allClassStudents,
    allStudents,
    subject,
    enrollments,
    existingRecords = [],
  } = params;
  const existingIds = new Set(existingRecords.map((r) => r.student_id));
  const enrollmentMode = getSubjectEnrollmentMode(subject);
  const customEnrolledSet =
    subject && enrollmentMode === "custom"
      ? new Set(resolveEnrolledStudentIdsForSubject(subject, enrollments))
      : null;

  const candidatePoolMap = new Map<string, StudentRecord>();
  const basePool =
    customEnrolledSet && allStudents ? allStudents : allClassStudents;
  for (const st of basePool) {
    candidatePoolMap.set(st.id, st);
  }
  for (const st of allClassStudents) {
    if (!candidatePoolMap.has(st.id)) candidatePoolMap.set(st.id, st);
  }
  if (allStudents) {
    for (const st of allStudents) {
      if (existingIds.has(st.id) && !candidatePoolMap.has(st.id)) {
        candidatePoolMap.set(st.id, st);
      }
    }
  }

  const filtered = Array.from(candidatePoolMap.values()).filter((student) => {
    if (existingIds.has(student.id)) return true;
    if (student.is_archived) return false;
    if (customEnrolledSet) {
      return customEnrolledSet.has(student.id);
    }
    if (subject) {
      return student.class_id === subject.class_id;
    }
    return true;
  });

  return sortStudentsByRoll(filtered);
}

/**
 * Detects same-day, same-class, same-period scheduling conflicts across different subjects.
 * - Whole-class + any other subject in the same (date, class, period) -> blocking conflict.
 * - Two custom-enrollment subjects with overlapping students -> blocking conflict.
 * - Two custom-enrollment subjects with disjoint student rosters -> parallel allowed (info only).
 */
export function detectPeriodSessionConflicts(params: {
  date: string;
  classId: string;
  subjectId: string;
  periodId: string;
  targetStudentIds: readonly string[];
  sameDaySessions: readonly AttendanceSessionRecord[];
  subjects: readonly SubjectRecord[];
  recordsBySessionId: ReadonlyMap<string, readonly AttendanceRecord[]>;
  enrollments?: readonly SubjectEnrollmentRecord[];
  students?: readonly Pick<StudentRecord, "id" | "class_id" | "is_archived">[];
}): PeriodSessionConflict[] {
  const {
    date,
    classId,
    subjectId,
    periodId,
    targetStudentIds,
    sameDaySessions,
    subjects,
    recordsBySessionId,
    enrollments,
    students,
  } = params;

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const targetSubject = subjectById.get(subjectId) ?? null;
  const targetMode = getSubjectEnrollmentMode(targetSubject);
  const targetStudentSet = new Set(targetStudentIds);

  const conflicts: PeriodSessionConflict[] = [];

  for (const sess of sameDaySessions) {
    if (sess.is_archived) continue;
    if (
      sess.date !== date ||
      sess.period_id !== periodId ||
      sess.subject_id === subjectId
    ) {
      continue;
    }

    const otherSubject = subjectById.get(sess.subject_id) ?? null;
    const otherMode = getSubjectEnrollmentMode(otherSubject);
    const otherName = otherSubject?.name ?? "Another subject";
    const otherCode = otherSubject?.code?.trim() ?? "";
    const otherLabel = otherCode ? `${otherName} (${otherCode})` : otherName;

    if (sess.class_id === classId && (targetMode === "class" || otherMode === "class")) {
      conflicts.push({
        session: sess,
        subjectName: otherName,
        subjectCode: otherCode,
        enrollmentMode: otherMode,
        kind: "blocking_whole_class",
        overlappingStudentIds: [],
        message: `This period already has a saved register for ${otherLabel} by ${sess.faculty_name || "Faculty"}.`,
      });
      continue;
    }

    const otherRecords = recordsBySessionId.get(sess.id) ?? [];
    const otherStudentIds = new Set<string>(
      otherRecords.length > 0
        ? otherRecords.map((r) => r.student_id)
        : otherMode === "custom" && otherSubject
          ? resolveEnrolledStudentIdsForSubject(otherSubject, enrollments)
          : otherMode === "class" && students
            ? students
                .filter((st) => !st.is_archived && st.class_id === sess.class_id)
                .map((st) => st.id)
            : []
    );

    const overlap: string[] = [];
    for (const sid of targetStudentSet) {
      if (otherStudentIds.has(sid)) {
        overlap.push(sid);
      }
    }

    if (overlap.length > 0) {
      conflicts.push({
        session: sess,
        subjectName: otherName,
        subjectCode: otherCode,
        enrollmentMode: otherMode,
        kind: "blocking_student_overlap",
        overlappingStudentIds: overlap,
        message: `${overlap.length} enrolled ${overlap.length === 1 ? "student is" : "students are"} already marked in ${otherLabel} for this same period (${sess.faculty_name || "Faculty"}).`,
      });
    } else if (sess.class_id === classId) {
      conflicts.push({
        session: sess,
        subjectName: otherName,
        subjectCode: otherCode,
        enrollmentMode: otherMode,
        kind: "parallel_allowed",
        overlappingStudentIds: [],
        message: `Parallel elective slot alongside ${otherLabel} (no student overlap).`,
      });
    }
  }

  return conflicts;
}

/**
 * Finds conflicting active sessions synced onto the same (date, class_id, period_id),
 * as well as cross-class student double-booking on the same (date, period_id).
 */
export function detectDayScheduleConflicts(params: {
  sessions: readonly AttendanceSessionRecord[];
  subjects: readonly SubjectRecord[];
  records: readonly AttendanceRecord[];
  enrollments?: readonly SubjectEnrollmentRecord[];
  students?: readonly Pick<StudentRecord, "id" | "class_id" | "is_archived">[];
}): Array<{
  key: string;
  date: string;
  classId: string;
  periodId: string;
  sessions: AttendanceSessionRecord[];
  reason: string;
}> {
  const { sessions, subjects, records, enrollments, students } = params;
  const active = sessions.filter((s) => !s.is_archived);
  const bySlot = new Map<string, AttendanceSessionRecord[]>();
  const byDatePeriod = new Map<string, AttendanceSessionRecord[]>();
  for (const s of active) {
    const key = `${s.date}__${s.class_id}__${s.period_id}`;
    const bucket = bySlot.get(key) ?? [];
    bucket.push(s);
    bySlot.set(key, bucket);

    const dpKey = `${s.date}__${s.period_id}`;
    const dpBucket = byDatePeriod.get(dpKey) ?? [];
    dpBucket.push(s);
    byDatePeriod.set(dpKey, dpBucket);
  }

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const recordsBySession = new Map<string, AttendanceRecord[]>();
  for (const r of records) {
    const bucket = recordsBySession.get(r.session_id) ?? [];
    bucket.push(r);
    recordsBySession.set(r.session_id, bucket);
  }

  const getSessionStudentIds = (sess: AttendanceSessionRecord): string[] => {
    const sessRecs = recordsBySession.get(sess.id) ?? [];
    if (sessRecs.length > 0) {
      return sessRecs.map((r) => r.student_id);
    }
    const subj = subjectById.get(sess.subject_id);
    if (subj && getSubjectEnrollmentMode(subj) === "custom") {
      return resolveEnrolledStudentIdsForSubject(subj, enrollments);
    }
    if (students) {
      return students
        .filter((st) => !st.is_archived && st.class_id === sess.class_id)
        .map((st) => st.id);
    }
    return [];
  };

  const found: Array<{
    key: string;
    date: string;
    classId: string;
    periodId: string;
    sessions: AttendanceSessionRecord[];
    reason: string;
  }> = [];

  for (const [key, slotSessions] of bySlot.entries()) {
    if (slotSessions.length < 2) continue;
    const hasWholeClass = slotSessions.some(
      (s) => getSubjectEnrollmentMode(subjectById.get(s.subject_id)) === "class"
    );
    if (hasWholeClass) {
      const names = slotSessions
        .map((s) => subjectById.get(s.subject_id)?.name ?? "Unknown")
        .join(" vs ");
      found.push({
        key,
        date: slotSessions[0]!.date,
        classId: slotSessions[0]!.class_id,
        periodId: slotSessions[0]!.period_id,
        sessions: slotSessions,
        reason: `Multiple registers recorded for the same period: ${names}`,
      });
      continue;
    }

    // Check student overlap across parallel custom sessions
    const seenStudent = new Set<string>();
    let hasOverlap = false;
    for (const sess of slotSessions) {
      for (const id of getSessionStudentIds(sess)) {
        if (seenStudent.has(id)) {
          hasOverlap = true;
          break;
        }
        seenStudent.add(id);
      }
      if (hasOverlap) break;
    }

    if (hasOverlap) {
      const names = slotSessions
        .map((s) => subjectById.get(s.subject_id)?.name ?? "Unknown")
        .join(" vs ");
      found.push({
        key,
        date: slotSessions[0]!.date,
        classId: slotSessions[0]!.class_id,
        periodId: slotSessions[0]!.period_id,
        sessions: slotSessions,
        reason: `Overlapping students marked in same period: ${names}`,
      });
    }
  }

  for (const [dpKey, slotSessions] of byDatePeriod.entries()) {
    if (slotSessions.length < 2) continue;
    const distinctClasses = new Set(slotSessions.map((s) => s.class_id));
    if (distinctClasses.size < 2) continue;

    const sessionsByStudent = new Map<string, AttendanceSessionRecord[]>();
    for (const sess of slotSessions) {
      for (const id of getSessionStudentIds(sess)) {
        const list = sessionsByStudent.get(id) ?? [];
        if (!list.includes(sess)) list.push(sess);
        sessionsByStudent.set(id, list);
      }
    }

    const crossOverlappingSessions = new Set<AttendanceSessionRecord>();
    for (const list of sessionsByStudent.values()) {
      const classesForStu = new Set(list.map((s) => s.class_id));
      if (classesForStu.size > 1) {
        for (const s of list) crossOverlappingSessions.add(s);
      }
    }

    if (crossOverlappingSessions.size > 0) {
      const list = Array.from(crossOverlappingSessions);
      const names = list
        .map((s) => subjectById.get(s.subject_id)?.name ?? "Unknown")
        .join(" vs ");
      found.push({
        key: `${dpKey}__cross`,
        date: list[0]!.date,
        classId: list[0]!.class_id,
        periodId: list[0]!.period_id,
        sessions: list,
        reason: `Cross-class overlapping students marked in same period: ${names}`,
      });
    }
  }

  return found;
}

export interface CopyPreviousPeriodCandidate {
  session: AttendanceSessionRecord;
  periodName: string;
  subjectName: string;
  subjectCode: string;
  matchedCount: number;
  totalEffective: number;
  isPartialCoverage: boolean;
  isSameSubject: boolean;
  absentCount: number;
  leaveCount: number;
  records: AttendanceRecord[];
}

/**
 * Ranks earlier same-day sessions for Copy Previous Period:
 * 1. Exact same subject (double period / continuation)
 * 2. Full roster coverage (avoids silently pretending a 6-student elective covers 40 students)
 * 3. Closest preceding period sort_order, then latest updated_at
 */
export function rankCopyPreviousPeriodCandidate(params: {
  targetDate: string;
  targetClassId: string;
  targetSubjectId: string;
  targetPeriod: Pick<PeriodRecord, "id" | "sort_order">;
  effectiveStudentIds: readonly string[];
  sameDaySessions: readonly AttendanceSessionRecord[];
  periods: readonly PeriodRecord[];
  subjects: readonly SubjectRecord[];
  recordsBySessionId: ReadonlyMap<string, readonly AttendanceRecord[]>;
}): CopyPreviousPeriodCandidate | null {
  const {
    targetDate,
    targetClassId,
    targetSubjectId,
    targetPeriod,
    effectiveStudentIds,
    sameDaySessions,
    periods,
    subjects,
    recordsBySessionId,
  } = params;

  if (effectiveStudentIds.length === 0) return null;

  const perMap = new Map(periods.map((p) => [p.id, p]));
  const subMap = new Map(subjects.map((s) => [s.id, s]));
  const effectiveSet = new Set(effectiveStudentIds);

  const candidates: CopyPreviousPeriodCandidate[] = [];

  for (const sess of sameDaySessions) {
    if (
      sess.is_archived ||
      sess.date !== targetDate ||
      sess.class_id !== targetClassId ||
      sess.period_id === targetPeriod.id
    ) {
      continue;
    }
    const per = perMap.get(sess.period_id);
    if (!per || per.sort_order >= targetPeriod.sort_order) continue;

    const recs = recordsBySessionId.get(sess.id) ?? [];
    if (recs.length === 0) continue;

    let matchedCount = 0;
    let absentCount = 0;
    let leaveCount = 0;
    for (const r of recs) {
      if (!effectiveSet.has(r.student_id)) continue;
      matchedCount++;
      if (r.status === "A") absentCount++;
      else if (r.status === "L") leaveCount++;
    }
    if (matchedCount === 0) continue;

    const subj = subMap.get(sess.subject_id);
    candidates.push({
      session: sess,
      periodName: per.name,
      subjectName: subj?.name ?? "Unknown Subject",
      subjectCode: subj?.code?.trim() ?? "",
      matchedCount,
      totalEffective: effectiveStudentIds.length,
      isPartialCoverage: matchedCount < effectiveStudentIds.length,
      isSameSubject: sess.subject_id === targetSubjectId,
      absentCount,
      leaveCount,
      records: [...recs],
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.isSameSubject !== b.isSameSubject) return a.isSameSubject ? -1 : 1;
    if (a.isPartialCoverage !== b.isPartialCoverage) {
      return a.isPartialCoverage ? 1 : -1;
    }
    if (a.matchedCount !== b.matchedCount) return b.matchedCount - a.matchedCount;
    const orderDiff =
      (perMap.get(b.session.period_id)?.sort_order ?? -1) -
      (perMap.get(a.session.period_id)?.sort_order ?? -1);
    if (orderDiff !== 0) return orderDiff;
    return b.session.updated_at.localeCompare(a.session.updated_at);
  });

  return candidates[0] ?? null;
}

/**
 * Builds Monthly Consolidation rows with strict historical archived-student retention,
 * optional Core vs Custom paper scoping, cross-class enrollment support, and per-subject
 * breakdown on every student row.
 */
export function buildMonthlyConsolidation(params: {
  students: readonly StudentRecord[];
  classId: string;
  sessions: readonly AttendanceSessionRecord[];
  records: readonly AttendanceRecord[];
  subject?: SubjectRecord | null;
  subjects?: readonly SubjectRecord[];
  enrollments?: readonly SubjectEnrollmentRecord[];
  paperScope?: MonthlyPaperScope;
}): MonthlyStudentSummary[] {
  const {
    students,
    classId,
    sessions,
    records,
    subject,
    subjects,
    enrollments,
    paperScope = "all",
  } = params;

  const subjectById = new Map<string, SubjectRecord>();
  if (subjects) {
    for (const s of subjects) subjectById.set(s.id, s);
  }
  if (subject) {
    subjectById.set(subject.id, subject);
  }

  const scopedSessions = sessions.filter((sess) => {
    if (sess.is_archived) return false;
    if (subject) {
      return sess.subject_id === subject.id;
    }
    if (paperScope === "all") return true;
    const sessSubj = subjectById.get(sess.subject_id);
    if (!sessSubj) return paperScope === "core";
    const isWholeClass = isWholeClassSubject(sessSubj);
    return paperScope === "core" ? isWholeClass : !isWholeClass;
  });

  const sessionById = new Map(scopedSessions.map((s) => [s.id, s]));
  const studentById = new Map(students.map((s) => [s.id, s]));

  // Deduplicate records per (session_id, student_id) so bySubject/coreSummary match bySessionId
  const dedupedRecordsMap = new Map<string, AttendanceRecord>();
  for (const record of records) {
    const key = `${record.session_id}__${record.student_id}`;
    const prev = dedupedRecordsMap.get(key);
    if (!prev || record.updated_at >= prev.updated_at) {
      dedupedRecordsMap.set(key, record);
    }
  }

  // Map student_id -> { session_id -> status }
  const studentStatusMap = new Map<string, Record<string, AttendanceStatus>>();
  const studentBySubjectCounts = new Map<
    string,
    Map<string, { present: number; absent: number; leave: number }>
  >();

  for (const record of dedupedRecordsMap.values()) {
    const sess = sessionById.get(record.session_id);
    if (!sess) continue;
    if (!subject) {
      const recStudent = studentById.get(record.student_id);
      if (
        recStudent &&
        recStudent.class_id !== classId &&
        sess.class_id !== classId
      ) {
        continue;
      }
    }
    let mapForStudent = studentStatusMap.get(record.student_id);
    if (!mapForStudent) {
      mapForStudent = {};
      studentStatusMap.set(record.student_id, mapForStudent);
    }
    mapForStudent[record.session_id] = record.status;

    let perSubj = studentBySubjectCounts.get(record.student_id);
    if (!perSubj) {
      perSubj = new Map();
      studentBySubjectCounts.set(record.student_id, perSubj);
    }
    let counts = perSubj.get(sess.subject_id);
    if (!counts) {
      counts = { present: 0, absent: 0, leave: 0 };
      perSubj.set(sess.subject_id, counts);
    }
    if (record.status === "P") counts.present++;
    else if (record.status === "A") counts.absent++;
    else if (record.status === "L") counts.leave++;
  }

  const enrollmentMode = getSubjectEnrollmentMode(subject);
  const customEnrolledSet =
    subject && enrollmentMode === "custom"
      ? new Set(resolveEnrolledStudentIdsForSubject(subject, enrollments))
      : null;

  const eligibleStudents = students.filter((student) => {
    const hasHistoricalRecord = studentStatusMap.has(student.id);
    if (subject) {
      if (hasHistoricalRecord) return true;
      if (student.is_archived) return false;
      if (customEnrolledSet) {
        return customEnrolledSet.has(student.id);
      }
      return student.class_id === (subject.class_id || classId);
    }

    if (student.class_id !== classId) {
      // Only include out-of-class students if they have a record inside THIS class's own sessions
      if (!hasHistoricalRecord) return false;
      const stuSessions = studentStatusMap.get(student.id);
      if (!stuSessions) return false;
      return Object.keys(stuSessions).some(
        (sid) => sessionById.get(sid)?.class_id === classId
      );
    }

    if (hasHistoricalRecord) return true;
    if (student.is_archived) return false;
    return true;
  });

  const sortedStudents = sortStudentsByRoll(eligibleStudents);

  return sortedStudents.map((student) => {
    const bySessionId = studentStatusMap.get(student.id) ?? {};
    const statuses = Object.values(bySessionId);
    const summary = calculateSummaryFromStatuses(statuses);

    const perSubjMap = studentBySubjectCounts.get(student.id);
    const bySubject: MonthlySubjectBreakdownItem[] = [];
    const coreCounts = { present: 0, absent: 0, leave: 0 };
    const customCounts = { present: 0, absent: 0, leave: 0 };

    if (perSubjMap) {
      for (const [subjId, counts] of perSubjMap.entries()) {
        const subjRec = subjectById.get(subjId);
        const subjSummary = calculateAttendanceSummary(counts);
        const mode = getSubjectEnrollmentMode(subjRec);
        const pType = getSubjectPaperType(subjRec);
        bySubject.push({
          subjectId: subjId,
          subjectName: subjRec?.name ?? "Unknown Subject",
          subjectCode: subjRec?.code ?? "",
          paperType: pType,
          enrollmentMode: mode,
          ...subjSummary,
        });
        if (isWholeClassSubject(subjRec)) {
          coreCounts.present += counts.present;
          coreCounts.absent += counts.absent;
          coreCounts.leave += counts.leave;
        } else {
          customCounts.present += counts.present;
          customCounts.absent += counts.absent;
          customCounts.leave += counts.leave;
        }
      }
      bySubject.sort((a, b) => {
        const aOrder = subjectById.get(a.subjectId)?.sort_order ?? 999;
        const bOrder = subjectById.get(b.subjectId)?.sort_order ?? 999;
        if (aOrder !== bOrder) return aOrder - bOrder;
        return a.subjectName.localeCompare(b.subjectName);
      });
    }

    return {
      student,
      ...summary,
      bySessionId,
      bySubject,
      coreSummary: calculateAttendanceSummary(coreCounts),
      customSummary: calculateAttendanceSummary(customCounts),
    };
  });
}

/**
 * Aggregates Absent (A) and On Leave (L) lists for Daily Absentees view and PDF.
 * Preserves Leave (L) remarks and disambiguates identical class names across semesters.
 */
export function buildDailyAbsenteesReport(params: {
  mode: "class" | "period";
  sessions: readonly AttendanceSessionRecord[];
  records: readonly AttendanceRecord[];
  students: readonly StudentRecord[];
  classes: readonly ClassRecord[];
  subjects: readonly SubjectRecord[];
  periods: readonly PeriodRecord[];
  semesters?: readonly SemesterRecord[];
  includeSemesterInClassLabel?: boolean;
}): DailyAbsenteesGrouped {
  const {
    mode,
    sessions,
    records,
    students,
    classes,
    subjects,
    periods,
    semesters,
    includeSemesterInClassLabel = false,
  } = params;

  const studentById = new Map(students.map((s) => [s.id, s]));
  const classById = new Map(classes.map((c) => [c.id, c]));
  const subjectById = new Map(subjects.map((sub) => [sub.id, sub]));
  const periodById = new Map(periods.map((p) => [p.id, p]));
  const semNameById = semesters
    ? new Map(semesters.map((s) => [s.id, s.name]))
    : undefined;
  const semOrderById = semesters
    ? new Map(semesters.map((s) => [s.id, s.sort_order]))
    : undefined;
  const sessionById = new Map(
    sessions.filter((s) => !s.is_archived).map((s) => [s.id, s])
  );

  const buildForStatus = (targetStatus: "A" | "L"): AbsenteesGroupItem[] => {
    const grouped = new Map<
      string,
      {
        student: StudentRecord;
        periodOrders: Map<string, number>;
        subjects: Set<string>;
        leaveNotes: Set<string>;
        classLabel: string;
        semesterLabel: string;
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

      const semesterLabel = semNameById?.get(session.semester_id) ?? "";
      const semOrder = semOrderById?.get(session.semester_id) ?? 0;
      const classLabel = getClassDisplayLabel(
        cls,
        semNameById,
        includeSemesterInClassLabel
      );
      const classOrder = semOrder * 1000 + (cls?.sort_order ?? 999);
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
          leaveNotes: new Set(),
          classLabel,
          semesterLabel,
          groupKey,
          groupTitle,
          sectionKey,
          sectionOrder,
        };
        grouped.set(groupKey, entry);
      }

      entry.periodOrders.set(periodLabel, periodOrder);
      entry.subjects.add(subjectLabel);
      if (targetStatus === "L") {
        const trimmed = (rec.note ?? "").trim();
        if (trimmed) entry.leaveNotes.add(trimmed);
      }
    }

    const items: AbsenteesGroupItem[] = Array.from(grouped.values()).map((entry) => {
      const sortedPeriods = Array.from(entry.periodOrders.entries())
        .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
        .map(([label]) => label);

      return {
        student: entry.student,
        periodLabels: sortedPeriods,
        subjectLabels: Array.from(entry.subjects),
        leaveNotes: Array.from(entry.leaveNotes),
        classLabel: entry.classLabel,
        semesterLabel: entry.semesterLabel,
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
