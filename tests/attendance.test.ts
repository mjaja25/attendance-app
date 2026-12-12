import { beforeEach, describe, expect, it } from "vitest";
import {
  buildDailyAbsenteesReport,
  buildMonthlyConsolidation,
  calculateAttendanceSummary,
  calculateSummaryFromStatuses,
  compareRollNumbers,
  formatWhatsAppAbsenteesText,
  getEffectiveStudentsForSession,
  isRollNumberUnique,
  parseBulkCsvStudents,
  sortStudentsByRoll,
} from "@/lib/attendance-math";
import {
  CollegeAttendanceDB,
  addStudent,
  applyRemoteSyncSnapshot,
  buildSampleDataset,
  ensureSeeded,
  exportFullBackupJson,
  importFullBackupJson,
  makeDeterministicSessionId,
  saveAttendanceRegister,
  seedDatabaseWithSample,
  setStudentArchived,
  shouldAcceptRemoteRecord,
  toggleMonthLock,
  updateStudent,
} from "@/lib/db";
import { sortAndDedupeSyncQueue } from "@/lib/sync";
import {
  buildDailyAbsenteesDocDef,
  buildDailyAttendanceDocDef,
  buildMonthlyStatementDocDef,
} from "@/lib/pdf-generator";
import { DEFAULT_INSTITUTION_SETTINGS } from "@/lib/settings";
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
      departmentName: "CS Dept",
      scopeLabel: "B.Sc CS II",
      absentList: [
        {
          student: s1,
          periodLabels: ["P1", "P2"],
          subjectLabels: ["Data Structures"],
          classLabel: "B.Sc CS II",
          groupKey: "k1",
          groupTitle: "B.Sc CS II",
        },
      ],
      leaveList: [
        {
          student: s2,
          periodLabels: ["P1"],
          subjectLabels: ["Data Structures"],
          classLabel: "B.Sc CS II",
          groupKey: "k2",
          groupTitle: "B.Sc CS II",
        },
      ],
    });
    expect(msg).toContain("ABSENT (A) — 1 Student");
    expect(msg).toContain("112A004 — Divya Nair [B.Sc CS II | P1, P2]");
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
        class_id: "cls-bsc-cs-2",
        subject_id: "subj-cs-302",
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
        class_id: "cls-bsc-cs-2",
        subject_id: "subj-cs-302",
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
      .equals(["2026-12-15", "cls-bsc-cs-2", "subj-cs-302", "per-4"])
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
    await toggleMonthLock("2026-12", "cls-bsc-cs-2", "Prof. R. Das", testDb);

    await expect(
      saveAttendanceRegister(
        {
          date: "2026-12-12",
          semester_id: "sem-3",
          class_id: "cls-bsc-cs-2",
          subject_id: "subj-cs-302",
          period_id: "per-2",
          faculty_name: "Prof. R. Das",
          entries: [{ student_id: "stu-112A001", status: "P" }],
        },
        testDb
      )
    ).rejects.toThrow(/locked/i);

    await toggleMonthLock("2026-12", "cls-bsc-cs-2", "Prof. R. Das", testDb);
    const saved = await saveAttendanceRegister(
      {
        date: "2026-12-12",
        semester_id: "sem-3",
        class_id: "cls-bsc-cs-2",
        subject_id: "subj-cs-302",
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
          class_id: "cls-bsc-cs-2",
          roll_no: "112a001",
          name: "Duplicate",
          faculty_name: "Prof. R. Das",
        },
        testDb
      )
    ).rejects.toThrow(/already assigned/i);

    const added = await addStudent(
      {
        class_id: "cls-bsc-cs-2",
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
        class_id: "cls-bsc-cs-2",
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
    expect(payload.schema_version).toBe(1);
    expect(payload.data.students).toHaveLength(15);

    const restoredDb = new CollegeAttendanceDB(`restore_${Math.random().toString(36).slice(2)}`);
    await importFullBackupJson(JSON.stringify(payload), restoredDb);
    expect(await restoredDb.students.count()).toBe(15);
    expect(await restoredDb.subjects.count()).toBe(4);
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
      scopeLabel: "Sem III • B.Sc CS II",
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
  it("starts completely blank when ensureSeeded runs on a fresh database", async () => {
    const freshDb = new CollegeAttendanceDB(`clean_${Math.random().toString(36).slice(2)}`);
    await ensureSeeded(freshDb);
    expect(await freshDb.semesters.count()).toBe(0);
    expect(await freshDb.students.count()).toBe(0);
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
});
