import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import Dexie from "dexie";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatSubjectOptionLabel,
  getAcademicDayOfWeek,
  inferDepartmentForClassName,
  inferStreamForClassName,
  resolveEnrolledStudentIdsForSubject,
  resolveSubjectsForClassMonthly,
} from "../src/lib/academic";
import {
  buildDailyAbsenteesReport,
  buildMonthlyConsolidation,
  detectDayScheduleConflicts,
  detectPeriodSessionConflicts,
  formatPercentageOrDash,
  formatWhatsAppAbsenteesText,
  getEffectiveStudentsForSession,
  rankCopyPreviousPeriodCandidate,
} from "../src/lib/attendance-math";
import {
  CollegeAttendanceDB,
  addStudent,
  applyRemoteSyncSnapshot,
  buildStarterMasterData,
  bulkPromoteStudents,
  exportFullBackupJson,
  importFullBackupJson,
  isMonthLocked,
  makeDeterministicEnrollmentId,
  makeDeterministicSessionId,
  makeDeterministicTimetableSlotId,
  permanentlyDeleteArchivedStudentLocal,
  permanentlyDeleteArchivedSubjectLocal,
  reorderMasterItems,
  saveAttendanceRegister,
  setAttendanceSessionArchived,
  setMasterItemArchived,
  setStudentArchived,
  setTimetableSlotArchived,
  toggleMonthLock,
  updateStudent,
  upsertClass,
  upsertSemester,
  upsertSubject,
  upsertTimetableSlot,
} from "../src/lib/db";
import {
  buildDailyAbsenteesDocDef,
  buildMonthlyStatementDocDef,
} from "../src/lib/pdf-generator";
import {
  buildSampleDataset,
  seedDatabaseWithSample,
} from "./fixtures/sample-data";
import { DEFAULT_INSTITUTION_SETTINGS } from "../src/lib/settings";
import {
  deleteArchivedSubjectWithSync,
  pullFromSupabase,
  pushPendingQueue,
} from "../src/lib/sync";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectRecord,
} from "../src/lib/types";

const tempDbs: CollegeAttendanceDB[] = [];

function createTempDb(label: string): CollegeAttendanceDB {
  const name = `redesign_${label}_${Math.random().toString(36).slice(2)}`;
  const instance = new CollegeAttendanceDB(name);
  tempDbs.push(instance);
  return instance;
}

afterEach(async () => {
  while (tempDbs.length > 0) {
    const dbInst = tempDbs.pop()!;
    try {
      await dbInst.delete();
    } catch {
      // Ignore cleanup errors for already-closed databases
    }
  }
});

describe("Academic Model Helpers (src/lib/academic.ts)", () => {
  it("resolves enrolled student IDs preferring normalized rows and preserving intentionally empty rosters", () => {
    const subject: Pick<SubjectRecord, "id" | "elective_student_ids"> = {
      id: "subj-custom-1",
      elective_student_ids: ["stu-legacy-1", "stu-legacy-2"],
    };

    // Falls back to legacy JSON array only when zero normalized rows exist for this subject
    expect(resolveEnrolledStudentIdsForSubject(subject, [])).toEqual([
      "stu-legacy-1",
      "stu-legacy-2",
    ]);

    const otherSubjectEnrollment: SubjectEnrollmentRecord = {
      id: "enr__other__stu-1",
      subject_id: "subj-other",
      student_id: "stu-1",
      is_archived: false,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
      updated_by: "Faculty",
    };
    expect(
      resolveEnrolledStudentIdsForSubject(subject, [otherSubjectEnrollment])
    ).toEqual(["stu-legacy-1", "stu-legacy-2"]);

    // When ALL normalized rows for this subject are archived, intentionally empty roster stays empty
    const archivedOnly: SubjectEnrollmentRecord = {
      id: makeDeterministicEnrollmentId("subj-custom-1", "stu-legacy-1"),
      subject_id: "subj-custom-1",
      student_id: "stu-legacy-1",
      is_archived: true,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-02T00:00:00.000Z",
      updated_by: "Faculty",
    };
    expect(resolveEnrolledStudentIdsForSubject(subject, [archivedOnly])).toEqual(
      []
    );

    // Returns only active rows when both active and archived exist
    const activeRow: SubjectEnrollmentRecord = {
      id: makeDeterministicEnrollmentId("subj-custom-1", "stu-new-3"),
      subject_id: "subj-custom-1",
      student_id: "stu-new-3",
      is_archived: false,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-03T00:00:00.000Z",
      updated_by: "Faculty",
    };
    expect(
      resolveEnrolledStudentIdsForSubject(subject, [archivedOnly, activeRow])
    ).toEqual(["stu-new-3"]);
  });

  it("maps Mon–Sat dates to 1..6 and Sunday/invalid strings to null", () => {
    expect(getAcademicDayOfWeek("2026-12-14")).toBe(1); // Monday
    expect(getAcademicDayOfWeek("2026-12-19")).toBe(6); // Saturday
    expect(getAcademicDayOfWeek("2026-12-13")).toBeNull(); // Sunday
    expect(getAcademicDayOfWeek("invalid")).toBeNull();
  });

  it("formats NEP paper tags and infers class stream & department metadata", () => {
    expect(
      formatSubjectOptionLabel(
        {
          name: "Microeconomics",
          code: "ECO-301",
          paper_type: "core",
          enrollment_mode: "class",
          is_elective: false,
        },
        10
      )
    ).toBe("Microeconomics (ECO-301 • Core)");

    expect(
      formatSubjectOptionLabel(
        {
          name: "Sociology Minor",
          code: "SOC-303E",
          paper_type: "minor",
          enrollment_mode: "custom",
          is_elective: true,
        },
        6
      )
    ).toBe("Sociology Minor (SOC-303E • Minor 6)");

    expect(inferStreamForClassName("B.A Political Science Hons")).toBe("honours");
    expect(inferStreamForClassName("B.A General")).toBe("general");
    expect(inferDepartmentForClassName("B.A Pol. Sci Hons")).toBe(
      "Department of Political Science"
    );
    expect(inferDepartmentForClassName("B.A General")).toBe("");
  });
});

describe("Dexie v2 -> v3 Upgrade Migration", () => {
  it("upgrades a v2 database by backfilling class/subject metadata and normalized subject_enrollments", async () => {
    const dbName = `upgrade_v2_v3_${Math.random().toString(36).slice(2)}`;
    const legacyDb = new Dexie(dbName);
    legacyDb.version(2).stores({
      semesters: "id, sort_order, is_archived, updated_at",
      classes: "id, semester_id, sort_order, is_archived, updated_at",
      subjects:
        "id, semester_id, class_id, is_elective, sort_order, is_archived, updated_at",
      periods: "id, sort_order, is_archived, updated_at",
      students:
        "id, class_id, roll_no, [class_id+is_archived], is_archived, updated_at",
      attendance_sessions:
        "id, date, semester_id, class_id, subject_id, period_id, [date+class_id+subject_id+period_id], [date+class_id], [date+period_id], is_archived, updated_at",
      attendance_records:
        "id, session_id, student_id, [session_id+student_id], status, updated_at",
      locked_months: "id, month, class_id, [month+class_id], is_locked",
      sync_queue: "id, table_name, record_id, status, created_at",
      deletion_tombstones: "id, table_name, record_id, deleted_at",
    });

    await legacyDb.open();
    await legacyDb.table("classes").put({
      id: "cls-legacy-hons",
      semester_id: "sem-1",
      name: "B.A History Hons",
      stream: "",
      sort_order: 1,
      is_archived: false,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      updated_by: "Legacy",
    });
    await legacyDb.table("subjects").put({
      id: "subj-legacy-elec",
      semester_id: "sem-1",
      class_id: "cls-legacy-hons",
      name: "Elective Paper",
      code: "EL-101",
      is_elective: true,
      elective_student_ids: ["stu-1", "stu-2"],
      sort_order: 1,
      is_archived: false,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
      updated_by: "Legacy",
    });
    legacyDb.close();

    const upgraded = new CollegeAttendanceDB(dbName);
    tempDbs.push(upgraded);
    await upgraded.open();

    const cls = await upgraded.classes.get("cls-legacy-hons");
    expect(cls?.stream).toBe("honours");
    expect(cls?.department_name).toBe("Department of History");

    const subj = await upgraded.subjects.get("subj-legacy-elec");
    expect(subj?.paper_type).toBe("elective");
    expect(subj?.enrollment_mode).toBe("custom");

    const enrollments = await upgraded.subject_enrollments.toArray();
    expect(enrollments).toHaveLength(2);
    expect(enrollments.map((e) => e.id).sort()).toEqual([
      makeDeterministicEnrollmentId("subj-legacy-elec", "stu-1"),
      makeDeterministicEnrollmentId("subj-legacy-elec", "stu-2"),
    ]);
    expect(enrollments.every((e) => !e.is_archived)).toBe(true);
  });
});

