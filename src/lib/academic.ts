import { parseLocalDateParts } from "./date-utils";
import type {
  ClassRecord,
  ClassStream,
  DayOfWeek,
  EnrollmentMode,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectPaperType,
  SubjectRecord,
} from "./types";

export const PAPER_TYPE_OPTIONS: ReadonlyArray<{
  value: SubjectPaperType;
  label: string;
  shortLabel: string;
  defaultEnrollmentMode: EnrollmentMode;
}> = [
  { value: "core", label: "Core / Major", shortLabel: "Core", defaultEnrollmentMode: "class" },
  { value: "minor", label: "Minor", shortLabel: "Minor", defaultEnrollmentMode: "custom" },
  { value: "elective", label: "Elective (DSE / GE)", shortLabel: "Elec", defaultEnrollmentMode: "custom" },
  { value: "mdc", label: "MDC (Multidisciplinary)", shortLabel: "MDC", defaultEnrollmentMode: "custom" },
  { value: "aec", label: "AEC (Ability Enhancement)", shortLabel: "AEC", defaultEnrollmentMode: "class" },
  { value: "sec", label: "SEC (Skill Enhancement)", shortLabel: "SEC", defaultEnrollmentMode: "custom" },
  { value: "vac", label: "VAC (Value Added)", shortLabel: "VAC", defaultEnrollmentMode: "class" },
];

export const PAPER_TYPE_SHORT_LABELS: Record<SubjectPaperType, string> = {
  core: "Core",
  minor: "Minor",
  elective: "Elec",
  mdc: "MDC",
  aec: "AEC",
  sec: "SEC",
  vac: "VAC",
};

export const PAPER_TYPE_FULL_LABELS: Record<SubjectPaperType, string> = {
  core: "Core / Major",
  minor: "Minor",
  elective: "Elective",
  mdc: "MDC",
  aec: "AEC",
  sec: "SEC",
  vac: "VAC",
};

export const DAY_OF_WEEK_OPTIONS: ReadonlyArray<{
  value: DayOfWeek;
  label: string;
  shortLabel: string;
}> = [
  { value: 1, label: "Monday", shortLabel: "Mon" },
  { value: 2, label: "Tuesday", shortLabel: "Tue" },
  { value: 3, label: "Wednesday", shortLabel: "Wed" },
  { value: 4, label: "Thursday", shortLabel: "Thu" },
  { value: 5, label: "Friday", shortLabel: "Fri" },
  { value: 6, label: "Saturday", shortLabel: "Sat" },
];

export function getDayOfWeekLabel(day: DayOfWeek, short = false): string {
  const found = DAY_OF_WEEK_OPTIONS.find((d) => d.value === day);
  if (!found) return `Day ${day}`;
  return short ? found.shortLabel : found.label;
}

/**
 * Returns Mon–Sat (1..6) for a YYYY-MM-DD local date, or null on Sunday.
 */
export function getAcademicDayOfWeek(dateStr: string): DayOfWeek | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const { year, month, day } = parseLocalDateParts(dateStr);
  const dt = new Date(year, month - 1, day);
  const dow = dt.getDay();
  if (dow >= 1 && dow <= 6) {
    return dow as DayOfWeek;
  }
  return null;
}

export function getSubjectPaperType(
  subject: Pick<SubjectRecord, "paper_type" | "is_elective"> | null | undefined
): SubjectPaperType {
  if (!subject) return "core";
  if (
    subject.paper_type === "core" ||
    subject.paper_type === "minor" ||
    subject.paper_type === "elective" ||
    subject.paper_type === "aec" ||
    subject.paper_type === "sec" ||
    subject.paper_type === "vac" ||
    subject.paper_type === "mdc"
  ) {
    return subject.paper_type;
  }
  return subject.is_elective ? "elective" : "core";
}

