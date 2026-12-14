import Dexie, { type Table } from "dexie";
import {
  getSubjectEnrollmentMode,
  getSubjectPaperType,
  inferDepartmentForClassName,
  inferStreamForClassName,
  resolveEnrolledStudentIdsForSubject,
} from "./academic";
import {
  detectPeriodSessionConflicts,
  isRollNumberUnique,
  sortStudentsByRoll,
} from "./attendance-math";
import {
  DEFAULT_INSTITUTION_SETTINGS,
  getInstitutionSettings,
  getSeedPreference,
  setSeedPreference,
  updateInstitutionSettings,
} from "./settings";
import { invalidateDataViewCaches } from "./view-cache";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  AttendanceStatus,
  ClassRecord,
  ClassStream,
  DayOfWeek,
  DeletionTombstoneRecord,
  EnrollmentMode,
  FacultyRole,
  InstitutionSettings,
  LockedMonthRecord,
  PeriodRecord,
  RemoteSyncSnapshot,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectPaperType,
  SubjectRecord,
  SyncQueueItem,
  SyncableTableName,
  TimetableSlotRecord,
} from "./types";

export class CollegeAttendanceDB extends Dexie {
  semesters!: Table<SemesterRecord, string>;
  classes!: Table<ClassRecord, string>;
  subjects!: Table<SubjectRecord, string>;
  subject_enrollments!: Table<SubjectEnrollmentRecord, string>;
  periods!: Table<PeriodRecord, string>;
  timetable_slots!: Table<TimetableSlotRecord, string>;
  students!: Table<StudentRecord, string>;
  attendance_sessions!: Table<AttendanceSessionRecord, string>;
  attendance_records!: Table<AttendanceRecord, string>;
  locked_months!: Table<LockedMonthRecord, string>;
  sync_queue!: Table<SyncQueueItem, string>;
  deletion_tombstones!: Table<DeletionTombstoneRecord, string>;

  constructor(name = "college_attendance_register_v1") {
    super(name);
    this.version(1).stores({
      semesters: "id, sort_order, is_archived, updated_at",
      classes: "id, semester_id, sort_order, is_archived, updated_at",
      subjects: "id, semester_id, class_id, is_elective, sort_order, is_archived, updated_at",
      periods: "id, sort_order, is_archived, updated_at",
      students: "id, class_id, roll_no, [class_id+is_archived], is_archived, updated_at",
      attendance_sessions:
        "id, date, semester_id, class_id, subject_id, period_id, [date+class_id+subject_id+period_id], [date+class_id], [date+period_id], is_archived, updated_at",
      attendance_records:
        "id, session_id, student_id, [session_id+student_id], status, updated_at",
      locked_months: "id, month, class_id, [month+class_id], is_locked",
      sync_queue: "id, table_name, record_id, status, created_at",
    });
    this.version(2).stores({
      semesters: "id, sort_order, is_archived, updated_at",
      classes: "id, semester_id, sort_order, is_archived, updated_at",
      subjects: "id, semester_id, class_id, is_elective, sort_order, is_archived, updated_at",
      periods: "id, sort_order, is_archived, updated_at",
      students: "id, class_id, roll_no, [class_id+is_archived], is_archived, updated_at",
      attendance_sessions:
        "id, date, semester_id, class_id, subject_id, period_id, [date+class_id+subject_id+period_id], [date+class_id], [date+period_id], is_archived, updated_at",
      attendance_records:
        "id, session_id, student_id, [session_id+student_id], status, updated_at",
      locked_months: "id, month, class_id, [month+class_id], is_locked",
      sync_queue: "id, table_name, record_id, status, created_at",
      deletion_tombstones: "id, table_name, record_id, deleted_at",
    });
    this.version(3)
      .stores({
        semesters: "id, sort_order, is_archived, updated_at",
        classes: "id, semester_id, sort_order, is_archived, updated_at",
        subjects:
          "id, semester_id, class_id, is_elective, paper_type, enrollment_mode, sort_order, is_archived, updated_at",
        subject_enrollments:
          "id, subject_id, student_id, [subject_id+student_id], [subject_id+is_archived], is_archived, updated_at",
        periods: "id, sort_order, is_archived, updated_at",
        timetable_slots:
          "id, day_of_week, semester_id, class_id, subject_id, period_id, [day_of_week+period_id], [class_id+day_of_week], is_archived, updated_at",
        students:
          "id, class_id, roll_no, [class_id+is_archived], is_archived, updated_at",
        attendance_sessions:
          "id, date, semester_id, class_id, subject_id, period_id, [date+class_id+subject_id+period_id], [date+class_id], [date+period_id], is_archived, updated_at",
        attendance_records:
          "id, session_id, student_id, [session_id+student_id], status, updated_at",
        locked_months: "id, month, class_id, [month+class_id], is_locked",
        sync_queue: "id, table_name, record_id, status, created_at",
        deletion_tombstones: "id, table_name, record_id, deleted_at",
      })
      .upgrade(async (tx) => {
        const classesTbl = tx.table<ClassRecord, string>("classes");
        const subjectsTbl = tx.table<SubjectRecord, string>("subjects");
        const enrollmentsTbl = tx.table<SubjectEnrollmentRecord, string>(
          "subject_enrollments"
        );

        const existingClasses = await classesTbl.toArray();
        const updatedClasses: ClassRecord[] = [];
        for (const cls of existingClasses) {
          const hasValidStream =
            cls.stream === "general" || cls.stream === "honours";
          if (!hasValidStream || cls.department_name === undefined) {
            updatedClasses.push({
              ...cls,
              stream: hasValidStream
                ? cls.stream
                : inferStreamForClassName(cls.name),
              department_name:
                cls.department_name ?? inferDepartmentForClassName(cls.name),
            });
          }
        }
        if (updatedClasses.length > 0) {
          await classesTbl.bulkPut(updatedClasses);
        }

        const existingSubjects = await subjectsTbl.toArray();
        const existingEnrollments = new Set(
          await enrollmentsTbl.toCollection().primaryKeys()
        );
        const updatedSubjects: SubjectRecord[] = [];
        const newEnrollments: SubjectEnrollmentRecord[] = [];

        for (const subj of existingSubjects) {
          const enrollmentMode = getSubjectEnrollmentMode(subj);
          const paperType = getSubjectPaperType(subj);
          if (
            subj.enrollment_mode !== enrollmentMode ||
            subj.paper_type !== paperType
          ) {
            updatedSubjects.push({
              ...subj,
              paper_type: paperType,
              enrollment_mode: enrollmentMode,
            });
          }
          if (
            enrollmentMode === "custom" &&
            Array.isArray(subj.elective_student_ids)
          ) {
            for (const studentId of subj.elective_student_ids) {
              if (!studentId) continue;
              const id = makeDeterministicEnrollmentId(subj.id, studentId);
              if (existingEnrollments.has(id)) continue;
              existingEnrollments.add(id);
              newEnrollments.push({
                id,
                subject_id: subj.id,
                student_id: studentId,
                is_archived: false,
                created_at: subj.created_at || new Date().toISOString(),
                updated_at: subj.updated_at || new Date().toISOString(),
                updated_by: subj.updated_by || "System",
              });
            }
          }
        }
        if (updatedSubjects.length > 0) {
          await subjectsTbl.bulkPut(updatedSubjects);
        }
        if (newEnrollments.length > 0) {
          await enrollmentsTbl.bulkPut(newEnrollments);
        }
      });
  }
}

export const db = new CollegeAttendanceDB();

