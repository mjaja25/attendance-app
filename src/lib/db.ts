import Dexie, { type Table } from "dexie";
import {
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
  DeletionTombstoneRecord,
  InstitutionSettings,
  LockedMonthRecord,
  PeriodRecord,
  RemoteSyncSnapshot,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
  SyncQueueItem,
  SyncableTableName,
} from "./types";

export class CollegeAttendanceDB extends Dexie {
  semesters!: Table<SemesterRecord, string>;
  classes!: Table<ClassRecord, string>;
  subjects!: Table<SubjectRecord, string>;
  periods!: Table<PeriodRecord, string>;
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
 * Generates a realistic 5-day Indian college demo dataset:
 * 2 Semesters, 2 Classes, 4 Subjects (1 Elective), 5 Periods, 15 Students, 5 days of P/A/L sessions.
 */
export function buildSampleDataset(referenceDateStr = getTodayLocalDate()): {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  periods: PeriodRecord[];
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
      id: "cls-bsc-cs-2",
      semester_id: "sem-3",
      name: "B.A Sem III",
      sort_order: 1,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "cls-ba-prog-3",
      semester_id: "sem-5",
      name: "B.A Sem V",
      sort_order: 2,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
  ];

  // 15 Students across 2 Classes (10 in B.A Sem III, 5 in B.A Sem V)
  const bscRoster: Array<[string, string, string]> = [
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

  const baRoster: Array<[string, string, string]> = [
    ["stu-115B001", "115B001", "Abhishek Tiwari"],
    ["stu-115B002", "115B002", "Bhumika Joshi"],
    ["stu-115B003", "115B003", "Merenla Jamir"],
    ["stu-115B004", "115B004", "Pranav Deshmukh"],
    ["stu-115B005", "115B005", "Sneha Banerjee"],
  ];

  const students: StudentRecord[] = [
    ...bscRoster.map(([id, roll_no, name]) => ({
      id,
      class_id: "cls-bsc-cs-2",
      roll_no,
      name,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    })),
    ...baRoster.map(([id, roll_no, name]) => ({
      id,
      class_id: "cls-ba-prog-3",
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
      id: "subj-cs-301",
      semester_id: "sem-3",
      class_id: "cls-bsc-cs-2",
      name: "Microeconomics",
      code: "ECO-301",
      is_elective: false,
      elective_student_ids: [],
      sort_order: 1,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "subj-cs-302",
      semester_id: "sem-3",
      class_id: "cls-bsc-cs-2",
      name: "Indian History",
      code: "HIS-302",
      is_elective: false,
      elective_student_ids: [],
      sort_order: 2,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "subj-cs-303e",
      semester_id: "sem-3",
      class_id: "cls-bsc-cs-2",
      name: "Sociology (Elec)",
      code: "SOC-303E",
      is_elective: true,
      elective_student_ids: electiveSubsetIds,
      sort_order: 3,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
    {
      id: "subj-ba-501",
      semester_id: "sem-5",
      class_id: "cls-ba-prog-3",
      name: "Political Theory",
      code: "POL-501",
      is_elective: false,
      elective_student_ids: [],
      sort_order: 4,
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: seededBy,
    },
  ];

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

  const attendance_sessions: AttendanceSessionRecord[] = [];
  const attendance_records: AttendanceRecord[] = [];

  // Deterministic realistic status patterns across 5 days
  // Ensures 112A004 (Divya Nair) and 112A008 (Meera Krishnan) drop below 75%,
  // while 112A003 & 112A009 showcase Leave (L) counted as Present!
  const bscStatusMatrix: Record<string, AttendanceStatus[]> = {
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

  let bscSessionIndex = 0;
  sampleDays.forEach((dateStr, dayIdx) => {
    // Session 1 each day: B.A Sem III — Microeconomics — P1
    const s1Id = makeDeterministicSessionId(
      dateStr,
      "cls-bsc-cs-2",
      "subj-cs-301",
      "per-1"
    );
    attendance_sessions.push({
      id: s1Id,
      date: dateStr,
      semester_id: "sem-3",
      class_id: "cls-bsc-cs-2",
      subject_id: "subj-cs-301",
      period_id: "per-1",
      faculty_name: "Prof. R. Das",
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: "Prof. R. Das",
    });

    for (const [stuId] of bscRoster) {
      const pattern = bscStatusMatrix[stuId] ?? ["P"];
      const status = pattern[bscSessionIndex % pattern.length] ?? "P";
      attendance_records.push({
        id: `${s1Id}__${stuId}`,
        session_id: s1Id,
        student_id: stuId,
        status,
        updated_at: nowIso,
        updated_by: "Prof. R. Das",
      });
    }
    bscSessionIndex++;

    // On days 0..3 also record P2 Indian History & P3 Elective; leave latest day P2 unsaved for demoing fresh Roll Call!
    if (dayIdx < 4) {
      const s2Id = makeDeterministicSessionId(
        dateStr,
        "cls-bsc-cs-2",
        "subj-cs-302",
        "per-2"
      );
      attendance_sessions.push({
        id: s2Id,
        date: dateStr,
        semester_id: "sem-3",
        class_id: "cls-bsc-cs-2",
        subject_id: "subj-cs-302",
        period_id: "per-2",
        faculty_name: "Dr. M. Lotha",
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: "Dr. M. Lotha",
      });
      for (const [stuId] of bscRoster) {
        const pattern = bscStatusMatrix[stuId] ?? ["P"];
        const status = pattern[bscSessionIndex % pattern.length] ?? "P";
        attendance_records.push({
          id: `${s2Id}__${stuId}`,
          session_id: s2Id,
          student_id: stuId,
          status,
          updated_at: nowIso,
          updated_by: "Dr. M. Lotha",
        });
      }
      bscSessionIndex++;
    }

    // Elective session on days 1 & 4 (only enrolled 6 students)
    if (dayIdx === 1 || dayIdx === 4) {
      const sElecId = makeDeterministicSessionId(
        dateStr,
        "cls-bsc-cs-2",
        "subj-cs-303e",
        "per-3"
      );
      attendance_sessions.push({
        id: sElecId,
        date: dateStr,
        semester_id: "sem-3",
        class_id: "cls-bsc-cs-2",
        subject_id: "subj-cs-303e",
        period_id: "per-3",
        faculty_name: "Prof. R. Das",
        is_archived: false,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: "Prof. R. Das",
      });
      for (const stuId of electiveSubsetIds) {
        const status: AttendanceStatus =
          dayIdx === 4 && stuId === "stu-112A007" ? "A" : dayIdx === 4 && stuId === "stu-112A003" ? "L" : "P";
        attendance_records.push({
          id: `${sElecId}__${stuId}`,
          session_id: sElecId,
          student_id: stuId,
          status,
          updated_at: nowIso,
          updated_by: "Prof. R. Das",
        });
      }
    }

    // B.A Prog III session each day (P2)
    const sBaId = makeDeterministicSessionId(
      dateStr,
      "cls-ba-prog-3",
      "subj-ba-501",
      "per-2"
    );
    attendance_sessions.push({
      id: sBaId,
      date: dateStr,
      semester_id: "sem-5",
      class_id: "cls-ba-prog-3",
      subject_id: "subj-ba-501",
      period_id: "per-2",
      faculty_name: "Prof. K. Patton",
      is_archived: false,
      created_at: nowIso,
      updated_at: nowIso,
      updated_by: "Prof. K. Patton",
    });
    for (const [stuId] of baRoster) {
      const status: AttendanceStatus =
        stuId === "stu-115B004" && dayIdx >= 2
          ? "A"
          : stuId === "stu-115B002" && dayIdx === 4
            ? "L"
            : "P";
      attendance_records.push({
        id: `${sBaId}__${stuId}`,
        session_id: sBaId,
        student_id: stuId,
        status,
        updated_at: nowIso,
        updated_by: "Prof. K. Patton",
      });
    }
  });

  return {
    semesters,
    classes,
    subjects,
    periods,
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
      database.periods,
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
      await database.periods.clear();
      await database.students.clear();
      await database.attendance_sessions.clear();
      await database.attendance_records.clear();
      await database.locked_months.clear();
      await database.sync_queue.clear();
      await database.deletion_tombstones.clear();

      await database.semesters.bulkPut(sample.semesters);
      await database.classes.bulkPut(sample.classes);
      await database.subjects.bulkPut(sample.subjects);
      await database.periods.bulkPut(sample.periods);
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
      database.periods,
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
      await database.periods.clear();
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
  const specific = await database.locked_months.get(`${month}__${classId}`);
  if (specific?.is_locked) return specific;
  const globalLock = await database.locked_months.get(`${month}__ALL`);
  if (globalLock?.is_locked) return globalLock;
  return null;
}

export async function toggleMonthLock(
  month: string,
  classId: string,
  facultyName: string,
  database: CollegeAttendanceDB = db
): Promise<LockedMonthRecord> {
  const normalizedMonth = month.slice(0, 7);
  const id = `${normalizedMonth}__${classId}`;
  const nowIso = new Date().toISOString();

  const next = await database.transaction(
    "rw",
    [database.locked_months, database.sync_queue],
    async () => {
      const existing = await database.locked_months.get(id);
      const record: LockedMonthRecord = {
        id,
        month: normalizedMonth,
        class_id: classId,
        is_locked: !(existing?.is_locked ?? false),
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
 * Rejects writes if the target month is locked.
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

  const locked = await isMonthLocked(date, class_id, database);
  if (locked) {
    throw new Error(
      `Month ${locked.month} is locked by ${locked.locked_by}. Unlock the month in Monthly view before editing.`
    );
  }

  const nowIso = new Date().toISOString();

  const result = await database.transaction(
    "rw",
    [database.attendance_sessions, database.attendance_records, database.sync_queue],
    async () => {
      const matchingSessions = await database.attendance_sessions
        .where("[date+class_id+subject_id+period_id]")
        .equals([date, class_id, subject_id, period_id])
        .toArray();
      const existing = matchingSessions.find((s) => !s.is_archived);

      const sessionId =
        existing?.id ??
        makeDeterministicSessionId(date, class_id, subject_id, period_id);
      const session: AttendanceSessionRecord = {
        id: sessionId,
        date,
        semester_id,
        class_id,
        subject_id,
        period_id,
        faculty_name,
        is_archived: false,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        updated_by: faculty_name,
      };

      await database.attendance_sessions.put(session);

      const recordsToPut: AttendanceRecord[] = entries.map((entry) => ({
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

export async function addStudent(
  params: {
    class_id: string;
    roll_no: string;
    name: string;
    faculty_name: string;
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
    [database.students, database.sync_queue],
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
      await enqueueSync(
        database,
        "students",
        created.id,
        "upsert",
        created as unknown as Record<string, unknown>
      );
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
    [database.students, database.sync_queue],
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

      const next: StudentRecord = {
        ...existing,
        class_id: targetClassId,
        roll_no: rollNo,
        name,
        updated_at: new Date().toISOString(),
        updated_by: params.faculty_name,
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

      // Clean up references inside elective subjects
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

      // Drop any pending student sync entries so stale upserts never resurrect the row
      const staleQueue = await database.sync_queue
        .where("record_id")
        .equals(params.studentId)
        .toArray();
      const staleIds = staleQueue
        .filter((item) => item.table_name === "students")
        .map((item) => item.id);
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
  params: { id?: string; semester_id: string; name: string; faculty_name: string },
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
    [database.subjects, database.sync_queue],
    async () => {
      const existing = params.id ? await database.subjects.get(params.id) : undefined;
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
      const next: SubjectRecord = {
        id: existing?.id ?? createId("subj"),
        semester_id: params.semester_id,
        class_id: params.class_id,
        name,
        code: (params.code ?? existing?.code ?? "").trim(),
        is_elective: params.is_elective,
        elective_student_ids: params.is_elective ? params.elective_student_ids : [],
        sort_order: existing?.sort_order ?? all.length + 1,
        is_archived: existing?.is_archived ?? false,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        updated_by: params.faculty_name,
      };
      await database.subjects.put(next);
      await enqueueSync(
        database,
        "subjects",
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
      const updatedItems: Array<
        SemesterRecord | ClassRecord | SubjectRecord | PeriodRecord
      > = [];
      const queueEntries: EnqueueSyncEntry[] = [];

      for (let i = 0; i < validIds.length; i++) {
        const id = validIds[i]!;
        const item = existingItems[i];
        if (!item) continue;
        const updated = {
          ...item,
          sort_order: i + 1,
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
  schema_version: 1;
  exported_at: string;
  settings: InstitutionSettings;
  data: {
    semesters: SemesterRecord[];
    classes: ClassRecord[];
    subjects: SubjectRecord[];
    periods: PeriodRecord[];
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
    periods,
    students,
    attendance_sessions,
    attendance_records,
    locked_months,
    deletion_tombstones,
  ] = await Promise.all([
    database.semesters.toArray(),
    database.classes.toArray(),
    database.subjects.toArray(),
    database.periods.toArray(),
    database.students.toArray(),
    database.attendance_sessions.toArray(),
    database.attendance_records.toArray(),
    database.locked_months.toArray(),
    database.deletion_tombstones.toArray(),
  ]);

  return {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    settings: getInstitutionSettings(),
    data: {
      semesters,
      classes,
      subjects,
      periods,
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
  if (!parsed || parsed.schema_version !== 1 || !parsed.data) {
    throw new Error("Invalid backup file format. Expected College Attendance Register JSON v1.");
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
      database.periods,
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
      await database.periods.clear();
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

      await database.semesters.bulkPut(data.semesters);
      await database.classes.bulkPut(data.classes);
      await database.subjects.bulkPut(data.subjects);
      await database.periods.bulkPut(data.periods);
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
        addQueueItems("classes", data.classes);
        addQueueItems("subjects", data.subjects);
        addQueueItems("periods", data.periods);
        addQueueItems("students", data.students);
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
  "students",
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
        const pendingAll = await database.sync_queue.toArray();
        const staleUpsertIds = pendingAll
          .filter(
            (item) =>
              item.table_name === "students" &&
              item.operation === "upsert" &&
              deleteSet.has(item.record_id)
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
      else if (tableName === "students")
        await mergeTable("students", snapshot.students);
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
