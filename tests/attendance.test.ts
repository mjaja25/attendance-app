import { beforeEach, describe, expect, it } from "vitest";
import {
  buildBaselineNoteMap,
  buildBaselineStatusMap,
  buildDailyAbsenteesReport,
  buildMonthlyConsolidation,
  calculateAttendanceSummary,
  calculateSummaryFromStatuses,
  compareRollNumbers,
  formatWhatsAppAbsenteesText,
  getEffectiveStudentsForSession,
  hasUnsavedRegisterChanges,
  isRollNumberUnique,
  mergeNewStudentsIntoNoteMap,
  mergeNewStudentsIntoStatusMap,
  parseBulkCsvStudents,
  sortStudentsByRoll,
} from "@/lib/attendance-math";
import {
  CollegeAttendanceDB,
  STARTER_BASELINE_ISO,
  addStudent,
  applyRemoteSyncSnapshot,
  ensureSeeded,
  exportFullBackupJson,
  importFullBackupJson,
  makeDeterministicSessionId,
  permanentlyDeleteArchivedStudentLocal,
  saveAttendanceRegister,
  setMasterItemArchived,
  setStudentArchived,
  shouldAcceptRemoteRecord,
  toggleMonthLock,
  updateStudent,
  upsertClass,
  upsertPeriod,
  upsertSemester,
  upsertSubject,
} from "@/lib/db";
import {
  addApprovedFacultyEmail,
  addSharedDepartment,
  canDeleteFaculty,
  canMutateAdminStatus,
  deleteFacultyAccount,
  fetchAdminPortalData,
  fetchSignupDepartments,
  isValidEmailAddress,
  normalizeApprovedEmail,
  removeSharedDepartment,
  resolveProfileAccountStatus,
  updateFacultyAccount,
  type AdminFacultyProfile,
  type SharedDepartment,
} from "@/lib/admin";
import {
  buildDepartmentOptions,
  DEFAULT_DEPARTMENTS,
  isValidPhoneNumber,
  normalizePhoneNumber,
} from "@/lib/departments";
import {
  deleteArchivedStudentWithSync,
  pullFromSupabase,
  pushPendingQueue,
  sortAndDedupeSyncQueue,
} from "@/lib/sync";
import {
  buildSampleDataset,
  seedDatabaseWithSample,
} from "./fixtures/sample-data";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ContentImage, DynamicBackground } from "pdfmake/interfaces";
import {
  buildDailyAbsenteesDocDef,
  buildDailyAttendanceDocDef,
  buildMonthlyStatementDocDef,
} from "@/lib/pdf-generator";
import {
  DEFAULT_INSTITUTION_SETTINGS,
  getInstitutionSettings,
} from "@/lib/settings";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  StudentRecord,
  SubjectRecord,
} from "@/lib/types";

describe("Natural Roll Number Sorting", () => {
  it("sorts numeric and alphanumeric Indian college roll numbers naturally", () => {
    const raw = ["112A010", "112A002", "112A001", "112A100", "112A020", "112B001"];
    const sorted = [...raw].sort(compareRollNumbers);
    expect(sorted).toEqual([
      "112A001",
      "112A002",
      "112A010",
      "112A020",
      "112A100",
      "112B001",
    ]);
  });

  it("handles bare numbers and hyphenated rolls naturally", () => {
    const raw = ["CS-10", "CS-2", "CS-1", "10", "2", "1"];
    const sorted = [...raw].sort(compareRollNumbers);
    expect(sorted).toEqual(["1", "2", "10", "CS-1", "CS-2", "CS-10"]);
  });
});

describe("Attendance Math (Leave = Present)", () => {
  it("returns 0% and not shortage when 0 classes held", () => {
    const res = calculateAttendanceSummary({ present: 0, absent: 0, leave: 0 });
    expect(res).toEqual({
      held: 0,
      present: 0,
      absent: 0,
      leave: 0,
      attended: 0,
      percentage: 0,
      isShortage: false,
    });
  });

  it("treats 100% Leave (all L) as 100% Present", () => {
    const res = calculateAttendanceSummary({ present: 0, absent: 0, leave: 6 });
    expect(res.held).toBe(6);
    expect(res.attended).toBe(6);
    expect(res.percentage).toBe(100);
    expect(res.isShortage).toBe(false);
  });

  it("computes mixed P / A / L accurately to 1 decimal place", () => {
    const res = calculateAttendanceSummary({ present: 38, absent: 2, leave: 2 });
    expect(res.held).toBe(42);
    expect(res.attended).toBe(40);
    expect(res.percentage).toBe(95.2);
    expect(res.isShortage).toBe(false);
  });

  it("flags shortage strictly below 75.0%", () => {
    const exact75 = calculateAttendanceSummary({ present: 2, absent: 1, leave: 1 });
    expect(exact75.percentage).toBe(75);
    expect(exact75.isShortage).toBe(false);

    const below75 = calculateSummaryFromStatuses(["P", "P", "L", "A", "A"]); // 3/5 = 60%
    expect(below75.percentage).toBe(60);
    expect(below75.isShortage).toBe(true);
  });
});

describe("Unique Active Roll Number Validation", () => {
  const sampleStudents: StudentRecord[] = [
    {
      id: "s1",
      class_id: "cls-1",
      roll_no: "112A001",
      name: "Aarav",
      is_archived: false,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    },
    {
      id: "s2",
      class_id: "cls-1",
      roll_no: "112A002",
      name: "Old Student",
      is_archived: true,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    },
    {
      id: "s3",
      class_id: "cls-2",
      roll_no: "112A001",
      name: "Other Class",
      is_archived: false,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    },
  ];

  it("rejects case-insensitive duplicate active roll numbers in the same class", () => {
    expect(isRollNumberUnique(sampleStudents, "cls-1", " 112a001 ")).toBe(false);
    expect(isRollNumberUnique(sampleStudents, "cls-1", "112A001", "s1")).toBe(true);
  });

  it("allows reusing an archived roll number and same roll in another class", () => {
    expect(isRollNumberUnique(sampleStudents, "cls-1", "112A002")).toBe(true);
    expect(isRollNumberUnique(sampleStudents, "cls-2", "112A003")).toBe(true);
  });
});

describe("Elective Subset & Archived Student Historical Retention", () => {
  const students: StudentRecord[] = [
    {
      id: "s1",
      class_id: "cls-1",
      roll_no: "112A001",
      name: "Aarav",
      is_archived: false,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    },
    {
      id: "s2",
      class_id: "cls-1",
      roll_no: "112A002",
      name: "Ananya",
      is_archived: false,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    },
    {
      id: "s3",
      class_id: "cls-1",
      roll_no: "112A003",
      name: "Transferred Student",
      is_archived: true,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    },
  ];

  const electiveSubject: SubjectRecord = {
    id: "sub-elec",
    semester_id: "sem-1",
    class_id: "cls-1",
    name: "AI Elective",
    code: "CS-303E",
    is_elective: true,
    elective_student_ids: ["s1"],
    sort_order: 1,
    is_archived: false,
    created_at: "",
    updated_at: "",
    updated_by: "Prof",
  };

  it("filters roll call to elective subset while retaining saved records", () => {
    const freshSessionList = getEffectiveStudentsForSession({
      allClassStudents: students,
      subject: electiveSubject,
    });
    expect(freshSessionList.map((s) => s.id)).toEqual(["s1"]);

    const savedSessionList = getEffectiveStudentsForSession({
      allClassStudents: students,
      subject: electiveSubject,
      existingRecords: [
        {
          id: "sess1__s3",
          session_id: "sess1",
          student_id: "s3",
          status: "P",
          updated_at: "",
          updated_by: "Prof",
        },
      ],
    });
    expect(savedSessionList.map((s) => s.id)).toEqual(["s1", "s3"]);
  });

  it("retains archived students in historical months when they have attendance records", () => {
    const sessions: AttendanceSessionRecord[] = [
      {
        id: "sess-dec-1",
        date: "2026-12-05",
        semester_id: "sem-1",
        class_id: "cls-1",
        subject_id: "sub-core",
        period_id: "p1",
        faculty_name: "Prof",
        is_archived: false,
        created_at: "",
        updated_at: "",
        updated_by: "Prof",
      },
      {
        id: "sess-dec-2",
        date: "2026-12-06",
        semester_id: "sem-1",
        class_id: "cls-1",
        subject_id: "sub-core",
        period_id: "p1",
        faculty_name: "Prof",
        is_archived: false,
        created_at: "",
        updated_at: "",
        updated_by: "Prof",
      },
    ];
    const records: AttendanceRecord[] = [
      { id: "1", session_id: "sess-dec-1", student_id: "s1", status: "P", updated_at: "", updated_by: "Prof" },
      { id: "2", session_id: "sess-dec-1", student_id: "s3", status: "L", updated_at: "", updated_by: "Prof" },
      { id: "3", session_id: "sess-dec-2", student_id: "s1", status: "P", updated_at: "", updated_by: "Prof" },
      { id: "4", session_id: "sess-dec-2", student_id: "s3", status: "A", updated_at: "", updated_by: "Prof" },
    ];

    const decRows = buildMonthlyConsolidation({
      students,
      classId: "cls-1",
      sessions,
      records,
    });
    expect(decRows.map((r) => r.student.id)).toEqual(["s1", "s2", "s3"]);
    const archivedRow = decRows.find((r) => r.student.id === "s3");
    expect(archivedRow?.held).toBe(2);
    expect(archivedRow?.leave).toBe(1);
    expect(archivedRow?.absent).toBe(1);
    expect(archivedRow?.percentage).toBe(50);

    // Future month with no sessions for s3 excludes archived s3
    const janRows = buildMonthlyConsolidation({
      students,
      classId: "cls-1",
      sessions: [],
      records: [],
    });
    expect(janRows.map((r) => r.student.id)).toEqual(["s1", "s2"]);
  });
});

describe("Bulk CSV Parser & WhatsApp Formatting", () => {
  it("parses CSV/tab pasted students and flags duplicates & invalid rows", () => {
    const existing: StudentRecord[] = [
      {
        id: "s1",
        class_id: "cls-1",
        roll_no: "112A001",
        name: "Existing",
        is_archived: false,
        created_at: "",
        updated_at: "",
        updated_by: "Prof",
      },
    ];
    const parsed = parseBulkCsvStudents(
      "Roll, Name\n112A001, Duplicate Existing\n112A002, Rahul Roy\n112A002, Duplicate Batch\nBadLineWithoutComma\n112A003\tMegha Sen",
      existing
    );
    expect(parsed.map((p) => p.status)).toEqual([
      "duplicate_existing",
      "valid",
      "duplicate_batch",
      "invalid",
      "valid",
    ]);
    expect(parsed[4]?.name).toBe("Megha Sen");
  });

  it("formats WhatsApp notice separating Absent (A) and On Leave (L)", () => {
    const s1: StudentRecord = {
      id: "s1",
      class_id: "c1",
      roll_no: "112A004",
      name: "Divya Nair",
      is_archived: false,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    };
    const s2: StudentRecord = {
      id: "s2",
      class_id: "c1",
      roll_no: "112A003",
      name: "Chibenthung Lotha",
      is_archived: false,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    };
    const msg = formatWhatsAppAbsenteesText({
      date: "2026-12-12",
      collegeName: "Mount Tiyi College",
      departmentName: "",
      scopeLabel: "B.A Sem III",
      absentList: [
        {
          student: s1,
          periodLabels: ["P1", "P2"],
          subjectLabels: ["Microeconomics"],
          classLabel: "B.A Sem III",
          groupKey: "k1",
          groupTitle: "B.A Sem III",
        },
      ],
      leaveList: [
        {
          student: s2,
          periodLabels: ["P1"],
          subjectLabels: ["Microeconomics"],
          classLabel: "B.A Sem III",
          groupKey: "k2",
          groupTitle: "B.A Sem III",
        },
      ],
    });
    expect(msg).not.toContain("Wokha, Nagaland");
    expect(msg).not.toContain("\n\nABSENT");
    expect(msg).toContain(
      "*Mount Tiyi College*\n*Daily Attendance Notice — 2026-12-12*\nScope: B.A Sem III"
    );
    expect(msg).toContain("ABSENT (A) — 1 Student");
    expect(msg).toContain("112A004 — Divya Nair [B.A Sem III | P1, P2]");
    expect(msg).toContain("ON LEAVE (L) — Counted as Present (1)");
    expect(msg).toContain("112A003 — Chibenthung Lotha");
  });
});

