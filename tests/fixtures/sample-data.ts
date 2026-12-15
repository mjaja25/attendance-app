import {
  CollegeAttendanceDB,
  getTodayLocalDate,
  makeDeterministicEnrollmentId,
  makeDeterministicSessionId,
  makeDeterministicTimetableSlotId,
} from "@/lib/db";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  AttendanceStatus,
  ClassRecord,
  DayOfWeek,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectRecord,
  TimetableSlotRecord,
} from "@/lib/types";

function formatDateFromParts(year: number, monthIndex0: number, day: number): string {
  const dt = new Date(year, monthIndex0, day);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Test-only fixture builder (kept strictly outside production `src/`):
 * 2 Semesters, 2 Classes, 4 Subjects (3 Core + 1 Elective with normalized enrollments),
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

  const ba3StatusMatrix: Record<string, AttendanceStatus[]> = {
    "stu-112A001": ["P", "P", "P", "P", "P", "P", "P", "P", "P"],
    "stu-112A002": ["P", "P", "P", "A", "P", "P", "P", "P", "P"],
    "stu-112A003": ["P", "L", "P", "P", "L", "P", "P", "L", "P"],
    "stu-112A004": ["A", "A", "P", "A", "P", "A", "A", "P", "A"],
    "stu-112A005": ["P", "P", "P", "P", "P", "P", "P", "P", "P"],
    "stu-112A006": ["P", "P", "A", "P", "P", "P", "P", "P", "P"],
    "stu-112A007": ["P", "P", "P", "P", "A", "P", "P", "P", "P"],
    "stu-112A008": ["A", "P", "A", "A", "P", "A", "A", "P", "A"],
    "stu-112A009": ["P", "P", "L", "P", "P", "P", "L", "P", "P"],
    "stu-112A010": ["P", "P", "P", "P", "P", "P", "P", "A", "P"],
  };

  let ba3SessionIndex = 0;
  sampleDays.forEach((dateStr, dayIdx) => {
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

export async function seedDatabaseWithSample(
  database: CollegeAttendanceDB,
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
}
