import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  ClassRecord,
  LockedMonthRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
} from "./types";

export interface ActiveMasterListsSnapshot {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  periods: PeriodRecord[];
}

export interface AllMasterListsSnapshot extends ActiveMasterListsSnapshot {
  students: StudentRecord[];
}

export interface RollCallSessionSnapshot {
  contextKey: string;
  existingSession: AttendanceSessionRecord | null;
  existingRecords: AttendanceRecord[];
  classStudents: StudentRecord[];
  monthLockRecord: LockedMonthRecord | null;
  monthSessionsForClass: AttendanceSessionRecord[];
  monthRecordsForClass: AttendanceRecord[];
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
}

export const viewCache: {
  activeMaster: ActiveMasterListsSnapshot | null;
  absenteesMaster: {
    semesters: SemesterRecord[];
    allClasses: ClassRecord[];
    subjects: SubjectRecord[];
    periods: PeriodRecord[];
  } | null;
  monthlyMaster: {
    semesters: SemesterRecord[];
    allClasses: ClassRecord[];
    allSubjects: SubjectRecord[];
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
