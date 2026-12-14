export type AttendanceStatus = "P" | "A" | "L";

export type FacultyRole = "faculty" | "hod" | "admin";
export type AccountStatus = "pending" | "approved" | "deactivated";

export interface SemesterRecord {
  id: string;
  name: string;
  sort_order: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string;
}

export interface ClassRecord {
  id: string;
  semester_id: string;
  name: string;
  sort_order: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string;
}

export interface SubjectRecord {
  id: string;
  semester_id: string;
  class_id: string;
  name: string;
  code: string;
  is_elective: boolean;
  elective_student_ids: string[];
  sort_order: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string;
}

export interface PeriodRecord {
  id: string;
  name: string;
  time_label: string;
  sort_order: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string;
}

export interface StudentRecord {
  id: string;
  class_id: string;
  roll_no: string;
  name: string;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string;
}

export interface AttendanceSessionRecord {
  id: string;
  date: string; // YYYY-MM-DD
  semester_id: string;
  class_id: string;
  subject_id: string;
  period_id: string;
  faculty_name: string;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string;
}

export interface AttendanceRecord {
  id: string; // deterministic: `${session_id}__${student_id}`
  session_id: string;
  student_id: string;
  status: AttendanceStatus;
  note?: string;
  updated_at: string;
  updated_by: string;
}

export interface LockedMonthRecord {
  id: string; // `${month}__${class_id}`
  month: string; // YYYY-MM
  class_id: string; // specific class_id or "ALL"
  is_locked: boolean;
  locked_by: string;
  locked_at: string;
  updated_at: string;
}

export type SyncableTableName =
  | "semesters"
  | "classes"
  | "subjects"
  | "periods"
  | "students"
  | "attendance_sessions"
  | "attendance_records"
  | "locked_months";

export type SyncOperation = "upsert" | "delete";
export type SyncItemStatus = "pending" | "synced" | "error";

export interface SyncQueueItem {
  id: string;
  table_name: SyncableTableName;
  record_id: string;
  operation: SyncOperation;
  payload: Record<string, unknown>;
  status: SyncItemStatus;
  created_at: string;
  synced_at?: string;
  error_message?: string;
}

export interface InstitutionSettings {
  college_name: string;
  department_name: string;
  faculty_name: string;
  faculty_profiles: string[];
  supabase_url: string;
  supabase_anon_key: string;
  last_synced_at?: string;
  last_pulled_at?: string;
  auth_user_id?: string;
  auth_email?: string;
  auth_phone?: string;
  auth_department?: string;
  auth_role?: FacultyRole;
  auth_status?: AccountStatus;
}

export interface DeletionTombstoneRecord {
  id: string; // deterministic: `${table_name}__${record_id}`
  table_name: "students";
  record_id: string;
  deleted_by: string;
  deleted_at: string;
  server_updated_at?: string;
}

export interface RemoteSyncSnapshot {
  semesters?: SemesterRecord[];
  classes?: ClassRecord[];
  subjects?: SubjectRecord[];
  periods?: PeriodRecord[];
  students?: StudentRecord[];
  attendance_sessions?: AttendanceSessionRecord[];
  attendance_records?: AttendanceRecord[];
  locked_months?: LockedMonthRecord[];
  deletion_tombstones?: DeletionTombstoneRecord[];
}

export interface AttendanceSummary {
  held: number;
  present: number;
  absent: number;
  leave: number;
  attended: number;
  percentage: number;
  isShortage: boolean;
}

export interface MonthlyStudentSummary extends AttendanceSummary {
  student: StudentRecord;
  bySessionId: Record<string, AttendanceStatus>;
}

export interface AbsenteesGroupItem {
  student: StudentRecord;
  periodLabels: string[];
  subjectLabels: string[];
  classLabel: string;
  groupKey: string;
  groupTitle: string;
  sectionKey?: string;
  sectionOrder?: number;
}

export interface DailyAbsenteesGrouped {
  absentItems: AbsenteesGroupItem[];
  leaveItems: AbsenteesGroupItem[];
}

export interface ParsedBulkStudentRow {
  lineNumber: number;
  roll_no: string;
  name: string;
  status: "valid" | "duplicate_existing" | "duplicate_batch" | "invalid";
  error?: string;
}