describe("Dexie IndexedDB Layer (9 Tables, Seeding, Idempotent Upsert, Locks)", () => {
  let testDb: CollegeAttendanceDB;

  beforeEach(async () => {
    testDb = new CollegeAttendanceDB(`test_db_${Math.random().toString(36).slice(2)}`);
    await seedDatabaseWithSample(testDb, "2026-12-12");
  });

  it("seeds exact college sample dataset counts", async () => {
    const sample = buildSampleDataset("2026-12-12");
    expect(sample.semesters).toHaveLength(2);
    expect(sample.classes).toHaveLength(2);
    expect(sample.subjects).toHaveLength(4);
    expect(sample.subjects.filter((s) => s.is_elective)).toHaveLength(1);
    expect(sample.periods).toHaveLength(5);
    expect(sample.students).toHaveLength(15);

    expect(await testDb.semesters.count()).toBe(2);
    expect(await testDb.classes.count()).toBe(2);
    expect(await testDb.subjects.count()).toBe(4);
    expect(await testDb.periods.count()).toBe(5);
    expect(await testDb.students.count()).toBe(15);
    expect(await testDb.attendance_sessions.count()).toBeGreaterThanOrEqual(10);
  });

  it("performs idempotent session upsert without creating duplicate session rows", async () => {
    const first = await saveAttendanceRegister(
      {
        date: "2026-12-15",
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-his-302",
        period_id: "per-4",
        faculty_name: "Prof. R. Das",
        entries: [
          { student_id: "stu-112A001", status: "P" },
          { student_id: "stu-112A002", status: "A" },
        ],
      },
      testDb
    );
    expect(first.isUpdate).toBe(false);

    const second = await saveAttendanceRegister(
      {
        date: "2026-12-15",
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-his-302",
        period_id: "per-4",
        faculty_name: "Dr. M. Lotha",
        entries: [
          { student_id: "stu-112A001", status: "L" },
          { student_id: "stu-112A002", status: "P" },
        ],
      },
      testDb
    );

    expect(second.isUpdate).toBe(true);
    expect(second.session.id).toBe(first.session.id);

    const matching = await testDb.attendance_sessions
      .where("[date+class_id+subject_id+period_id]")
      .equals(["2026-12-15", "cls-sem-3-ba-general", "subj-his-302", "per-4"])
      .toArray();
    expect(matching).toHaveLength(1);

    const recs = await testDb.attendance_records
      .where("session_id")
      .equals(first.session.id)
      .toArray();
    expect(recs).toHaveLength(2);
    expect(recs.find((r) => r.student_id === "stu-112A001")?.status).toBe("L");
  });

  it("blocks edits to a locked month and allows edits once unlocked", async () => {
    await toggleMonthLock("2026-12", "cls-sem-3-ba-general", "Prof. R. Das", testDb);

    await expect(
      saveAttendanceRegister(
        {
          date: "2026-12-12",
          semester_id: "sem-3",
          class_id: "cls-sem-3-ba-general",
          subject_id: "subj-his-302",
          period_id: "per-2",
          faculty_name: "Prof. R. Das",
          entries: [{ student_id: "stu-112A001", status: "P" }],
        },
        testDb
      )
    ).rejects.toThrow(/locked/i);

    await toggleMonthLock("2026-12", "cls-sem-3-ba-general", "Prof. R. Das", testDb);
    const saved = await saveAttendanceRegister(
      {
        date: "2026-12-12",
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-his-302",
        period_id: "per-2",
        faculty_name: "Prof. R. Das",
        entries: [{ student_id: "stu-112A001", status: "P" }],
      },
      testDb
    );
    expect(saved.session.id).toBeTruthy();
  });

  it("enforces unique active roll numbers across add, update, archive, and restore", async () => {
    await expect(
      addStudent(
        {
          class_id: "cls-sem-3-ba-general",
          roll_no: "112a001",
          name: "Duplicate",
          faculty_name: "Prof. R. Das",
        },
        testDb
      )
    ).rejects.toThrow(/already assigned/i);

    const added = await addStudent(
      {
        class_id: "cls-sem-3-ba-general",
        roll_no: "112A011",
        name: "Test Student",
        faculty_name: "Prof. R. Das",
      },
      testDb
    );

    await setStudentArchived(added.id, true, "Prof. R. Das", testDb);

    // Reusing archived roll number is permitted
    const reused = await addStudent(
      {
        class_id: "cls-sem-3-ba-general",
        roll_no: "112A011",
        name: "Replacement Student",
        faculty_name: "Prof. R. Das",
      },
      testDb
    );

    // Restoring original archived student fails cleanly while active collision exists
    await expect(
      setStudentArchived(added.id, false, "Prof. R. Das", testDb)
    ).rejects.toThrow(/Cannot restore/i);

    const updatedReused = await updateStudent(
      {
        id: reused.id,
        roll_no: "112A012",
        name: "Replacement Student",
        faculty_name: "Prof. R. Das",
      },
      testDb
    );

    const restored = await setStudentArchived(added.id, false, "Prof. R. Das", testDb);
    expect(restored.is_archived).toBe(false);
    expect(sortStudentsByRoll([updatedReused, restored]).map((s) => s.roll_no)).toEqual([
      "112A011",
      "112A012",
    ]);
  });

  it("aggregates daily absentees correctly separating Absent and On Leave", async () => {
    const sessions = await testDb.attendance_sessions.where("date").equals("2026-12-12").toArray();
    const sessionIds = sessions.map((s) => s.id);
    const records = await testDb.attendance_records.where("session_id").anyOf(sessionIds).toArray();
    const [students, classes, subjects, periods] = await Promise.all([
      testDb.students.toArray(),
      testDb.classes.toArray(),
      testDb.subjects.toArray(),
      testDb.periods.toArray(),
    ]);

    const report = buildDailyAbsenteesReport({
      mode: "class",
      sessions,
      records,
      students,
      classes,
      subjects,
      periods,
    });
    expect(report.absentItems.length).toBeGreaterThan(0);
    expect(report.leaveItems.length).toBeGreaterThan(0);
  });

  it("exports and restores full JSON backup cleanly", async () => {
    const payload = await exportFullBackupJson(testDb);
    expect(payload.schema_version).toBe(2);
    expect(payload.data.students).toHaveLength(15);
    expect((payload.data.subject_enrollments ?? []).length).toBeGreaterThan(0);
    expect((payload.data.timetable_slots ?? []).length).toBeGreaterThan(0);

    const restoredDb = new CollegeAttendanceDB(`restore_${Math.random().toString(36).slice(2)}`);
    await importFullBackupJson(JSON.stringify(payload), restoredDb);
    expect(await restoredDb.students.count()).toBe(15);
    expect(await restoredDb.subjects.count()).toBe(4);
    expect(await restoredDb.subject_enrollments.count()).toBe(
      (payload.data.subject_enrollments ?? []).length
    );
    expect(await restoredDb.timetable_slots.count()).toBe(
      (payload.data.timetable_slots ?? []).length
    );
    expect(await restoredDb.attendance_sessions.count()).toBe(
      await testDb.attendance_sessions.count()
    );
  });
});

describe("Offline A4 PDF Definition Builders & pdfmake Compilation", () => {
  it("builds valid A4 Portrait & Landscape doc definitions for all 3 report types", async () => {
    const sample = buildSampleDataset("2026-12-12");
    const firstSession = sample.attendance_sessions[0]!;
    const firstClass = sample.classes[0]!;
    const firstSem = sample.semesters[0]!;
    const firstSubj = sample.subjects[0]!;
    const firstPer = sample.periods[0]!;

    const bscStudents = sample.students.filter((s) => s.class_id === firstClass.id);
    const dailyDoc = buildDailyAttendanceDocDef({
      mode: "class-wise",
      date: firstSession.date,
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semester: firstSem,
      classItem: firstClass,
      subject: firstSubj,
      period: firstPer,
      sessions: [
        {
          session: firstSession,
          className: firstClass.name,
          semesterName: firstSem.name,
          subjectName: firstSubj.name,
          subjectCode: firstSubj.code,
          periodName: firstPer.name,
          rows: bscStudents.map((student, i) => ({
            student,
            status: i === 3 ? "A" : i === 2 ? "L" : "P",
          })),
        },
      ],
    });
    expect(dailyDoc.pageSize).toBe("A4");
    expect(dailyDoc.pageOrientation).toBe("portrait");

    const absReport = buildDailyAbsenteesReport({
      mode: "class",
      sessions: sample.attendance_sessions.filter((s) => s.date === "2026-12-12"),
      records: sample.attendance_records,
      students: sample.students,
      classes: sample.classes,
      subjects: sample.subjects,
      periods: sample.periods,
    });
    const absDoc = buildDailyAbsenteesDocDef({
      date: "2026-12-12",
      mode: "class",
      scopeLabel: "Sem III • B.A Sem III",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      absentItems: absReport.absentItems,
      leaveItems: absReport.leaveItems,
    });
    expect(absDoc.pageSize).toBe("A4");
    expect(absDoc.pageOrientation).toBe("portrait");

    const monthlyRows = buildMonthlyConsolidation({
      students: sample.students,
      classId: firstClass.id,
      sessions: sample.attendance_sessions.filter((s) => s.class_id === firstClass.id),
      records: sample.attendance_records,
    });
    const monthlyDoc = buildMonthlyStatementDocDef({
      month: "2026-12",
      mode: "subject-wise",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: firstSem.name,
      className: firstClass.name,
      subjectName: firstSubj.name,
      isLocked: true,
      lockedBy: "Prof. R. Das",
      rows: monthlyRows,
      sessions: sample.attendance_sessions
        .filter((s) => s.class_id === firstClass.id && s.subject_id === firstSubj.id)
        .map((s) => ({
          session: s,
          dateLabel: s.date.slice(5),
          periodLabel: "P1",
          subjectCode: firstSubj.code,
        })),
    });
    expect(monthlyDoc.pageSize).toBe("A4");
    expect(monthlyDoc.pageOrientation).toBe("landscape");

    // Verify pdfmake + vfs_fonts compile a real binary PDF offline without errors
    const pdfMakeMod = await import("pdfmake/build/pdfmake");
    const vfsMod = await import("pdfmake/build/vfs_fonts");
    const pdfMake = (pdfMakeMod as unknown as { default?: typeof pdfMakeMod }).default ?? pdfMakeMod;
    const vfs =
      (vfsMod as unknown as { default?: Record<string, string> }).default ??
      (vfsMod as unknown as Record<string, string>);
    const buffer = await new Promise<Buffer>((resolve) => {
      pdfMake.createPdf(monthlyDoc, undefined, undefined, vfs).getBuffer((buf) => {
        resolve(buf);
      });
    });
    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });
});