describe("Subject Enrollments, Cross-Class Pools, and Semester Integrity", () => {
  it("atomically diffs subject_enrollments across add/archive/re-activate and blocks cross-semester mismatch", async () => {
    const testDb = createTempDb("subj_enr");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    await expect(
      upsertSubject(
        {
          semester_id: "sem-5", // mismatch! cls-sem-3-ba-general belongs to sem-3
          class_id: "cls-sem-3-ba-general",
          name: "Bad Link Paper",
          is_elective: false,
          elective_student_ids: [],
          faculty_name: "Dr. M. Lotha",
        },
        testDb
      )
    ).rejects.toThrow(/does not belong/i);

    const created = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "MDC Environmental Studies",
        code: "MDC-301",
        paper_type: "mdc",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001", "stu-112A002"],
        faculty_name: "Dr. M. Lotha",
      },
      testDb
    );

    const initialEnr = await testDb.subject_enrollments
      .where("subject_id")
      .equals(created.id)
      .toArray();
    expect(initialEnr.filter((e) => !e.is_archived).map((e) => e.student_id).sort()).toEqual([
      "stu-112A001",
      "stu-112A002",
    ]);

    // Remove stu-112A002 and add stu-112A003
    const updated1 = await upsertSubject(
      {
        id: created.id,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "MDC Environmental Studies",
        code: "MDC-301",
        paper_type: "mdc",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001", "stu-112A003"],
        faculty_name: "Dr. M. Lotha",
      },
      testDb
    );
    expect(updated1.elective_student_ids.sort()).toEqual([
      "stu-112A001",
      "stu-112A003",
    ]);

    const afterDiff = await testDb.subject_enrollments
      .where("subject_id")
      .equals(created.id)
      .toArray();
    expect(
      afterDiff.find((e) => e.student_id === "stu-112A002")?.is_archived
    ).toBe(true);
    expect(
      afterDiff.find((e) => e.student_id === "stu-112A003")?.is_archived
    ).toBe(false);

    // Re-add stu-112A002: reactivates existing deterministic row instead of duplicating
    await upsertSubject(
      {
        id: created.id,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "MDC Environmental Studies",
        code: "MDC-301",
        paper_type: "mdc",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001", "stu-112A002", "stu-112A003"],
        faculty_name: "Dr. M. Lotha",
      },
      testDb
    );
    const reactivated = await testDb.subject_enrollments
      .where("subject_id")
      .equals(created.id)
      .toArray();
    expect(reactivated).toHaveLength(3);
    expect(reactivated.every((e) => !e.is_archived)).toBe(true);
  });

  it("supports cross-class custom enrollments without leaking home-class sessions into host class-wise monthly totals", () => {
    const now = "2026-12-14T08:00:00.000Z";
    const stuA: StudentRecord = {
      id: "stu-a",
      class_id: "cls-a",
      roll_no: "A-01",
      name: "Alice",
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Prof",
    };
    const stuB: StudentRecord = {
      id: "stu-b",
      class_id: "cls-b",
      roll_no: "B-01",
      name: "Bob",
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Prof",
    };
    const coreA: SubjectRecord = {
      id: "subj-core-a",
      semester_id: "sem-3",
      class_id: "cls-a",
      name: "Core A",
      code: "CA-301",
      paper_type: "core",
      enrollment_mode: "class",
      is_elective: false,
      elective_student_ids: [],
      sort_order: 1,
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Prof",
    };
    const sharedMdc: SubjectRecord = {
      id: "subj-mdc",
      semester_id: "sem-3",
      class_id: "cls-a",
      name: "Shared MDC",
      code: "MDC-301",
      paper_type: "mdc",
      enrollment_mode: "custom",
      is_elective: true,
      elective_student_ids: [],
      sort_order: 2,
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Prof",
    };
    const enrollments: SubjectEnrollmentRecord[] = [
      {
        id: makeDeterministicEnrollmentId("subj-mdc", "stu-a"),
        subject_id: "subj-mdc",
        student_id: "stu-a",
        is_archived: false,
        created_at: now,
        updated_at: now,
        updated_by: "Prof",
      },
      {
        id: makeDeterministicEnrollmentId("subj-mdc", "stu-b"),
        subject_id: "subj-mdc",
        student_id: "stu-b",
        is_archived: false,
        created_at: now,
        updated_at: now,
        updated_by: "Prof",
      },
    ];

    // Roll call pulls Bob from cls-b into cls-a's shared MDC
    const effective = getEffectiveStudentsForSession({
      allClassStudents: [stuA],
      allStudents: [stuA, stuB],
      subject: sharedMdc,
      enrollments,
    });
    expect(effective.map((s) => s.id)).toEqual(["stu-a", "stu-b"]);

    const sessMdcInA: AttendanceSessionRecord = {
      id: makeDeterministicSessionId("2026-12-10", "cls-a", "subj-mdc", "per-1"),
      date: "2026-12-10",
      semester_id: "sem-3",
      class_id: "cls-a",
      subject_id: "subj-mdc",
      period_id: "per-1",
      faculty_name: "Prof",
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Prof",
    };
    const sessHomeB: AttendanceSessionRecord = {
      id: makeDeterministicSessionId("2026-12-10", "cls-b", "subj-core-b", "per-2"),
      date: "2026-12-10",
      semester_id: "sem-3",
      class_id: "cls-b",
      subject_id: "subj-core-b",
      period_id: "per-2",
      faculty_name: "Prof",
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Prof",
    };
    const records: AttendanceRecord[] = [
      { id: "r1", session_id: sessMdcInA.id, student_id: "stu-a", status: "P", updated_at: now, updated_by: "Prof" },
      { id: "r2", session_id: sessMdcInA.id, student_id: "stu-b", status: "A", updated_at: now, updated_by: "Prof" },
      // Shared session in cls-b attended by both Alice and Bob
      { id: "r3", session_id: sessHomeB.id, student_id: "stu-a", status: "P", updated_at: now, updated_by: "Prof" },
      { id: "r4", session_id: sessHomeB.id, student_id: "stu-b", status: "P", updated_at: now, updated_by: "Prof" },
    ];

    // Subject-wise includes Bob (cross-class enrollment)
    const subjReport = buildMonthlyConsolidation({
      students: [stuA, stuB],
      classId: "cls-a",
      sessions: [sessMdcInA, sessHomeB],
      records,
      subject: sharedMdc,
      subjects: [coreA, sharedMdc],
      enrollments,
    });
    expect(subjReport.map((r) => ({ id: r.student.id, held: r.held, p: r.present, a: r.absent }))).toEqual([
      { id: "stu-a", held: 1, p: 1, a: 0 },
      { id: "stu-b", held: 1, p: 0, a: 1 },
    ]);

    // Class-wise for cls-a includes Alice's cross-class session in cls-b,
    // while Bob (home class cls-b) ONLY counts sessions hosted by cls-a (held === 1, NOT 2).
    const clsReport = buildMonthlyConsolidation({
      students: [stuA, stuB],
      classId: "cls-a",
      sessions: [sessMdcInA, sessHomeB],
      records,
      subjects: [coreA, sharedMdc],
      enrollments,
      paperScope: "all",
    });
    const aliceRow = clsReport.find((r) => r.student.id === "stu-a")!;
    const bobRow = clsReport.find((r) => r.student.id === "stu-b")!;
    expect(aliceRow.held).toBe(2);
    expect(bobRow.held).toBe(1);
    expect(bobRow.absent).toBe(1);
  });
});

describe("Period Conflict Prevention & Session Archiving", () => {
  it("blocks whole-class & overlapping custom period collisions while allowing disjoint parallel electives", async () => {
    const testDb = createTempDb("conflicts");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    // Create two disjoint custom electives and one overlapping custom elective in sem-3 / cls-sem-3-ba-general
    const elecA = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Minor A",
        code: "MIN-A",
        paper_type: "minor",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001", "stu-112A002"],
        faculty_name: "Prof A",
      },
      testDb
    );
    const elecB = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Minor B",
        code: "MIN-B",
        paper_type: "minor",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A003", "stu-112A004"],
        faculty_name: "Prof B",
      },
      testDb
    );
    const elecOverlap = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Minor Overlap",
        code: "MIN-O",
        paper_type: "minor",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A002", "stu-112A005"],
        faculty_name: "Prof O",
      },
      testDb
    );

    const date = "2026-12-21";
    // Save whole-class Core in P1
    const coreSaved = await saveAttendanceRegister(
      {
        date,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-eco-301",
        period_id: "per-1",
        faculty_name: "Prof Core",
        entries: [{ student_id: "stu-112A001", status: "P" }],
      },
      testDb
    );

    // Another whole-class subject in same slot is blocked
    await expect(
      saveAttendanceRegister(
        {
          date,
          semester_id: "sem-3",
          class_id: "cls-sem-3-ba-general",
          subject_id: "subj-his-302",
          period_id: "per-1",
          faculty_name: "Prof Hist",
          entries: [{ student_id: "stu-112A001", status: "P" }],
        },
        testDb
      )
    ).rejects.toThrow(/already has a saved register|conflict/i);

    // Custom elective in same slot as whole-class is also blocked
    await expect(
      saveAttendanceRegister(
        {
          date,
          semester_id: "sem-3",
          class_id: "cls-sem-3-ba-general",
          subject_id: elecA.id,
          period_id: "per-1",
          faculty_name: "Prof A",
          entries: [{ student_id: "stu-112A001", status: "P" }],
        },
        testDb
      )
    ).rejects.toThrow(/already has a saved register|conflict/i);

    // Two disjoint custom electives in P2 are allowed
    const savedA = await saveAttendanceRegister(
      {
        date,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: elecA.id,
        period_id: "per-2",
        faculty_name: "Prof A",
        entries: [
          { student_id: "stu-112A001", status: "P" },
          { student_id: "stu-112A002", status: "A" },
        ],
      },
      testDb
    );
    await saveAttendanceRegister(
      {
        date,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: elecB.id,
        period_id: "per-2",
        faculty_name: "Prof B",
        entries: [
          { student_id: "stu-112A003", status: "P" },
          { student_id: "stu-112A004", status: "L", note: "NSS" },
        ],
      },
      testDb
    );

    // Overlapping custom elective in P2 is blocked
    await expect(
      saveAttendanceRegister(
        {
          date,
          semester_id: "sem-3",
          class_id: "cls-sem-3-ba-general",
          subject_id: elecOverlap.id,
          period_id: "per-2",
          faculty_name: "Prof O",
          entries: [{ student_id: "stu-112A002", status: "P" }],
        },
        testDb
      )
    ).rejects.toThrow(/already marked|overlap/i);

    // Parallel check returns info notice (non-blocking) for disjoint electives
    const [allSubjects, allEnrollments, daySessions, dayRecords] = await Promise.all([
      testDb.subjects.toArray(),
      testDb.subject_enrollments.toArray(),
      testDb.attendance_sessions.where("date").equals(date).toArray(),
      testDb.attendance_records.toArray(),
    ]);
    const recMap = new Map<string, AttendanceRecord[]>();
    for (const r of dayRecords) {
      const arr = recMap.get(r.session_id) ?? [];
      arr.push(r);
      recMap.set(r.session_id, arr);
    }
    const parallelCheck = detectPeriodSessionConflicts({
      date,
      classId: "cls-sem-3-ba-general",
      subjectId: elecB.id,
      periodId: "per-2",
      targetStudentIds: ["stu-112A003", "stu-112A004"],
      sameDaySessions: daySessions,
      subjects: allSubjects,
      recordsBySessionId: recMap,
      enrollments: allEnrollments,
    });
    expect(parallelCheck.some((c) => c.kind === "parallel_allowed")).toBe(true);
    expect(parallelCheck.some((c) => c.kind.startsWith("blocking"))).toBe(false);

    // Synced multi-device conflict detector flags injected collision, ignores disjoint parallel electives
    expect(
      detectDayScheduleConflicts({
        sessions: daySessions,
        subjects: allSubjects,
        records: dayRecords,
        enrollments: allEnrollments,
      })
    ).toHaveLength(0);

    const injectedConflict: AttendanceSessionRecord = {
      ...coreSaved.session,
      id: makeDeterministicSessionId(date, "cls-sem-3-ba-general", "subj-his-302", "per-1"),
      subject_id: "subj-his-302",
    };
    const foundSynced = detectDayScheduleConflicts({
      sessions: [...daySessions, injectedConflict],
      subjects: allSubjects,
      records: dayRecords,
      enrollments: allEnrollments,
    });
    expect(foundSynced).toHaveLength(1);
    expect(foundSynced[0]?.periodId).toBe("per-1");

    // Archive & Restore lifecycle (including locked month & conflict guards)
    await setAttendanceSessionArchived(savedA.session.id, true, "Prof A", testDb);
    expect((await testDb.attendance_sessions.get(savedA.session.id))?.is_archived).toBe(true);

    // While savedA is archived, elecOverlap CAN now save in P2
    await saveAttendanceRegister(
      {
        date,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: elecOverlap.id,
        period_id: "per-2",
        faculty_name: "Prof O",
        entries: [{ student_id: "stu-112A002", status: "P" }],
      },
      testDb
    );

    // Restoring savedA now fails cleanly due to active overlap with elecOverlap
    await expect(
      setAttendanceSessionArchived(savedA.session.id, false, "Prof A", testDb)
    ).rejects.toThrow(/overlap|conflict/i);

    // Lock month blocks archiving/restoring
    await toggleMonthLock("2026-12", "cls-sem-3-ba-general", "HOD", testDb);
    await expect(
      setAttendanceSessionArchived(coreSaved.session.id, true, "HOD", testDb)
    ).rejects.toThrow(/locked/i);
  });
});

