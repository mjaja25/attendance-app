import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  ClassRecord,
  LockedMonthRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectRecord,
  TimetableSlotRecord,
} from "./types";

export interface ActiveMasterListsSnapshot {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  subjectEnrollments: SubjectEnrollmentRecord[];
  periods: PeriodRecord[];
  timetableSlots: TimetableSlotRecord[];
}

export interface AllMasterListsSnapshot extends ActiveMasterListsSnapshot {
  students: StudentRecord[];
}

export interface RollCallSessionSnapshot {
  contextKey: string;
  existingSession: AttendanceSessionRecord | null;
  existingRecords: AttendanceRecord[];
  allStudents: StudentRecord[];
  classStudents: StudentRecord[];
  sameDaySessions: AttendanceSessionRecord[];
  sameDayRecords: AttendanceRecord[];
  monthLockRecord: LockedMonthRecord | null;
  monthSessionsForSubject: AttendanceSessionRecord[];
  monthRecordsForSubject: AttendanceRecord[];
}

export interface AbsenteesDaySnapshot {
  date: string;
  sessionsOnDate: AttendanceSessionRecord[];
  recordsOnDate: AttendanceRecord[];
  studentsOnDate: StudentRecord[];
}

export interface MonthlyReportSnapshot {
  queryKey: string;
  filteredSessions: AttendanceSessionRecord[];
  filteredRecords: AttendanceRecord[];
  studentsForReport: StudentRecord[];
  monthLockRecord: LockedMonthRecord | null;
  hostClassLockRecord?: LockedMonthRecord | null;
}

export const viewCache: {
  activeMaster: ActiveMasterListsSnapshot | null;
  absenteesMaster: {
    semesters: SemesterRecord[];
    allClasses: ClassRecord[];
    subjects: SubjectRecord[];
    subjectEnrollments: SubjectEnrollmentRecord[];
    periods: PeriodRecord[];
  } | null;
  monthlyMaster: {
    semesters: SemesterRecord[];
    allClasses: ClassRecord[];
    allSubjects: SubjectRecord[];
    activeSubjects: SubjectRecord[];
    subjectEnrollments: SubjectEnrollmentRecord[];
    students: Array<Pick<StudentRecord, "id" | "class_id" | "is_archived">>;
    periods: PeriodRecord[];
    sessionMonths: string[];
  } | null;
  manageMaster: AllMasterListsSnapshot | null;
  rollCallSession: RollCallSessionSnapshot | null;
  absenteesDay: AbsenteesDaySnapshot | null;
  monthlyReport: MonthlyReportSnapshot | null;
} = {
  activeMaster: null,
  absenteesMaster: null,
  monthlyMaster: null,
  manageMaster: null,
  rollCallSession: null,
  absenteesDay: null,
  monthlyReport: null,
};

export function invalidateDataViewCaches(): void {
  viewCache.rollCallSession = null;
  viewCache.absenteesDay = null;
  viewCache.monthlyReport = null;
  viewCache.monthlyMaster = null;
  viewCache.absenteesMaster = null;
  viewCache.activeMaster = null;
  viewCache.manageMaster = null;
}