export function createId(prefix = "id"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getTodayLocalDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getCurrentYearMonth(): string {
  return getTodayLocalDate().slice(0, 7);
}

function formatDateFromParts(year: number, monthIndex0: number, day: number): string {
  const dt = new Date(year, monthIndex0, day);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function makeDeterministicSessionId(
  date: string,
  classId: string,
  subjectId: string,
  periodId: string
): string {
  return `sess__${date}__${classId}__${subjectId}__${periodId}`;
}

export function makeDeterministicEnrollmentId(
  subjectId: string,
  studentId: string
): string {
  return `enr__${subjectId}__${studentId}`;
}

export function makeDeterministicTimetableSlotId(
  dayOfWeek: DayOfWeek,
  periodId: string,
  classId: string,
  subjectId: string
): string {
  return `tt__d${dayOfWeek}__${periodId}__${classId}__${subjectId}`;
}

const mutationListeners = new Set<() => void>();

export function subscribeLocalMutations(listener: () => void): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

function notifyLocalMutation(database: CollegeAttendanceDB): void {
  if (database !== db) return;
  mutationListeners.forEach((fn) => fn());
}

interface EnqueueSyncEntry {
  tableName: SyncableTableName;
  recordId: string;
  operation: "upsert" | "delete";
  payload: Record<string, unknown>;
}

async function enqueueSyncBatch(
  database: CollegeAttendanceDB,
  entries: readonly EnqueueSyncEntry[]
): Promise<void> {
  if (entries.length === 0) return;
  const createdAt = new Date().toISOString();
  const items: SyncQueueItem[] = entries.map((entry) => ({
    id: createId("sync"),
    table_name: entry.tableName,
    record_id: entry.recordId,
    operation: entry.operation,
    payload: entry.payload,
    status: "pending",
    created_at: createdAt,
  }));
  await database.sync_queue.bulkPut(items);
}

async function enqueueSync(
  database: CollegeAttendanceDB,
  tableName: SyncableTableName,
  recordId: string,
  operation: "upsert" | "delete",
  payload: Record<string, unknown>
): Promise<void> {
  await enqueueSyncBatch(database, [
    { tableName, recordId, operation, payload },
  ]);
}

/**
 * Generates a realistic 5-day Mount Tiyi College Arts/NEP demo dataset:
 * 2 Semesters, 2 Classes (canonical IDs), 4 Subjects (3 Core + 1 Elective with normalized enrollments),
 * 5 Periods, weekday Timetable slots, 15 Students, and 5 days of P/A/L sessions.
 */
export function buildSampleDataset(referenceDateStr = getTodayLocalDate()): {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  subject_enrollments: SubjectEnrollmentRecord[];
  periods: PeriodRecord[];
  timetable_slots: TimetableSlotRecord[];
  students: StudentRecord[];
  attendance_sessions: AttendanceSessionRecord[];
  attendance_records: AttendanceRecord[];
} {
  const parts = referenceDateStr.split("-").map((n) => parseInt(n, 10));
  const refYear = parts[0] || 2026;
  const refMonth0 = (parts[1] || 12) - 1;
  const refDay = parts[2] || 12;

  // Keep all 5 seeded days in the active reference month so Monthly Consolidation is populated immediately
  const sampleDays: string[] = [];
  if (refDay >= 5) {
    for (let offset = 4; offset >= 0; offset--) {
      sampleDays.push(formatDateFromParts(refYear, refMonth0, refDay - offset));
    }
  } else {
    for (let d = 1; d <= 5; d++) {
      sampleDays.push(formatDateFromParts(refYear, refMonth0, d));
    }
  }

  const nowIso = new Date().toISOString();
  const seededBy = "Prof. R. Das";

  const semesters: SemesterRecord[] = [
    {
      id: "sem-3",
      name: "Sem III",
      sort_order: 1,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "sem-5",
      name: "Sem V",
      sort_order: 2,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
  ];

  const classes: ClassRecord[] = [
    {
      id: "cls-sem-3-ba-general",
      semester_id: "sem-3",
      name: "B.A General",
      department_name: "",
      stream: "general",
      sort_order: 1,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "cls-sem-5-pol-sci-hons",
      semester_id: "sem-5",
      name: "Political Science (Hons)",
      department_name: "Department of Political Science",
      stream: "honours",
      sort_order: 2,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
  ];

  // 15 Students across 2 Classes (10 in Sem III B.A General, 5 in Sem V Political Science Hons)
  const ba3Roster: Array<[string, string, string]> = [
    ["stu-112A001", "112A001", "Aarav Sharma"],
    ["stu-112A002", "112A002", "Ananya Verma"],
    ["stu-112A003", "112A003", "Chibenthung Lotha"],
    ["stu-112A004", "112A004", "Divya Nair"],
    ["stu-112A005", "112A005", "Esha Kulkarni"],
    ["stu-112A006", "112A006", "Farhan Siddiqui"],
    ["stu-112A007", "112A007", "Kevilhouzo Angami"],
    ["stu-112A008", "112A008", "Meera Krishnan"],
    ["stu-112A009", "112A009", "Rohan Chatterjee"],
    ["stu-112A010", "112A010", "Zubenbeni Kikon"],
  ];

  const pol5Roster: Array<[string, string, string]> = [
    ["stu-115B001", "115B001", "Abhishek Tiwari"],
    ["stu-115B002", "115B002", "Bhumika Joshi"],
    ["stu-115B003", "115B003", "Merenla Jamir"],
    ["stu-115B004", "115B004", "Pranav Deshmukh"],
    ["stu-115B005", "115B005", "Sneha Banerjee"],
  ];

  const students: StudentRecord[] = [
    ...ba3Roster.map(([id, roll_no, name]) => ({
      id,
      class_id: "cls-sem-3-ba-general",
      roll_no,
      name,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    })),
    ...pol5Roster.map(([id, roll_no, name]) => ({
      id,
      class_id: "cls-sem-5-pol-sci-hons",
      roll_no,
      name,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    })),
  ];

  const electiveSubsetIds = [
    "stu-112A001",
    "stu-112A002",
    "stu-112A003",
    "stu-112A005",
    "stu-112A007",
    "stu-112A009",
  ];

  const subjects: SubjectRecord[] = [
    {
      id: "subj-eco-301",
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      name: "Microeconomics",
      code: "ECO-301",
      department_name: "Department of Economics",
      paper_type: "core",
      enrollment_mode: "class",
      assigned_faculty_name: "Prof. R. Das",
      is_elective: false,
      elective_student_ids: [],
      sort_order: 1,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "subj-his-302",
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      name: "Indian History",
      code: "HIS-302",
      department_name: "Department of History",
      paper_type: "core",
      enrollment_mode: "class",
      assigned_faculty_name: "Dr. M. Lotha",
      is_elective: false,
      elective_student_ids: [],
      sort_order: 2,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "subj-soc-303e",
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      name: "Sociology (Elec)",
      code: "SOC-303E",
      department_name: "Department of Sociology",
      paper_type: "elective",
      enrollment_mode: "custom",
      assigned_faculty_name: "Prof. R. Das",
      is_elective: true,
      elective_student_ids: electiveSubsetIds,
      sort_order: 3,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "subj-pol-501",
      semester_id: "sem-5",
      class_id: "cls-sem-5-pol-sci-hons",
      name: "Political Theory",
      code: "POL-501",
      department_name: "Department of Political Science",
      paper_type: "core",
      enrollment_mode: "class",
      assigned_faculty_name: "Prof. K. Patton",
      is_elective: false,
      elective_student_ids: [],
      sort_order: 4,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
  ];

  const subject_enrollments: SubjectEnrollmentRecord[] = electiveSubsetIds.map(
    (studentId) => ({
      id: makeDeterministicEnrollmentId("subj-soc-303e", studentId),
      subject_id: "subj-soc-303e",
      student_id: studentId,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    })
  );

  const periods: PeriodRecord[] = [
    {
      id: "per-1",
      name: "P1",
      time_label: "09:00–09:50",
      sort_order: 1,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "per-2",
      name: "P2",
      time_label: "10:00–10:50",
      sort_order: 2,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "per-3",
      name: "P3",
      time_label: "11:00–11:50",
      sort_order: 3,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "per-4",
      name: "P4",
      time_label: "12:00–12:50",
      sort_order: 4,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "per-5",
      name: "P5",
      time_label: "14:00–14:50",
      sort_order: 5,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
  ];

  const timetable_slots: TimetableSlotRecord[] = [];
  ([1, 2, 3, 4, 5, 6] as DayOfWeek[]).forEach((dow) => {
    timetable_slots.push(
      {
        id: makeDeterministicTimetableSlotId(
          dow,
          "per-1",
          "cls-sem-3-ba-general",
          "subj-eco-301"
        ),
        day_of_week: dow,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-eco-301",
        period_id: "per-1",
        faculty_name: "Prof. R. Das",
        room: "R-101",
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: seededBy,
      },
      {
        id: makeDeterministicTimetableSlotId(
          dow,
          "per-2",
          "cls-sem-3-ba-general",
          "subj-his-302"
        ),
        day_of_week: dow,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-his-302",
        period_id: "per-2",
        faculty_name: "Dr. M. Lotha",
        room: "R-101",
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: seededBy,
      },
      {
        id: makeDeterministicTimetableSlotId(
          dow,
          "per-2",
          "cls-sem-5-pol-sci-hons",
          "subj-pol-501"
        ),
        day_of_week: dow,
        semester_id: "sem-5",
        class_id: "cls-sem-5-pol-sci-hons",
        subject_id: "subj-pol-501",
        period_id: "per-2",
        faculty_name: "Prof. K. Patton",
        room: "R-204",
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: seededBy,
      }
    );
    if (dow === 2 || dow === 5 || dow === 6) {
      timetable_slots.push({
        id: makeDeterministicTimetableSlotId(
          dow,
          "per-3",
          "cls-sem-3-ba-general",
          "subj-soc-303e"
        ),
        day_of_week: dow,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-soc-303e",
        period_id: "per-3",
        faculty_name: "Prof. R. Das",
        room: "R-105",
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: seededBy,
      });
    }
  });

  const attendance_sessions: AttendanceSessionRecord[] = [];
  const attendance_records: AttendanceRecord[] = [];

  // Deterministic realistic status patterns across 5 days
  // Ensures 112A004 (Divya Nair) and 112A008 (Meera Krishnan) drop below 75%,
  // while 112A003 & 112A009 showcase Leave (L) counted as Present!
  const ba3StatusMatrix: Record<string, AttendanceStatus[]> = {
    "stu-112A001": ["P", "P", "P", "P", "P", "P", "P", "P", "P"],
    "stu-112A002": ["P", "P", "P", "A", "P", "P", "P", "P", "P"],
    "stu-112A003": ["P", "L", "P", "P", "L", "P", "P", "L", "P"], // Leave = 100%
    "stu-112A004": ["A", "A", "P", "A", "P", "A", "A", "P", "A"], // < 75%
    "stu-112A005": ["P", "P", "P", "P", "P", "P", "P", "P", "P"],
    "stu-112A006": ["P", "P", "A", "P", "P", "P", "P", "P", "P"],
    "stu-112A007": ["P", "P", "P", "P", "A", "P", "P", "P", "P"],
    "stu-112A008": ["A", "P", "A", "A", "P", "A", "A", "P", "A"], // < 75%
    "stu-112A009": ["P", "P", "L", "P", "P", "P", "L", "P", "P"],
    "stu-112A010": ["P", "P", "P", "P", "P", "P", "P", "A", "P"],
  };

  let ba3SessionIndex = 0;
  sampleDays.forEach((dateStr, dayIdx) => {
    // Session 1 each day: Sem III B.A General — Microeconomics — P1
    const s1Id = makeDeterministicSessionId(
      dateStr,
      "cls-sem-3-ba-general",
      "subj-eco-301",
      "per-1"
    );
    attendance_sessions.push({
      id: s1Id,
      date: dateStr,
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      subject_id: "subj-eco-301",
      period_id: "per-1",
      faculty_name: "Prof. R. Das",
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: "Prof. R. Das",
    });

    for (const [stuId] of ba3Roster) {
      const pattern = ba3StatusMatrix[stuId] ?? ["P"];
      const status = pattern[ba3SessionIndex % pattern.length] ?? "P";
      attendance_records.push({
        id: `${s1Id}__${stuId}`,
        session_id: s1Id,
        student_id: stuId,
        status,
        note: status === "L" && stuId === "stu-112A003" ? "Official Duty" : undefined,
        updated_at: nowIso,
        updated_by: "Prof. R. Das",
      });
    }
    ba3SessionIndex++;

    // On days 0..3 also record P2 Indian History; leave latest day P2 unsaved for demoing fresh Roll Call!
    if (dayIdx < 4) {
      const s2Id = makeDeterministicSessionId(
        dateStr,
        "cls-sem-3-ba-general",
        "subj-his-302",
        "per-2"
      );
      attendance_sessions.push({
        id: s2Id,
        date: dateStr,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-his-302",
        period_id: "per-2",
        faculty_name: "Dr. M. Lotha",
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: "Dr. M. Lotha",
      });
      for (const [stuId] of ba3Roster) {
        const pattern = ba3StatusMatrix[stuId] ?? ["P"];
        const status = pattern[ba3SessionIndex % pattern.length] ?? "P";
        attendance_records.push({
          id: `${s2Id}__${stuId}`,
          session_id: s2Id,
          student_id: stuId,
          status,
          updated_at: nowIso,
          updated_by: "Dr. M. Lotha",
        });
      }
      ba3SessionIndex++;
    }

    // Elective session on days 1 & 4 (only enrolled 6 students)
    if (dayIdx === 1 || dayIdx === 4) {
      const sElecId = makeDeterministicSessionId(
        dateStr,
        "cls-sem-3-ba-general",
        "subj-soc-303e",
        "per-3"
      );
      attendance_sessions.push({
        id: sElecId,
        date: dateStr,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-soc-303e",
        period_id: "per-3",
        faculty_name: "Prof. R. Das",
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: "Prof. R. Das",
      });
      for (const stuId of electiveSubsetIds) {
        const status: AttendanceStatus =
          dayIdx === 4 && stuId === "stu-112A007"
            ? "A"
            : dayIdx === 4 && stuId === "stu-112A003"
              ? "L"
              : "P";
        attendance_records.push({
          id: `${sElecId}__${stuId}`,
          session_id: sElecId,
          student_id: stuId,
          status,
          note: status === "L" ? "NSS/NCC" : undefined,
          updated_at: nowIso,
          updated_by: "Prof. R. Das",
        });
      }
    }

    // Sem V Political Science (Hons) session each day (P2)
    const sPolId = makeDeterministicSessionId(
      dateStr,
      "cls-sem-5-pol-sci-hons",
      "subj-pol-501",
      "per-2"
    );
    attendance_sessions.push({
      id: sPolId,
      date: dateStr,
      semester_id: "sem-5",
      class_id: "cls-sem-5-pol-sci-hons",
      subject_id: "subj-pol-501",
      period_id: "per-2",
      faculty_name: "Prof. K. Patton",
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: "Prof. K. Patton",
    });
    for (const [stuId] of pol5Roster) {
      const status: AttendanceStatus =
        stuId === "stu-115B004" && dayIdx >= 2
          ? "A"
          : stuId === "stu-115B002" && dayIdx === 4
            ? "L"
            : "P";
      attendance_records.push({
        id: `${sPolId}__${stuId}`,
        session_id: sPolId,
        student_id: stuId,
        status,
        note: status === "L" ? "Medical" : undefined,
        updated_at: nowIso,
        updated_by: "Prof. K. Patton",
      });
    }
  });

  return {
    semesters,
    classes,
    subjects,
    subject_enrollments,
    periods,
    timetable_slots,
    students,
    attendance_sessions,
    attendance_records,
  };
}

export const STARTER_BASELINE_ISO = "2025-01-01T00:00:00.000Z";

export const STARTER_SEMESTER_NAMES = [
  "Sem I",
  "Sem II",
  "Sem III",
  "Sem IV",
  "Sem V",
  "Sem VI",
  "Sem VII",
  "Sem VIII",
] as const;

export const STARTER_CLASS_TEMPLATES = [
  { slug: "ba-general", name: "B.A General" },
  { slug: "english-hons", name: "English (Hons)" },
  { slug: "economics-hons", name: "Economics (Hons)" },
  { slug: "history-hons", name: "History (Hons)" },
  { slug: "political-science-hons", name: "Political Science (Hons)" },
  { slug: "education-hons", name: "Education (Hons)" },
  { slug: "sociology-hons", name: "Sociology (Hons)" },
] as const;

export const STARTER_PERIODS = [
  { id: "per-1", name: "P1", time_label: "09:00–09:50", sort_order: 1 },
  { id: "per-2", name: "P2", time_label: "10:00–10:50", sort_order: 2 },
  { id: "per-3", name: "P3", time_label: "11:00–11:50", sort_order: 3 },
  { id: "per-4", name: "P4", time_label: "12:00–12:50", sort_order: 4 },
  { id: "per-5", name: "P5", time_label: "14:00–14:50", sort_order: 5 },
] as const;

/**
 * Builds Mount Tiyi College starter master lists (Sem I–VIII, 7 classes per semester,
 * shared P1–P5 periods) with a fixed baseline timestamp so any real faculty edit
 * always wins during multi-device Supabase sync.
 */
export function buildStarterMasterData(): {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  periods: PeriodRecord[];
} {
  const semesters: SemesterRecord[] = STARTER_SEMESTER_NAMES.map((name, idx) => ({
    id: `sem-${idx + 1}`,
    name,
    sort_order: idx + 1,
    is_archived: false,
    created_at: STARTER_BASELINE_ISO,
    updated_at: STARTER_BASELINE_ISO,
    updated_by: "System",
  }));

  const classes: ClassRecord[] = [];
  semesters.forEach((sem) => {
    STARTER_CLASS_TEMPLATES.forEach((tmpl, cIdx) => {
      classes.push({
        id: `cls-${sem.id}-${tmpl.slug}`,
        semester_id: sem.id,
        name: tmpl.name,
        department_name: inferDepartmentForClassName(tmpl.name),
        stream: inferStreamForClassName(tmpl.name),
        sort_order: cIdx + 1,
        is_archived: false,
        created_at: STARTER_BASELINE_ISO,
        updated_at: STARTER_BASELINE_ISO,
        updated_by: "System",
      });
    });
  });

  const periods: PeriodRecord[] = STARTER_PERIODS.map((p) => ({
    id: p.id,
    name: p.name,
    time_label: p.time_label,
    sort_order: p.sort_order,
    is_archived: false,
    created_at: STARTER_BASELINE_ISO,
    updated_at: STARTER_BASELINE_ISO,
    updated_by: "System",
  }));

  return { semesters, classes, periods };
}

export async function seedStarterMasterData(
  database: CollegeAttendanceDB = db,
  options: { enqueueForSync?: boolean } = {}
): Promise<void> {
  const enqueueForSync = options.enqueueForSync ?? false;
  const starter = buildStarterMasterData();
  await database.transaction(
    "rw",
    [
      database.semesters,
      database.classes,
      database.periods,
      database.sync_queue,
    ],
    async () => {
      const existingSemIds = new Set(await database.semesters.toCollection().primaryKeys());
      const existingClsIds = new Set(await database.classes.toCollection().primaryKeys());
      const existingPerIds = new Set(await database.periods.toCollection().primaryKeys());

      const newSems = starter.semesters.filter((s) => !existingSemIds.has(s.id));
      const newClasses = starter.classes.filter((c) => !existingClsIds.has(c.id));
      const newPeriods = starter.periods.filter((p) => !existingPerIds.has(p.id));

      if (newSems.length > 0) await database.semesters.bulkPut(newSems);
      if (newClasses.length > 0) await database.classes.bulkPut(newClasses);
      if (newPeriods.length > 0) await database.periods.bulkPut(newPeriods);

      if (enqueueForSync) {
        const entries: EnqueueSyncEntry[] = [
          ...newSems.map((s) => ({
            tableName: "semesters" as const,
            recordId: s.id,
            operation: "upsert" as const,
            payload: s as unknown as Record<string, unknown>,
          })),
          ...newClasses.map((c) => ({
            tableName: "classes" as const,
            recordId: c.id,
            operation: "upsert" as const,
            payload: c as unknown as Record<string, unknown>,
          })),
          ...newPeriods.map((p) => ({
            tableName: "periods" as const,
            recordId: p.id,
            operation: "upsert" as const,
            payload: p as unknown as Record<string, unknown>,
          })),
        ];
        await enqueueSyncBatch(database, entries);
      }
    }
  );
  if (database === db) {
    setSeedPreference("auto");
    invalidateDataViewCaches();
  }
}

/**
 * First-launch initializer: opens IndexedDB and prefills starter Semesters (Sem I–VIII),
 * Classes (B.A General + 6 Honours per semester), and shared Periods (P1–P5) without
 * queueing cloud overwrites or adding demo students.
 */
export async function ensureSeeded(database: CollegeAttendanceDB = db): Promise<void> {
  await database.open();
  if (database === db && getSeedPreference() === "cleared") {
    return;
  }
  const [semCount, clsCount, perCount] = await Promise.all([
    database.semesters.count(),
    database.classes.count(),
    database.periods.count(),
  ]);
  if (semCount === 0 && clsCount === 0 && perCount === 0) {
    await seedStarterMasterData(database, { enqueueForSync: false });
  }
}

export async function seedDatabaseWithSample(
  database: CollegeAttendanceDB = db,
  referenceDateStr = getTodayLocalDate()
): Promise<void> {
  const sample = buildSampleDataset(referenceDateStr);
  await database.transaction(
    "rw",
    [
      database.semesters,
      database.classes,
      database.subjects,
      database.subject_enrollments,
      database.periods,
      database.timetable_slots,
      database.students,
      database.attendance_sessions,
      database.attendance_records,
      database.locked_months,
      database.sync_queue,
      database.deletion_tombstones,
    ],
    async () => {
      await database.semesters.clear();
      await database.classes.clear();
      await database.subjects.clear();
      await database.subject_enrollments.clear();
      await database.periods.clear();
      await database.timetable_slots.clear();
      await database.students.clear();
      await database.attendance_sessions.clear();
      await database.attendance_records.clear();
      await database.locked_months.clear();
      await database.sync_queue.clear();
      await database.deletion_tombstones.clear();

      await database.semesters.bulkPut(sample.semesters);
      await database.classes.bulkPut(sample.classes);
      await database.subjects.bulkPut(sample.subjects);
      await database.subject_enrollments.bulkPut(sample.subject_enrollments);
      await database.periods.bulkPut(sample.periods);
      await database.timetable_slots.bulkPut(sample.timetable_slots);
      await database.students.bulkPut(sample.students);
      await database.attendance_sessions.bulkPut(sample.attendance_sessions);
      await database.attendance_records.bulkPut(sample.attendance_records);
    }
  );
  setSeedPreference("seeded");
  if (database === db) {
    invalidateDataViewCaches();
  }
}

export async function clearAllDatabaseData(
  database: CollegeAttendanceDB = db
): Promise<void> {
  await database.transaction(
    "rw",
    [
      database.semesters,
      database.classes,
      database.subjects,
      database.subject_enrollments,
      database.periods,
      database.timetable_slots,
      database.students,
      database.attendance_sessions,
      database.attendance_records,
      database.locked_months,
      database.sync_queue,
      database.deletion_tombstones,
    ],
    async () => {
      await database.semesters.clear();
      await database.classes.clear();
      await database.subjects.clear();
      await database.subject_enrollments.clear();
      await database.periods.clear();
      await database.timetable_slots.clear();
      await database.students.clear();
      await database.attendance_sessions.clear();
      await database.attendance_records.clear();
      await database.locked_months.clear();
      await database.sync_queue.clear();
      await database.deletion_tombstones.clear();
    }
  );
  setSeedPreference("cleared");
  if (database === db) {
    invalidateDataViewCaches();
    updateInstitutionSettings({
      last_pulled_at: undefined,
      last_synced_at: undefined,
    });
  }
}

export async function isMonthLocked(
  dateOrMonth: string,
  classId: string,
  database: CollegeAttendanceDB = db
): Promise<LockedMonthRecord | null> {
  const month = dateOrMonth.slice(0, 7);
  const globalLock = await database.locked_months.get(`${month}__ALL`);
  if (globalLock?.is_locked) return globalLock;
  const specific = await database.locked_months.get(`${month}__${classId}`);
  if (specific?.is_locked) return specific;
  return null;
}

export async function toggleMonthLock(
  month: string,
  classId: string,
  facultyName: string,
  database: CollegeAttendanceDB = db,
  options?: {
    actorRole?: FacultyRole;
    enforceUnlockPermission?: boolean;
  }
): Promise<LockedMonthRecord> {
  const normalizedMonth = month.slice(0, 7);
  const id = `${normalizedMonth}__${classId}`;
  const nowIso = new Date().toISOString();

  const next = await database.transaction(
    "rw",
    [database.locked_months, database.sync_queue],
    async () => {
      const existing = await database.locked_months.get(id);
      const currentlyLocked = existing?.is_locked ?? false;

      if (
        currentlyLocked &&
        options?.enforceUnlockPermission &&
        options.actorRole !== "hod" &&
        options.actorRole !== "admin"
      ) {
        const locker = (existing?.locked_by ?? "").trim().toLowerCase();
        const actor = facultyName.trim().toLowerCase();
        if (locker && locker !== actor) {
          throw new Error(
            `This month was locked by ${existing!.locked_by}. Only ${existing!.locked_by}, an HOD, or an Admin can unlock it.`
          );
        }
      }

      const record: LockedMonthRecord = {
        id,
        month: normalizedMonth,
        class_id: classId,
        is_locked: !currentlyLocked,
        locked_by: facultyName,
        locked_at: nowIso,
        updated_at: nowIso,
      };
      await database.locked_months.put(record);
      await enqueueSync(
        database,
        "locked_months",
        record.id,
        "upsert",
        record as unknown as Record<string, unknown>
      );
      return record;
    }
  );
  notifyLocalMutation(database);
  return next;
}

/**
 * Idempotent upsert of an attendance register session keyed by (date, class_id, subject_id, period_id).
 * Rejects writes if:
 * - Target month is locked.
 * - Target class belongs to a different semester than supplied (when class row exists).
 * - Another active session already occupies (date, class_id, period_id) for a different whole-class
 *   subject OR an overlapping custom-enrollment student roster.
 */
export async function saveAttendanceRegister(
  params: {
    date: string;
    semester_id: string;
    class_id: string;
    subject_id: string;
    period_id: string;
    faculty_name: string;
    entries: Array<{ student_id: string; status: AttendanceStatus; note?: string }>;
  },
  database: CollegeAttendanceDB = db
): Promise<{ session: AttendanceSessionRecord; isUpdate: boolean }> {
  const {
    date,
    semester_id,
    class_id,
    subject_id,
    period_id,
    faculty_name,
    entries,
  } = params;

  // Deduplicate entries by student_id (last entry wins) and normalize leave notes
  const dedupedByStudent = new Map<
    string,
    { student_id: string; status: AttendanceStatus; note: string }
  >();
  for (const entry of entries) {
    if (!entry.student_id) continue;
    dedupedByStudent.set(entry.student_id, {
      student_id: entry.student_id,
      status: entry.status,
      note: entry.status === "L" ? (entry.note ?? "").trim() : "",
    });
  }
  const normalizedEntries = Array.from(dedupedByStudent.values());

  const nowIso = new Date().toISOString();

  const result = await database.transaction(
    "rw",
    [
      database.classes,
      database.subjects,
      database.subject_enrollments,
      database.attendance_sessions,
      database.attendance_records,
      database.locked_months,
      database.sync_queue,
    ],
    async () => {
      const locked = await isMonthLocked(date, class_id, database);
      if (locked) {
        throw new Error(
          `Month ${locked.month} is locked by ${locked.locked_by}. Unlock the month in Monthly view before editing.`
        );
      }

      const [clsRow, allSubjects, allEnrollments, sameDayClassSessions] =
        await Promise.all([
          database.classes.get(class_id),
          database.subjects.toArray(),
          database.subject_enrollments.toArray(),
          database.attendance_sessions
            .where("[date+class_id]")
            .equals([date, class_id])
            .toArray(),
        ]);

      const resolvedSemesterId = clsRow ? clsRow.semester_id : semester_id;
      if (clsRow && clsRow.semester_id !== semester_id) {
        throw new Error(
          `Selected class "${clsRow.name}" does not belong to the selected semester.`
        );
      }

      const targetSubject = allSubjects.find((s) => s.id === subject_id);
      if (targetSubject && targetSubject.class_id !== class_id) {
        throw new Error(
          `Subject "${targetSubject.name}" does not belong to the selected class.`
        );
      }

      const otherActiveSamePeriod = sameDayClassSessions.filter(
        (s) =>
          !s.is_archived &&
          s.period_id === period_id &&
          s.subject_id !== subject_id
      );
      if (otherActiveSamePeriod.length > 0 && allSubjects.length > 0) {
        const otherIds = otherActiveSamePeriod.map((s) => s.id);
        const otherRecs = await database.attendance_records
          .where("session_id")
          .anyOf(otherIds)
          .toArray();
        const recsBySession = new Map<string, AttendanceRecord[]>();
        for (const r of otherRecs) {
          const list = recsBySession.get(r.session_id) ?? [];
          list.push(r);
          recsBySession.set(r.session_id, list);
        }

        const conflicts = detectPeriodSessionConflicts({
          date,
          classId: class_id,
          subjectId: subject_id,
          periodId: period_id,
          targetStudentIds: normalizedEntries.map((e) => e.student_id),
          sameDaySessions: otherActiveSamePeriod,
          subjects: allSubjects,
          recordsBySessionId: recsBySession,
          enrollments: allEnrollments,
        });
        const blocking = conflicts.find((c) => c.kind !== "parallel_allowed");
        if (blocking) {
          throw new Error(blocking.message);
        }
      }

      const matchingSessions = sameDayClassSessions.filter(
        (s) => s.subject_id === subject_id && s.period_id === period_id
      );
      const existing = matchingSessions.find((s) => !s.is_archived);
      const archivedSameKey = !existing
        ? matchingSessions.find(
            (s) =>
              s.id ===
              makeDeterministicSessionId(date, class_id, subject_id, period_id)
          )
        : undefined;

      const sessionId =
        existing?.id ??
        archivedSameKey?.id ??
        makeDeterministicSessionId(date, class_id, subject_id, period_id);
      const session: AttendanceSessionRecord = {
        id: sessionId,
        date,
        semester_id: resolvedSemesterId,
        class_id,
        subject_id,
        period_id,
        faculty_name,
        is_archived: false,
        created_at: existing?.created_at ?? archivedSameKey?.created_at ?? nowIso,
        updated_at: nowIso,
        updated_by: faculty_name,
      };

      await database.attendance_sessions.put(session);

      const recordsToPut: AttendanceRecord[] = normalizedEntries.map((entry) => ({
        id: `${sessionId}__${entry.student_id}`,
        session_id: sessionId,
        student_id: entry.student_id,
        status: entry.status,
        note: entry.note,
        updated_at: nowIso,
        updated_by: faculty_name,
      }));

      if (recordsToPut.length > 0) {
        await database.attendance_records.bulkPut(recordsToPut);
      }

      const queueEntries: EnqueueSyncEntry[] = [
        {
          tableName: "attendance_sessions",
          recordId: session.id,
          operation: "upsert",
          payload: session as unknown as Record<string, unknown>,
        },
        ...recordsToPut.map((rec) => ({
          tableName: "attendance_records" as const,
          recordId: rec.id,
          operation: "upsert" as const,
          payload: rec as unknown as Record<string, unknown>,
        })),
      ];
      await enqueueSyncBatch(database, queueEntries);

      return { session, isUpdate: Boolean(existing) };
    }
  );
  notifyLocalMutation(database);
  return result;
}

export async function setAttendanceSessionArchived(
  sessionId: string,
  isArchived: boolean,
  facultyName: string,
  database: CollegeAttendanceDB = db
): Promise<AttendanceSessionRecord> {
  const nowIso = new Date().toISOString();
  const updated = await database.transaction(
    "rw",
    [
      database.attendance_sessions,
      database.attendance_records,
      database.subjects,
      database.subject_enrollments,
      database.locked_months,
      database.sync_queue,
    ],
    async () => {
      const existing = await database.attendance_sessions.get(sessionId);
      if (!existing) throw new Error("Attendance session not found.");

      const locked = await isMonthLocked(existing.date, existing.class_id, database);
      if (locked) {
        throw new Error(
          `Month ${locked.month} is locked by ${locked.locked_by}. Unlock the month before ${isArchived ? "archiving" : "restoring"} this session.`
        );
      }

      if (!isArchived) {
        const sameSlot = await database.attendance_sessions
          .where("[date+class_id]")
          .equals([existing.date, existing.class_id])
          .toArray();
        const activeSameKey = sameSlot.find(
          (s) =>
            !s.is_archived &&
            s.id !== existing.id &&
            s.subject_id === existing.subject_id &&
            s.period_id === existing.period_id
        );
        if (activeSameKey) {
          throw new Error(
            "Cannot restore: an active register already exists for this date, class, subject, and period."
          );
        }

        const otherActiveSamePeriod = sameSlot.filter(
          (s) =>
            !s.is_archived &&
            s.id !== existing.id &&
            s.period_id === existing.period_id &&
            s.subject_id !== existing.subject_id
        );
        if (otherActiveSamePeriod.length > 0) {
          const [allSubjects, allEnrollments, targetRecs, otherRecs] =
            await Promise.all([
              database.subjects.toArray(),
              database.subject_enrollments.toArray(),
              database.attendance_records
                .where("session_id")
                .equals(existing.id)
                .toArray(),
              database.attendance_records
                .where("session_id")
                .anyOf(otherActiveSamePeriod.map((s) => s.id))
                .toArray(),
            ]);
          const recsBySession = new Map<string, AttendanceRecord[]>();
          for (const r of otherRecs) {
            const list = recsBySession.get(r.session_id) ?? [];
            list.push(r);
            recsBySession.set(r.session_id, list);
          }
          const targetSubject = allSubjects.find((s) => s.id === existing.subject_id);
          const targetStudentIds =
            targetRecs.length > 0
              ? targetRecs.map((r) => r.student_id)
              : targetSubject && getSubjectEnrollmentMode(targetSubject) === "custom"
                ? resolveEnrolledStudentIdsForSubject(targetSubject, allEnrollments)
                : [];
          const conflicts = detectPeriodSessionConflicts({
            date: existing.date,
            classId: existing.class_id,
            subjectId: existing.subject_id,
            periodId: existing.period_id,
            targetStudentIds,
            sameDaySessions: otherActiveSamePeriod,
            subjects: allSubjects,
            recordsBySessionId: recsBySession,
            enrollments: allEnrollments,
          });
          const blocking = conflicts.find((c) => c.kind !== "parallel_allowed");
          if (blocking) {
            throw new Error(`Cannot restore: ${blocking.message}`);
          }
        }
      }

      const next: AttendanceSessionRecord = {
        ...existing,
        is_archived: isArchived,
        updated_at: nowIso,
        updated_by: facultyName,
      };
      await database.attendance_sessions.put(next);
      await enqueueSync(
        database,
        "attendance_sessions",
        next.id,
        "upsert",
        next as unknown as Record<string, unknown>
      );
      return next;
    }
  );
  notifyLocalMutation(database);
  return updated;
}

export async function addStudent(
  params: {
    class_id: string;
    roll_no: string;
    name: string;
    faculty_name: string;
    enroll_subject_id?: string;
  },
  database: CollegeAttendanceDB = db
): Promise<StudentRecord> {
  const rollNo = params.roll_no.trim();
  const name = params.name.trim();
  if (!rollNo || !name) {
    throw new Error("Both Roll Number and Student Name are required.");
  }

  const student = await database.transaction(
    "rw",
    [
      database.students,
      database.subjects,
      database.subject_enrollments,
      database.sync_queue,
    ],
    async () => {
      const classStudents = await database.students
        .where("class_id")
        .equals(params.class_id)
        .toArray();

      if (!isRollNumberUnique(classStudents, params.class_id, rollNo)) {
        throw new Error(
          `Roll number "${rollNo}" is already assigned to an active student in this class.`
        );
      }

      const nowIso = new Date().toISOString();
      const created: StudentRecord = {
        id: createId("stu"),
        class_id: params.class_id,
        roll_no: rollNo,
        name,
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: params.faculty_name,
      };

      await database.students.put(created);
      const queueEntries: EnqueueSyncEntry[] = [
        {
          tableName: "students",
          recordId: created.id,
          operation: "upsert",
          payload: created as unknown as Record<string, unknown>,
        },
      ];

      if (params.enroll_subject_id) {
        const subj = await database.subjects.get(params.enroll_subject_id);
        if (subj && getSubjectEnrollmentMode(subj) === "custom") {
          const existingEnrollments = await database.subject_enrollments
            .where("subject_id")
            .equals(subj.id)
            .toArray();
          const hasAnyRow = existingEnrollments.length > 0;
          const legacyIds = Array.isArray(subj.elective_student_ids)
            ? subj.elective_student_ids
            : [];
          const enrollmentRowsToPut: SubjectEnrollmentRecord[] = [];
          // If subject previously had zero normalized rows, materialize legacy IDs first so
          // adding one student never drops existing legacy members via fallback preference.
          if (!hasAnyRow && legacyIds.length > 0) {
            for (const legacyStuId of Array.from(new Set(legacyIds))) {
              if (!legacyStuId || legacyStuId === created.id) continue;
              enrollmentRowsToPut.push({
                id: makeDeterministicEnrollmentId(subj.id, legacyStuId),
                subject_id: subj.id,
                student_id: legacyStuId,
                is_archived: false,
                created_at: subj.created_at || nowIso,
                updated_at: subj.updated_at || nowIso,
                updated_by: subj.updated_by || params.faculty_name,
              });
            }
          }
          enrollmentRowsToPut.push({
            id: makeDeterministicEnrollmentId(subj.id, created.id),
            subject_id: subj.id,
            student_id: created.id,
            is_archived: false,
            created_at: nowIso,
            updated_at: nowIso,
            updated_by: params.faculty_name,
          });
          await database.subject_enrollments.bulkPut(enrollmentRowsToPut);
          for (const enr of enrollmentRowsToPut) {
            queueEntries.push({
              tableName: "subject_enrollments",
              recordId: enr.id,
              operation: "upsert",
              payload: enr as unknown as Record<string, unknown>,
            });
          }
          const nextLegacyMirror = Array.from(
            new Set([
              ...resolveEnrolledStudentIdsForSubject(subj, existingEnrollments),
              created.id,
            ])
          );
          const nextSubj: SubjectRecord = {
            ...subj,
            elective_student_ids: nextLegacyMirror,
            updated_at: nowIso,
            updated_by: params.faculty_name,
          };
          await database.subjects.put(nextSubj);
          queueEntries.push({
            tableName: "subjects",
            recordId: nextSubj.id,
            operation: "upsert",
            payload: nextSubj as unknown as Record<string, unknown>,
          });
        }
      }

      await enqueueSyncBatch(database, queueEntries);
      return created;
    }
  );
  notifyLocalMutation(database);
  return student;
}

export async function updateStudent(
  params: {
    id: string;
    roll_no: string;
    name: string;
    class_id?: string;
    faculty_name: string;
    enrollmentPolicy?: "keep" | "archive_old_class" | "archive_all";
  },
  database: CollegeAttendanceDB = db
): Promise<StudentRecord> {
  const rollNo = params.roll_no.trim();
  const name = params.name.trim();
  if (!rollNo || !name) {
    throw new Error("Both Roll Number and Student Name are required.");
  }

  const updated = await database.transaction(
    "rw",
    [
      database.students,
      database.classes,
      database.subjects,
      database.subject_enrollments,
      database.sync_queue,
    ],
    async () => {
      const existing = await database.students.get(params.id);
      if (!existing) {
        throw new Error("Student record not found.");
      }
      const targetClassId = params.class_id ?? existing.class_id;
      const classStudents = await database.students
        .where("class_id")
        .equals(targetClassId)
        .toArray();

      if (!isRollNumberUnique(classStudents, targetClassId, rollNo, existing.id)) {
        throw new Error(
          `Roll number "${rollNo}" is already used by another active student in this class.`
        );
      }

      const nowIso = new Date().toISOString();
      const movedClass = targetClassId !== existing.class_id;
      const next: StudentRecord = {
        ...existing,
        class_id: targetClassId,
        roll_no: rollNo,
        name,
        updated_at: nowIso,
        updated_by: params.faculty_name,
      };
      await database.students.put(next);
      const queueEntries: EnqueueSyncEntry[] = [
        {
          tableName: "students",
          recordId: next.id,
          operation: "upsert",
          payload: next as unknown as Record<string, unknown>,
        },
      ];

      if (movedClass) {
        const [oldClass, newClass, stuEnrollments, allSubjects] =
          await Promise.all([
            database.classes.get(existing.class_id),
            database.classes.get(targetClassId),
            database.subject_enrollments
              .where("student_id")
              .equals(existing.id)
              .toArray(),
            database.subjects.toArray(),
          ]);

        const movedAcrossSemesters =
          Boolean(oldClass && newClass && oldClass.semester_id !== newClass.semester_id);
        const policy =
          params.enrollmentPolicy ??
          (movedAcrossSemesters ? "archive_old_class" : "keep");

        if (policy !== "keep") {
          const subjectById = new Map(allSubjects.map((s) => [s.id, s]));
          const toArchiveEnrollments: SubjectEnrollmentRecord[] = [];
          const affectedSubjectIds = new Set<string>();

          for (const enr of stuEnrollments) {
            if (enr.is_archived) continue;
            const subj = subjectById.get(enr.subject_id);
            const shouldArchive =
              policy === "archive_all" ||
              (subj
                ? movedAcrossSemesters
                  ? subj.semester_id === oldClass?.semester_id
                  : subj.class_id === existing.class_id
                : true);
            if (shouldArchive) {
              const archivedEnr: SubjectEnrollmentRecord = {
                ...enr,
                is_archived: true,
                updated_at: nowIso,
                updated_by: params.faculty_name,
              };
              toArchiveEnrollments.push(archivedEnr);
              affectedSubjectIds.add(enr.subject_id);
            }
          }

          if (toArchiveEnrollments.length > 0) {
            await database.subject_enrollments.bulkPut(toArchiveEnrollments);
            for (const enr of toArchiveEnrollments) {
              queueEntries.push({
                tableName: "subject_enrollments",
                recordId: enr.id,
                operation: "upsert",
                payload: enr as unknown as Record<string, unknown>,
              });
            }
          }

          // Keep legacy elective_student_ids mirrored in sync
          for (const subj of allSubjects) {
            if (!subj.elective_student_ids?.includes(existing.id)) continue;
            const shouldRemove =
              affectedSubjectIds.has(subj.id) ||
              policy === "archive_all" ||
              (movedAcrossSemesters
                ? subj.semester_id === oldClass?.semester_id
                : subj.class_id === existing.class_id);
            if (!shouldRemove) continue;
            const nextSubj: SubjectRecord = {
              ...subj,
              elective_student_ids: subj.elective_student_ids.filter(
                (id) => id !== existing.id
              ),
              updated_at: nowIso,
              updated_by: params.faculty_name,
            };
            await database.subjects.put(nextSubj);
            queueEntries.push({
              tableName: "subjects",
              recordId: nextSubj.id,
              operation: "upsert",
              payload: nextSubj as unknown as Record<string, unknown>,
            });
          }
        }
      }

      await enqueueSyncBatch(database, queueEntries);
      return next;
    }
  );
  notifyLocalMutation(database);
  return updated;
}

export interface BulkPromoteConflict {
  studentId: string;
  roll_no: string;
  name: string;
  reason: string;
}

export interface BulkPromoteResult {
  moved: StudentRecord[];
  conflicts: BulkPromoteConflict[];
  skippedMissingOrArchived: string[];
  targetSemesterId: string;
  targetClassId: string;
  archivedEnrollmentsCount: number;
}

/**
 * Transactionally promotes/moves a cohort of active students from `sourceClassId`
 * into `targetClassId` (in `targetSemesterId`), skipping roll-number conflicts
 * without partial corruption, honoring the enrollment retention policy, and
 * atomically writing audit stamps + `sync_queue` entries.
 */
export async function bulkPromoteStudents(
  params: {
    studentIds: readonly string[];
    sourceClassId: string;
    targetSemesterId: string;
    targetClassId: string;
    faculty_name: string;
    enrollmentPolicy?: "keep" | "archive_old_class";
  },
  database: CollegeAttendanceDB = db
): Promise<BulkPromoteResult> {
  const uniqueIds = Array.from(new Set(params.studentIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    throw new Error("Select at least one student to promote or move.");
  }
  if (!params.sourceClassId || !params.targetSemesterId || !params.targetClassId) {
    throw new Error("Source class, target semester, and target class are required.");
  }
  if (params.sourceClassId === params.targetClassId) {
    throw new Error("Target class must be different from the current class.");
  }
  const facultyName = params.faculty_name.trim() || "Faculty";

  const result = await database.transaction(
    "rw",
    [
      database.students,
      database.semesters,
      database.classes,
      database.subjects,
      database.subject_enrollments,
      database.sync_queue,
    ],
    async (): Promise<BulkPromoteResult> => {
      const [sourceClass, targetClass, targetSem] = await Promise.all([
        database.classes.get(params.sourceClassId),
        database.classes.get(params.targetClassId),
        database.semesters.get(params.targetSemesterId),
      ]);

      if (!sourceClass) {
        throw new Error("Source class not found.");
      }
      if (!targetSem || targetSem.is_archived) {
        throw new Error("Target semester does not exist or is archived.");
      }
      if (!targetClass || targetClass.is_archived) {
        throw new Error("Target class does not exist or is archived.");
      }
      if (targetClass.semester_id !== targetSem.id) {
        throw new Error("Target class does not belong to the selected semester.");
      }

      const [candidateStudents, targetClassStudents] = await Promise.all([
        database.students.bulkGet(uniqueIds),
        database.students.where("class_id").equals(targetClass.id).toArray(),
      ]);

      const targetActiveRolls = new Set(
        targetClassStudents
          .filter((s) => !s.is_archived)
          .map((s) => s.roll_no.trim().toUpperCase())
      );

      const nowIso = new Date().toISOString();
      const moved: StudentRecord[] = [];
      const conflicts: BulkPromoteConflict[] = [];
      const skippedMissingOrArchived: string[] = [];

      for (let i = 0; i < uniqueIds.length; i++) {
        const id = uniqueIds[i]!;
        const stu = candidateStudents[i];
        if (!stu || stu.is_archived || stu.class_id !== sourceClass.id) {
          skippedMissingOrArchived.push(id);
          continue;
        }
        const normalizedRoll = stu.roll_no.trim().toUpperCase();
        if (!normalizedRoll || targetActiveRolls.has(normalizedRoll)) {
          conflicts.push({
            studentId: stu.id,
            roll_no: stu.roll_no,
            name: stu.name,
            reason: !normalizedRoll
              ? "Student has a blank roll number."
              : `Roll "${stu.roll_no}" already exists in ${targetClass.name}.`,
          });
          continue;
        }
        targetActiveRolls.add(normalizedRoll);
        moved.push({
          ...stu,
          class_id: targetClass.id,
          updated_at: nowIso,
          updated_by: facultyName,
        });
      }

      if (moved.length === 0) {
        return {
          moved: [],
          conflicts,
          skippedMissingOrArchived,
          targetSemesterId: targetSem.id,
          targetClassId: targetClass.id,
          archivedEnrollmentsCount: 0,
        };
      }

      await database.students.bulkPut(moved);

      const queueEntries: EnqueueSyncEntry[] = moved.map((stu) => ({
        tableName: "students",
        recordId: stu.id,
        operation: "upsert",
        payload: stu as unknown as Record<string, unknown>,
      }));

      const movedAcrossSemesters = sourceClass.semester_id !== targetClass.semester_id;
      const policy =
        params.enrollmentPolicy ??
        (movedAcrossSemesters ? "archive_old_class" : "keep");

      let archivedEnrollmentsCount = 0;

      if (policy === "archive_old_class") {
        const movedIds = moved.map((s) => s.id);
        const [movedEnrollments, allSubjects] = await Promise.all([
          database.subject_enrollments.where("student_id").anyOf(movedIds).toArray(),
          database.subjects.toArray(),
        ]);

        const subjectById = new Map(allSubjects.map((s) => [s.id, s]));
        const enrollmentsToPut: SubjectEnrollmentRecord[] = [];
        const removeStudentIdsBySubject = new Map<string, Set<string>>();

        const markRemoveFromSubject = (subjectId: string, studentId: string) => {
          let set = removeStudentIdsBySubject.get(subjectId);
          if (!set) {
            set = new Set<string>();
            removeStudentIdsBySubject.set(subjectId, set);
          }
          set.add(studentId);
        };

        for (const enr of movedEnrollments) {
          if (enr.is_archived) continue;
          const subj = subjectById.get(enr.subject_id);
          const shouldArchive = subj
            ? movedAcrossSemesters
              ? subj.semester_id === sourceClass.semester_id
              : subj.class_id === sourceClass.id
            : true;
          if (!shouldArchive) continue;

          enrollmentsToPut.push({
            ...enr,
            is_archived: true,
            updated_at: nowIso,
            updated_by: facultyName,
          });
          markRemoveFromSubject(enr.subject_id, enr.student_id);
        }

        if (enrollmentsToPut.length > 0) {
          archivedEnrollmentsCount = enrollmentsToPut.length;
          await database.subject_enrollments.bulkPut(enrollmentsToPut);
          for (const enr of enrollmentsToPut) {
            queueEntries.push({
              tableName: "subject_enrollments",
              recordId: enr.id,
              operation: "upsert",
              payload: enr as unknown as Record<string, unknown>,
            });
          }
        }

        const movedIdSet = new Set(movedIds);
        const subjectsToPut: SubjectRecord[] = [];
        for (const subj of allSubjects) {
          if (!Array.isArray(subj.elective_student_ids) || subj.elective_student_ids.length === 0) {
            continue;
          }
          const matchesScope = movedAcrossSemesters
            ? subj.semester_id === sourceClass.semester_id
            : subj.class_id === sourceClass.id;
          const explicitlyAffected = removeStudentIdsBySubject.get(subj.id);
          const removedLegacyIds = new Set<string>();
          const nextIds = subj.elective_student_ids.filter((sid) => {
            if (!movedIdSet.has(sid)) return true;
            if (explicitlyAffected?.has(sid)) return false;
            if (matchesScope) {
              removedLegacyIds.add(sid);
              return false;
            }
            return true;
          });
          if (nextIds.length !== subj.elective_student_ids.length) {
            if (removedLegacyIds.size > 0) {
              const normalizedRowCount = await database.subject_enrollments
                .where("subject_id")
                .equals(subj.id)
                .count();
              if (normalizedRowCount === 0) {
                archivedEnrollmentsCount += removedLegacyIds.size;
              }
            }
            subjectsToPut.push({
              ...subj,
              elective_student_ids: nextIds,
              updated_at: nowIso,
              updated_by: facultyName,
            });
          }
        }

        if (subjectsToPut.length > 0) {
          await database.subjects.bulkPut(subjectsToPut);
          for (const subj of subjectsToPut) {
            queueEntries.push({
              tableName: "subjects",
              recordId: subj.id,
              operation: "upsert",
              payload: subj as unknown as Record<string, unknown>,
            });
          }
        }
      }

      await enqueueSyncBatch(database, queueEntries);

      return {
        moved: sortStudentsByRoll(moved),
        conflicts,
        skippedMissingOrArchived,
        targetSemesterId: targetSem.id,
        targetClassId: targetClass.id,
        archivedEnrollmentsCount,
      };
    }
  );

  if (result.moved.length > 0) {
    notifyLocalMutation(database);
  }
  return result;
}

export async function setStudentArchived(
  studentId: string,
  isArchived: boolean,
  facultyName: string,
  database: CollegeAttendanceDB = db
): Promise<StudentRecord> {
  const updated = await database.transaction(
    "rw",
    [database.students, database.sync_queue],
    async () => {
      const existing = await database.students.get(studentId);
      if (!existing) throw new Error("Student not found.");

      if (!isArchived) {
        const classStudents = await database.students
          .where("class_id")
          .equals(existing.class_id)
          .toArray();
        if (
          !isRollNumberUnique(
            classStudents,
            existing.class_id,
            existing.roll_no,
            existing.id
          )
        ) {
          throw new Error(
            `Cannot restore: active student with roll "${existing.roll_no}" already exists in this class.`
          );
        }
      }

      const next: StudentRecord = {
        ...existing,
        is_archived: isArchived,
        updated_at: new Date().toISOString(),
        updated_by: facultyName,
      };
      await database.students.put(next);
      await enqueueSync(
        database,
        "students",
        next.id,
        "upsert",
        next as unknown as Record<string, unknown>
      );
      return next;
    }
  );
  notifyLocalMutation(database);
  return updated;
}

export async function getStudentAttendanceRecordCount(
  studentId: string,
  database: CollegeAttendanceDB = db
): Promise<number> {
  return database.attendance_records
    .where("student_id")
    .equals(studentId)
    .count();
}

export async function permanentlyDeleteArchivedStudentLocal(
  params: {
    studentId: string;
    confirmName: string;
    deletedBy: string;
    enqueueForSync?: boolean;
    serverTombstone?: DeletionTombstoneRecord;
  },
  database: CollegeAttendanceDB = db
): Promise<DeletionTombstoneRecord> {
  const enqueue = params.enqueueForSync ?? true;

  const tombstone = await database.transaction(
    "rw",
    [
      database.students,
      database.subjects,
      database.subject_enrollments,
      database.attendance_records,
      database.deletion_tombstones,
      database.sync_queue,
    ],
    async () => {
      const existing = await database.students.get(params.studentId);
      if (!existing && !params.serverTombstone) {
        throw new Error("Student not found.");
      }

      if (existing) {
        if (!existing.is_archived) {
          throw new Error("Archive the student before permanently deleting them.");
        }
        if (
          params.confirmName.trim().toLowerCase() !==
          existing.name.trim().toLowerCase()
        ) {
          throw new Error(`Type "${existing.name}" exactly to confirm deletion.`);
        }
        const recordCount = await database.attendance_records
          .where("student_id")
          .equals(existing.id)
          .count();
        if (recordCount > 0) {
          throw new Error(
            `Cannot permanently delete: student has ${recordCount} attendance record(s). Keep them archived to preserve history.`
          );
        }
      }

      const nowIso = new Date().toISOString();
      const record: DeletionTombstoneRecord = params.serverTombstone ?? {
        id: `students__${params.studentId}`,
        table_name: "students",
        record_id: params.studentId,
        deleted_by: params.deletedBy.trim() || "Admin",
        deleted_at: nowIso,
      };

      // Clean up normalized subject_enrollments rows for the deleted student
      const stuEnrollments = await database.subject_enrollments
        .where("student_id")
        .equals(params.studentId)
        .toArray();
      if (stuEnrollments.length > 0) {
        await database.subject_enrollments.bulkDelete(
          stuEnrollments.map((e) => e.id)
        );
      }

      // Clean up legacy references inside elective subjects
      const allSubjects = await database.subjects.toArray();
      for (const subj of allSubjects) {
        if (subj.elective_student_ids?.includes(params.studentId)) {
          const nextSubj: SubjectRecord = {
            ...subj,
            elective_student_ids: subj.elective_student_ids.filter(
              (id) => id !== params.studentId
            ),
            updated_at: nowIso,
            updated_by: record.deleted_by,
          };
          await database.subjects.put(nextSubj);
          if (enqueue) {
            await enqueueSync(
              database,
              "subjects",
              nextSubj.id,
              "upsert",
              nextSubj as unknown as Record<string, unknown>
            );
          }
        }
      }

      // Drop any pending student or enrollment sync entries so stale upserts never resurrect rows
      const staleQueue = await database.sync_queue
        .where("record_id")
        .equals(params.studentId)
        .toArray();
      const enrollmentIdSet = new Set(stuEnrollments.map((e) => e.id));
      const allQueueForEnrollments = await database.sync_queue
        .where("table_name")
        .equals("subject_enrollments")
        .toArray();
      const staleIds = [
        ...staleQueue
          .filter((item) => item.table_name === "students")
          .map((item) => item.id),
        ...allQueueForEnrollments
          .filter(
            (item) =>
              enrollmentIdSet.has(item.record_id) ||
              item.payload?.student_id === params.studentId
          )
          .map((item) => item.id),
      ];
      if (staleIds.length > 0) {
        await database.sync_queue.bulkDelete(staleIds);
      }

      await database.deletion_tombstones.put(record);
      await database.students.delete(params.studentId);

      if (enqueue) {
        await enqueueSync(database, "students", params.studentId, "delete", {
          confirm_name: params.confirmName.trim(),
          deleted_by: record.deleted_by,
          deleted_at: record.deleted_at,
        });
      }

      return record;
    }
  );

  notifyLocalMutation(database);
  return tombstone;
}

export async function bulkImportStudents(
  params: {
    class_id: string;
    rows: Array<{ roll_no: string; name: string }>;
    faculty_name: string;
  },
  database: CollegeAttendanceDB = db
): Promise<StudentRecord[]> {
  const imported = await database.transaction(
    "rw",
    [database.students, database.sync_queue],
    async () => {
      const existing = await database.students
        .where("class_id")
        .equals(params.class_id)
        .toArray();
      const activeSet = new Set(
        existing
          .filter((s) => !s.is_archived)
          .map((s) => s.roll_no.trim().toUpperCase())
      );

      const nowIso = new Date().toISOString();
      const created: StudentRecord[] = [];

      for (const row of params.rows) {
        const rollNo = row.roll_no.trim();
        const name = row.name.trim();
        const norm = rollNo.toUpperCase();
        if (!rollNo || !name || activeSet.has(norm)) continue;
        activeSet.add(norm);
        created.push({
          id: createId("stu"),
          class_id: params.class_id,
          roll_no: rollNo,
          name,
          is_archived: false,
          created_at: nowIso,
          updated_at: nowIso,
          updated_by: params.faculty_name,
        });
      }

      if (created.length > 0) {
        await database.students.bulkPut(created);
        await enqueueSyncBatch(
          database,
          created.map((stu) => ({
            tableName: "students" as const,
            recordId: stu.id,
            operation: "upsert" as const,
            payload: stu as unknown as Record<string, unknown>,
          }))
        );
      }
      return sortStudentsByRoll(created);
    }
  );
  if (imported.length > 0) {
    notifyLocalMutation(database);
  }
  return imported;
}

function normalizeMasterName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

export async function upsertSemester(
  params: { id?: string; name: string; faculty_name: string },
  database: CollegeAttendanceDB = db
): Promise<SemesterRecord> {
  const name = params.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Semester name is required.");
  const targetKey = normalizeMasterName(name);

  const record = await database.transaction(
    "rw",
    [database.semesters, database.sync_queue],
    async () => {
      const existing = params.id ? await database.semesters.get(params.id) : undefined;
      const all = await database.semesters.toArray();

      const activeDup = all.find(
        (s) =>
          !s.is_archived &&
          s.id !== existing?.id &&
          normalizeMasterName(s.name) === targetKey
      );
      if (activeDup) {
        throw new Error(`Semester "${activeDup.name}" already exists.`);
      }
      if (!existing) {
        const archivedDup = all.find(
          (s) => s.is_archived && normalizeMasterName(s.name) === targetKey
        );
        if (archivedDup) {
          throw new Error(
            `Semester "${archivedDup.name}" already exists in Archived. Restore it instead of creating a duplicate.`
          );
        }
      }

      const nowIso = new Date().toISOString();
      const next: SemesterRecord = {
        id: existing?.id ?? createId("sem"),
        name,
        sort_order: existing?.sort_order ?? all.length + 1,
        is_archived: existing?.is_archived ?? false,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        updated_by: params.faculty_name,
      };
      await database.semesters.put(next);
      await enqueueSync(
        database,
        "semesters",
        next.id,
        "upsert",
        next as unknown as Record<string, unknown>
      );
      return next;
    }
  );
  notifyLocalMutation(database);
  return record;
}

export async function upsertClass(
  params: {
    id?: string;
    semester_id: string;
    name: string;
    department_name?: string;
    stream?: ClassStream;
    faculty_name: string;
  },
  database: CollegeAttendanceDB = db
): Promise<ClassRecord> {
  const name = params.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Class name is required.");
  const targetKey = normalizeMasterName(name);

  const record = await database.transaction(
    "rw",
    [database.classes, database.sync_queue],
    async () => {
      const existing = params.id ? await database.classes.get(params.id) : undefined;
      const all = await database.classes.toArray();

      const activeDup = all.find(
        (c) =>
          !c.is_archived &&
          c.id !== existing?.id &&
          c.semester_id === params.semester_id &&
          normalizeMasterName(c.name) === targetKey
      );
      if (activeDup) {
        throw new Error(
          `Class "${activeDup.name}" already exists in this semester.`
        );
      }
      if (!existing) {
        const archivedDup = all.find(
          (c) =>
            c.is_archived &&
            c.semester_id === params.semester_id &&
            normalizeMasterName(c.name) === targetKey
        );
        if (archivedDup) {
          throw new Error(
            `Class "${archivedDup.name}" already exists in Archived for this semester. Restore it instead of creating a duplicate.`
          );
        }
      }

      const nowIso = new Date().toISOString();
      const next: ClassRecord = {
        id: existing?.id ?? createId("cls"),
        semester_id: params.semester_id,
        name,
        department_name:
          params.department_name !== undefined
            ? params.department_name.trim()
            : existing?.department_name ?? inferDepartmentForClassName(name),
        stream:
          params.stream ?? existing?.stream ?? inferStreamForClassName(name),
        sort_order: existing?.sort_order ?? all.length + 1,
        is_archived: existing?.is_archived ?? false,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        updated_by: params.faculty_name,
      };
      await database.classes.put(next);
      await enqueueSync(
        database,
        "classes",
        next.id,
        "upsert",
        next as unknown as Record<string, unknown>
      );
      return next;
    }
  );
  notifyLocalMutation(database);
  return record;
}

export async function upsertSubject(
  params: {
    id?: string;
    semester_id: string;
    class_id: string;
    name: string;
    code?: string;
    department_name?: string;
    paper_type?: SubjectPaperType;
    enrollment_mode?: EnrollmentMode;
    assigned_faculty_name?: string;
    assigned_faculty_user_id?: string | null;
    is_elective: boolean;
    elective_student_ids: string[];
    faculty_name: string;
  },
  database: CollegeAttendanceDB = db
): Promise<SubjectRecord> {
  const name = params.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Subject name is required.");
  const targetKey = normalizeMasterName(name);

  const record = await database.transaction(
    "rw",
    [
      database.classes,
      database.subjects,
      database.subject_enrollments,
      database.timetable_slots,
      database.attendance_sessions,
      database.sync_queue,
    ],
    async () => {
      const clsRow = await database.classes.get(params.class_id);
      if (clsRow && clsRow.semester_id !== params.semester_id) {
        throw new Error(
          `Selected class "${clsRow.name}" does not belong to the chosen semester.`
        );
      }
      const resolvedSemesterId = clsRow ? clsRow.semester_id : params.semester_id;

      const existing = params.id ? await database.subjects.get(params.id) : undefined;
      if (
        existing &&
        (existing.class_id !== params.class_id ||
          existing.semester_id !== resolvedSemesterId)
      ) {
        const linkedSessionCount = await database.attendance_sessions
          .where("subject_id")
          .equals(existing.id)
          .count();
        if (linkedSessionCount > 0) {
          throw new Error(
            `Cannot move "${existing.name}" to another class because it already has ${linkedSessionCount} saved attendance session(s). Archive it and create a new subject for the target class instead.`
          );
        }
      }
      const all = await database.subjects.toArray();

      const activeDup = all.find(
        (s) =>
          !s.is_archived &&
          s.id !== existing?.id &&
          s.class_id === params.class_id &&
          normalizeMasterName(s.name) === targetKey
      );
      if (activeDup) {
        throw new Error(
          `Subject "${activeDup.name}" already exists in this class.`
        );
      }
      if (!existing) {
        const archivedDup = all.find(
          (s) =>
            s.is_archived &&
            s.class_id === params.class_id &&
            normalizeMasterName(s.name) === targetKey
        );
        if (archivedDup) {
          throw new Error(
            `Subject "${archivedDup.name}" already exists in Archived for this class. Restore it instead of creating a duplicate.`
          );
        }
      }

      const nowIso = new Date().toISOString();
      const enrollmentMode: EnrollmentMode =
        params.enrollment_mode ?? (params.is_elective ? "custom" : "class");
      const isCustom = enrollmentMode === "custom";
      const paperType: SubjectPaperType =
        params.paper_type ??
        (isCustom
          ? existing?.paper_type && existing.paper_type !== "core"
            ? existing.paper_type
            : "elective"
          : existing?.paper_type && existing.paper_type !== "elective"
            ? existing.paper_type
            : "core");

      const uniqueEnrolledIds = isCustom
        ? Array.from(new Set(params.elective_student_ids.filter(Boolean)))
        : [];

      const nextAssignedFacultyName =
        params.assigned_faculty_name !== undefined
          ? params.assigned_faculty_name.trim()
          : existing?.assigned_faculty_name ?? "";
      const facultyNameChanged =
        Boolean(existing) &&
        nextAssignedFacultyName.toLowerCase() !==
          (existing?.assigned_faculty_name ?? "").trim().toLowerCase();
      const nextAssignedFacultyUserId =
        params.assigned_faculty_user_id === null
          ? undefined
          : params.assigned_faculty_user_id !== undefined
            ? params.assigned_faculty_user_id || undefined
            : !nextAssignedFacultyName || facultyNameChanged
              ? undefined
              : existing?.assigned_faculty_user_id;

      const subjectId = existing?.id ?? createId("subj");
      const next: SubjectRecord = {
        id: subjectId,
        semester_id: resolvedSemesterId,
        class_id: params.class_id,
        name,
        code: (params.code ?? existing?.code ?? "").trim(),
        department_name:
          params.department_name !== undefined
            ? params.department_name.trim()
            : existing?.department_name ?? clsRow?.department_name ?? "",
        paper_type: paperType,
        enrollment_mode: enrollmentMode,
        assigned_faculty_name: nextAssignedFacultyName,
        assigned_faculty_user_id: nextAssignedFacultyUserId,
        is_elective: isCustom,
        elective_student_ids: uniqueEnrolledIds,
        sort_order: existing?.sort_order ?? all.length + 1,
        is_archived: existing?.is_archived ?? false,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        updated_by: params.faculty_name,
      };
      await database.subjects.put(next);

      const queueEntries: EnqueueSyncEntry[] = [
        {
          tableName: "subjects",
          recordId: next.id,
          operation: "upsert",
          payload: next as unknown as Record<string, unknown>,
        },
      ];

      // Keep timetable slots aligned when moving an unused subject (0 sessions) to another class
      if (
        existing &&
        (existing.class_id !== next.class_id ||
          existing.semester_id !== next.semester_id)
      ) {
        const linkedSlots = await database.timetable_slots
          .where("subject_id")
          .equals(existing.id)
          .toArray();
        const activeLinkedSlots = linkedSlots.filter((sl) => !sl.is_archived);
        if (activeLinkedSlots.length > 0) {
          const allEnrollments = await database.subject_enrollments.toArray();
          const allSubjectsById = new Map(all.map((s) => [s.id, s]));
          allSubjectsById.set(next.id, next);
          const targetClassSlots = await database.timetable_slots
            .where("class_id")
            .equals(next.class_id)
            .toArray();
          for (const slot of activeLinkedSlots) {
            const conflict = findTimetableSlotConflict({
              dayOfWeek: slot.day_of_week,
              periodId: slot.period_id,
              classId: next.class_id,
              subjectId: next.id,
              targetSubject: next,
              candidateSlots: targetClassSlots,
              subjectById: allSubjectsById,
              enrollments: allEnrollments,
              excludeIds: new Set([slot.id]),
            });
            if (conflict) {
              throw new Error(
                `Cannot move "${next.name}" to this class: timetable conflict (${conflict}). Archive the conflicting slot first.`
              );
            }
            const archivedOld: TimetableSlotRecord = {
              ...slot,
              is_archived: true,
              updated_at: nowIso,
              updated_by: params.faculty_name,
            };
            const movedId = makeDeterministicTimetableSlotId(
              slot.day_of_week,
              slot.period_id,
              next.class_id,
              next.id
            );
            const movedSlot: TimetableSlotRecord = {
              ...slot,
              id: movedId,
              semester_id: next.semester_id,
              class_id: next.class_id,
              updated_at: nowIso,
              updated_by: params.faculty_name,
            };
            await database.timetable_slots.bulkPut(
              movedId === slot.id ? [movedSlot] : [archivedOld, movedSlot]
            );
            if (movedId !== slot.id) {
              queueEntries.push({
                tableName: "timetable_slots",
                recordId: archivedOld.id,
                operation: "upsert",
                payload: archivedOld as unknown as Record<string, unknown>,
              });
            }
            queueEntries.push({
              tableName: "timetable_slots",
              recordId: movedSlot.id,
              operation: "upsert",
              payload: movedSlot as unknown as Record<string, unknown>,
            });
          }
        }
      }

      // Atomically diff & persist normalized subject_enrollments rows
      const existingEnrollments = await database.subject_enrollments
        .where("subject_id")
        .equals(subjectId)
        .toArray();
      const byStudentId = new Map(
        existingEnrollments.map((row) => [row.student_id, row])
      );
      const desiredSet = new Set(uniqueEnrolledIds);
      const enrollmentsToPut: SubjectEnrollmentRecord[] = [];

      // Activate/insert desired enrollments
      for (const stuId of uniqueEnrolledIds) {
        const prev = byStudentId.get(stuId);
        if (!prev) {
          enrollmentsToPut.push({
            id: makeDeterministicEnrollmentId(subjectId, stuId),
            subject_id: subjectId,
            student_id: stuId,
            is_archived: false,
            created_at: nowIso,
            updated_at: nowIso,
            updated_by: params.faculty_name,
          });
        } else if (prev.is_archived) {
          enrollmentsToPut.push({
            ...prev,
            is_archived: false,
            updated_at: nowIso,
            updated_by: params.faculty_name,
          });
        }
      }

      // Soft-archive removed enrollments (never hard delete -> prevents offline resurrection races!)
      for (const prev of existingEnrollments) {
        if (!prev.is_archived && !desiredSet.has(prev.student_id)) {
          enrollmentsToPut.push({
            ...prev,
            is_archived: true,
            updated_at: nowIso,
            updated_by: params.faculty_name,
          });
        }
      }

      if (enrollmentsToPut.length > 0) {
        await database.subject_enrollments.bulkPut(enrollmentsToPut);
        for (const enr of enrollmentsToPut) {
          queueEntries.push({
            tableName: "subject_enrollments",
            recordId: enr.id,
            operation: "upsert",
            payload: enr as unknown as Record<string, unknown>,
          });
        }
      }

      await enqueueSyncBatch(database, queueEntries);
      return next;
    }
  );
  notifyLocalMutation(database);
  return record;
}

function findTimetableSlotConflict(params: {
  dayOfWeek: DayOfWeek;
  periodId: string;
  classId: string;
  subjectId: string;
  targetSubject?: SubjectRecord;
  candidateSlots: readonly TimetableSlotRecord[];
  subjectById: ReadonlyMap<string, SubjectRecord>;
  enrollments: readonly SubjectEnrollmentRecord[];
  excludeIds: ReadonlySet<string>;
}): string | null {
  const {
    dayOfWeek,
    periodId,
    classId,
    subjectId,
    targetSubject,
    candidateSlots,
    subjectById,
    enrollments,
    excludeIds,
  } = params;

  const targetMode = getSubjectEnrollmentMode(targetSubject);
  const targetEnrolledSet =
    targetMode === "custom" && targetSubject
      ? new Set(resolveEnrolledStudentIdsForSubject(targetSubject, enrollments))
      : null;

  for (const s of candidateSlots) {
    if (s.is_archived) continue;
    if (excludeIds.has(s.id)) continue;
    if (
      s.day_of_week !== dayOfWeek ||
      s.class_id !== classId ||
      s.period_id !== periodId
    ) {
      continue;
    }

    const otherSubject = subjectById.get(s.subject_id);
    const otherName = otherSubject?.name ?? "another subject";

    if (s.subject_id === subjectId) {
      return `Schedule conflict: ${otherName} is already assigned to this class and period on that day.`;
    }

    const otherMode = getSubjectEnrollmentMode(otherSubject);
    if (targetMode === "class" || otherMode === "class") {
      return `Schedule conflict: ${otherName} is already assigned to this class and period on that day.`;
    }

    if (targetEnrolledSet && otherSubject) {
      const otherIds = resolveEnrolledStudentIdsForSubject(
        otherSubject,
        enrollments
      );
      const overlapCount = otherIds.filter((id) =>
        targetEnrolledSet.has(id)
      ).length;
      if (overlapCount > 0) {
        return `Schedule conflict: ${overlapCount} enrolled ${overlapCount === 1 ? "student is" : "students are"} already scheduled in ${otherName} during this same period.`;
      }
    }
  }

  return null;
}

export async function upsertTimetableSlot(
  params: {
    id?: string;
    day_of_week: DayOfWeek;
    semester_id: string;
    class_id: string;
    subject_id: string;
    period_id: string;
    faculty_name?: string;
    faculty_user_id?: string | null;
    room?: string;
    actor_name: string;
  },
  database: CollegeAttendanceDB = db
): Promise<TimetableSlotRecord> {
  const slot = await database.transaction(
    "rw",
    [
      database.classes,
      database.subjects,
      database.subject_enrollments,
      database.timetable_slots,
      database.sync_queue,
    ],
    async () => {
      const [clsRow, subjRow, allSubjects, allEnrollments, existingSlots] =
        await Promise.all([
          database.classes.get(params.class_id),
          database.subjects.get(params.subject_id),
          database.subjects.toArray(),
          database.subject_enrollments.toArray(),
          database.timetable_slots
            .where("[class_id+day_of_week]")
            .equals([params.class_id, params.day_of_week])
            .toArray(),
        ]);

      if (clsRow && clsRow.semester_id !== params.semester_id) {
        throw new Error(
          `Class "${clsRow.name}" does not belong to the selected semester.`
        );
      }
      if (subjRow && subjRow.class_id !== params.class_id) {
        throw new Error(
          `Subject "${subjRow.name}" does not belong to the selected class.`
        );
      }

      const subjectById = new Map(allSubjects.map((s) => [s.id, s]));
      const existingById = params.id
        ? await database.timetable_slots.get(params.id)
        : undefined;

      const deterministicId = makeDeterministicTimetableSlotId(
        params.day_of_week,
        params.period_id,
        params.class_id,
        params.subject_id
      );

      const excludeIds = new Set<string>();
      if (existingById) excludeIds.add(existingById.id);
      if (!existingById) excludeIds.add(deterministicId);

      const conflictMessage = findTimetableSlotConflict({
        dayOfWeek: params.day_of_week,
        periodId: params.period_id,
        classId: params.class_id,
        subjectId: params.subject_id,
        targetSubject: subjRow,
        candidateSlots: existingSlots,
        subjectById,
        enrollments: allEnrollments,
        excludeIds,
      });
      if (conflictMessage) {
        throw new Error(conflictMessage);
      }

      const nowIso = new Date().toISOString();
      const priorAtDeterministic = await database.timetable_slots.get(deterministicId);
      const isKeyMove = Boolean(existingById && existingById.id !== deterministicId);

      const nextFacultyName = (
        params.faculty_name ??
        existingById?.faculty_name ??
        subjRow?.assigned_faculty_name ??
        priorAtDeterministic?.faculty_name ??
        ""
      ).trim();

      const explicitNameChangedFromExisting =
        Boolean(existingById) &&
        params.faculty_name !== undefined &&
        nextFacultyName.toLowerCase() !==
          (existingById?.faculty_name ?? "").trim().toLowerCase();
      const explicitNameDiffersFromSubject =
        params.faculty_name !== undefined &&
        nextFacultyName.toLowerCase() !==
          (subjRow?.assigned_faculty_name ?? "").trim().toLowerCase();

      const nextFacultyUserId =
        params.faculty_user_id === null
          ? undefined
          : params.faculty_user_id !== undefined
            ? params.faculty_user_id || undefined
            : !nextFacultyName ||
                explicitNameChangedFromExisting ||
                (!existingById && explicitNameDiffersFromSubject)
              ? undefined
              : existingById?.faculty_user_id ??
                subjRow?.assigned_faculty_user_id ??
                priorAtDeterministic?.faculty_user_id;

      const next: TimetableSlotRecord = {
        id: deterministicId,
        day_of_week: params.day_of_week,
        semester_id: clsRow?.semester_id ?? params.semester_id,
        class_id: params.class_id,
        subject_id: params.subject_id,
        period_id: params.period_id,
        faculty_name: nextFacultyName,
        faculty_user_id: nextFacultyUserId,
        room: (params.room ?? existingById?.room ?? priorAtDeterministic?.room ?? "").trim(),
        is_archived: false,
        created_at: priorAtDeterministic?.created_at ?? existingById?.created_at ?? nowIso,
        updated_at: nowIso,
        updated_by: params.actor_name,
      };

      const queueEntries: EnqueueSyncEntry[] = [];
      if (isKeyMove && existingById) {
        const archivedOld: TimetableSlotRecord = {
          ...existingById,
          is_archived: true,
          updated_at: nowIso,
          updated_by: params.actor_name,
        };
        await database.timetable_slots.put(archivedOld);
        queueEntries.push({
          tableName: "timetable_slots",
          recordId: archivedOld.id,
          operation: "upsert",
          payload: archivedOld as unknown as Record<string, unknown>,
        });
      }

      await database.timetable_slots.put(next);
      queueEntries.push({
        tableName: "timetable_slots",
        recordId: next.id,
        operation: "upsert",
        payload: next as unknown as Record<string, unknown>,
      });
      await enqueueSyncBatch(database, queueEntries);
      return next;
    }
  );
  notifyLocalMutation(database);
  return slot;
}

export async function setTimetableSlotArchived(
  slotId: string,
  isArchived: boolean,
  actorName: string,
  database: CollegeAttendanceDB = db
): Promise<void> {
  const nowIso = new Date().toISOString();
  await database.transaction(
    "rw",
    [
      database.timetable_slots,
      database.subjects,
      database.subject_enrollments,
      database.sync_queue,
    ],
    async () => {
      const existing = await database.timetable_slots.get(slotId);
      if (!existing) return;

      if (!isArchived) {
        const [sameDayClassSlots, allSubjects, allEnrollments] = await Promise.all([
          database.timetable_slots
            .where("[class_id+day_of_week]")
            .equals([existing.class_id, existing.day_of_week])
            .toArray(),
          database.subjects.toArray(),
          database.subject_enrollments.toArray(),
        ]);
        const subjectById = new Map(allSubjects.map((s) => [s.id, s]));
        const conflict = findTimetableSlotConflict({
          dayOfWeek: existing.day_of_week,
          periodId: existing.period_id,
          classId: existing.class_id,
          subjectId: existing.subject_id,
          targetSubject: subjectById.get(existing.subject_id),
          candidateSlots: sameDayClassSlots,
          subjectById,
          enrollments: allEnrollments,
          excludeIds: new Set([existing.id]),
        });
        if (conflict) {
          throw new Error(`Cannot restore timetable slot: ${conflict}`);
        }
      }

      const next: TimetableSlotRecord = {
        ...existing,
        is_archived: isArchived,
        updated_at: nowIso,
        updated_by: actorName,
      };
      await database.timetable_slots.put(next);
      await enqueueSync(
        database,
        "timetable_slots",
        next.id,
        "upsert",
        next as unknown as Record<string, unknown>
      );
    }
  );
  notifyLocalMutation(database);
}

export async function upsertPeriod(
  params: {
    id?: string;
    name: string;
    time_label?: string;
    faculty_name: string;
  },
  database: CollegeAttendanceDB = db
): Promise<PeriodRecord> {
  const name = params.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Period name is required.");
  const targetKey = normalizeMasterName(name);

  const record = await database.transaction(
    "rw",
    [database.periods, database.sync_queue],
    async () => {
      const existing = params.id ? await database.periods.get(params.id) : undefined;
      const all = await database.periods.toArray();

      const activeDup = all.find(
        (p) =>
          !p.is_archived &&
          p.id !== existing?.id &&
          normalizeMasterName(p.name) === targetKey
      );
      if (activeDup) {
        throw new Error(`Period "${activeDup.name}" already exists.`);
      }
      if (!existing) {
        const archivedDup = all.find(
          (p) => p.is_archived && normalizeMasterName(p.name) === targetKey
        );
        if (archivedDup) {
          throw new Error(
            `Period "${archivedDup.name}" already exists in Archived. Restore it instead of creating a duplicate.`
          );
        }
      }

      const nowIso = new Date().toISOString();
      const next: PeriodRecord = {
        id: existing?.id ?? createId("per"),
        name,
        time_label: (params.time_label ?? existing?.time_label ?? "").trim(),
        sort_order: existing?.sort_order ?? all.length + 1,
        is_archived: existing?.is_archived ?? false,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        updated_by: params.faculty_name,
      };
      await database.periods.put(next);
      await enqueueSync(
        database,
        "periods",
        next.id,
        "upsert",
        next as unknown as Record<string, unknown>
      );
      return next;
    }
  );
  notifyLocalMutation(database);
  return record;
}

export async function setMasterItemArchived(
  table: "semesters" | "classes" | "subjects" | "periods",
  id: string,
  isArchived: boolean,
  facultyName: string,
  database: CollegeAttendanceDB = db
): Promise<void> {
  const nowIso = new Date().toISOString();
  await database.transaction(
    "rw",
    [database.semesters, database.classes, database.subjects, database.periods, database.sync_queue],
    async () => {
      const tbl = database.table(table);
      const item = (await tbl.get(id)) as
        | SemesterRecord
        | ClassRecord
        | SubjectRecord
        | PeriodRecord
        | undefined;
      if (!item) return;

      if (!isArchived) {
        const all = (await tbl.toArray()) as Array<
          SemesterRecord | ClassRecord | SubjectRecord | PeriodRecord
        >;
        const targetKey = normalizeMasterName(item.name);
        const activeDup = all.find((candidate) => {
          if (candidate.is_archived || candidate.id === item.id) return false;
          if (normalizeMasterName(candidate.name) !== targetKey) return false;
          if (table === "classes") {
            return (
              (candidate as ClassRecord).semester_id ===
              (item as ClassRecord).semester_id
            );
          }
          if (table === "subjects") {
            return (
              (candidate as SubjectRecord).class_id ===
              (item as SubjectRecord).class_id
            );
          }
          return true;
        });
        if (activeDup) {
          throw new Error(
            `Cannot restore: active "${activeDup.name}" already exists.`
          );
        }
      }

      const updated = {
        ...item,
        is_archived: isArchived,
        updated_at: nowIso,
        updated_by: facultyName,
      };
      await tbl.put(updated);
      await enqueueSync(
        database,
        table,
        id,
        "upsert",
        updated as unknown as Record<string, unknown>
      );
    }
  );
  notifyLocalMutation(database);
}

export async function reorderMasterItems(
  table: "semesters" | "classes" | "subjects" | "periods",
  orderedIds: string[],
  facultyName: string,
  database: CollegeAttendanceDB = db
): Promise<void> {
  const validIds = orderedIds.filter(Boolean);
  if (validIds.length === 0) return;

  const nowIso = new Date().toISOString();
  await database.transaction(
    "rw",
    [database.table(table), database.sync_queue],
    async () => {
      const tbl = database.table<
        SemesterRecord | ClassRecord | SubjectRecord | PeriodRecord,
        string
      >(table);
      const existingItems = await tbl.bulkGet(validIds);
      const presentSortOrders = existingItems
        .filter((x): x is SemesterRecord | ClassRecord | SubjectRecord | PeriodRecord => Boolean(x))
        .map((x) => x.sort_order)
        .sort((a, b) => a - b);
      // Preserve existing slot positions when reordering a filtered subset (avoids colliding with other semesters/classes).
      const targetSlots: number[] = [];
      for (let i = 0; i < validIds.length; i++) {
        const slot = presentSortOrders[i];
        if (slot !== undefined && (targetSlots.length === 0 || slot > targetSlots[targetSlots.length - 1]!)) {
          targetSlots.push(slot);
        } else {
          targetSlots.push((targetSlots[targetSlots.length - 1] ?? 0) + 1);
        }
      }

      const updatedItems: Array<
        SemesterRecord | ClassRecord | SubjectRecord | PeriodRecord
      > = [];
      const queueEntries: EnqueueSyncEntry[] = [];

      for (let i = 0; i < validIds.length; i++) {
        const id = validIds[i]!;
        const item = existingItems[i];
        if (!item) continue;
        const nextSortOrder = targetSlots[i] ?? i + 1;
        const updated = {
          ...item,
          sort_order: nextSortOrder,
          updated_at: nowIso,
          updated_by: facultyName,
        };
        updatedItems.push(updated);
        queueEntries.push({
          tableName: table,
          recordId: id,
          operation: "upsert",
          payload: updated as unknown as Record<string, unknown>,
        });
      }

      if (updatedItems.length > 0) {
        await tbl.bulkPut(updatedItems);
        await enqueueSyncBatch(database, queueEntries);
      }
    }
  );
  notifyLocalMutation(database);
}

export interface FullBackupPayload {
  schema_version: 1 | 2;
  exported_at: string;
  settings: InstitutionSettings;
  data: {
    semesters: SemesterRecord[];
    classes: ClassRecord[];
    subjects: SubjectRecord[];
    subject_enrollments?: SubjectEnrollmentRecord[];
    periods: PeriodRecord[];
    timetable_slots?: TimetableSlotRecord[];
    students: StudentRecord[];
    attendance_sessions: AttendanceSessionRecord[];
    attendance_records: AttendanceRecord[];
    locked_months: LockedMonthRecord[];
    deletion_tombstones?: DeletionTombstoneRecord[];
  };
}

export async function exportFullBackupJson(
  database: CollegeAttendanceDB = db
): Promise<FullBackupPayload> {
  const [
    semesters,
    classes,
    subjects,
    subject_enrollments,
    periods,
    timetable_slots,
    students,
    attendance_sessions,
    attendance_records,
    locked_months,
    deletion_tombstones,
  ] = await Promise.all([
    database.semesters.toArray(),
    database.classes.toArray(),
    database.subjects.toArray(),
    database.subject_enrollments.toArray(),
    database.periods.toArray(),
    database.timetable_slots.toArray(),
    database.students.toArray(),
    database.attendance_sessions.toArray(),
    database.attendance_records.toArray(),
    database.locked_months.toArray(),
    database.deletion_tombstones.toArray(),
  ]);

  return {
    schema_version: 2,
    exported_at: new Date().toISOString(),
    settings: getInstitutionSettings(),
    data: {
      semesters,
      classes,
      subjects,
      subject_enrollments,
      periods,
      timetable_slots,
      students,
      attendance_sessions,
      attendance_records,
      locked_months,
      deletion_tombstones,
    },
  };
}

export async function importFullBackupJson(
  rawJson: string,
  database: CollegeAttendanceDB = db,
  options: { enqueueForSync?: boolean } = {}
): Promise<void> {
  const enqueueForSync = options.enqueueForSync ?? true;
  const parsed = JSON.parse(rawJson) as Partial<FullBackupPayload>;
  if (
    !parsed ||
    (parsed.schema_version !== 1 && parsed.schema_version !== 2) ||
    !parsed.data
  ) {
    throw new Error(
      "Invalid backup file format. Expected College Attendance Register JSON v1 or v2."
    );
  }

  const data = parsed.data;
  const requiredArrays = [
    data.semesters,
    data.classes,
    data.subjects,
    data.periods,
    data.students,
    data.attendance_sessions,
    data.attendance_records,
    data.locked_months,
  ];
  if (requiredArrays.some((arr) => !Array.isArray(arr))) {
    throw new Error("Backup JSON is missing required table collections.");
  }

  await database.transaction(
    "rw",
    [
      database.semesters,
      database.classes,
      database.subjects,
      database.subject_enrollments,
      database.periods,
      database.timetable_slots,
      database.students,
      database.attendance_sessions,
      database.attendance_records,
      database.locked_months,
      database.sync_queue,
      database.deletion_tombstones,
    ],
    async () => {
      await database.semesters.clear();
      await database.classes.clear();
      await database.subjects.clear();
      await database.subject_enrollments.clear();
      await database.periods.clear();
      await database.timetable_slots.clear();
      await database.students.clear();
      await database.attendance_sessions.clear();
      await database.attendance_records.clear();
      await database.locked_months.clear();
      await database.sync_queue.clear();
      await database.deletion_tombstones.clear();

      const tombstones = Array.isArray(data.deletion_tombstones)
        ? data.deletion_tombstones
        : [];
      const tombstonedStudentIds = new Set(
        tombstones
          .filter((t) => t.table_name === "students")
          .map((t) => t.record_id)
      );
      const filteredStudents = data.students.filter(
        (s) => !tombstonedStudentIds.has(s.id)
      );

      // Synthesize normalized subject_enrollments if importing a v1 backup
      const importedEnrollments: SubjectEnrollmentRecord[] = [];
      const seenEnrollmentIds = new Set<string>();
      if (Array.isArray(data.subject_enrollments)) {
        for (const enr of data.subject_enrollments) {
          if (tombstonedStudentIds.has(enr.student_id)) continue;
          if (seenEnrollmentIds.has(enr.id)) continue;
          seenEnrollmentIds.add(enr.id);
          importedEnrollments.push(enr);
        }
      } else {
        for (const subj of data.subjects) {
          if (
            getSubjectEnrollmentMode(subj) === "custom" &&
            Array.isArray(subj.elective_student_ids)
          ) {
            for (const stuId of subj.elective_student_ids) {
              if (!stuId || tombstonedStudentIds.has(stuId)) continue;
              const enrId = makeDeterministicEnrollmentId(subj.id, stuId);
              if (seenEnrollmentIds.has(enrId)) continue;
              seenEnrollmentIds.add(enrId);
              importedEnrollments.push({
                id: enrId,
                subject_id: subj.id,
                student_id: stuId,
                is_archived: false,
                created_at: subj.created_at || new Date().toISOString(),
                updated_at: subj.updated_at || new Date().toISOString(),
                updated_by: subj.updated_by || "System",
              });
            }
          }
        }
      }

      const importedTimetable: TimetableSlotRecord[] = Array.isArray(
        data.timetable_slots
      )
        ? data.timetable_slots
        : [];

      const normalizedClasses = data.classes.map((cls) => ({
        ...cls,
        stream:
          cls.stream === "general" || cls.stream === "honours"
            ? cls.stream
            : inferStreamForClassName(cls.name),
        department_name:
          cls.department_name ?? inferDepartmentForClassName(cls.name),
      }));

      const normalizedSubjects = data.subjects.map((subj) => {
        const cleanedLegacyIds = Array.isArray(subj.elective_student_ids)
          ? Array.from(
              new Set(
                subj.elective_student_ids.filter(
                  (id) => Boolean(id) && !tombstonedStudentIds.has(id)
                )
              )
            )
          : [];
        return {
          ...subj,
          paper_type: getSubjectPaperType(subj),
          enrollment_mode: getSubjectEnrollmentMode(subj),
          elective_student_ids: cleanedLegacyIds,
        };
      });

      await database.semesters.bulkPut(data.semesters);
      await database.classes.bulkPut(normalizedClasses);
      await database.subjects.bulkPut(normalizedSubjects);
      if (importedEnrollments.length > 0) {
        await database.subject_enrollments.bulkPut(importedEnrollments);
      }
      await database.periods.bulkPut(data.periods);
      if (importedTimetable.length > 0) {
        await database.timetable_slots.bulkPut(importedTimetable);
      }
      await database.students.bulkPut(filteredStudents);
      await database.attendance_sessions.bulkPut(data.attendance_sessions);
      await database.attendance_records.bulkPut(data.attendance_records);
      await database.locked_months.bulkPut(data.locked_months);
      if (tombstones.length > 0) {
        await database.deletion_tombstones.bulkPut(tombstones);
      }

      if (enqueueForSync) {
        const createdAt = new Date().toISOString();
        const queueItems: SyncQueueItem[] = [];
        const addQueueItems = <T extends { id: string }>(
          tableName: SyncableTableName,
          rows: T[]
        ) => {
          for (const row of rows) {
            queueItems.push({
              id: createId("sync"),
              table_name: tableName,
              record_id: row.id,
              operation: "upsert",
              payload: row as unknown as Record<string, unknown>,
              status: "pending",
              created_at: createdAt,
            });
          }
        };

        addQueueItems("semesters", data.semesters);
        addQueueItems("classes", normalizedClasses);
        addQueueItems("subjects", normalizedSubjects);
        addQueueItems("subject_enrollments", importedEnrollments);
        addQueueItems("periods", data.periods);
        addQueueItems("timetable_slots", importedTimetable);
        // Bug fix: NEVER enqueue tombstoned students back into Supabase!
        addQueueItems("students", filteredStudents);
        addQueueItems("attendance_sessions", data.attendance_sessions);
        addQueueItems("attendance_records", data.attendance_records);
        addQueueItems("locked_months", data.locked_months);

        if (queueItems.length > 0) {
          await database.sync_queue.bulkPut(queueItems);
        }
      }
    }
  );

  if (parsed.settings) {
    updateInstitutionSettings({
      ...DEFAULT_INSTITUTION_SETTINGS,
      ...parsed.settings,
    });
  }
  setSeedPreference("seeded");
  notifyLocalMutation(database);
}

function toTimestampMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Last-Write-Wins conflict resolution predicate:
 * Preserves local records that have an unsynced local mutation newer than the incoming remote row.
 */
export function shouldAcceptRemoteRecord(
  localUpdatedAt: string | undefined,
  remoteUpdatedAt: string | undefined,
  pendingLocalCreatedAt?: string
): boolean {
  const remoteMs = toTimestampMs(remoteUpdatedAt);
  const pendingMs = toTimestampMs(pendingLocalCreatedAt);
  if (pendingMs > 0 && pendingMs > remoteMs) {
    return false;
  }
  const localMs = toTimestampMs(localUpdatedAt);
  if (localMs === 0) return true;
  return remoteMs > localMs;
}

const SYNC_SNAPSHOT_TABLE_ORDER: SyncableTableName[] = [
  "semesters",
  "classes",
  "subjects",
  "periods",
  "timetable_slots",
  "students",
  "subject_enrollments",
  "attendance_sessions",
  "attendance_records",
  "locked_months",
];

/**
 * Transactionally merges remote cloud rows into Dexie IndexedDB across only the
 * touched tables in dependency order, using bulkGet/bulkPut to eliminate N+1 locks.
 */
export async function applyRemoteSyncSnapshot(
  snapshot: RemoteSyncSnapshot,
  database: CollegeAttendanceDB = db
): Promise<number> {
  const incomingTombstones = Array.isArray(snapshot.deletion_tombstones)
    ? snapshot.deletion_tombstones
    : [];
  const nonEmptyTables = SYNC_SNAPSHOT_TABLE_ORDER.filter((tableName) => {
    const rows = snapshot[tableName];
    return Array.isArray(rows) && rows.length > 0;
  });

  if (nonEmptyTables.length === 0 && incomingTombstones.length === 0) {
    return 0;
  }

  let appliedCount = 0;

  const tablesToOpen = new Set<Table>([
    database.sync_queue,
    database.deletion_tombstones,
    ...nonEmptyTables.map((tableName) => database.table(tableName)),
  ]);
  if (incomingTombstones.length > 0) {
    tablesToOpen.add(database.students);
    tablesToOpen.add(database.subject_enrollments);
  }

  await database.transaction("rw", Array.from(tablesToOpen), async () => {
    const stripServerSyncFields = <T extends object>(row: T): T => {
      if ("server_updated_at" in row) {
        const clone = { ...row } as Record<string, unknown>;
        delete clone.server_updated_at;
        return clone as T;
      }
      return row;
    };

    // 1. Apply incoming deletion tombstones FIRST so deleted students vanish on offline devices
    if (incomingTombstones.length > 0) {
      await database.deletion_tombstones.bulkPut(
        incomingTombstones.map((t) => stripServerSyncFields(t))
      );

      const studentIdsToDelete = incomingTombstones
        .filter((t) => t.table_name === "students")
        .map((t) => t.record_id);

      if (studentIdsToDelete.length > 0) {
        const existingToDelete =
          await database.students.bulkGet(studentIdsToDelete);
        const presentIds = existingToDelete
          .filter((row): row is StudentRecord => Boolean(row))
          .map((row) => row.id);
        if (presentIds.length > 0) {
          await database.students.bulkDelete(presentIds);
          appliedCount += presentIds.length;
        }

        const deleteSet = new Set(studentIdsToDelete);
        const enrollmentsToDelete = await database.subject_enrollments
          .where("student_id")
          .anyOf(studentIdsToDelete)
          .toArray();
        const enrollmentDeleteIds = enrollmentsToDelete.map((e) => e.id);
        const enrollmentDeleteIdSet = new Set(enrollmentDeleteIds);
        if (enrollmentDeleteIds.length > 0) {
          await database.subject_enrollments.bulkDelete(enrollmentDeleteIds);
          appliedCount += enrollmentDeleteIds.length;
        }

        const pendingAll = await database.sync_queue.toArray();
        const staleUpsertIds = pendingAll
          .filter(
            (item) =>
              (item.table_name === "students" &&
                item.operation === "upsert" &&
                deleteSet.has(item.record_id)) ||
              (item.table_name === "subject_enrollments" &&
                item.operation === "upsert" &&
                (enrollmentDeleteIdSet.has(item.record_id) ||
                  deleteSet.has(String(item.payload?.student_id ?? ""))))
          )
          .map((item) => item.id);
        if (staleUpsertIds.length > 0) {
          await database.sync_queue.bulkDelete(staleUpsertIds);
        }
      }
    }

    if (nonEmptyTables.length === 0) {
      return;
    }

    const tombstonedStudentRows = await database.deletion_tombstones
      .where("table_name")
      .equals("students")
      .toArray();
    const tombstonedStudentIds = new Set(
      tombstonedStudentRows.map((t) => t.record_id)
    );

    const pendingItems = await database.sync_queue
      .where("status")
      .anyOf(["pending", "error"])
      .toArray();
    const pendingMap = new Map<string, string>();
    for (const item of pendingItems) {
      const key = `${item.table_name}__${item.record_id}`;
      const existingTs = pendingMap.get(key);
      if (!existingTs || item.created_at > existingTs) {
        pendingMap.set(key, item.created_at);
      }
    }

    const mergeTable = async <T extends { id: string; updated_at?: string }>(
      tableName: SyncableTableName,
      rows: T[] | undefined
    ) => {
      if (!rows || rows.length === 0) return;
      const tbl = database.table<T, string>(tableName);
      const filteredRows =
        tableName === "students" && tombstonedStudentIds.size > 0
          ? rows.filter((r) => !tombstonedStudentIds.has(r.id))
          : tableName === "subject_enrollments" && tombstonedStudentIds.size > 0
            ? rows.filter(
                (r) =>
                  !tombstonedStudentIds.has(
                    (r as unknown as SubjectEnrollmentRecord).student_id
                  )
              )
            : tableName === "subjects" && tombstonedStudentIds.size > 0
              ? rows.map((r) => {
                  const subj = r as unknown as SubjectRecord;
                  if (
                    Array.isArray(subj.elective_student_ids) &&
                    subj.elective_student_ids.some((id) =>
                      tombstonedStudentIds.has(id)
                    )
                  ) {
                    return {
                      ...subj,
                      elective_student_ids: subj.elective_student_ids.filter(
                        (id) => !tombstonedStudentIds.has(id)
                      ),
                    } as unknown as T;
                  }
                  return r;
                })
              : rows;
      if (filteredRows.length === 0) return;

      const existingRows = await tbl.bulkGet(filteredRows.map((r) => r.id));
      const toPut: T[] = [];

      for (let i = 0; i < filteredRows.length; i++) {
        const remote = filteredRows[i]!;
        const local = existingRows[i];
        const pendingTs = pendingMap.get(`${tableName}__${remote.id}`);
        if (
          shouldAcceptRemoteRecord(
            local?.updated_at,
            remote.updated_at,
            pendingTs
          )
        ) {
          toPut.push(stripServerSyncFields(remote));
        }
      }

      if (toPut.length > 0) {
        await tbl.bulkPut(toPut);
        appliedCount += toPut.length;
      }
    };

    for (const tableName of nonEmptyTables) {
      if (tableName === "semesters")
        await mergeTable("semesters", snapshot.semesters);
      else if (tableName === "classes")
        await mergeTable("classes", snapshot.classes);
      else if (tableName === "subjects")
        await mergeTable("subjects", snapshot.subjects);
      else if (tableName === "periods")
        await mergeTable("periods", snapshot.periods);
      else if (tableName === "timetable_slots")
        await mergeTable("timetable_slots", snapshot.timetable_slots);
      else if (tableName === "students")
        await mergeTable("students", snapshot.students);
      else if (tableName === "subject_enrollments")
        await mergeTable("subject_enrollments", snapshot.subject_enrollments);
      else if (tableName === "attendance_sessions")
        await mergeTable("attendance_sessions", snapshot.attendance_sessions);
      else if (tableName === "attendance_records")
        await mergeTable("attendance_records", snapshot.attendance_records);
      else if (tableName === "locked_months")
        await mergeTable("locked_months", snapshot.locked_months);
    }
  });

  if (appliedCount > 0 && database === db) {
    invalidateDataViewCaches();
  }

  return appliedCount;
}