describe("Copy Previous Period Ranking, Monthly Scoping, and Leave Notes", () => {
  it("ranks exact same subject and full roster coverage ahead of a partial elective", () => {
    const sample = buildSampleDataset("2026-12-14");
    const targetDate = "2026-12-14";
    const classStudents = sample.students
      .filter((s) => s.class_id === "cls-sem-3-ba-general" && !s.is_archived)
      .map((s) => s.id);
    const baseSess = {
      date: targetDate,
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      faculty_name: "Prof",
      is_archived: false,
      created_at: "2026-12-14T08:00:00.000Z",
      updated_at: "2026-12-14T08:00:00.000Z",
      updated_by: "Prof",
    };

    const p1Core: AttendanceSessionRecord = {
      ...baseSess,
      id: "sess-p1-core",
      subject_id: "subj-eco-301",
      period_id: "per-1",
    };
    const p2Elective: AttendanceSessionRecord = {
      ...baseSess,
      id: "sess-p2-elec",
      subject_id: "subj-soc-303e",
      period_id: "per-2",
      updated_at: "2026-12-14T10:00:00.000Z",
    };
    const recMap = new Map<string, AttendanceRecord[]>([
      [
        p1Core.id,
        classStudents.map((sid) => ({
          id: `${p1Core.id}__${sid}`,
          session_id: p1Core.id,
          student_id: sid,
          status: sid === classStudents[0] ? "A" : "P",
          updated_at: p1Core.updated_at,
          updated_by: "Prof",
        })),
      ],
      [
        p2Elective.id,
        classStudents.slice(0, 3).map((sid) => ({
          id: `${p2Elective.id}__${sid}`,
          session_id: p2Elective.id,
          student_id: sid,
          status: "P",
          updated_at: p2Elective.updated_at,
          updated_by: "Prof",
        })),
      ],
    ]);

    // P3 full-class History prefers P1 full-coverage Economics over closer P2 3-student elective
    const fullPick = rankCopyPreviousPeriodCandidate({
      targetDate,
      targetClassId: "cls-sem-3-ba-general",
      targetSubjectId: "subj-his-302",
      targetPeriod: { id: "per-3", sort_order: 3 },
      effectiveStudentIds: classStudents,
      sameDaySessions: [p1Core, p2Elective],
      periods: sample.periods,
      subjects: sample.subjects,
      recordsBySessionId: recMap,
    });
    expect(fullPick?.session.id).toBe(p1Core.id);
    expect(fullPick?.isPartialCoverage).toBe(false);

    // If only partial elective exists, it reports isPartialCoverage = true accurately
    const partialPick = rankCopyPreviousPeriodCandidate({
      targetDate,
      targetClassId: "cls-sem-3-ba-general",
      targetSubjectId: "subj-his-302",
      targetPeriod: { id: "per-3", sort_order: 3 },
      effectiveStudentIds: classStudents,
      sameDaySessions: [p2Elective],
      periods: sample.periods,
      subjects: sample.subjects,
      recordsBySessionId: recMap,
    });
    expect(partialPick?.isPartialCoverage).toBe(true);
    expect(partialPick?.matchedCount).toBe(3);
    expect(partialPick?.totalEffective).toBe(classStudents.length);
  });

  it("separates Core vs Custom in Monthly Consolidation, populates bySubject, and formats 0 held as dash", () => {
    const sample = buildSampleDataset("2026-12-14");
    const clsId = "cls-sem-3-ba-general";
    const clsSessions = sample.attendance_sessions.filter((s) => s.class_id === clsId);
    const clsRecs = sample.attendance_records.filter((r) =>
      clsSessions.some((s) => s.id === r.session_id)
    );

    const allRows = buildMonthlyConsolidation({
      students: sample.students,
      classId: clsId,
      sessions: clsSessions,
      records: clsRecs,
      subjects: sample.subjects,
      enrollments: sample.subject_enrollments,
      paperScope: "all",
    });
    const coreRows = buildMonthlyConsolidation({
      students: sample.students,
      classId: clsId,
      sessions: clsSessions,
      records: clsRecs,
      subjects: sample.subjects,
      enrollments: sample.subject_enrollments,
      paperScope: "core",
    });
    const customRows = buildMonthlyConsolidation({
      students: sample.students,
      classId: clsId,
      sessions: clsSessions,
      records: clsRecs,
      subjects: sample.subjects,
      enrollments: sample.subject_enrollments,
      paperScope: "custom",
    });

    const firstStudentId = allRows[0]!.student.id;
    const allStu = allRows.find((r) => r.student.id === firstStudentId)!;
    const coreStu = coreRows.find((r) => r.student.id === firstStudentId)!;
    const customStu = customRows.find((r) => r.student.id === firstStudentId)!;

    expect(allStu.held).toBe(coreStu.held + customStu.held);
    expect(allStu.coreSummary?.held).toBe(coreStu.held);
    expect(allStu.customSummary?.held).toBe(customStu.held);
    expect((allStu.bySubject?.length ?? 0)).toBeGreaterThanOrEqual(2);
    expect(formatPercentageOrDash({ held: 0, percentage: 0 })).toBe("—");
    expect(formatPercentageOrDash({ held: 4, percentage: 75 })).toBe("75.0%");
  });

  it("preserves Leave notes and semester disambiguation across Absentees Report, WhatsApp, and PDF", () => {
    const sample = buildSampleDataset("2026-12-14");
    const targetSession = sample.attendance_sessions.find(
      (s) => s.class_id === "cls-sem-3-ba-general"
    )!;
    const leaveStudent = sample.students.find((s) => s.id === "stu-112A003")!;
    const absentStudent = sample.students.find((s) => s.id === "stu-112A004")!;
    const recs: AttendanceRecord[] = [
      {
        id: "r-abs",
        session_id: targetSession.id,
        student_id: absentStudent.id,
        status: "A",
        updated_at: targetSession.updated_at,
        updated_by: "Prof",
      },
      {
        id: "r-lv",
        session_id: targetSession.id,
        student_id: leaveStudent.id,
        status: "L",
        note: "NSS/NCC Camp",
        updated_at: targetSession.updated_at,
        updated_by: "Prof",
      },
    ];

    const report = buildDailyAbsenteesReport({
      mode: "class",
      sessions: [targetSession],
      records: recs,
      students: sample.students,
      classes: sample.classes,
      subjects: sample.subjects,
      periods: sample.periods,
      semesters: sample.semesters,
      includeSemesterInClassLabel: true,
    });

    expect(report.absentItems[0]?.classLabel).toBe("Sem III • B.A General");
    expect(report.leaveItems[0]?.leaveNotes).toEqual(["NSS/NCC Camp"]);

    const wa = formatWhatsAppAbsenteesText({
      date: targetSession.date,
      collegeName: DEFAULT_INSTITUTION_SETTINGS.college_name,
      departmentName: "Arts",
      scopeLabel: "All Classes",
      absentList: report.absentItems,
      leaveList: report.leaveItems,
    });
    expect(wa).toContain("Sem III • B.A General");
    expect(wa).toContain("NSS/NCC Camp");

    const pdfDef = buildDailyAbsenteesDocDef({
      date: targetSession.date,
      mode: "class",
      scopeLabel: "All Classes",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      absentItems: report.absentItems,
      leaveItems: report.leaveItems,
    });
    expect(JSON.stringify(pdfDef)).toContain("NSS/NCC Camp");
  });
});