describe("Production Clean Start, Bidirectional Sync & Conflict Resolution", () => {
  it("prefills Sem I–VIII, 7 classes per semester, and shared P1–P5 periods without demo students or sync writes", async () => {
    const freshDb = new CollegeAttendanceDB(`clean_${Math.random().toString(36).slice(2)}`);
    await ensureSeeded(freshDb);
    expect(await freshDb.semesters.count()).toBe(8);
    expect(await freshDb.classes.count()).toBe(56);
    expect(await freshDb.periods.count()).toBe(5);
    expect(await freshDb.subjects.count()).toBe(0);
    expect(await freshDb.students.count()).toBe(0);
    expect(await freshDb.sync_queue.count()).toBe(0);

    const p1 = await freshDb.periods.get("per-1");
    expect(p1?.name).toBe("P1");
    expect(p1?.time_label).toBe("09:00–09:50");
    expect(p1?.updated_at).toBe(STARTER_BASELINE_ISO);

    const p5 = await freshDb.periods.get("per-5");
    expect(p5?.name).toBe("P5");
    expect(p5?.time_label).toBe("14:00–14:50");

    // Re-running ensureSeeded preserves customized shared periods
    await upsertPeriod(
      { id: "per-1", name: "P1", time_label: "09:15–10:05", faculty_name: "Faculty A" },
      freshDb
    );
    await ensureSeeded(freshDb);
    expect((await freshDb.periods.get("per-1"))?.time_label).toBe("09:15–10:05");

    // Fresh install receives another faculty member's period timing edit & new period via sync
    const secondDeviceDb = new CollegeAttendanceDB(`clean_dev2_${Math.random().toString(36).slice(2)}`);
    await ensureSeeded(secondDeviceDb);
    const updatedP1 = (await freshDb.periods.get("per-1"))!;
    const addedP6 = await upsertPeriod(
      { name: "P6", time_label: "15:00–15:50", faculty_name: "Faculty A" },
      freshDb
    );
    await applyRemoteSyncSnapshot(
      { periods: [updatedP1, addedP6] },
      secondDeviceDb
    );
    expect((await secondDeviceDb.periods.get("per-1"))?.time_label).toBe("09:15–10:05");
    expect((await secondDeviceDb.periods.get(addedP6.id))?.name).toBe("P6");
  });

  it("uses deterministic session IDs for multi-teacher offline conflict avoidance", async () => {
    const freshDb = new CollegeAttendanceDB(`det_${Math.random().toString(36).slice(2)}`);
    const expectedId = makeDeterministicSessionId(
      "2026-12-12",
      "cls-1",
      "subj-1",
      "per-1"
    );
    const saved = await saveAttendanceRegister(
      {
        date: "2026-12-12",
        semester_id: "sem-1",
        class_id: "cls-1",
        subject_id: "subj-1",
        period_id: "per-1",
        faculty_name: "Prof. A",
        entries: [{ student_id: "stu-1", status: "P" }],
      },
      freshDb
    );
    expect(saved.session.id).toBe(expectedId);
  });

  it("orders and deduplicates sync_queue items respecting foreign-key dependencies", () => {
    const { toPush, supersededIds } = sortAndDedupeSyncQueue([
      {
        id: "q4",
        table_name: "attendance_records",
        record_id: "r1",
        operation: "upsert",
        payload: {},
        status: "pending",
        created_at: "2026-12-12T10:00:04Z",
      },
      {
        id: "q1",
        table_name: "students",
        record_id: "s1",
        operation: "upsert",
        payload: { name: "First" },
        status: "pending",
        created_at: "2026-12-12T10:00:01Z",
      },
      {
        id: "q2",
        table_name: "semesters",
        record_id: "sem1",
        operation: "upsert",
        payload: {},
        status: "pending",
        created_at: "2026-12-12T10:00:02Z",
      },
      {
        id: "q3",
        table_name: "students",
        record_id: "s1",
        operation: "upsert",
        payload: { name: "Second" },
        status: "pending",
        created_at: "2026-12-12T10:00:03Z",
      },
    ]);

    expect(supersededIds).toEqual(["q1"]);
    expect(toPush.map((i) => i.id)).toEqual(["q2", "q3", "q4"]);
  });

  it("merges newer remote rows while preserving newer unsynced local mutations", async () => {
    expect(
      shouldAcceptRemoteRecord(
        "2026-12-12T10:00:00Z",
        "2026-12-12T09:55:00Z",
        "2026-12-12T10:00:01Z"
      )
    ).toBe(false);
    expect(
      shouldAcceptRemoteRecord("2026-12-12T10:00:00Z", "2026-12-12T10:05:00Z")
    ).toBe(true);

    const syncDb = new CollegeAttendanceDB(`merge_${Math.random().toString(36).slice(2)}`);
    await syncDb.semesters.put({
      id: "sem-1",
      name: "Local Newer Sem",
      sort_order: 1,
      is_archived: false,
      created_at: "2026-12-12T10:00:00Z",
      updated_at: "2026-12-12T10:10:00Z",
      updated_by: "Local Faculty",
    });
    await syncDb.sync_queue.put({
      id: "pending-1",
      table_name: "semesters",
      record_id: "sem-1",
      operation: "upsert",
      payload: {},
      status: "pending",
      created_at: "2026-12-12T10:10:00Z",
    });

    const applied = await applyRemoteSyncSnapshot(
      {
        semesters: [
          {
            id: "sem-1",
            name: "Stale Cloud Sem",
            sort_order: 1,
            is_archived: false,
            created_at: "2026-12-12T10:00:00Z",
            updated_at: "2026-12-12T10:02:00Z",
            updated_by: "Remote Faculty",
          },
          {
            id: "sem-2",
            name: "New Cloud Sem",
            sort_order: 2,
            is_archived: false,
            created_at: "2026-12-12T10:05:00Z",
            updated_at: "2026-12-12T10:05:00Z",
            updated_by: "Remote Faculty",
          },
        ],
      },
      syncDb
    );

    expect(applied).toBe(1);
    expect((await syncDb.semesters.get("sem-1"))?.name).toBe("Local Newer Sem");
    expect((await syncDb.semesters.get("sem-2"))?.name).toBe("New Cloud Sem");
  });

  it("uses deterministic session IDs in buildSampleDataset and enqueues restored backup rows", async () => {
    const sample = buildSampleDataset("2026-12-13");
    for (const sess of sample.attendance_sessions) {
      expect(sess.id).toBe(
        makeDeterministicSessionId(
          sess.date,
          sess.class_id,
          sess.subject_id,
          sess.period_id
        )
      );
    }

    const srcDb = new CollegeAttendanceDB(`bak_src_${Math.random().toString(36).slice(2)}`);
    await seedDatabaseWithSample(srcDb, "2026-12-13");
    const payload = await exportFullBackupJson(srcDb);

    const dstDb = new CollegeAttendanceDB(`bak_dst_${Math.random().toString(36).slice(2)}`);
    await importFullBackupJson(JSON.stringify(payload), dstDb);
    const queuedCount = await dstDb.sync_queue.where("status").equals("pending").count();
    const expectedTotal =
      payload.data.semesters.length +
      payload.data.classes.length +
      payload.data.subjects.length +
      (payload.data.subject_enrollments?.length ?? 0) +
      payload.data.periods.length +
      (payload.data.timetable_slots?.length ?? 0) +
      payload.data.students.length +
      payload.data.attendance_sessions.length +
      payload.data.attendance_records.length +
      payload.data.locked_months.length;
    expect(queuedCount).toBe(expectedTotal);
  });
});