export function getSubjectEnrollmentMode(
  subject:
    | Pick<SubjectRecord, "enrollment_mode" | "is_elective">
    | null
    | undefined
): EnrollmentMode {
  if (!subject) return "class";
  if (subject.enrollment_mode === "custom") return "custom";
  if (subject.enrollment_mode === "class") return "class";
  return subject.is_elective ? "custom" : "class";
}

export function isWholeClassSubject(
  subject:
    | Pick<SubjectRecord, "enrollment_mode" | "is_elective">
    | null
    | undefined
): boolean {
  return getSubjectEnrollmentMode(subject) === "class";
}

export function isCorePaper(
  subject:
    | Pick<SubjectRecord, "paper_type" | "enrollment_mode" | "is_elective">
    | null
    | undefined
): boolean {
  return (
    getSubjectPaperType(subject) === "core" &&
    getSubjectEnrollmentMode(subject) === "class"
  );
}

/**
 * Resolves active enrolled student IDs for a custom-enrollment subject.
 * Prefers normalized `subject_enrollments` rows whenever ANY row (active or archived)
 * exists for `subject.id` so intentionally emptied rosters stay empty.
 * Falls back cleanly to legacy `subject.elective_student_ids` only when zero
 * normalized enrollment rows exist for that subject yet.
 */
export function resolveEnrolledStudentIdsForSubject(
  subject: Pick<SubjectRecord, "id" | "elective_student_ids">,
  enrollments?: readonly SubjectEnrollmentRecord[]
): string[] {
  if (enrollments && enrollments.length > 0) {
    let sawSubjectRow = false;
    const activeIds: string[] = [];
    for (const row of enrollments) {
      if (row.subject_id !== subject.id) continue;
      sawSubjectRow = true;
      if (!row.is_archived) {
        activeIds.push(row.student_id);
      }
    }
    if (sawSubjectRow) {
      return activeIds;
    }
  }
  return Array.isArray(subject.elective_student_ids)
    ? subject.elective_student_ids
    : [];
}

export function formatSubjectOptionLabel(
  subject: Pick<SubjectRecord, "name" | "code" | "paper_type" | "enrollment_mode" | "is_elective">,
  enrolledCount?: number
): string {
  const shortTag = PAPER_TYPE_SHORT_LABELS[getSubjectPaperType(subject)];
  const mode = getSubjectEnrollmentMode(subject);
  const tag =
    mode === "custom" && enrolledCount !== undefined
      ? `${shortTag} ${enrolledCount}`
      : shortTag;
  const codePart = subject.code?.trim();
  if (codePart) {
    return `${subject.name} (${codePart} • ${tag})`;
  }
  return `${subject.name} (${tag})`;
}

export function inferDepartmentForClassName(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower.includes("english")) return "Department of English";
  if (lower.includes("economics")) return "Department of Economics";
  if (lower.includes("history")) return "Department of History";
  if (lower.includes("political science") || lower.includes("pol. sci") || lower.includes("pol science")) {
    return "Department of Political Science";
  }
  if (lower.includes("education")) return "Department of Education";
  if (lower.includes("sociology")) return "Department of Sociology";
  return "";
}

export function inferStreamForClassName(name: string): ClassStream {
  return name.toLowerCase().includes("hons") || name.toLowerCase().includes("honours")
    ? "honours"
    : "general";
}

export function getClassDisplayLabel(
  cls: Pick<ClassRecord, "name" | "semester_id"> | undefined,
  semesterNameById?: ReadonlyMap<string, string>,
  includeSemester = false
): string {
  if (!cls) return "Unknown Class";
  if (!includeSemester || !semesterNameById) return cls.name;
  const semName = semesterNameById.get(cls.semester_id);
  return semName ? `${semName} • ${cls.name}` : cls.name;
}

export interface MonthlySubjectOption {
  subject: SubjectRecord;
  isCrossClass: boolean;
  hostClassLabel?: string;
}