describe("Student Enrollment Move Policy, Timetable Slots, Reordering & Month Lock Permissions", () => {
  it("applies enrollmentPolicy when moving students across semesters vs within same semester", async () => {
    const testDb = createTempDb("stu_move");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    const enrolled = await testDb.subject_enrollments
      .where("subject_id")
      .equals("subj-soc-303e")
      .toArray();
    const stuId = enrolled.find((e) => !e.is_archived)!.student_id;
    const student = (await testDb.students.get(stuId))!;

    // Within same semester: add sibling class and move with default ("keep")
    const siblingClass = await upsertClass(
      {
        semester_id: "sem-3",
        name: "B.A History Hons",
        faculty_name: "Admin",
      },
      testDb
    );
    await updateStudent(
      {
        id: student.id,
        roll_no: student.roll_no,
        name: student.name,
        class_id: siblingClass.id,
        faculty_name: "Admin",
      },
      testDb
    );
    const sameSemEnr = await testDb.subject_enrollments.get(
      makeDeterministicEnrollmentId("subj-soc-303e", student.id)
    );
    expect(sameSemEnr?.is_archived).toBe(false);

    // Cross-semester move defaults to archiving old class enrollments while keeping attendance history
    const priorHistoryCount = await testDb.attendance_records
      .where("student_id")
      .equals(student.id)
      .count();
    await updateStudent(
      {
        id: student.id,
        roll_no: student.roll_no,
        name: student.name,
        class_id: "cls-sem-5-pol-sci-hons",
        faculty_name: "Admin",
      },
      testDb
    );
    const crossSemEnr = await testDb.subject_enrollments.get(
      makeDeterministicEnrollmentId("subj-soc-303e", student.id)
    );
    expect(crossSemEnr?.is_archived).toBe(true);
    expect(
      await testDb.attendance_records.where("student_id").equals(student.id).count()
    ).toBe(priorHistoryCount);
  });

  it("enforces timetable slot integrity, rejects edit-time collision onto existing deterministic slot, and allows parallel electives", async () => {
    const testDb = createTempDb("timetable");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    // Create two disjoint custom electives
    const elec1 = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "SEC Typing",
        code: "SEC-1",
        paper_type: "sec",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001"],
        faculty_name: "Prof 1",
      },
      testDb
    );
    const elec2 = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "SEC Craft",
        code: "SEC-2",
        paper_type: "sec",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A002"],
        faculty_name: "Prof 2",
      },
      testDb
    );

    // Cross-semester mismatch rejected
    await expect(
      upsertTimetableSlot(
        {
          day_of_week: 6,
          semester_id: "sem-5",
          class_id: "cls-sem-3-ba-general",
          subject_id: "subj-eco-301",
          period_id: "per-4",
          actor_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/does not belong/i);

    // Whole-class slot on Saturday P4
    await upsertTimetableSlot(
      {
        day_of_week: 6,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-eco-301",
        period_id: "per-4",
        actor_name: "Admin",
      },
      testDb
    );

    // Double-booking Saturday P4 with another whole-class subject rejected
    await expect(
      upsertTimetableSlot(
        {
          day_of_week: 6,
          semester_id: "sem-3",
          class_id: "cls-sem-3-ba-general",
          subject_id: "subj-his-302",
          period_id: "per-4",
          actor_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/conflict/i);

    // Parallel custom electives on Saturday P5 succeed
    const s1 = await upsertTimetableSlot(
      {
        day_of_week: 6,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: elec1.id,
        period_id: "per-5",
        actor_name: "Admin",
      },
      testDb
    );
    const s2 = await upsertTimetableSlot(
      {
        day_of_week: 6,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: elec2.id,
        period_id: "per-5",
        actor_name: "Admin",
      },
      testDb
    );
    expect(s1.id).not.toBe(s2.id);

    // Editing s1 to collide with s2's exact deterministic slot MUST be rejected
    await expect(
      upsertTimetableSlot(
        {
          id: s1.id,
          day_of_week: 6,
          semester_id: "sem-3",
          class_id: "cls-sem-3-ba-general",
          subject_id: elec2.id,
          period_id: "per-5",
          actor_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/conflict/i);
  });

  it("preserves subset sort_order slots in reorderMasterItems", async () => {
    const testDb = createTempDb("reorder_subset");
    await upsertSemester({ id: "s1", name: "Sem I", faculty_name: "Admin" }, testDb);
    await upsertSemester({ id: "s2", name: "Sem II", faculty_name: "Admin" }, testDb);
    const c1 = await upsertClass({ id: "c1", semester_id: "s1", name: "A", faculty_name: "Admin" }, testDb);
    const c2 = await upsertClass({ id: "c2", semester_id: "s2", name: "B", faculty_name: "Admin" }, testDb);
    const c3 = await upsertClass({ id: "c3", semester_id: "s2", name: "C", faculty_name: "Admin" }, testDb);
    expect(c1.sort_order).toBe(1);
    expect(c2.sort_order).toBe(2);
    expect(c3.sort_order).toBe(3);

    // Reordering only Sem II classes preserves slots [2, 3] instead of resetting to [1, 2]
    await reorderMasterItems("classes", [c3.id, c2.id], "Admin", testDb);
    expect((await testDb.classes.get(c1.id))?.sort_order).toBe(1);
    expect((await testDb.classes.get(c3.id))?.sort_order).toBe(2);
    expect((await testDb.classes.get(c2.id))?.sort_order).toBe(3);
  });

  it("enforces month unlock permissions when enforceUnlockPermission is true", async () => {
    const testDb = createTempDb("month_lock_perm");
    await toggleMonthLock("2026-12", "cls-1", "Dr. Locker", testDb, {
      actorRole: "faculty",
      enforceUnlockPermission: true,
    });

    // Different plain faculty cannot unlock
    await expect(
      toggleMonthLock("2026-12", "cls-1", "Prof. Other", testDb, {
        actorRole: "faculty",
        enforceUnlockPermission: true,
      })
    ).rejects.toThrow(/Only Dr\. Locker, an HOD, or an Admin can unlock/i);

    // HOD can unlock
    const unlockedByHod = await toggleMonthLock("2026-12", "cls-1", "Dr. HOD", testDb, {
      actorRole: "hod",
      enforceUnlockPermission: true,
    });
    expect(unlockedByHod.is_locked).toBe(false);

    // Re-lock and verify same faculty locker can unlock
    await toggleMonthLock("2026-12", "cls-1", "Prof. Same", testDb, {
      actorRole: "faculty",
      enforceUnlockPermission: true,
    });
    const unlockedBySame = await toggleMonthLock("2026-12", "cls-1", "Prof. Same", testDb, {
      actorRole: "faculty",
      enforceUnlockPermission: true,
    });
    expect(unlockedBySame.is_locked).toBe(false);
  });
});

describe("Backups, Tombstone Cleanup, and Optional Migration Sync Tolerance", () => {
  it("imports legacy schema_version 1 backup, synthesizes enrollments, and never enqueues tombstoned students", async () => {
    const sample = buildSampleDataset("2026-12-14");
    const tombstoned = sample.students[0]!;
    const v1Payload = {
      schema_version: 1,
      exported_at: "2026-12-14T00:00:00.000Z",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      data: {
        semesters: sample.semesters,
        classes: sample.classes,
        subjects: sample.subjects.map((s) => ({
          ...s,
          elective_student_ids: s.is_elective
            ? [tombstoned.id, "stu-112A002"]
            : [],
        })),
        periods: sample.periods,
        students: sample.students,
        attendance_sessions: sample.attendance_sessions,
        attendance_records: sample.attendance_records,
        locked_months: [],
        deletion_tombstones: [
          {
            id: `students__${tombstoned.id}`,
            table_name: "students",
            record_id: tombstoned.id,
            deleted_by: "Admin",
            deleted_at: "2026-12-14T01:00:00.000Z",
          },
        ],
      },
    };

    const dstDb = createTempDb("v1_restore");
    await importFullBackupJson(JSON.stringify(v1Payload), dstDb);

    expect(await dstDb.students.get(tombstoned.id)).toBeUndefined();
    const queuedStudents = await dstDb.sync_queue
      .where("table_name")
      .equals("students")
      .toArray();
    expect(queuedStudents.some((q) => q.record_id === tombstoned.id)).toBe(false);
    expect(queuedStudents).toHaveLength(sample.students.length - 1);

    const synthesized = await dstDb.subject_enrollments.toArray();
    expect(synthesized.map((e) => e.student_id)).toEqual(["stu-112A002"]);
  });

  it("cleans up subject_enrollments on local permanent delete and incoming remote student tombstones", async () => {
    const testDb = createTempDb("tombstone_enr");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    const mistake = await addStudent(
      {
        class_id: "cls-sem-3-ba-general",
        roll_no: "ERR-01",
        name: "Temp Mistake",
        faculty_name: "Admin",
      },
      testDb
    );
    const enrId = makeDeterministicEnrollmentId("subj-soc-303e", mistake.id);
    await testDb.subject_enrollments.put({
      id: enrId,
      subject_id: "subj-soc-303e",
      student_id: mistake.id,
      is_archived: false,
      created_at: "2026-12-14T00:00:00.000Z",
      updated_at: "2026-12-14T00:00:00.000Z",
      updated_by: "Admin",
    });

    await setStudentArchived(mistake.id, true, "Admin", testDb);
    await testDb.sync_queue.put({
      id: "sync-mistake-payload-only",
      table_name: "subject_enrollments",
      record_id: "enr__other__legacy",
      operation: "upsert",
      payload: { id: "enr__other__legacy", student_id: mistake.id },
      status: "pending",
      created_at: "2026-12-14T00:01:00.000Z",
    });
    await permanentlyDeleteArchivedStudentLocal(
      {
        studentId: mistake.id,
        confirmName: "Temp Mistake",
        deletedBy: "Admin",
      },
      testDb
    );
    expect(await testDb.subject_enrollments.get(enrId)).toBeUndefined();
    expect(await testDb.sync_queue.get("sync-mistake-payload-only")).toBeUndefined();

    // Remote tombstone removes enrollment even if student row was never stored locally,
    // and blocks later remote enrollment snapshot from resurrecting it.
    const remoteGhostId = "stu-ghost-remote";
    const ghostEnrId = makeDeterministicEnrollmentId("subj-soc-303e", remoteGhostId);
    await testDb.subject_enrollments.put({
      id: ghostEnrId,
      subject_id: "subj-soc-303e",
      student_id: remoteGhostId,
      is_archived: false,
      created_at: "2026-12-14T00:00:00.000Z",
      updated_at: "2026-12-14T00:00:00.000Z",
      updated_by: "Remote",
    });
    await testDb.sync_queue.put({
      id: "sync-ghost-enr",
      table_name: "subject_enrollments",
      record_id: ghostEnrId,
      operation: "upsert",
      payload: { id: ghostEnrId },
      status: "pending",
      created_at: "2026-12-14T00:01:00.000Z",
    });

    await applyRemoteSyncSnapshot(
      {
        deletion_tombstones: [
          {
            id: `students__${remoteGhostId}`,
            table_name: "students",
            record_id: remoteGhostId,
            deleted_by: "Admin",
            deleted_at: "2026-12-14T02:00:00.000Z",
          },
        ],
        subject_enrollments: [
          {
            id: ghostEnrId,
            subject_id: "subj-soc-303e",
            student_id: remoteGhostId,
            is_archived: false,
            created_at: "2026-12-14T00:00:00.000Z",
            updated_at: "2026-12-14T03:00:00.000Z",
            updated_by: "StaleDevice",
          },
        ],
      },
      testDb
    );

    expect(await testDb.subject_enrollments.get(ghostEnrId)).toBeUndefined();
    expect(await testDb.sync_queue.get("sync-ghost-enr")).toBeUndefined();
  });

  it("pullFromSupabase gracefully skips missing optional redesign tables (PGRST205 / 42P01)", async () => {
    const syncDb = createTempDb("opt_tables");
    const mockClient = {
      from: (table: string) => {
        const chain = {
          select: () => chain,
          order: () => chain,
          range: () => chain,
          gte: () => chain,
          then: (
            resolve: (val: {
              data: unknown[];
              error: { code?: string; message: string } | null;
            }) => void
          ) => {
            if (table === "subject_enrollments") {
              resolve({
                data: [],
                error: { code: "PGRST205", message: "Table not in schema cache" },
              });
              return;
            }
            if (table === "timetable_slots") {
              resolve({
                data: [],
                error: { code: "42P01", message: "relation does not exist" },
              });
              return;
            }
            resolve({ data: [], error: null });
          },
        };
        return chain;
      },
    } as unknown as SupabaseClient;

    const result = await pullFromSupabase(mockClient, { database: syncDb });
    expect(result.appliedCount).toBe(0);
  });

  it("scrubs tombstoned IDs from subjects.elective_student_ids on backup import so emptied rosters never resurrect", async () => {
    const sample = buildSampleDataset("2026-12-14");
    const onlyVictim = "stu-112A001";
    const v1OnlyVictim = {
      schema_version: 1,
      exported_at: "2026-12-14T00:00:00.000Z",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      data: {
        semesters: sample.semesters,
        classes: sample.classes.map((c) => ({
          ...c,
          stream: "" as unknown as "general", // legacy/Postgres empty default
        })),
        subjects: sample.subjects.map((s) =>
          s.id === "subj-soc-303e"
            ? { ...s, elective_student_ids: [onlyVictim, onlyVictim] }
            : s
        ),
        periods: sample.periods,
        students: sample.students,
        attendance_sessions: sample.attendance_sessions,
        attendance_records: sample.attendance_records,
        locked_months: [],
        deletion_tombstones: [
          {
            id: `students__${onlyVictim}`,
            table_name: "students",
            record_id: onlyVictim,
            deleted_by: "Admin",
            deleted_at: "2026-12-14T01:00:00.000Z",
          },
        ],
      },
    };

    const dstDb = createTempDb("v1_only_victim");
    await importFullBackupJson(JSON.stringify(v1OnlyVictim), dstDb);

    const subj = (await dstDb.subjects.get("subj-soc-303e"))!;
    expect(subj.elective_student_ids).toEqual([]);
    const enrs = await dstDb.subject_enrollments.toArray();
    expect(resolveEnrolledStudentIdsForSubject(subj, enrs)).toEqual([]);

    // Empty stream "" from legacy/Postgres payload is properly inferred
    const hons = await dstDb.classes.get("cls-sem-5-pol-sci-hons");
    expect(hons?.stream).toBe("honours");
  });

  it("purges queued enrollment upserts by payload.student_id and scrubs remote subjects legacy mirror on tombstones", async () => {
    const testDb = createTempDb("remote_tomb_scrub");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    const ghostId = "stu-ghost-payload";
    const ghostEnrId = makeDeterministicEnrollmentId("subj-soc-303e", ghostId);
    // Queue entry exists even though no local subject_enrollments row exists yet
    await testDb.sync_queue.put({
      id: "sync-ghost-no-row",
      table_name: "subject_enrollments",
      record_id: ghostEnrId,
      operation: "upsert",
      payload: { id: ghostEnrId, subject_id: "subj-soc-303e", student_id: ghostId },
      status: "pending",
      created_at: "2026-12-14T00:01:00.000Z",
    });

    const applied = await applyRemoteSyncSnapshot(
      {
        deletion_tombstones: [
          {
            id: `students__${ghostId}`,
            table_name: "students",
            record_id: ghostId,
            deleted_by: "Admin",
            deleted_at: "2026-12-14T02:00:00.000Z",
          },
        ],
        subjects: [
          {
            ...(await testDb.subjects.get("subj-soc-303e"))!,
            elective_student_ids: [ghostId, "stu-112A001"],
            updated_at: "2099-01-01T00:00:00.000Z",
          },
        ],
      },
      testDb
    );

    expect(applied).toBeGreaterThan(0);
    expect(await testDb.sync_queue.get("sync-ghost-no-row")).toBeUndefined();
    const updatedSubj = await testDb.subjects.get("subj-soc-303e");
    expect(updatedSubj?.elective_student_ids).toEqual(["stu-112A001"]);
  });

  it("enforces owner UUID clearing, subject move guard, timetable overlap/key-move/restore checks, AEC/VAC scoping, empty unlock guard, and atomic quick-enroll", async () => {
    const testDb = createTempDb("audit_fixes");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    // 1. Blank actor name cannot bypass month unlock permission
    await toggleMonthLock("2026-11", "cls-sem-3-ba-general", "Dr. Locker", testDb, {
      actorRole: "faculty",
      enforceUnlockPermission: true,
    });
    await expect(
      toggleMonthLock("2026-11", "cls-sem-3-ba-general", "   ", testDb, {
        actorRole: "faculty",
        enforceUnlockPermission: true,
      })
    ).rejects.toThrow(/Only Dr\. Locker/i);

    // 2. Owner UUID is cleared when faculty name changes or is blanked, preserved when unchanged
    const owned = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "AEC English",
        code: "AEC-301",
        paper_type: "aec",
        enrollment_mode: "class",
        assigned_faculty_name: "Dr. A",
        assigned_faculty_user_id: "uuid-a",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Dr. A",
      },
      testDb
    );
    const sameOwner = await upsertSubject(
      {
        id: owned.id,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "AEC English II",
        code: "AEC-301",
        paper_type: "aec",
        enrollment_mode: "class",
        assigned_faculty_name: "Dr. A",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Admin",
      },
      testDb
    );
    expect(sameOwner.assigned_faculty_user_id).toBe("uuid-a");

    const reassigned = await upsertSubject(
      {
        id: owned.id,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "AEC English II",
        code: "AEC-301",
        paper_type: "aec",
        enrollment_mode: "class",
        assigned_faculty_name: "Prof. B",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Admin",
      },
      testDb
    );
    expect(reassigned.assigned_faculty_user_id).toBeUndefined();

    // 3. Whole-class AEC paper stays in core/whole-class monthly scope, not custom/elective
    const aecDate = "2026-12-22";
    const aecSess = await saveAttendanceRegister(
      {
        date: aecDate,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: owned.id,
        period_id: "per-4",
        faculty_name: "Prof. B",
        entries: [{ student_id: "stu-112A001", status: "P" }],
      },
      testDb
    );
    const coreScoped = buildMonthlyConsolidation({
      students: await testDb.students.toArray(),
      classId: "cls-sem-3-ba-general",
      sessions: [aecSess.session],
      records: await testDb.attendance_records.where("session_id").equals(aecSess.session.id).toArray(),
      subjects: await testDb.subjects.toArray(),
      enrollments: await testDb.subject_enrollments.toArray(),
      paperScope: "core",
    });
    expect(coreScoped.find((r) => r.student.id === "stu-112A001")?.held).toBe(1);

    const customScoped = buildMonthlyConsolidation({
      students: await testDb.students.toArray(),
      classId: "cls-sem-3-ba-general",
      sessions: [aecSess.session],
      records: await testDb.attendance_records.where("session_id").equals(aecSess.session.id).toArray(),
      subjects: await testDb.subjects.toArray(),
      enrollments: await testDb.subject_enrollments.toArray(),
      paperScope: "custom",
    });
    expect(customScoped.find((r) => r.student.id === "stu-112A001")?.held).toBe(0);

    // 4. Cannot move a subject that already has saved sessions to another class
    await expect(
      upsertSubject(
        {
          id: owned.id,
          semester_id: "sem-5",
          class_id: "cls-sem-5-pol-sci-hons",
          name: "AEC English II",
          is_elective: false,
          elective_student_ids: [],
          faculty_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/saved attendance session/i);

    // 4b. Moving an UNUSED subject (0 sessions) moves its active timetable slot canonically (and rejects target slot conflict)
    const unusedSubj = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Unused VAC",
        code: "VAC-301",
        paper_type: "vac",
        enrollment_mode: "class",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Admin",
      },
      testDb
    );
    const unusedSlot = await upsertTimetableSlot(
      {
        day_of_week: 6,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: unusedSubj.id,
        period_id: "per-4",
        actor_name: "Admin",
      },
      testDb
    );
    await upsertSubject(
      {
        id: unusedSubj.id,
        semester_id: "sem-5",
        class_id: "cls-sem-5-pol-sci-hons",
        name: "Unused VAC",
        code: "VAC-301",
        paper_type: "vac",
        enrollment_mode: "class",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Admin",
      },
      testDb
    );
    expect((await testDb.timetable_slots.get(unusedSlot.id))?.is_archived).toBe(true);
    const movedUnusedId = makeDeterministicTimetableSlotId(
      6,
      "per-4",
      "cls-sem-5-pol-sci-hons",
      unusedSubj.id
    );
    expect((await testDb.timetable_slots.get(movedUnusedId))?.is_archived).toBe(false);

    // 5. Timetable overlapping custom electives blocked, key move archives old ID & uses canonical ID, restore checks conflicts
    const customOverlapA = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Minor X",
        paper_type: "minor",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001", "stu-112A002"],
        faculty_name: "Prof X",
      },
      testDb
    );
    const customOverlapB = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Minor Y",
        paper_type: "minor",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A002", "stu-112A003"],
        faculty_name: "Prof Y",
      },
      testDb
    );

    // 5b. Restoring a zero-record archived custom session still checks enrollment-based overlap
    const zeroSessA: AttendanceSessionRecord = {
      id: makeDeterministicSessionId("2026-12-23", "cls-sem-3-ba-general", customOverlapA.id, "per-3"),
      date: "2026-12-23",
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      subject_id: customOverlapA.id,
      period_id: "per-3",
      faculty_name: "Prof X",
      is_archived: true,
      created_at: "2026-12-23T00:00:00.000Z",
      updated_at: "2026-12-23T00:00:00.000Z",
      updated_by: "Prof X",
    };
    await testDb.attendance_sessions.put(zeroSessA);
    await saveAttendanceRegister(
      {
        date: "2026-12-23",
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: customOverlapB.id,
        period_id: "per-3",
        faculty_name: "Prof Y",
        entries: [{ student_id: "stu-112A002", status: "P" }],
      },
      testDb
    );
    await expect(
      setAttendanceSessionArchived(zeroSessA.id, false, "Prof X", testDb)
    ).rejects.toThrow(/already marked|overlap|conflict/i);
    const slotA = await upsertTimetableSlot(
      {
        day_of_week: 6,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: customOverlapA.id,
        period_id: "per-4",
        faculty_name: "Dr. A",
        faculty_user_id: "uuid-a",
        actor_name: "Admin",
      },
      testDb
    );
    await expect(
      upsertTimetableSlot(
        {
          day_of_week: 6,
          semester_id: "sem-3",
          class_id: "cls-sem-3-ba-general",
          subject_id: customOverlapB.id,
          period_id: "per-4",
          actor_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/already scheduled/i);

    // Move slotA from per-4 -> per-5 and reassign faculty -> old archived, new canonical ID, UUID cleared
    const movedSlot = await upsertTimetableSlot(
      {
        id: slotA.id,
        day_of_week: 6,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: customOverlapA.id,
        period_id: "per-5",
        faculty_name: "Prof. Z",
        actor_name: "Admin",
      },
      testDb
    );
    expect(movedSlot.id).toBe(
      makeDeterministicTimetableSlotId(6, "per-5", "cls-sem-3-ba-general", customOverlapA.id)
    );
    expect(movedSlot.faculty_user_id).toBeUndefined();
    expect((await testDb.timetable_slots.get(slotA.id))?.is_archived).toBe(true);

    // Put slotB on per-4 while slotA is archived; restoring slotA MUST reject conflict
    await upsertTimetableSlot(
      {
        day_of_week: 6,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: customOverlapB.id,
        period_id: "per-4",
        actor_name: "Admin",
      },
      testDb
    );
    await expect(
      setTimetableSlotArchived(slotA.id, false, "Admin", testDb)
    ).rejects.toThrow(/cannot restore timetable slot/i);

    // 6. addStudent with enroll_subject_id preserves legacy elective members when zero normalized rows exist
    const legacyCustomId = "subj-legacy-only";
    await testDb.subjects.put({
      id: legacyCustomId,
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      name: "Legacy Only Elec",
      code: "LEG-1",
      paper_type: "elective",
      enrollment_mode: "custom",
      is_elective: true,
      elective_student_ids: ["stu-112A001"],
      sort_order: 99,
      is_archived: false,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
      updated_by: "Legacy",
    });
    const quickStu = await addStudent(
      {
        class_id: "cls-sem-3-ba-general",
        roll_no: "112A099",
        name: "Quick Enrolled",
        faculty_name: "Prof",
        enroll_subject_id: legacyCustomId,
      },
      testDb
    );
    const updatedLegacy = (await testDb.subjects.get(legacyCustomId))!;
    const legacyRows = await testDb.subject_enrollments
      .where("subject_id")
      .equals(legacyCustomId)
      .toArray();
    expect(resolveEnrolledStudentIdsForSubject(updatedLegacy, legacyRows).sort()).toEqual(
      ["stu-112A001", quickStu.id].sort()
    );

    // 7. Monthly PDF with 0 held shows dash & "No Sessions" and updated Core & Whole-Class label
    const zeroRow = {
      student: quickStu,
      held: 0,
      present: 0,
      absent: 0,
      leave: 0,
      attended: 0,
      percentage: 0,
      isShortage: false,
      bySessionId: {},
    };
    const monthlyDoc = buildMonthlyStatementDocDef({
      month: "2026-12",
      mode: "class-wise",
      paperScope: "core",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: "Sem III",
      className: "B.A General",
      isLocked: false,
      rows: [zeroRow],
      sessions: [],
    });
    const monthlyJson = JSON.stringify(monthlyDoc);
    expect(monthlyJson).toContain("Core & Whole-Class Papers");
    expect(monthlyJson).toContain("No Sessions");
    expect(monthlyJson).not.toContain("All >= 75%");
    expect(monthlyJson).not.toContain("0.0%");
  });
});