describe("Hardening Verification Suite (Period Absentees, Paginated Sync, Quick Add, Monthly Date Grid, PDF)", () => {
  it("groups buildDailyAbsenteesReport separately by period in period mode with period sort order", () => {
    const sample = buildSampleDataset("2026-12-13");
    // Pick dayIdx 1 where B.A Sem III has P1 (subj-eco-301), P2 (subj-his-302), and P3 (subj-soc-303e)
    const targetDate = sample.attendance_sessions[0]!.date;
    const daySessions = sample.attendance_sessions.filter((s) => s.date === targetDate);
    // Ensure a student is absent across two different periods on the same day
    const s1 = daySessions.find((s) => s.class_id === "cls-sem-3-ba-general" && s.period_id === "per-1")!;
    const p2Sess = {
      ...s1,
      id: makeDeterministicSessionId(targetDate, "cls-sem-3-ba-general", "subj-his-302", "per-2"),
      subject_id: "subj-his-302",
      period_id: "per-2",
    };
    const extraRecords: AttendanceRecord[] = [
      ...sample.attendance_records.filter((r) => r.session_id === s1.id),
      {
        id: `${p2Sess.id}__stu-112A004`,
        session_id: p2Sess.id,
        student_id: "stu-112A004",
        status: "A",
        updated_at: s1.updated_at,
        updated_by: "Dr. M. Lotha",
      },
      {
        id: `${p2Sess.id}__stu-112A003`,
        session_id: p2Sess.id,
        student_id: "stu-112A003",
        status: "L",
        updated_at: s1.updated_at,
        updated_by: "Dr. M. Lotha",
      },
    ];

    const periodReport = buildDailyAbsenteesReport({
      mode: "period",
      sessions: [p2Sess, s1], // deliberately reverse order to test sorting
      records: extraRecords,
      students: sample.students,
      classes: sample.classes,
      subjects: sample.subjects,
      periods: sample.periods,
    });

    const divyaKeys = periodReport.absentItems
      .filter((i) => i.student.id === "stu-112A004")
      .map((i) => ({ key: i.groupKey, title: i.groupTitle, subjects: i.subjectLabels }));

    expect(divyaKeys).toEqual([
      {
        key: "per-1__cls-sem-3-ba-general__stu-112A004",
        title: "P1 (09:00–09:50)",
        subjects: ["Microeconomics"],
      },
      {
        key: "per-2__cls-sem-3-ba-general__stu-112A004",
        title: "P2 (10:00–10:50)",
        subjects: ["Indian History"],
      },
    ]);
  });

  it("paginates pullFromSupabase in 1000-row server_updated_at batches and batches pushPendingQueue", async () => {
    const syncDb = new CollegeAttendanceDB(`pg_sync_${Math.random().toString(36).slice(2)}`);

    // Generate 1,250 students on remote server to force 2 pages (1000 + 250)
    const remoteStudents = Array.from({ length: 1250 }, (_, idx) => ({
      id: `stu-remote-${idx + 1}`,
      class_id: "cls-1",
      roll_no: `112A${String(idx + 1).padStart(4, "0")}`,
      name: `Student ${idx + 1}`,
      is_archived: false,
      created_at: "2026-12-10T08:00:00.000Z",
      updated_at: "2026-12-10T08:00:00.000Z",
      server_updated_at: `2026-12-10T08:${String(Math.floor(idx / 60)).padStart(2, "0")}:${String(idx % 60).padStart(2, "0")}.000Z`,
      updated_by: "Prof. Server",
    }));

    const recordedCalls: Array<{ table: string; gteCol?: string; gteVal?: string; range?: [number, number] }> = [];
    const mockPullClient = {
      from: (table: string) => {
        const callInfo: { table: string; gteCol?: string; gteVal?: string; range?: [number, number] } = { table };
        let rangeFrom = 0;
        let rangeTo = 999;
        const builder = {
          select: () => builder,
          order: () => builder,
          range: (from: number, to: number) => {
            rangeFrom = from;
            rangeTo = to;
            callInfo.range = [from, to];
            return builder;
          },
          gte: (col: string, val: string) => {
            callInfo.gteCol = col;
            callInfo.gteVal = val;
            return builder;
          },
          then: (resolve: (res: { data: unknown[]; error: null }) => void) => {
            recordedCalls.push(callInfo);
            const rows =
              table === "students"
                ? remoteStudents.slice(rangeFrom, rangeTo + 1)
                : [];
            resolve({ data: rows, error: null });
          },
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    let savedWatermark: string | undefined;
    const pullRes = await pullFromSupabase(mockPullClient, {
      database: syncDb,
      lastPulledAt: "2026-12-10T07:59:00.000Z",
      onAdvanceWatermark: (ts) => {
        savedWatermark = ts;
      },
    });

    expect(pullRes.appliedCount).toBe(1250);
    expect(await syncDb.students.count()).toBe(1250);
    expect(savedWatermark).toBe(remoteStudents[1249]!.server_updated_at);
    // Stored Dexie rows should have server_updated_at stripped cleanly
    expect("server_updated_at" in ((await syncDb.students.get("stu-remote-1")) as unknown as Record<string, unknown>)).toBe(false);

    const studentPullCalls = recordedCalls.filter((c) => c.table === "students");
    expect(studentPullCalls).toHaveLength(2);
    expect(studentPullCalls[0]?.range).toEqual([0, 999]);
    expect(studentPullCalls[1]?.range).toEqual([1000, 1999]);
    expect(studentPullCalls[0]?.gteCol).toBe("server_updated_at");
    // Applies 10-second overlap window to eliminate cross-table pull races
    expect(studentPullCalls[0]?.gteVal).toBe("2026-12-10T07:58:50.000Z");

    // Verify pushPendingQueue batches 250 items in chunks of 200 (200 + 50) & falls back on chunk error & prunes synced
    const pushItems = Array.from({ length: 250 }, (_, idx) => ({
      id: `q-stu-${idx + 1}`,
      table_name: "students" as const,
      record_id: `stu-push-${idx + 1}`,
      operation: "upsert" as const,
      payload: { id: `stu-push-${idx + 1}`, roll_no: String(idx + 1), name: `Push ${idx + 1}` },
      status: "pending" as const,
      created_at: new Date(Date.parse("2026-12-13T10:00:00Z") + idx * 1000).toISOString(),
    }));
    await syncDb.sync_queue.bulkPut([
      ...pushItems,
      {
        id: "legacy-synced-item",
        table_name: "semesters",
        record_id: "sem-old",
        operation: "upsert",
        payload: {},
        status: "synced",
        created_at: "2026-12-10T00:00:00Z",
      },
    ]);

    const upsertChunkSizes: number[] = [];
    const mockPushClient = {
      from: () => ({
        upsert: async (payload: unknown) => {
          if (Array.isArray(payload)) {
            upsertChunkSizes.push(payload.length);
            if (payload.length === 50) {
              return { error: { message: "Simulated batch error" } };
            }
            return { error: null };
          }
          const single = payload as { id: string };
          if (single.id === "stu-push-250") {
            return { error: { message: "Unique roll violation" } };
          }
          return { error: null };
        },
      }),
    } as unknown as SupabaseClient;

    const pushRes = await pushPendingQueue(mockPushClient, syncDb);
    expect(upsertChunkSizes).toEqual([200, 50]);
    expect(pushRes.pushedCount).toBe(249);
    expect(pushRes.failedCount).toBe(1);
    // Synced items are pruned immediately; only the 1 error item remains
    expect(await syncDb.sync_queue.count()).toBe(1);
    const remaining = await syncDb.sync_queue.toArray();
    expect(remaining[0]?.record_id).toBe("stu-push-250");
    expect(remaining[0]?.status).toBe("error");
  });

  it("preserves unsaved A/L marks during Quick Add and detects dirty state accurately", () => {
    const initialStudents = [
      { id: "stu-1" },
      { id: "stu-2" },
      { id: "stu-3" },
    ];
    const baseline = buildBaselineStatusMap(initialStudents, []);
    expect(baseline).toEqual({ "stu-1": "P", "stu-2": "P", "stu-3": "P" });
    expect(
      hasUnsavedRegisterChanges({
        students: initialStudents,
        statusMap: baseline,
        existingRecords: [],
      })
    ).toBe(false);

    // Faculty marks stu-2 Absent and stu-3 Leave
    const editedMap = { ...baseline, "stu-2": "A" as const, "stu-3": "L" as const };
    expect(
      hasUnsavedRegisterChanges({
        students: initialStudents,
        statusMap: editedMap,
        existingRecords: [],
      })
    ).toBe(true);

    // Quick Add appends stu-4 -> stu-2 (A) and stu-3 (L) MUST remain intact!
    const expandedStudents = [...initialStudents, { id: "stu-4" }];
    const mergedMap = mergeNewStudentsIntoStatusMap(editedMap, expandedStudents, []);
    expect(mergedMap).toEqual({
      "stu-1": "P",
      "stu-2": "A",
      "stu-3": "L",
      "stu-4": "P",
    });
  });

  it("enforces Leave = Present and retains transferred students in Subject Date Grid consolidation", () => {
    const students: StudentRecord[] = [
      {
        id: "s1",
        class_id: "cls-1",
        roll_no: "112A001",
        name: "Aarav",
        is_archived: false,
        created_at: "",
        updated_at: "",
        updated_by: "Prof",
      },
      {
        id: "s-transferred",
        class_id: "cls-2", // transferred to another class mid-month
        roll_no: "112A009",
        name: "Transferred Mid-Month",
        is_archived: false,
        created_at: "",
        updated_at: "",
        updated_by: "Prof",
      },
    ];
    const subject: SubjectRecord = {
      id: "subj-1",
      semester_id: "sem-1",
      class_id: "cls-1",
      name: "Algorithms",
      code: "CS-304",
      is_elective: false,
      elective_student_ids: [],
      sort_order: 1,
      is_archived: false,
      created_at: "",
      updated_at: "",
      updated_by: "Prof",
    };
    const sessions: AttendanceSessionRecord[] = [
      {
        id: "sess-1",
        date: "2026-12-02",
        semester_id: "sem-1",
        class_id: "cls-1",
        subject_id: "subj-1",
        period_id: "per-1",
        faculty_name: "Dr. M. Lotha",
        is_archived: false,
        created_at: "",
        updated_at: "",
        updated_by: "Dr. M. Lotha",
      },
      {
        id: "sess-2",
        date: "2026-12-03",
        semester_id: "sem-1",
        class_id: "cls-1",
        subject_id: "subj-1",
        period_id: "per-1",
        faculty_name: "Dr. M. Lotha",
        is_archived: false,
        created_at: "",
        updated_at: "",
        updated_by: "Dr. M. Lotha",
      },
      {
        id: "sess-3",
        date: "2026-12-04",
        semester_id: "sem-1",
        class_id: "cls-1",
        subject_id: "subj-1",
        period_id: "per-1",
        faculty_name: "Dr. M. Lotha",
        is_archived: false,
        created_at: "",
        updated_at: "",
        updated_by: "Dr. M. Lotha",
      },
    ];
    const records: AttendanceRecord[] = [
      { id: "r1", session_id: "sess-1", student_id: "s1", status: "P", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "r2", session_id: "sess-2", student_id: "s1", status: "L", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "r3", session_id: "sess-3", student_id: "s1", status: "L", updated_at: "", updated_by: "Dr. M. Lotha" },
      { id: "r4", session_id: "sess-1", student_id: "s-transferred", status: "A", updated_at: "", updated_by: "Dr. M. Lotha" },
    ];

    const rows = buildMonthlyConsolidation({
      students,
      classId: "cls-1",
      sessions,
      records,
      subject,
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]?.held).toBe(3);
    expect(rows[0]?.present).toBe(1);
    expect(rows[0]?.leave).toBe(2);
    expect(rows[0]?.absent).toBe(0);
    expect(rows[0]?.percentage).toBe(100);
    expect(rows[0]?.bySessionId).toEqual({
      "sess-1": "P",
      "sess-2": "L",
      "sess-3": "L",
    });

    // Transferred student retained with their historical record
    expect(rows[1]?.student.id).toBe("s-transferred");
    expect(rows[1]?.held).toBe(1);
    expect(rows[1]?.absent).toBe(1);
    expect(rows[1]?.percentage).toBe(0);
    expect(rows[1]?.isShortage).toBe(true);
  });

  it("enforces polished A4 PDF metadata, status labels, multi-chunk pageBreak, and compiles binary PDFs", async () => {
    const sample = buildSampleDataset("2026-12-13");
    const firstClass = sample.classes[0]!;
    const firstSem = sample.semesters[0]!;
    const firstSubj = sample.subjects[0]!;
    const firstPer = sample.periods[0]!;
    const sess = {
      ...sample.attendance_sessions[0]!,
      faculty_name: "Dr. M. Lotha",
    };
    const bscStudents = sample.students.filter((s) => s.class_id === firstClass.id);

    const dailyDoc = buildDailyAttendanceDocDef({
      mode: "class-wise",
      date: sess.date,
      settings: { ...DEFAULT_INSTITUTION_SETTINGS, faculty_name: "Exporter Name" },
      semester: firstSem,
      classItem: firstClass,
      subject: firstSubj,
      period: firstPer,
      sessions: [
        {
          session: sess,
          className: firstClass.name,
          semesterName: firstSem.name,
          subjectName: firstSubj.name,
          subjectCode: firstSubj.code,
          periodName: firstPer.name,
          periodTimeLabel: firstPer.time_label,
          rows: bscStudents.map((student, i) => ({
            student,
            status: i === 0 ? "A" : "P",
          })),
        },
      ],
    });

    const dailyJson = JSON.stringify(dailyDoc);
    // Uses actual session faculty name (Dr. M. Lotha), NOT exporter
    expect(dailyJson).toContain("Dr. M. Lotha");
    expect(dailyJson).not.toContain("Exporter Name");
    expect(dailyJson).toContain("Microeconomics (ECO-301)");
    expect(dailyJson).toContain("P1 (09:00–09:50)");
    expect(dailyJson).toContain('"dontBreakRows":true');

    // Monthly subject-wise with 16 sessions (> 14 chunk) -> triggers pageBreak: "before"
    const manySessions = Array.from({ length: 16 }, (_, idx) => ({
      session: {
        ...sess,
        id: `sess-many-${idx + 1}`,
        date: `2026-12-${String(idx + 1).padStart(2, "0")}`,
      },
      dateLabel: `${idx + 1} Dec`,
      periodLabel: "P1",
      subjectCode: firstSubj.code,
    }));

    const monthlyRows = buildMonthlyConsolidation({
      students: bscStudents,
      classId: firstClass.id,
      sessions: manySessions.map((m) => m.session),
      records: bscStudents.flatMap((stu, sIdx) =>
        manySessions.map((m) => ({
          id: `${m.session.id}__${stu.id}`,
          session_id: m.session.id,
          student_id: stu.id,
          status: (sIdx < 3 ? "A" : "P") as "A" | "P",
          updated_at: "",
          updated_by: "Prof",
        }))
      ),
    });

    const unlockedMonthlyDoc = buildMonthlyStatementDocDef({
      month: "2026-12",
      mode: "subject-wise",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: firstSem.name,
      className: firstClass.name,
      subjectName: firstSubj.name,
      isLocked: false,
      rows: monthlyRows,
      sessions: manySessions,
    });
    const monthlyJson = JSON.stringify(unlockedMonthlyDoc);
    expect(monthlyJson).toContain("DRAFT (UNLOCKED)");
    expect(monthlyJson).toContain("CLASS TOTAL / AVERAGE");
    expect(monthlyJson).toContain('"pageBreak":"before"');
    expect(monthlyJson).toContain("SHORTAGE SUMMARY (< 75.0%)");

    const pdfMakeMod = await import("pdfmake/build/pdfmake");
    const vfsMod = await import("pdfmake/build/vfs_fonts");
    const pdfMake = (pdfMakeMod as unknown as { default?: typeof pdfMakeMod }).default ?? pdfMakeMod;
    const vfs =
      (vfsMod as unknown as { default?: Record<string, string> }).default ??
      (vfsMod as unknown as Record<string, string>);
    const buf = await new Promise<Buffer>((resolve) => {
      pdfMake.createPdf(unlockedMonthlyDoc, undefined, undefined, vfs).getBuffer((b) => resolve(b));
    });
    expect(buf.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Class-wise Monthly PDF closing row displays shortage count or "All >= 75%" instead of duplicate Avg
    const classWiseMonthlyDoc = buildMonthlyStatementDocDef({
      month: "2026-12",
      mode: "class-wise",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: firstSem.name,
      className: firstClass.name,
      isLocked: true,
      lockedBy: "Dr. M. Lotha",
      rows: monthlyRows,
      sessions: manySessions,
    });
    const classWiseJson = JSON.stringify(classWiseMonthlyDoc);
    expect(classWiseJson).toContain("3 Shortage");
    expect(classWiseJson).not.toContain("Avg:");

    const allHealthyDoc = buildMonthlyStatementDocDef({
      month: "2026-12",
      mode: "class-wise",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: firstSem.name,
      className: firstClass.name,
      isLocked: true,
      lockedBy: "Dr. M. Lotha",
      rows: monthlyRows.filter((r) => !r.isShortage),
      sessions: manySessions,
    });
    expect(JSON.stringify(allHealthyDoc)).toContain("All >= 75%");
  });

  it("counts unique students in WhatsApp absentees text and renders grouped subheaders in Daily Absentees PDF", () => {
    const sample = buildSampleDataset("2026-12-13");
    const firstClass = sample.classes[0]!;
    const firstStu = sample.students.find((s) => s.class_id === firstClass.id)!;
    const secondStu = sample.students.find(
      (s) => s.class_id === firstClass.id && s.id !== firstStu.id
    )!;

    const multiPeriodReport = buildDailyAbsenteesReport({
      mode: "period",
      sessions: [
        {
          id: "sess-p1",
          date: "2026-12-13",
          semester_id: firstClass.semester_id,
          class_id: firstClass.id,
          subject_id: sample.subjects[0]!.id,
          period_id: sample.periods[0]!.id,
          faculty_name: "Dr. M. Lotha",
          is_archived: false,
          created_at: "",
          updated_at: "",
          updated_by: "Dr. M. Lotha",
        },
        {
          id: "sess-p2",
          date: "2026-12-13",
          semester_id: firstClass.semester_id,
          class_id: firstClass.id,
          subject_id: sample.subjects[1]!.id,
          period_id: sample.periods[1]!.id,
          faculty_name: "Dr. M. Lotha",
          is_archived: false,
          created_at: "",
          updated_at: "",
          updated_by: "Dr. M. Lotha",
        },
      ],
      records: [
        { id: "r-p1-a", session_id: "sess-p1", student_id: firstStu.id, status: "A", updated_at: "", updated_by: "Prof" },
        { id: "r-p2-a", session_id: "sess-p2", student_id: firstStu.id, status: "A", updated_at: "", updated_by: "Prof" },
        { id: "r-p1-l", session_id: "sess-p1", student_id: secondStu.id, status: "L", updated_at: "", updated_by: "Prof" },
        { id: "r-p2-l", session_id: "sess-p2", student_id: secondStu.id, status: "L", updated_at: "", updated_by: "Prof" },
      ],
      students: sample.students,
      classes: sample.classes,
      subjects: sample.subjects,
      periods: sample.periods,
    });

    // 1 unique absent student appearing across 2 periods -> 1 Student (2 Entries)
    const waText = formatWhatsAppAbsenteesText({
      date: "13 Dec 2026",
      collegeName: DEFAULT_INSTITUTION_SETTINGS.college_name,
      departmentName: DEFAULT_INSTITUTION_SETTINGS.department_name,
      scopeLabel: "All Periods (Period-wise)",
      absentList: multiPeriodReport.absentItems,
      leaveList: multiPeriodReport.leaveItems,
    });
    expect(waText).toContain("ABSENT (A) — 1 Student (2 Entries)");
    expect(waText).toContain("ON LEAVE (L) — Counted as Present (1 Student, 2 Entries)");

    // Daily Absentees PDF renders grouped section subheader rows when multiple periods are present
    const absPdfDoc = buildDailyAbsenteesDocDef({
      date: "2026-12-13",
      mode: "period",
      scopeLabel: "All Periods (Period-wise)",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      absentItems: multiPeriodReport.absentItems,
      leaveItems: multiPeriodReport.leaveItems,
    });
    const absPdfJson = JSON.stringify(absPdfDoc);
    expect(absPdfJson).toContain("P1 (09:00–09:50)");
    expect(absPdfJson).toContain("P2 (10:00–10:50)");
  });

  it("embeds Mount Tiyi College crest header and centered page watermark across all 3 PDF templates", async () => {
    const sample = buildSampleDataset("2026-12-13");
    const firstSem = sample.semesters[0]!;
    const firstClass = sample.classes[0]!;
    const firstSubj = sample.subjects[0]!;
    const firstPer = sample.periods[0]!;
    const firstSess = sample.attendance_sessions.find(
      (s) => s.class_id === firstClass.id
    )!;
    const classStudents = sample.students.filter(
      (s) => s.class_id === firstClass.id
    );

    const dailyDoc = buildDailyAttendanceDocDef({
      mode: "class-wise",
      date: firstSess.date,
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semester: firstSem,
      classItem: firstClass,
      subject: firstSubj,
      period: firstPer,
      sessions: [
        {
          session: firstSess,
          className: firstClass.name,
          semesterName: firstSem.name,
          subjectName: firstSubj.name,
          subjectCode: firstSubj.code,
          periodName: firstPer.name,
          rows: classStudents.map((student) => ({ student, status: "P" })),
        },
      ],
    });

    const absDoc = buildDailyAbsenteesDocDef({
      date: firstSess.date,
      mode: "class",
      scopeLabel: "All Classes",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      absentItems: [],
      leaveItems: [],
    });

    const monthlyDoc = buildMonthlyStatementDocDef({
      month: "2026-12",
      mode: "class-wise",
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semesterName: firstSem.name,
      className: firstClass.name,
      isLocked: false,
      rows: [],
      sessions: [],
    });

    for (const [doc, pageSize] of [
      [dailyDoc, { width: 595.28, height: 841.89, orientation: "portrait" }],
      [absDoc, { width: 595.28, height: 841.89, orientation: "portrait" }],
      [monthlyDoc, { width: 841.89, height: 595.28, orientation: "landscape" }],
    ] as const) {
      expect(doc.images?.mtcCrest).toMatch(/^data:image\/png;base64,/);
      expect(doc.images?.mtcWatermark).toMatch(/^data:image\/png;base64,/);
      expect(JSON.stringify(doc.content)).toContain('"image":"mtcCrest"');
      expect(typeof doc.background).toBe("function");

      const bgNode = (doc.background as DynamicBackground)(1, {
        width: pageSize.width,
        height: pageSize.height,
        orientation: pageSize.orientation,
      }) as ContentImage;
      expect(bgNode.image).toBe("mtcWatermark");
      const pos = bgNode.absolutePosition as { x: number; y: number };
      expect(pos.x).toBeGreaterThan(0);
      expect(pos.y).toBeGreaterThan(0);
    }

    // Verify daily Portrait PDF also compiles cleanly to binary PDF with crest + watermark
    const pdfMakeMod = await import("pdfmake/build/pdfmake");
    const vfsMod = await import("pdfmake/build/vfs_fonts");
    const pdfMake =
      (pdfMakeMod as unknown as { default?: typeof pdfMakeMod }).default ??
      pdfMakeMod;
    const vfs =
      (vfsMod as unknown as { default?: Record<string, string> }).default ??
      (vfsMod as unknown as Record<string, string>);
    const dailyBuf = await new Promise<Buffer>((resolve) => {
      pdfMake
        .createPdf(dailyDoc, undefined, undefined, vfs)
        .getBuffer((b) => resolve(b));
    });
    expect(dailyBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("uses empty default department, blank faculty list, and clears legacy placeholder departments", () => {
    expect(DEFAULT_INSTITUTION_SETTINGS.college_name).toBe("Mount Tiyi College");
    expect(DEFAULT_INSTITUTION_SETTINGS.department_name).toBe("");
    expect(DEFAULT_INSTITUTION_SETTINGS.faculty_name).toBe("");
    expect(DEFAULT_INSTITUTION_SETTINGS.faculty_profiles).toEqual([]);

    const prevWindow = (globalThis as { window?: unknown }).window;
    const store = new Map<string, string>();
    store.set(
      "mtc_attendance_settings_v1",
      JSON.stringify({
        college_name: "Mount Tiyi College",
        department_name: "Department of Computer Science",
        faculty_name: "Prof. R. Das",
        faculty_profiles: [
          "Prof. R. Das",
          "Dr. M. Lotha",
          "Prof. K. Patton",
          "Dr. S. Jamir",
        ],
      })
    );
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    };

    try {
      const upgraded = getInstitutionSettings();
      expect(upgraded.department_name).toBe("");
      expect(upgraded.faculty_name).toBe("");
      expect(upgraded.faculty_profiles).toEqual([]);

      store.set(
        "mtc_attendance_settings_v1",
        JSON.stringify({
          college_name: "Mount Tiyi College",
          department_name: "Wokha, Nagaland • Estd. 1974",
          faculty_name: "Ms. Custom Faculty",
          faculty_profiles: ["Ms. Custom Faculty"],
        })
      );
      const clearedTagline = getInstitutionSettings();
      expect(clearedTagline.department_name).toBe("");
      expect(clearedTagline.faculty_name).toBe("Ms. Custom Faculty");

      store.set(
        "mtc_attendance_settings_v1",
        JSON.stringify({
          college_name: "Mount Tiyi College",
          department_name: "Department of Political Science",
          faculty_name: "Ms. Custom Faculty",
          faculty_profiles: [
            "Prof. R. Das",
            "Dr. M. Lotha",
            "Prof. K. Patton",
            "Dr. S. Jamir",
            "Ms. Custom Faculty",
          ],
        })
      );
      const custom = getInstitutionSettings();
      expect(custom.department_name).toBe("Department of Political Science");
      expect(custom.faculty_name).toBe("Ms. Custom Faculty");
      expect(custom.faculty_profiles).toEqual(["Ms. Custom Faculty"]);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe("Performance Hardening Suite (Overlap Skip, Reference Equality, Parallel Pull, Batched Queue)", () => {
  it("shouldAcceptRemoteRecord rejects equal timestamps (10s overlap) and accepts missing or strictly newer rows", async () => {
    expect(shouldAcceptRemoteRecord(undefined, "2026-12-13T10:00:00.000Z")).toBe(true);
    expect(
      shouldAcceptRemoteRecord(
        "2026-12-13T10:00:00.000Z",
        "2026-12-13T10:00:00.000Z"
      )
    ).toBe(false);
    expect(
      shouldAcceptRemoteRecord(
        "2026-12-13T10:00:00.000Z",
        "2026-12-13T10:00:01.000Z"
      )
    ).toBe(true);

    const perfDb = new CollegeAttendanceDB(`overlap_${Math.random().toString(36).slice(2)}`);
    await perfDb.semesters.put({
      id: "sem-overlap",
      name: "Sem III",
      sort_order: 1,
      is_archived: false,
      created_at: "2026-12-13T09:00:00.000Z",
      updated_at: "2026-12-13T10:00:00.000Z",
      updated_by: "Prof. R. Das",
    });

    const zeroRewrites = await applyRemoteSyncSnapshot(
      {
        semesters: [
          {
            id: "sem-overlap",
            name: "Sem III",
            sort_order: 1,
            is_archived: false,
            created_at: "2026-12-13T09:00:00.000Z",
            updated_at: "2026-12-13T10:00:00.000Z",
            updated_by: "Prof. R. Das",
          },
        ],
      },
      perfDb
    );
    expect(zeroRewrites).toBe(0);
    expect(await applyRemoteSyncSnapshot({}, perfDb)).toBe(0);
  });

  it("mergeNewStudentsIntoStatusMap returns identical reference when no new student IDs exist", () => {
    const prevMap: Record<string, "P" | "A" | "L"> = {
      "stu-1": "P",
      "stu-2": "A",
      "stu-3": "L",
    };
    const sameStudents = [{ id: "stu-1" }, { id: "stu-2" }, { id: "stu-3" }];
    const mergedSame = mergeNewStudentsIntoStatusMap(prevMap, sameStudents, [
      { student_id: "stu-2", status: "P" },
    ]);
    expect(mergedSame).toBe(prevMap);

    const withNew = mergeNewStudentsIntoStatusMap(
      prevMap,
      [...sameStudents, { id: "stu-4" }],
      [{ student_id: "stu-4", status: "L" }]
    );
    expect(withNew).not.toBe(prevMap);
    expect(withNew).toEqual({
      "stu-1": "P",
      "stu-2": "A",
      "stu-3": "L",
      "stu-4": "L",
    });
  });

  it("pullFromSupabase fetches tables concurrently with pagination and advances max server_updated_at", async () => {
    const parallelDb = new CollegeAttendanceDB(`par_pull_${Math.random().toString(36).slice(2)}`);
    const remoteStudents = Array.from({ length: 1100 }, (_, i) => ({
      id: `stu-par-${i + 1}`,
      class_id: "cls-par-1",
      roll_no: `112A${String(i + 1).padStart(4, "0")}`,
      name: `Student ${i + 1}`,
      is_archived: false,
      created_at: "2026-12-13T08:00:00.000Z",
      updated_at: "2026-12-13T08:00:00.000Z",
      server_updated_at: `2026-12-13T08:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
      updated_by: "Prof. Server",
    }));

    const latestSemesterTs = "2026-12-13T09:45:12.000Z";
    let inFlight = 0;
    let maxInFlight = 0;

    const mockClient = {
      from: (table: string) => {
        let fromIdx = 0;
        let toIdx = 999;
        const builder = {
          select: () => builder,
          order: () => builder,
          gte: () => builder,
          range: (from: number, to: number) => {
            fromIdx = from;
            toIdx = to;
            return builder;
          },
          then: (resolve: (res: { data: unknown[]; error: null }) => void) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            setTimeout(() => {
              inFlight -= 1;
              if (table === "students") {
                resolve({
                  data: remoteStudents.slice(fromIdx, toIdx + 1),
                  error: null,
                });
              } else if (table === "semesters" && fromIdx === 0) {
                resolve({
                  data: [
                    {
                      id: "sem-par-1",
                      name: "Sem III",
                      sort_order: 1,
                      is_archived: false,
                      created_at: "2026-12-13T08:00:00.000Z",
                      updated_at: "2026-12-13T09:45:00.000Z",
                      server_updated_at: latestSemesterTs,
                      updated_by: "Prof. Server",
                    },
                  ],
                  error: null,
                });
              } else {
                resolve({ data: [], error: null });
              }
            }, 5);
          },
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    let watermark = "";
    const result = await pullFromSupabase(mockClient, {
      database: parallelDb,
      lastPulledAt: "2026-12-13T07:00:00.000Z",
      onAdvanceWatermark: (ts) => {
        watermark = ts;
      },
    });

    expect(maxInFlight).toBeGreaterThan(1);
    expect(result.appliedCount).toBe(1101);
    expect(result.maxServerUpdatedAt).toBe(latestSemesterTs);
    expect(watermark).toBe(latestSemesterTs);
    expect(await parallelDb.students.count()).toBe(1100);
    expect(await parallelDb.semesters.count()).toBe(1);
  });

  it("saveAttendanceRegister batches sync_queue entries cleanly for session + 65 student rows", async () => {
    const batchDb = new CollegeAttendanceDB(`batch_save_${Math.random().toString(36).slice(2)}`);
    const entries = Array.from({ length: 65 }, (_, i) => ({
      student_id: `stu-b-${i + 1}`,
      status: (i % 10 === 0 ? "A" : i % 15 === 0 ? "L" : "P") as "P" | "A" | "L",
    }));

    const saved = await saveAttendanceRegister(
      {
        date: "2026-12-13",
        semester_id: "sem-3",
        class_id: "cls-sem-3-ba-general",
        subject_id: "subj-1",
        period_id: "per-1",
        faculty_name: "Prof. R. Das",
        entries,
      },
      batchDb
    );

    expect(saved.isUpdate).toBe(false);
    expect(await batchDb.attendance_sessions.count()).toBe(1);
    expect(await batchDb.attendance_records.count()).toBe(65);
    const queued = await batchDb.sync_queue.toArray();
    expect(queued).toHaveLength(66);
    expect(queued.filter((q) => q.status === "pending")).toHaveLength(66);
    expect(queued.filter((q) => q.table_name === "attendance_sessions")).toHaveLength(1);
    expect(queued.filter((q) => q.table_name === "attendance_records")).toHaveLength(65);
  });
});

describe("Leave Remarks & PDF Remarks Rendering", () => {
  it("hasUnsavedRegisterChanges detects noteMap edits on L records and ignores notes when not L", () => {
    const students = [{ id: "s1" }, { id: "s2" }];
    const existingRecords = [
      { student_id: "s1", status: "L" as const, note: "Medical" },
      { student_id: "s2", status: "P" as const, note: "" },
    ];

    const baselineStatuses = buildBaselineStatusMap(students, existingRecords);
    const baselineNotes = buildBaselineNoteMap(students, existingRecords);
    expect(baselineNotes).toEqual({ s1: "Medical", s2: "" });

    // Unchanged status & trimmed note -> not dirty
    expect(
      hasUnsavedRegisterChanges({
        students,
        statusMap: baselineStatuses,
        noteMap: { s1: "  Medical  ", s2: "" },
        existingRecords,
      })
    ).toBe(false);

    // Changing remark on L student -> dirty
    expect(
      hasUnsavedRegisterChanges({
        students,
        statusMap: baselineStatuses,
        noteMap: { s1: "Official Duty", s2: "" },
        existingRecords,
      })
    ).toBe(true);

    // Clearing remark on L student -> dirty
    expect(
      hasUnsavedRegisterChanges({
        students,
        statusMap: baselineStatuses,
        noteMap: { s1: "", s2: "" },
        existingRecords,
      })
    ).toBe(true);

    // Stale note on P student does NOT trigger false dirty state
    expect(
      hasUnsavedRegisterChanges({
        students,
        statusMap: baselineStatuses,
        noteMap: { s1: "Medical", s2: "Sports" },
        existingRecords,
      })
    ).toBe(false);

    // Reference equality when no new students exist
    const sameNotes = mergeNewStudentsIntoNoteMap(baselineNotes, students, existingRecords);
    expect(sameNotes).toBe(baselineNotes);

    // Merging new student preserves unsaved notes
    const mergedNotes = mergeNewStudentsIntoNoteMap(
      { s1: "Sports", s2: "" },
      [...students, { id: "s3" }],
      [...existingRecords, { student_id: "s3", status: "L" as const, note: "NSS/NCC" }]
    );
    expect(mergedNotes).toEqual({ s1: "Sports", s2: "", s3: "NSS/NCC" });
  });

  it("buildDailyAttendanceDocDef prints custom Leave remarks and falls back to Counted Present", () => {
    const sample = buildSampleDataset("2026-12-12");
    const firstSession = sample.attendance_sessions[0]!;
    const firstClass = sample.classes[0]!;
    const firstSem = sample.semesters[0]!;
    const firstSubj = sample.subjects[0]!;
    const firstPer = sample.periods[0]!;
    const [stuA, stuB, stuC] = sample.students.filter((s) => s.class_id === firstClass.id);

    const doc = buildDailyAttendanceDocDef({
      mode: "class-wise",
      date: firstSession.date,
      settings: DEFAULT_INSTITUTION_SETTINGS,
      semester: firstSem,
      classItem: firstClass,
      subject: firstSubj,
      period: firstPer,
      sessions: [
        {
          session: firstSession,
          className: firstClass.name,
          semesterName: firstSem.name,
          subjectName: firstSubj.name,
          subjectCode: firstSubj.code,
          periodName: firstPer.name,
          rows: [
            { student: stuA!, status: "L", note: "Medical" },
            { student: stuB!, status: "L", note: "   " },
            { student: stuC!, status: "P", note: "Ignored note" },
          ],
        },
      ],
    });

    const serialized = JSON.stringify(doc.content);
    expect(serialized).toContain("Medical (Counted Present)");
    expect(serialized).toContain('"Counted Present"');
    expect(serialized).not.toContain("Ignored note");
  });
});

describe("Built-in Admin Portal Helpers, Auth Wall & Access Control", () => {
  const baseProfiles: AdminFacultyProfile[] = [
    {
      id: "u-admin-1",
      email: "admin@example.com",
      display_name: "Vice Principal",
      phone: "9876543210",
      department_name: "Department of English",
      role: "admin",
      is_active: true,
      account_status: "approved",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "u-fac-1",
      email: "teacher@example.com",
      display_name: "Teacher One",
      phone: "9876500001",
      department_name: "Department of English",
      role: "faculty",
      is_active: false,
      account_status: "pending",
      created_at: "2026-01-02T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    },
  ];

  it("includes the 6 exact canonical departments and validates phone numbers", () => {
    expect(DEFAULT_DEPARTMENTS).toEqual([
      "Department of English",
      "Department of Economics",
      "Department of History",
      "Department of Political Science",
      "Department of Education",
      "Department of Sociology",
    ]);
    expect(buildDepartmentOptions([], "")).toEqual([...DEFAULT_DEPARTMENTS]);
    expect(buildDepartmentOptions([], "Department of Commerce")).toEqual([
      "Department of Commerce",
      ...DEFAULT_DEPARTMENTS,
    ]);

    expect(normalizePhoneNumber("  +91  98765   43210 ")).toBe("+91 98765 43210");
    expect(isValidPhoneNumber("9876543210")).toBe(true);
    expect(isValidPhoneNumber("+91 98765-43210")).toBe(true);
    expect(isValidPhoneNumber("12345")).toBe(false);
    expect(isValidPhoneNumber("abc-9876543210")).toBe(false);
  });

  it("normalizes and validates emails for faculty signup and admin helpers", () => {
    expect(normalizeApprovedEmail("  Teacher@Gmail.COM  ")).toBe("teacher@gmail.com");
    expect(isValidEmailAddress("teacher@gmail.com")).toBe(true);
    expect(isValidEmailAddress("not-an-email")).toBe(false);
    expect(isValidEmailAddress("  ")).toBe(false);
    expect(
      resolveProfileAccountStatus({ is_active: false, account_status: "deactivated" })
    ).toBe("deactivated");
    expect(
      resolveProfileAccountStatus({ is_active: false, account_status: "pending" })
    ).toBe("pending");
    expect(
      resolveProfileAccountStatus({ is_active: true, account_status: "approved" })
    ).toBe("approved");
  });

  it("guards against demoting, deactivating, self-removing, or deleting the last active administrator", () => {
    expect(canMutateAdminStatus(baseProfiles, "u-admin-1", "faculty", true)).toBe(false);
    expect(canMutateAdminStatus(baseProfiles, "u-admin-1", "admin", false)).toBe(false);
    expect(canMutateAdminStatus(baseProfiles, "u-admin-1", "admin", true)).toBe(true);
    expect(canMutateAdminStatus(baseProfiles, "u-fac-1", "faculty", true)).toBe(true);

    expect(canDeleteFaculty(baseProfiles, "u-admin-1", "u-admin-1")).toBe(false);
    expect(canDeleteFaculty(baseProfiles, "u-admin-2", "u-admin-1")).toBe(false);
    expect(canDeleteFaculty(baseProfiles, "u-admin-1", "u-fac-1")).toBe(true);

    const withTwoAdmins: AdminFacultyProfile[] = [
      ...baseProfiles,
      {
        id: "u-admin-2",
        email: "principal@example.com",
        display_name: "Principal",
        phone: "9876500002",
        department_name: "Department of History",
        role: "admin",
        is_active: true,
        account_status: "approved",
        created_at: "2026-01-03T00:00:00.000Z",
        updated_at: "2026-01-03T00:00:00.000Z",
      },
    ];
    expect(canMutateAdminStatus(withTwoAdmins, "u-admin-1", "hod", true)).toBe(true);
    expect(canMutateAdminStatus(withTwoAdmins, "u-admin-1", "admin", false)).toBe(true);
    expect(canDeleteFaculty(withTwoAdmins, "u-admin-2", "u-admin-1")).toBe(true);
    expect(canDeleteFaculty(withTwoAdmins, "u-admin-1", "u-admin-1")).toBe(false);
  });

  it("enforces live admin verification, department RPC fallback, status transitions, and Edge Function removal", async () => {
    const deletedRows: Array<{ table: string; col: string; val: string }> = [];
    const updatedPayloads: Array<Record<string, unknown>> = [];
    const invokedFunctions: Array<{ name: string; body: unknown }> = [];

    const makeMockClient = (opts: {
      user: { id: string; email: string } | null;
      ownProfile: AdminFacultyProfile | null;
      departments?: SharedDepartment[];
      rpcResult?: { data: unknown; error: { message: string } | null };
      invokeResult?: { data: unknown; error: { message: string } | null };
    }) =>
      ({
        auth: {
          getSession: async () => ({
            data: { session: opts.user ? { user: opts.user } : null },
            error: null,
          }),
        },
        rpc: async () =>
          opts.rpcResult ?? { data: [], error: null },
        functions: {
          invoke: async (name: string, args?: { body?: unknown }) => {
            invokedFunctions.push({ name, body: args?.body });
            return opts.invokeResult ?? { data: { ok: true }, error: null };
          },
        },
        from: (table: string) => ({
          select: () => {
            const chain = {
              eq: () => chain,
              maybeSingle: async () => ({
                data: table === "faculty_profiles" ? opts.ownProfile : null,
                error: null,
              }),
              order: () => chain,
              then: (resolve: (val: { data: unknown[]; error: null }) => void) => {
                if (table === "faculty_profiles") {
                  resolve({ data: baseProfiles, error: null });
                } else if (table === "departments") {
                  resolve({ data: opts.departments ?? [], error: null });
                } else {
                  resolve({ data: [], error: null });
                }
              },
            };
            return chain;
          },
          insert: (payload: Record<string, unknown>) => ({
            select: () => ({
              single: async () => ({
                data: {
                  ...payload,
                  created_at: "2026-01-04T00:00:00.000Z",
                  updated_at: "2026-01-04T00:00:00.000Z",
                },
                error: null,
              }),
            }),
          }),
          upsert: (payload: Record<string, unknown>) => ({
            select: () => ({
              single: async () => ({
                data: { ...payload, created_at: "2026-01-04T00:00:00.000Z" },
                error: null,
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => ({
            eq: async () => {
              updatedPayloads.push(payload);
              return { error: null };
            },
          }),
          delete: () => ({
            eq: async (col: string, val: string) => {
              deletedRows.push({ table, col, val });
              return { error: null };
            },
          }),
        }),
      }) as unknown as SupabaseClient;

    const unauth = await fetchAdminPortalData(
      makeMockClient({ user: null, ownProfile: null })
    );
    expect(unauth.status).toBe("unauthenticated");

    const pendingUser = await fetchAdminPortalData(
      makeMockClient({
        user: { id: "u-fac-1", email: "teacher@example.com" },
        ownProfile: baseProfiles[1]!,
      })
    );
    expect(pendingUser.status).toBe("forbidden");

    const nonAdmin = await fetchAdminPortalData(
      makeMockClient({
        user: { id: "u-fac-1", email: "teacher@example.com" },
        ownProfile: {
          ...baseProfiles[1]!,
          is_active: true,
          account_status: "approved",
        },
      })
    );
    expect(nonAdmin.status).toBe("forbidden");

    const okRes = await fetchAdminPortalData(
      makeMockClient({
        user: { id: "u-admin-1", email: "admin@example.com" },
        ownProfile: baseProfiles[0]!,
      })
    );
    expect(okRes.status).toBe("ok");
    if (okRes.status === "ok") {
      expect(okRes.profiles).toHaveLength(2);
      expect(okRes.departments).toEqual([]);
    }

    const adminClient = makeMockClient({
      user: { id: "u-admin-1", email: "admin@example.com" },
      ownProfile: baseProfiles[0]!,
    });

    await expect(
      updateFacultyAccount(
        {
          id: "u-admin-1",
          role: "faculty",
          is_active: false,
          account_status: "deactivated",
          department_name: "",
        },
        baseProfiles,
        adminClient
      )
    ).rejects.toThrow("last active administrator");

    await updateFacultyAccount(
      {
        id: "u-fac-1",
        role: "admin",
        is_active: true,
        account_status: "approved",
        department_name: "Department of Economics",
      },
      baseProfiles,
      adminClient
    );
    expect(updatedPayloads[0]).toMatchObject({
      role: "admin",
      is_active: true,
      account_status: "approved",
      department_name: "Department of Economics",
    });
    expect(updatedPayloads[0]).not.toHaveProperty("display_name");

    await expect(
      updateFacultyAccount(
        {
          id: "u-fac-1",
          display_name: "   ",
          role: "faculty",
          is_active: true,
          account_status: "approved",
          department_name: "Department of Economics",
        },
        baseProfiles,
        adminClient
      )
    ).rejects.toThrow("Faculty name cannot be empty");

    await updateFacultyAccount(
      {
        id: "u-fac-1",
        display_name: "  Dr. A. Lotha  ",
        role: "faculty",
        is_active: true,
        account_status: "approved",
        department_name: "Department of Economics",
      },
      baseProfiles,
      adminClient
    );
    expect(updatedPayloads[1]).toMatchObject({
      display_name: "Dr. A. Lotha",
      role: "faculty",
      department_name: "Department of Economics",
    });

    await expect(
      deleteFacultyAccount(
        { targetUserId: "u-admin-1", currentUserId: "u-admin-1" },
        baseProfiles,
        adminClient
      )
    ).rejects.toThrow("own active admin account");

    await expect(
      deleteFacultyAccount(
        { targetUserId: "u-admin-1", currentUserId: "u-other" },
        baseProfiles,
        adminClient
      )
    ).rejects.toThrow("last active administrator");

    await deleteFacultyAccount(
      { targetUserId: "u-fac-1", currentUserId: "u-admin-1" },
      baseProfiles,
      adminClient
    );
    expect(invokedFunctions).toContainEqual({
      name: "admin-delete-faculty",
      body: { userId: "u-fac-1" },
    });

    const fallbackDepts = await fetchSignupDepartments(adminClient);
    expect(fallbackDepts.map((d) => d.name)).toEqual([...DEFAULT_DEPARTMENTS]);

    const liveDeptsClient = makeMockClient({
      user: null,
      ownProfile: null,
      rpcResult: {
        data: [
          { id: "dept-english", name: "Department of English", sort_order: 1 },
          { id: "dept-commerce", name: "Department of Commerce", sort_order: 2 },
        ],
        error: null,
      },
    });
    const liveDepts = await fetchSignupDepartments(liveDeptsClient);
    expect(liveDepts.map((d) => d.name)).toEqual([
      "Department of English",
      "Department of Commerce",
    ]);

    await expect(
      addApprovedFacultyEmail(
        {
          email: "bad-email",
          department_name: "Department of English",
          role: "faculty",
          added_by: "Vice Principal",
        },
        adminClient
      )
    ).rejects.toThrow("valid faculty email");

    await expect(
      addSharedDepartment(
        { name: "   ", created_by: "Vice Principal", existing: [] },
        adminClient
      )
    ).rejects.toThrow("Enter a department name.");

    const createdDept = await addSharedDepartment(
      {
        name: "  Department of English  ",
        created_by: "Vice Principal",
        existing: [],
      },
      adminClient
    );
    expect(createdDept.name).toBe("Department of English");
    expect(createdDept.sort_order).toBe(1);

    await expect(
      addSharedDepartment(
        {
          name: "department of english",
          created_by: "Vice Principal",
          existing: [createdDept],
        },
        adminClient
      )
    ).rejects.toThrow("already in the shared departments list");

    await removeSharedDepartment(createdDept.id, adminClient);
    expect(deletedRows).toContainEqual({
      table: "departments",
      col: "id",
      val: createdDept.id,
    });
  });
});

describe("Archived Student Permanent Deletion & Offline Tombstones", () => {
  it("guards local permanent deletion and records a tombstone while cleaning references", async () => {
    const testDb = new CollegeAttendanceDB(`tombstone-local-${Date.now()}`);
    try {
      await seedDatabaseWithSample(testDb, "2026-12-10");
      const activeStudent = await addStudent(
        {
          class_id: "cls-sem-3-ba-general",
          roll_no: "999ERR1",
          name: "Mistake Entry",
          faculty_name: "Vice Principal",
        },
        testDb
      );

      // Attach mistaken student to an elective subject roster
      const allSubjs = await testDb.subjects.toArray();
      const elective = allSubjs.find((s) => s.is_elective)!;
      await testDb.subjects.put({
        ...elective,
        elective_student_ids: [...elective.elective_student_ids, activeStudent.id],
      });

      // Cannot delete while still active
      await expect(
        permanentlyDeleteArchivedStudentLocal(
          {
            studentId: activeStudent.id,
            confirmName: "Mistake Entry",
            deletedBy: "Vice Principal",
          },
          testDb
        )
      ).rejects.toThrow("Archive the student");

      await setStudentArchived(activeStudent.id, true, "Vice Principal", testDb);

      // Cannot delete with mismatched confirmation name
      await expect(
        permanentlyDeleteArchivedStudentLocal(
          {
            studentId: activeStudent.id,
            confirmName: "Wrong Name",
            deletedBy: "Vice Principal",
          },
          testDb
        )
      ).rejects.toThrow('Type "Mistake Entry"');

      // Cannot delete an archived student who already has attendance records
      const studentWithHistory = (await testDb.students.toArray()).find(
        (s) => s.id !== activeStudent.id
      )!;
      await setStudentArchived(studentWithHistory.id, true, "Vice Principal", testDb);
      await expect(
        permanentlyDeleteArchivedStudentLocal(
          {
            studentId: studentWithHistory.id,
            confirmName: studentWithHistory.name,
            deletedBy: "Vice Principal",
          },
          testDb
        )
      ).rejects.toThrow("attendance record(s)");

      // Succeeds for archived student with 0 records (case-insensitive trimmed name)
      const tombstone = await permanentlyDeleteArchivedStudentLocal(
        {
          studentId: activeStudent.id,
          confirmName: "  mistake entry ",
          deletedBy: "Vice Principal",
        },
        testDb
      );

      expect(tombstone.id).toBe(`students__${activeStudent.id}`);
      expect(await testDb.students.get(activeStudent.id)).toBeUndefined();
      expect(await testDb.deletion_tombstones.get(tombstone.id)).toBeTruthy();

      const updatedElective = await testDb.subjects.get(elective.id);
      expect(updatedElective?.elective_student_ids).not.toContain(activeStudent.id);

      const queueForStudent = (await testDb.sync_queue.toArray()).filter(
        (q) => q.table_name === "students" && q.record_id === activeStudent.id
      );
      expect(queueForStudent).toHaveLength(1);
      expect(queueForStudent[0]?.operation).toBe("delete");
      expect(queueForStudent[0]?.payload).toMatchObject({
        confirm_name: "mistake entry",
      });

      // Backup preserves deletion_tombstones and drops tombstoned students on restore
      const backup = await exportFullBackupJson(testDb);
      expect(backup.data.deletion_tombstones).toHaveLength(1);
    } finally {
      await testDb.delete();
    }
  });

  it("prevents zombie resurrection when remote snapshots include tombstoned students", async () => {
    const testDb = new CollegeAttendanceDB(`tombstone-sync-${Date.now()}`);
    try {
      await seedDatabaseWithSample(testDb, "2026-12-10");
      const victim = await addStudent(
        {
          class_id: "cls-sem-3-ba-general",
          roll_no: "999DEL1",
          name: "Duplicate Student",
          faculty_name: "Teacher",
        },
        testDb
      );

      const deletedAt = "2026-12-14T12:00:00.000Z";
      await applyRemoteSyncSnapshot(
        {
          deletion_tombstones: [
            {
              id: `students__${victim.id}`,
              table_name: "students",
              record_id: victim.id,
              deleted_by: "Vice Principal",
              deleted_at: deletedAt,
              server_updated_at: deletedAt,
            },
          ],
          students: [
            {
              ...victim,
              updated_at: "2026-12-14T12:05:00.000Z",
            },
          ],
        },
        testDb
      );

      expect(await testDb.students.get(victim.id)).toBeUndefined();
      const staleUpserts = (await testDb.sync_queue.toArray()).filter(
        (q) =>
          q.table_name === "students" &&
          q.record_id === victim.id &&
          q.operation === "upsert"
      );
      expect(staleUpserts).toHaveLength(0);

      // A later pull still cannot resurrect the tombstoned student
      await applyRemoteSyncSnapshot(
        {
          students: [{ ...victim, updated_at: "2026-12-15T00:00:00.000Z" }],
        },
        testDb
      );
      expect(await testDb.students.get(victim.id)).toBeUndefined();
    } finally {
      await testDb.delete();
    }
  });

  it("uses delete_archived_student_permanently RPC for online deletes, pushPendingQueue, and pulls tombstones", async () => {
    const testDb = new CollegeAttendanceDB(`tombstone-rpc-${Date.now()}`);
    try {
      await seedDatabaseWithSample(testDb, "2026-12-10");
      const stu = await addStudent(
        {
          class_id: "cls-sem-3-ba-general",
          roll_no: "999RPC1",
          name: "Typo Name",
          faculty_name: "Vice Principal",
        },
        testDb
      );
      await setStudentArchived(stu.id, true, "Vice Principal", testDb);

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
                id: `students__${args.p_student_id}`,
                table_name: "students",
                record_id: args.p_student_id,
                deleted_by: "Vice Principal",
                deleted_at: "2026-12-14T12:10:00.000Z",
              },
            },
            error: null,
          };
        },
        from: (table: string) => ({
          select: () => {
            const chain = {
              order: () => chain,
              range: () => chain,
              gte: () => chain,
              then: (
                resolve: (val: {
                  data: unknown[];
                  error: { code?: string; message: string } | null;
                }) => void
              ) => {
                if (table === "deletion_tombstones") {
                  resolve({
                    data: [],
                    error: { code: "PGRST205", message: "Could not find the table" },
                  });
                  return;
                }
                resolve({ data: [], error: null });
              },
            };
            return chain;
          },
        }),
      } as unknown as SupabaseClient;

      // Server refusal aborts deletion locally
      rpcError = {
        message: "Cannot permanently delete: student has 2 attendance record(s).",
      };
      await expect(
        deleteArchivedStudentWithSync(
          {
            studentId: stu.id,
            confirmName: "Typo Name",
            deletedBy: "Vice Principal",
          },
          { clientOverride: mockClient, database: testDb }
        )
      ).rejects.toThrow("2 attendance record(s)");
      expect(await testDb.students.get(stu.id)).toBeTruthy();

      // Server success deletes locally and records tombstone without queueing another delete
      rpcError = null;
      await deleteArchivedStudentWithSync(
        {
          studentId: stu.id,
          confirmName: "Typo Name",
          deletedBy: "Vice Principal",
        },
        { clientOverride: mockClient, database: testDb }
      );
      expect(rpcCalls.at(-1)).toEqual({
        fn: "delete_archived_student_permanently",
        args: { p_student_id: stu.id, p_confirm_name: "Typo Name" },
      });
      expect(await testDb.students.get(stu.id)).toBeUndefined();
      expect(await testDb.deletion_tombstones.get(`students__${stu.id}`)).toBeTruthy();

      // Queued local student delete routes through RPC in pushPendingQueue
      const queuedStu = await addStudent(
        {
          class_id: "cls-sem-3-ba-general",
          roll_no: "999QUE1",
          name: "Queued Typo",
          faculty_name: "Vice Principal",
        },
        testDb
      );
      await setStudentArchived(queuedStu.id, true, "Vice Principal", testDb);
      await permanentlyDeleteArchivedStudentLocal(
        {
          studentId: queuedStu.id,
          confirmName: "Queued Typo",
          deletedBy: "Vice Principal",
          enqueueForSync: true,
        },
        testDb
      );
      const pushRes = await pushPendingQueue(mockClient, testDb);
      expect(pushRes.failedCount).toBe(0);
      expect(rpcCalls.at(-1)).toEqual({
        fn: "delete_archived_student_permanently",
        args: { p_student_id: queuedStu.id, p_confirm_name: "Queued Typo" },
      });

      // pullFromSupabase skips missing deletion_tombstones table gracefully
      const pullRes = await pullFromSupabase(mockClient, { database: testDb });
      expect(pullRes.appliedCount).toBe(0);
    } finally {
      await testDb.delete();
    }
  });

  it("prevents duplicate Semester, Class, Subject, and Period names (active, archived, and restore)", async () => {
    const testDb = new CollegeAttendanceDB(`dup-master-${Date.now()}`);
    try {
      await ensureSeeded(testDb);

      // Active duplicate semester (case & whitespace insensitive)
      await expect(
        upsertSemester({ name: "  sem   i ", faculty_name: "Admin" }, testDb)
      ).rejects.toThrow('Semester "Sem I" already exists.');

      // Archived duplicate semester prompts restore instead of duplicate creation
      await setMasterItemArchived("semesters", "sem-1", true, "Admin", testDb);
      await expect(
        upsertSemester({ name: "Sem I", faculty_name: "Admin" }, testDb)
      ).rejects.toThrow("already exists in Archived");

      // Active duplicate class in same semester blocked, same class name in another semester allowed
      await expect(
        upsertClass(
          {
            semester_id: "sem-2",
            name: "  english  (hons) ",
            faculty_name: "Admin",
          },
          testDb
        )
      ).rejects.toThrow('Class "English (Hons)" already exists in this semester.');

      // Active duplicate subject in same class blocked; same name allowed in different class
      const subj1 = await upsertSubject(
        {
          semester_id: "sem-2",
          class_id: "cls-sem-2-english-hons",
          name: "Poetry I",
          is_elective: false,
          elective_student_ids: [],
          faculty_name: "Admin",
        },
        testDb
      );
      await expect(
        upsertSubject(
          {
            semester_id: "sem-2",
            class_id: "cls-sem-2-english-hons",
            name: " poetry   i ",
            is_elective: false,
            elective_student_ids: [],
            faculty_name: "Admin",
          },
          testDb
        )
      ).rejects.toThrow('Subject "Poetry I" already exists in this class.');

      // Editing existing subject in-place succeeds
      await upsertSubject(
        {
          id: subj1.id,
          semester_id: "sem-2",
          class_id: "cls-sem-2-english-hons",
          name: "Poetry I",
          code: "ENG-201",
          is_elective: false,
          elective_student_ids: [],
          faculty_name: "Admin",
        },
        testDb
      );

      // Active duplicate period blocked
      await expect(
        upsertPeriod({ name: " p1 ", faculty_name: "Admin" }, testDb)
      ).rejects.toThrow('Period "P1" already exists.');

      // Restoring an archived duplicate is blocked when an active match exists
      const nowIso = new Date().toISOString();
      await testDb.semesters.put({
        id: "sem-dup-archived",
        name: "Sem II",
        sort_order: 99,
        is_archived: true,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: "Admin",
      });
      await expect(
        setMasterItemArchived("semesters", "sem-dup-archived", false, "Admin", testDb)
      ).rejects.toThrow('Cannot restore: active "Sem II" already exists.');
    } finally {
      await testDb.delete();
    }
  });
});