/**
 * Resolves subjects selectable in Monthly Consolidation Subject-wise mode for `classId`:
 * 1. Active home-class subjects (`subject.class_id === classId`) in sort_order.
 * 2. Active cross-class custom-enrollment subjects where at least one active student of
 *    `classId` is currently enrolled (via normalized `subject_enrollments` or legacy JSON),
 *    OR where `extraSubjectIds` indicates historical attendance records for `classId` students
 *    in the selected month (e.g. subsequently unenrolled or archived student).
 */
export function resolveSubjectsForClassMonthly(params: {
  classId: string;
  subjects: readonly SubjectRecord[];
  classes: readonly ClassRecord[];
  semesters: readonly SemesterRecord[];
  students: readonly Pick<StudentRecord, "id" | "class_id" | "is_archived">[];
  enrollments: readonly SubjectEnrollmentRecord[];
  extraSubjectIds?: ReadonlySet<string>;
}): MonthlySubjectOption[] {
  const {
    classId,
    subjects,
    classes,
    semesters,
    students,
    enrollments,
    extraSubjectIds,
  } = params;

  if (!classId) return [];

  const classById = new Map(classes.map((c) => [c.id, c]));
  const semNameById = new Map(semesters.map((s) => [s.id, s.name]));
  const activeClass = classById.get(classId);

  const homeActiveStudentIds = new Set<string>();
  for (const st of students) {
    if (!st.is_archived && st.class_id === classId) {
      homeActiveStudentIds.add(st.id);
    }
  }

  const homeOptions: MonthlySubjectOption[] = [];
  const crossOptions: Array<MonthlySubjectOption & { hostSortOrder: number }> = [];

  for (const subj of subjects) {
    if (subj.is_archived) continue;

    if (subj.class_id === classId) {
      homeOptions.push({ subject: subj, isCrossClass: false });
      continue;
    }

    if (getSubjectEnrollmentMode(subj) !== "custom") continue;

    const hasHistoricalExtra = Boolean(extraSubjectIds?.has(subj.id));
    let hasActiveEnrolled = false;
    if (!hasHistoricalExtra && homeActiveStudentIds.size > 0) {
      const enrolledIds = resolveEnrolledStudentIdsForSubject(subj, enrollments);
      hasActiveEnrolled = enrolledIds.some((id) => homeActiveStudentIds.has(id));
    }

    if (!hasHistoricalExtra && !hasActiveEnrolled) continue;

    const hostClass = classById.get(subj.class_id);
    const includeSemester = Boolean(
      hostClass && activeClass && hostClass.semester_id !== activeClass.semester_id
    );
    const hostClassLabel = getClassDisplayLabel(
      hostClass,
      semNameById,
      includeSemester
    );

    crossOptions.push({
      subject: subj,
      isCrossClass: true,
      hostClassLabel,
      hostSortOrder: hostClass?.sort_order ?? 9999,
    });
  }

  homeOptions.sort((a, b) => {
    const orderDiff = a.subject.sort_order - b.subject.sort_order;
    if (orderDiff !== 0) return orderDiff;
    return a.subject.name.localeCompare(b.subject.name);
  });

  crossOptions.sort((a, b) => {
    const hostDiff = a.hostSortOrder - b.hostSortOrder;
    if (hostDiff !== 0) return hostDiff;
    const orderDiff = a.subject.sort_order - b.subject.sort_order;
    if (orderDiff !== 0) return orderDiff;
    return a.subject.name.localeCompare(b.subject.name);
  });

  return [
    ...homeOptions,
    ...crossOptions.map(({ subject, isCrossClass, hostClassLabel }) => ({
      subject,
      isCrossClass,
      hostClassLabel,
    })),
  ];
}

export function normalizeFacultyMatchKey(raw: string | undefined): string {
  if (!raw) return "";
  return raw
    .trim()
    .toLowerCase()
    .replace(/^(prof\.|dr\.|mr\.|mrs\.|ms\.)\s+/i, "")
    .replace(/\s+/g, " ");
}