describe("Global Month Lock Precedence, Cross-Class Monthly Subjects, and Bulk Cohort Promotion", () => {
  it("prioritizes global ALL lock over class-specific lock in isMonthLocked", async () => {
    const testDb = createTempDb("lock_precedence");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    expect(await isMonthLocked("2026-12-14", "cls-sem-3-ba-general", testDb)).toBeNull();

    // Only class-specific lock active
    await toggleMonthLock("2026-12", "cls-sem-3-ba-general", "Prof. Class", testDb);
    const classOnly = await isMonthLocked("2026-12-14", "cls-sem-3-ba-general", testDb);
    expect(classOnly?.class_id).toBe("cls-sem-3-ba-general");
    expect(classOnly?.locked_by).toBe("Prof. Class");

    // Both class-specific and global ALL lock active -> global ALL MUST win
    await toggleMonthLock("2026-12", "ALL", "Dr. Principal", testDb);
    const bothLocked = await isMonthLocked("2026-12-14", "cls-sem-3-ba-general", testDb);
    expect(bothLocked?.class_id).toBe("ALL");
    expect(bothLocked?.locked_by).toBe("Dr. Principal");

    // Unlocking class-specific still stays globally locked
    await toggleMonthLock("2026-12", "cls-sem-3-ba-general", "Prof. Class", testDb);
    const globalAfterClassUnlock = await isMonthLocked(
      "2026-12-14",
      "cls-sem-3-ba-general",
      testDb
    );
    expect(globalAfterClassUnlock?.class_id).toBe("ALL");

    // Re-lock class, then unlock global -> falls back to class-specific lock
    await toggleMonthLock("2026-12", "cls-sem-3-ba-general", "Prof. Class", testDb);
    await toggleMonthLock("2026-12", "ALL", "Dr. Principal", testDb);
    const fallbackClass = await isMonthLocked("2026-12-14", "cls-sem-3-ba-general", testDb);
    expect(fallbackClass?.class_id).toBe("cls-sem-3-ba-general");
    expect(fallbackClass?.locked_by).toBe("Prof. Class");

    // Unlock class -> null
    await toggleMonthLock("2026-12", "cls-sem-3-ba-general", "Prof. Class", testDb);
    expect(await isMonthLocked("2026-12-14", "cls-sem-3-ba-general", testDb)).toBeNull();
  });

  it("resolves participating cross-class custom subjects (with host class labels) for Subject-wise monthly dropdown", () => {
    const now = "2026-12-14T08:00:00.000Z";
    const semesters = [
      { id: "sem-3", name: "Sem III", sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
      { id: "sem-5", name: "Sem V", sort_order: 2, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
    ];
    const classes = [
      { id: "cls-his-3", semester_id: "sem-3", name: "History (Hons)", sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
      { id: "cls-eng-3", semester_id: "sem-3", name: "English (Hons)", sort_order: 2, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
      { id: "cls-pol-5", semester_id: "sem-5", name: "Political Science (Hons)", sort_order: 3, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
    ];
    const students = [
      { id: "stu-h1", class_id: "cls-his-3", is_archived: false },
      { id: "stu-e1", class_id: "cls-eng-3", is_archived: false },
      { id: "stu-h-arch", class_id: "cls-his-3", is_archived: true },
    ];
    const baseSubj = {
      code: "",
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Sys",
      elective_student_ids: [] as string[],
    };
    const subjects: SubjectRecord[] = [
      { ...baseSubj, id: "s-his-core", semester_id: "sem-3", class_id: "cls-his-3", name: "Ancient History", paper_type: "core", enrollment_mode: "class", is_elective: false, sort_order: 1 },
      { ...baseSubj, id: "s-eng-core", semester_id: "sem-3", class_id: "cls-eng-3", name: "British Poetry", paper_type: "core", enrollment_mode: "class", is_elective: false, sort_order: 1 },
      { ...baseSubj, id: "s-eng-mdc", semester_id: "sem-3", class_id: "cls-eng-3", name: "Creative Writing", paper_type: "mdc", enrollment_mode: "custom", is_elective: true, sort_order: 2 },
      { ...baseSubj, id: "s-eng-legacy", semester_id: "sem-3", class_id: "cls-eng-3", name: "Legacy Elective", paper_type: "elective", enrollment_mode: "custom", is_elective: true, elective_student_ids: ["stu-h1"], sort_order: 3 },
      { ...baseSubj, id: "s-eng-unrelated", semester_id: "sem-3", class_id: "cls-eng-3", name: "Unrelated Paper", paper_type: "minor", enrollment_mode: "custom", is_elective: true, sort_order: 4 },
      { ...baseSubj, id: "s-pol-hist", semester_id: "sem-5", class_id: "cls-pol-5", name: "Cross-Sem Paper", paper_type: "sec", enrollment_mode: "custom", is_elective: true, sort_order: 1 },
      { ...baseSubj, id: "s-eng-arch", semester_id: "sem-3", class_id: "cls-eng-3", name: "Archived Custom", paper_type: "mdc", enrollment_mode: "custom", is_elective: true, is_archived: true, sort_order: 5 },
    ];
    const enrollments: SubjectEnrollmentRecord[] = [
      { id: "enr-1", subject_id: "s-eng-mdc", student_id: "stu-h1", is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
      { id: "enr-2", subject_id: "s-eng-unrelated", student_id: "stu-e1", is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
      { id: "enr-3", subject_id: "s-eng-arch", student_id: "stu-h1", is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
    ];

    const resolved = resolveSubjectsForClassMonthly({
      classId: "cls-his-3",
      subjects,
      classes,
      semesters,
      students,
      enrollments,
      extraSubjectIds: new Set(["s-pol-hist", "s-eng-core", "s-eng-arch"]),
    });

    // Home core first, then same-sem cross-class custom (without sem prefix), then cross-sem custom (with sem prefix)
    // Whole-class s-eng-core, unrelated s-eng-unrelated, and archived s-eng-arch MUST be excluded.
    expect(
      resolved.map((opt) => ({
        id: opt.subject.id,
        isCrossClass: opt.isCrossClass,
        hostClassLabel: opt.hostClassLabel,
      }))
    ).toEqual([
      { id: "s-his-core", isCrossClass: false, hostClassLabel: undefined },
      { id: "s-eng-mdc", isCrossClass: true, hostClassLabel: "English (Hons)" },
      { id: "s-eng-legacy", isCrossClass: true, hostClassLabel: "English (Hons)" },
      { id: "s-pol-hist", isCrossClass: true, hostClassLabel: "Sem V • Political Science (Hons)" },
    ]);
  });

  it("bulkPromoteStudents validates targets, skips roll conflicts atomically, respects keep vs archive_old_class, and queues sync entries", async () => {
    const testDb = createTempDb("bulk_promote");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    const sem4 = await upsertSemester({ name: "Sem IV", faculty_name: "Admin" }, testDb);
    const cls4Ba = await upsertClass(
      {
        semester_id: sem4.id,
        name: "B.A General",
        faculty_name: "Admin",
      },
      testDb
    );
    const cls3Alt = await upsertClass(
      {
        semester_id: "sem-3",
        name: "History (Hons)",
        faculty_name: "Admin",
      },
      testDb
    );
    const archivedCls = await upsertClass(
      {
        semester_id: sem4.id,
        name: "Archived Target",
        faculty_name: "Admin",
      },
      testDb
    );
    await testDb.classes.update(archivedCls.id, { is_archived: true });

    // Validation failures leave DB untouched
    await expect(
      bulkPromoteStudents(
        {
          studentIds: [],
          sourceClassId: "cls-sem-3-ba-general",
          targetSemesterId: sem4.id,
          targetClassId: cls4Ba.id,
          faculty_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/select at least one/i);

    await expect(
      bulkPromoteStudents(
        {
          studentIds: ["stu-112A001"],
          sourceClassId: "cls-sem-3-ba-general",
          targetSemesterId: "sem-3",
          targetClassId: "cls-sem-3-ba-general",
          faculty_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/different/i);

    await expect(
      bulkPromoteStudents(
        {
          studentIds: ["stu-112A001"],
          sourceClassId: "cls-sem-3-ba-general",
          targetSemesterId: "sem-3", // mismatch with cls4Ba (sem-4)
          targetClassId: cls4Ba.id,
          faculty_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/does not belong/i);

    await expect(
      bulkPromoteStudents(
        {
          studentIds: ["stu-112A001"],
          sourceClassId: "cls-sem-3-ba-general",
          targetSemesterId: sem4.id,
          targetClassId: archivedCls.id,
          faculty_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/archived/i);

    // Seed target class with: active 112a002 (conflicts with 112A002) and archived 112A003 (must NOT conflict!)
    await addStudent(
      { class_id: cls4Ba.id, roll_no: " 112a002 ", name: "Existing Target", faculty_name: "Admin" },
      testDb
    );
    const archivedInTarget = await addStudent(
      { class_id: cls4Ba.id, roll_no: "112A003", name: "Old Archived", faculty_name: "Admin" },
      testDb
    );
    await setStudentArchived(archivedInTarget.id, true, "Admin", testDb);

    // Add a duplicate roll inside source class (simulating synced legacy collision)
    const now = "2026-12-14T09:00:00.000Z";
    await testDb.students.put({
      id: "stu-dup-src",
      class_id: "cls-sem-3-ba-general",
      roll_no: "112A001",
      name: "Duplicate Roll",
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Legacy",
    });

    // Add a cross-class custom paper in sem-3 (cls-sem-3-alt) and one already in sem-4 (cls-sem-4-ba-general)
    const crossSem3Subj = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: cls3Alt.id,
        name: "Sem3 Cross Paper",
        paper_type: "mdc",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001", "stu-112A002"],
        faculty_name: "Admin",
      },
      testDb
    );
    const targetSem4Subj = await upsertSubject(
      {
        semester_id: sem4.id,
        class_id: cls4Ba.id,
        name: "Sem4 Pre-Enrolled Paper",
        paper_type: "sec",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001"],
        faculty_name: "Admin",
      },
      testDb
    );

    // Clear sync_queue to verify exact atomic entries emitted by bulkPromoteStudents
    await testDb.sync_queue.clear();

    // 1. All-conflict call writes nothing and emits zero sync_queue entries
    const allConflictRes = await bulkPromoteStudents(
      {
        studentIds: ["stu-112A002"],
        sourceClassId: "cls-sem-3-ba-general",
        targetSemesterId: sem4.id,
        targetClassId: cls4Ba.id,
        faculty_name: "Dr. HOD",
      },
      testDb
    );
    expect(allConflictRes.moved).toHaveLength(0);
    expect(allConflictRes.conflicts).toHaveLength(1);
    expect(await testDb.sync_queue.count()).toBe(0);

    // 2. Cross-semester promote with default archive_old_class:
    //    - stu-112A001 (moves; old sem-3 home & cross enrollments archived; sem-4 kept)
    //    - stu-112A002 (conflicts with target 112a002 -> stays in sem-3 & stays enrolled!)
    //    - stu-112A003 (moves despite archived 112A003 in target)
    //    - stu-dup-src (conflicts with already-moved stu-112A001 roll -> skipped!)
    //    - stu-115B001 (belongs to another class -> skippedMissingOrArchived)
    //    - stu-missing (missing -> skippedMissingOrArchived)
    const promoteRes = await bulkPromoteStudents(
      {
        studentIds: [
          "stu-112A001",
          "stu-112A002",
          "stu-112A003",
          "stu-dup-src",
          "stu-115B001",
          "stu-missing",
        ],
        sourceClassId: "cls-sem-3-ba-general",
        targetSemesterId: sem4.id,
        targetClassId: cls4Ba.id,
        faculty_name: "Dr. HOD",
      },
      testDb
    );

    expect(promoteRes.moved.map((s) => s.id)).toEqual(["stu-112A001", "stu-112A003"]);
    expect(promoteRes.conflicts.map((c) => c.studentId)).toEqual([
      "stu-112A002",
      "stu-dup-src",
    ]);
    expect(promoteRes.skippedMissingOrArchived).toEqual([
      "stu-115B001",
      "stu-missing",
    ]);
    expect(promoteRes.archivedEnrollmentsCount).toBe(3); // 112A001 & 112A003 in subj-soc-303e + 112A001 in crossSem3Subj

    // Verify DB state and audit stamps
    expect((await testDb.students.get("stu-112A001"))?.class_id).toBe(cls4Ba.id);
    expect((await testDb.students.get("stu-112A001"))?.updated_by).toBe("Dr. HOD");
    expect((await testDb.students.get("stu-112A003"))?.class_id).toBe(cls4Ba.id);
    expect((await testDb.students.get("stu-112A002"))?.class_id).toBe("cls-sem-3-ba-general");
    expect((await testDb.students.get("stu-dup-src"))?.class_id).toBe("cls-sem-3-ba-general");

    // Verify enrollment archival & legacy mirrors
    const soc3 = (await testDb.subjects.get("subj-soc-303e"))!;
    expect(soc3.elective_student_ids).not.toContain("stu-112A001");
    expect(soc3.elective_student_ids).not.toContain("stu-112A003");
    expect(soc3.elective_student_ids).toContain("stu-112A002"); // skipped student preserved!

    const cross3 = (await testDb.subjects.get(crossSem3Subj.id))!;
    expect(cross3.elective_student_ids).toEqual(["stu-112A002"]);

    const sem4Paper = (await testDb.subjects.get(targetSem4Subj.id))!;
    expect(sem4Paper.elective_student_ids).toEqual(["stu-112A001"]); // target sem kept!

    const enrSem4 = await testDb.subject_enrollments.get(
      makeDeterministicEnrollmentId(targetSem4Subj.id, "stu-112A001")
    );
    expect(enrSem4?.is_archived).toBe(false);

    const queueItems = await testDb.sync_queue.toArray();
    expect(queueItems.filter((q) => q.table_name === "students")).toHaveLength(2);
    expect(queueItems.filter((q) => q.table_name === "subject_enrollments")).toHaveLength(3);
    expect(queueItems.filter((q) => q.table_name === "subjects")).toHaveLength(2);

    // 3. Same-semester lateral move with default "keep" preserves enrollments
    await testDb.sync_queue.clear();
    const sameKeepRes = await bulkPromoteStudents(
      {
        studentIds: ["stu-112A005"],
        sourceClassId: "cls-sem-3-ba-general",
        targetSemesterId: "sem-3",
        targetClassId: cls3Alt.id,
        faculty_name: "Dr. Dean",
      },
      testDb
    );
    expect(sameKeepRes.moved.map((s) => s.id)).toEqual(["stu-112A005"]);
    expect(sameKeepRes.archivedEnrollmentsCount).toBe(0);
    const enr005Keep = await testDb.subject_enrollments.get(
      makeDeterministicEnrollmentId("subj-soc-303e", "stu-112A005")
    );
    expect(enr005Keep?.is_archived).toBe(false);
    expect(await testDb.sync_queue.count()).toBe(1);

    // 4. Same-semester lateral move with explicit "archive_old_class" archives ONLY source class enrollment,
    //    keeping cross-class custom enrollment hosted by another class in the same semester.
    const otherSem3Cls = await upsertClass(
      {
        semester_id: "sem-3",
        name: "Economics (Hons)",
        faculty_name: "Admin",
      },
      testDb
    );
    const crossOtherSubj = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: otherSem3Cls.id,
        name: "Other Host Paper",
        paper_type: "mdc",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A007"],
        faculty_name: "Admin",
      },
      testDb
    );
    await testDb.sync_queue.clear();
    const sameArchRes = await bulkPromoteStudents(
      {
        studentIds: ["stu-112A007"],
        sourceClassId: "cls-sem-3-ba-general",
        targetSemesterId: "sem-3",
        targetClassId: cls3Alt.id,
        faculty_name: "Dr. Dean",
        enrollmentPolicy: "archive_old_class",
      },
      testDb
    );
    expect(sameArchRes.moved.map((s) => s.id)).toEqual(["stu-112A007"]);
    expect(sameArchRes.archivedEnrollmentsCount).toBe(1); // only subj-soc-303e
    expect(
      (
        await testDb.subject_enrollments.get(
          makeDeterministicEnrollmentId("subj-soc-303e", "stu-112A007")
        )
      )?.is_archived
    ).toBe(true);
    expect(
      (
        await testDb.subject_enrollments.get(
          makeDeterministicEnrollmentId(crossOtherSubj.id, "stu-112A007")
        )
      )?.is_archived
    ).toBe(false);
  });

  it("matches supabase/schema.sql starter classes seed verbatim with buildStarterMasterData()", () => {
    const sql = readFileSync(
      resolve(process.cwd(), "supabase/schema.sql"),
      "utf8"
    );
    const seedBlockMatch = sql.match(/do \$\$[\s\S]*?end \$\$;(?=\s*$)/);
    expect(seedBlockMatch).not.toBeNull();
    const seedBlock = seedBlockMatch?.[0] ?? "";

    const extractPgTextArray = (varName: string): string[] => {
      const m = seedBlock.match(
        new RegExp(`${varName}\\s+text\\[\\]\\s*:=\\s*array\\[([\\s\\S]*?)\\];`)
      );
      expect(m, `Missing SQL array ${varName}`).not.toBeNull();
      return ((m?.[1] ?? "").match(/'[^']*'/g) ?? []).map((s) => s.slice(1, -1));
    };

    const semNames = extractPgTextArray("sem_names");
    const clsSlugs = extractPgTextArray("cls_slugs");
    const clsNames = extractPgTextArray("cls_names");
    const clsDepts = extractPgTextArray("cls_depts");
    const clsStreams = extractPgTextArray("cls_streams");

    expect(seedBlock).toMatch(
      /insert into public\.classes\s*\(\s*id,\s*semester_id,\s*name,\s*department_name,\s*stream,/
    );

    const starter = buildStarterMasterData();
    expect(semNames).toEqual(starter.semesters.map((s) => s.name));
    expect(clsSlugs).toHaveLength(7);
    expect(clsNames).toHaveLength(7);
    expect(clsDepts).toHaveLength(7);
    expect(clsStreams).toHaveLength(7);

    const sqlClasses = semNames.flatMap((_, si) =>
      clsSlugs.map((slug, ci) => ({
        id: `cls-sem-${si + 1}-${slug}`,
        semester_id: `sem-${si + 1}`,
        name: clsNames[ci],
        department_name: clsDepts[ci],
        stream: clsStreams[ci],
        sort_order: ci + 1,
      }))
    );

    expect(sqlClasses).toEqual(
      starter.classes.map((c) => ({
        id: c.id,
        semester_id: c.semester_id,
        name: c.name,
        department_name: c.department_name,
        stream: c.stream,
        sort_order: c.sort_order,
      }))
    );
  });

  it("bulkPromoteStudents counts legacy-only custom removals accurately without double-counting stale normalized mirrors and honors caller ID order", async () => {
    const testDb = createTempDb("bulk_promote_legacy");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    const sem4 = await upsertSemester({ name: "Sem IV", faculty_name: "Admin" }, testDb);
    const cls4Ba = await upsertClass(
      { semester_id: sem4.id, name: "B.A General", faculty_name: "Admin" },
      testDb
    );

    const now = "2026-12-14T10:00:00.000Z";
    // Legacy-only custom subject with ZERO normalized rows in subject_enrollments
    await testDb.subjects.put({
      id: "subj-legacy-only",
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      name: "Legacy Only Elective",
      code: "LEG-301",
      paper_type: "elective",
      enrollment_mode: "custom",
      is_elective: true,
      elective_student_ids: ["stu-112A001", "stu-112A002"],
      sort_order: 10,
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Legacy",
    });

    // Normalized subject with a STALE legacy mirror containing stu-112A001 (no normalized row for stu-112A001)
    await testDb.subjects.put({
      id: "subj-stale-mirror",
      semester_id: "sem-3",
      class_id: "cls-sem-3-ba-general",
      name: "Stale Mirror Elective",
      code: "STL-302",
      paper_type: "mdc",
      enrollment_mode: "custom",
      is_elective: true,
      elective_student_ids: ["stu-112A001", "stu-112A002"],
      sort_order: 11,
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Legacy",
    });
    await testDb.subject_enrollments.put({
      id: makeDeterministicEnrollmentId("subj-stale-mirror", "stu-112A002"),
      subject_id: "subj-stale-mirror",
      student_id: "stu-112A002",
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Admin",
    });

    // Add duplicate roll inside source class and verify caller order chooses winner
    await testDb.students.put({
      id: "stu-dup-second",
      class_id: "cls-sem-3-ba-general",
      roll_no: "112A001",
      name: "Second Duplicate",
      is_archived: false,
      created_at: now,
      updated_at: now,
      updated_by: "Legacy",
    });

    await testDb.sync_queue.clear();
    const res = await bulkPromoteStudents(
      {
        studentIds: ["stu-112A001", "stu-dup-second"],
        sourceClassId: "cls-sem-3-ba-general",
        targetSemesterId: sem4.id,
        targetClassId: cls4Ba.id,
        faculty_name: "Dr. HOD",
      },
      testDb
    );

    expect(res.moved.map((s) => s.id)).toEqual(["stu-112A001"]);
    expect(res.conflicts.map((c) => c.studentId)).toEqual(["stu-dup-second"]);
    // 1 normalized row (subj-soc-303e) + 1 legacy-only (subj-legacy-only) = 2 (stale mirror NOT double-counted!)
    expect(res.archivedEnrollmentsCount).toBe(2);

    const legacyAfter = await testDb.subjects.get("subj-legacy-only");
    expect(legacyAfter?.elective_student_ids).toEqual(["stu-112A002"]);

    const staleAfter = await testDb.subjects.get("subj-stale-mirror");
    expect(staleAfter?.elective_student_ids).toEqual(["stu-112A002"]);

    const queueItems = await testDb.sync_queue.toArray();
    expect(queueItems.filter((q) => q.table_name === "subjects").map((q) => q.record_id).sort()).toEqual([
      "subj-legacy-only",
      "subj-soc-303e",
      "subj-stale-mirror",
    ]);
  });
});

describe("Archived Subject Permanent Deletion & Creator Permissions", () => {
  it("records created_by_user_id on create, preserves it on edits, and guards permanent deletion", async () => {
    const testDb = createTempDb("subj_perm_delete_local");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    // 1. Create a custom subject owned by creator-1
    const created = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Environmental Science",
        code: "ENV-301",
        paper_type: "elective",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001"],
        created_by_user_id: "user-creator-1",
        faculty_name: "Prof. Creator",
      },
      testDb
    );
    expect(created.created_by_user_id).toBe("user-creator-1");

    // Editing as another user MUST preserve original created_by_user_id
    const edited = await upsertSubject(
      {
        id: created.id,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Environmental Science",
        code: "ENV-301A",
        paper_type: "elective",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: ["stu-112A001"],
        created_by_user_id: "user-other-2",
        faculty_name: "Prof. Other",
      },
      testDb
    );
    expect(edited.created_by_user_id).toBe("user-creator-1");

    await upsertTimetableSlot(
      {
        day_of_week: 4,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: created.id,
        period_id: "per-4",
        faculty_name: "Prof. Creator",
        actor_name: "Prof. Creator",
      },
      testDb
    );

    // 2. Rejects delete while still active
    await expect(
      permanentlyDeleteArchivedSubjectLocal(
        {
          subjectId: created.id,
          confirmName: "Environmental Science",
          deletedBy: "Prof. Creator",
          currentUserId: "user-creator-1",
          isAdmin: false,
        },
        testDb
      )
    ).rejects.toThrow(/Archive the subject/i);

    await setMasterItemArchived("subjects", created.id, true, "Prof. Creator", testDb);

    // 3. Rejects non-creator non-admin faculty
    await expect(
      permanentlyDeleteArchivedSubjectLocal(
        {
          subjectId: created.id,
          confirmName: "Environmental Science",
          deletedBy: "Prof. Other",
          currentUserId: "user-other-2",
          isAdmin: false,
        },
        testDb
      )
    ).rejects.toThrow(/administrator or the faculty member who created/i);

    // 4. Rejects mismatched confirmation name
    await expect(
      permanentlyDeleteArchivedSubjectLocal(
        {
          subjectId: created.id,
          confirmName: "Wrong Subject",
          deletedBy: "Prof. Creator",
          currentUserId: "user-creator-1",
          isAdmin: false,
        },
        testDb
      )
    ).rejects.toThrow('Type "Environmental Science"');

    // 5. Rejects deletion when an attendance register exists (even if archived)
    const saved = await saveAttendanceRegister(
      {
        date: "2026-12-22",
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: created.id,
        period_id: "per-5",
        faculty_name: "Prof. Creator",
        entries: [{ student_id: "stu-112A001", status: "P" }],
      },
      testDb
    );
    await setAttendanceSessionArchived(saved.session.id, true, "Prof. Creator", testDb);
    await expect(
      permanentlyDeleteArchivedSubjectLocal(
        {
          subjectId: created.id,
          confirmName: "Environmental Science",
          deletedBy: "Admin",
          currentUserId: "user-admin",
          isAdmin: true,
        },
        testDb
      )
    ).rejects.toThrow(/saved attendance register/i);

    // Remove session manually to verify clean delete path for creator
    await testDb.attendance_sessions.delete(saved.session.id);

    const tombstone = await permanentlyDeleteArchivedSubjectLocal(
      {
        subjectId: created.id,
        confirmName: "  environmental science ",
        deletedBy: "Prof. Creator",
        currentUserId: "user-creator-1",
        isAdmin: false,
      },
      testDb
    );

    expect(tombstone.id).toBe(`subjects__${created.id}`);
    expect(tombstone.table_name).toBe("subjects");
    expect(await testDb.subjects.get(created.id)).toBeUndefined();
    expect(
      await testDb.subject_enrollments.where("subject_id").equals(created.id).count()
    ).toBe(0);
    expect(
      await testDb.timetable_slots.where("subject_id").equals(created.id).count()
    ).toBe(0);
    expect(await testDb.deletion_tombstones.get(tombstone.id)).toBeTruthy();

    const queue = await testDb.sync_queue.toArray();
    const subjQueue = queue.filter(
      (q) => q.table_name === "subjects" && q.record_id === created.id
    );
    expect(subjQueue).toHaveLength(1);
    expect(subjQueue[0]?.operation).toBe("delete");
    expect(subjQueue[0]?.payload).toMatchObject({
      confirm_name: "environmental science",
    });
    expect(
      queue.some(
        (q) =>
          (q.table_name === "subject_enrollments" ||
            q.table_name === "timetable_slots") &&
          q.payload?.subject_id === created.id
      )
    ).toBe(false);

    // Legacy subject with no creator can still be deleted by Admin (blocked for non-admin)
    await setMasterItemArchived("subjects", "subj-pol-501", true, "Admin", testDb);
    await testDb.attendance_sessions.where("subject_id").equals("subj-pol-501").delete();
    await expect(
      permanentlyDeleteArchivedSubjectLocal(
        {
          subjectId: "subj-pol-501",
          confirmName: "Political Theory",
          deletedBy: "Prof. Creator",
          currentUserId: "user-creator-1",
          isAdmin: false,
        },
        testDb
      )
    ).rejects.toThrow(/administrator or the faculty member who created/i);
    await permanentlyDeleteArchivedSubjectLocal(
      {
        subjectId: "subj-pol-501",
        confirmName: "Political Theory",
        deletedBy: "Admin",
        currentUserId: "user-admin",
        isAdmin: true,
      },
      testDb
    );
    expect(await testDb.subjects.get("subj-pol-501")).toBeUndefined();
  });

  it("cleans subject_enrollments, timetable_slots, and prevents resurrection on remote tombstone and backup restore", async () => {
    const testDb = createTempDb("subj_tombstone_sync");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    const victim = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Ancient History",
        is_elective: true,
        elective_student_ids: ["stu-112A002"],
        created_by_user_id: "user-creator-1",
        faculty_name: "Prof. Creator",
      },
      testDb
    );
    await upsertTimetableSlot(
      {
        day_of_week: 5,
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: victim.id,
        period_id: "per-4",
        faculty_name: "Prof. Creator",
        actor_name: "Prof. Creator",
      },
      testDb
    );

    const backupBeforeTombstone = await exportFullBackupJson(testDb);
    const deletedAt = "2026-12-14T18:30:00.000Z";

    await applyRemoteSyncSnapshot(
      {
        deletion_tombstones: [
          {
            id: `subjects__${victim.id}`,
            table_name: "subjects",
            record_id: victim.id,
            deleted_by: "admin0",
            deleted_at: deletedAt,
            server_updated_at: deletedAt,
          },
        ],
        subjects: [{ ...victim, updated_at: "2026-12-14T18:35:00.000Z" }],
        subject_enrollments: [
          {
            id: makeDeterministicEnrollmentId(victim.id, "stu-112A002"),
            subject_id: victim.id,
            student_id: "stu-112A002",
            is_archived: false,
            created_at: deletedAt,
            updated_at: "2026-12-14T18:35:00.000Z",
            updated_by: "Prof. Creator",
          },
        ],
        timetable_slots: [
          {
            id: makeDeterministicTimetableSlotId(
              5,
              "per-4",
              "cls-sem-3-ba-general",
              victim.id
            ),
            day_of_week: 5,
            semester_id: "sem-3",
            class_id: "cls-sem-3-ba-general",
            subject_id: victim.id,
            period_id: "per-4",
            faculty_name: "Prof. Creator",
            is_archived: false,
            created_at: deletedAt,
            updated_at: "2026-12-14T18:35:00.000Z",
            updated_by: "Prof. Creator",
          },
        ],
      },
      testDb
    );

    expect(await testDb.subjects.get(victim.id)).toBeUndefined();
    expect(
      await testDb.subject_enrollments.where("subject_id").equals(victim.id).count()
    ).toBe(0);
    expect(
      await testDb.timetable_slots.where("subject_id").equals(victim.id).count()
    ).toBe(0);

    const remainingQueue = await testDb.sync_queue.toArray();
    expect(
      remainingQueue.some(
        (q) =>
          (q.table_name === "subjects" &&
            q.record_id === victim.id &&
            q.operation === "upsert") ||
          ((q.table_name === "subject_enrollments" ||
            q.table_name === "timetable_slots") &&
            q.payload?.subject_id === victim.id)
      )
    ).toBe(false);

    // Backup restore containing tombstoned subject + tombstone must not resurrect or re-enqueue it
    const dstDb = createTempDb("subj_tombstone_backup");
    await importFullBackupJson(
      JSON.stringify({
        ...backupBeforeTombstone,
        data: {
          ...backupBeforeTombstone.data,
          deletion_tombstones: [
            {
              id: `subjects__${victim.id}`,
              table_name: "subjects",
              record_id: victim.id,
              deleted_by: "admin0",
              deleted_at: deletedAt,
            },
          ],
        },
      }),
      dstDb,
      { enqueueForSync: true }
    );
    expect(await dstDb.subjects.get(victim.id)).toBeUndefined();
    expect(
      await dstDb.subject_enrollments.where("subject_id").equals(victim.id).count()
    ).toBe(0);
    expect(
      await dstDb.timetable_slots.where("subject_id").equals(victim.id).count()
    ).toBe(0);
    const dstQueue = await dstDb.sync_queue.toArray();
    expect(
      dstQueue.some(
        (q) =>
          (q.table_name === "subjects" && q.record_id === victim.id) ||
          ((q.table_name === "subject_enrollments" ||
            q.table_name === "timetable_slots") &&
            q.payload?.subject_id === victim.id)
      )
    ).toBe(false);
  });

  it("routes deleteArchivedSubjectWithSync and queued subject deletes through delete_archived_subject_permanently RPC", async () => {
    const testDb = createTempDb("subj_perm_delete_rpc");
    await seedDatabaseWithSample(testDb, "2026-12-14");

    const subj = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Temp Elective",
        is_elective: false,
        elective_student_ids: [],
        created_by_user_id: "user-creator-1",
        faculty_name: "Prof. Creator",
      },
      testDb
    );
    await setMasterItemArchived("subjects", subj.id, true, "Prof. Creator", testDb);

    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    let rpcError: { message: string } | null = null;
    const mockClient = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (rpcError) return { data: null, error: rpcError };
        return {
          data: {
            ok: true,
            tombstone: {
              id: `subjects__${args.p_subject_id}`,
              table_name: "subjects",
              record_id: args.p_subject_id,
              deleted_by: "admin0",
              deleted_at: "2026-12-14T18:40:00.000Z",
            },
          },
          error: null,
        };
      },
      from: () => ({
        upsert: async () => ({ error: null }),
        delete: () => {
          throw new Error("subjects delete must use RPC, not direct DELETE");
        },
      }),
    } as unknown as SupabaseClient;

    // Server refusal aborts local deletion
    rpcError = {
      message: "Only an administrator or the faculty member who created this subject can permanently delete it.",
    };
    await expect(
      deleteArchivedSubjectWithSync(
        {
          subjectId: subj.id,
          confirmName: "Temp Elective",
          deletedBy: "admin0",
          currentUserId: "user-admin",
          isAdmin: true,
        },
        { clientOverride: mockClient, database: testDb }
      )
    ).rejects.toThrow(/administrator or the faculty member who created/i);
    expect(await testDb.subjects.get(subj.id)).toBeTruthy();

    // Server success deletes locally and records tombstone without queueing another delete
    rpcError = null;
    await deleteArchivedSubjectWithSync(
      {
        subjectId: subj.id,
        confirmName: "Temp Elective",
        deletedBy: "admin0",
        currentUserId: "user-admin",
        isAdmin: true,
      },
      { clientOverride: mockClient, database: testDb }
    );
    expect(rpcCalls.at(-1)).toEqual({
      fn: "delete_archived_subject_permanently",
      args: { p_subject_id: subj.id, p_confirm_name: "Temp Elective" },
    });
    expect(await testDb.subjects.get(subj.id)).toBeUndefined();
    expect(await testDb.deletion_tombstones.get(`subjects__${subj.id}`)).toBeTruthy();

    // Queued offline subject delete routes through RPC in pushPendingQueue
    const queuedSubj = await upsertSubject(
      {
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        name: "Queued Temp Subject",
        is_elective: false,
        elective_student_ids: [],
        created_by_user_id: "user-creator-1",
        faculty_name: "Prof. Creator",
      },
      testDb
    );
    await setMasterItemArchived("subjects", queuedSubj.id, true, "Prof. Creator", testDb);
    await permanentlyDeleteArchivedSubjectLocal(
      {
        subjectId: queuedSubj.id,
        confirmName: "Queued Temp Subject",
        deletedBy: "Prof. Creator",
        currentUserId: "user-creator-1",
        isAdmin: false,
        enqueueForSync: true,
      },
      testDb
    );
    const pushRes = await pushPendingQueue(mockClient, testDb);
    expect(pushRes.failedCount).toBe(0);
    expect(rpcCalls.at(-1)).toEqual({
      fn: "delete_archived_subject_permanently",
      args: { p_subject_id: queuedSubj.id, p_confirm_name: "Queued Temp Subject" },
    });
  });
});
