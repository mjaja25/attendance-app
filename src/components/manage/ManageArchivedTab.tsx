"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { RotateCcw, Trash2 } from "lucide-react";
import { getDayOfWeekLabel } from "@/lib/academic";
import { formatShortDate, formatTimeStampShort } from "@/lib/date-utils";
import {
  db,
  setAttendanceSessionArchived,
  setMasterItemArchived,
  setStudentArchived,
  setTimetableSlotArchived,
} from "@/lib/db";
import {
  deleteArchivedStudentWithSync,
  deleteArchivedSubjectWithSync,
} from "@/lib/sync";
import type {
  AttendanceSessionRecord,
  ClassRecord,
  FacultyRole,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
  TimetableSlotRecord,
} from "@/lib/types";
import { ArchiveIcon } from "../Icons";

interface ManageArchivedTabProps {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  periods: PeriodRecord[];
  timetableSlots: TimetableSlotRecord[];
  students: StudentRecord[];
  facultyName: string;
  actorRole?: FacultyRole;
  canDeleteArchived: boolean;
  currentUserId?: string;
  isAdmin?: boolean;
  isOnline: boolean;
  cloudConfigured: boolean;
  onFeedback: (msg: string, isError?: boolean) => void;
}

export function ManageArchivedTab({
  semesters,
  classes,
  subjects,
  periods,
  timetableSlots,
  students,
  facultyName,
  actorRole,
  canDeleteArchived,
  currentUserId,
  isAdmin = false,
  isOnline,
  cloudConfigured,
  onFeedback,
}: ManageArchivedTabProps) {
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [confirmNameInput, setConfirmNameInput] = useState("");
  const [deletingKey, setDeletingKey] = useState<string | null>(null);

  const archivedStudents = useMemo(
    () => students.filter((s) => s.is_archived),
    [students]
  );
  const archivedSubjects = useMemo(
    () => subjects.filter((s) => s.is_archived),
    [subjects]
  );
  const archivedClasses = useMemo(
    () => classes.filter((c) => c.is_archived),
    [classes]
  );
  const archivedSemesters = useMemo(
    () => semesters.filter((s) => s.is_archived),
    [semesters]
  );
  const archivedPeriods = useMemo(
    () => periods.filter((p) => p.is_archived),
    [periods]
  );
  const archivedTimetable = useMemo(
    () => timetableSlots.filter((t) => t.is_archived),
    [timetableSlots]
  );

  const archivedSessions = useLiveQuery(
    async (): Promise<AttendanceSessionRecord[]> => {
      const all = await db.attendance_sessions.toArray();
      return all
        .filter((s) => s.is_archived)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },
    []
  );

  const archivedStudentIdsKey = archivedStudents
    .map((s) => s.id)
    .sort()
    .join("|");

  const recordCountsByStudent = useLiveQuery(
    async (): Promise<Record<string, number>> => {
      if (archivedStudents.length === 0) return {};
      const counts: Record<string, number> = {};
      await Promise.all(
        archivedStudents.map(async (stu) => {
          counts[stu.id] = await db.attendance_records
            .where("student_id")
            .equals(stu.id)
            .count();
        })
      );
      return counts;
    },
    [archivedStudentIdsKey]
  );

  const archivedSubjectIdsKey = archivedSubjects
    .map((s) => s.id)
    .sort()
    .join("|");

  const refCountsBySubject = useLiveQuery(
    async (): Promise<
      Record<string, { sessions: number; enrollments: number; timetable: number }>
    > => {
      if (archivedSubjects.length === 0) return {};
      const counts: Record<
        string,
        { sessions: number; enrollments: number; timetable: number }
      > = {};
      await Promise.all(
        archivedSubjects.map(async (subj) => {
          const [sessions, enrollments, timetable] = await Promise.all([
            db.attendance_sessions.where("subject_id").equals(subj.id).count(),
            db.subject_enrollments.where("subject_id").equals(subj.id).count(),
            db.timetable_slots.where("subject_id").equals(subj.id).count(),
          ]);
          counts[subj.id] = { sessions, enrollments, timetable };
        })
      );
      return counts;
    },
    [archivedSubjectIdsKey]
  );

  const tombstones = useLiveQuery(
    () => db.deletion_tombstones.orderBy("deleted_at").reverse().limit(25).toArray(),
    []
  );

  const semMap = new Map(semesters.map((s) => [s.id, s.name]));
  const classById = new Map(classes.map((c) => [c.id, c]));
  const subjectMap = new Map(subjects.map((s) => [s.id, s.name]));
  const periodMap = new Map(periods.map((p) => [p.id, p.name]));

  const formatClassWithSem = (classId: string) => {
    const cls = classById.get(classId);
    if (!cls) return "Class";
    const sem = semMap.get(cls.semester_id);
    return sem ? `${sem} • ${cls.name}` : cls.name;
  };

  const totalCount =
    archivedStudents.length +
    archivedSubjects.length +
    archivedClasses.length +
    archivedSemesters.length +
    archivedPeriods.length +
    archivedTimetable.length +
    (archivedSessions?.length ?? 0);

  const handleRestoreStudent = async (stu: StudentRecord) => {
    try {
      await setStudentArchived(stu.id, false, facultyName);
      if (confirmDeleteKey === `students:${stu.id}`) {
        setConfirmDeleteKey(null);
        setConfirmNameInput("");
      }
      onFeedback(`Restored ${stu.roll_no} — ${stu.name}.`);
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : "Could not restore student.",
        true
      );
    }
  };

  const handleConfirmPermanentDelete = async (stu: StudentRecord) => {
    const key = `students:${stu.id}`;
    setDeletingKey(key);
    try {
      await deleteArchivedStudentWithSync({
        studentId: stu.id,
        confirmName: confirmNameInput,
        deletedBy: facultyName,
        actorRole,
      });
      setConfirmDeleteKey(null);
      setConfirmNameInput("");
      onFeedback(
        `Permanently deleted ${stu.roll_no} — ${stu.name}. A deletion tombstone was recorded for offline devices.`
      );
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : "Could not permanently delete student.",
        true
      );
    } finally {
      setDeletingKey(null);
    }
  };

  const handleConfirmPermanentDeleteSubject = async (subj: SubjectRecord) => {
    const key = `subjects:${subj.id}`;
    setDeletingKey(key);
    try {
      await deleteArchivedSubjectWithSync({
        subjectId: subj.id,
        confirmName: confirmNameInput,
        deletedBy: facultyName,
        currentUserId,
        isAdmin,
      });
      setConfirmDeleteKey(null);
      setConfirmNameInput("");
      onFeedback(
        `Permanently deleted "${subj.name}". A deletion tombstone was recorded for offline devices.`
      );
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : "Could not permanently delete subject.",
        true
      );
    } finally {
      setDeletingKey(null);
    }
  };

  const handleRestoreList = async (
    table: "semesters" | "classes" | "subjects" | "periods",
    id: string,
    label: string
  ) => {
    try {
      await setMasterItemArchived(table, id, false, facultyName);
      if (table === "subjects" && confirmDeleteKey === `subjects:${id}`) {
        setConfirmDeleteKey(null);
        setConfirmNameInput("");
      }
      onFeedback(`Restored "${label}".`);
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : `Could not restore "${label}".`,
        true
      );
    }
  };

  const handleRestoreSession = async (sess: AttendanceSessionRecord) => {
    try {
      await setAttendanceSessionArchived(sess.id, false, facultyName);
      onFeedback(
        `Restored register for ${formatClassWithSem(sess.class_id)} • ${periodMap.get(sess.period_id) ?? "P"} (${formatShortDate(sess.date)}).`
      );
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : "Could not restore session.",
        true
      );
    }
  };

  if (totalCount === 0 && (tombstones?.length ?? 0) === 0) {
    return (
      <div className="flex-1 bg-white px-4 py-12 text-center">
        <ArchiveIcon duotone className="w-7 h-7 text-[#103778] mx-auto mb-2.5" />
        <p className="text-[14px] font-semibold text-[#1A2233]">
          Recently Archived is empty.
        </p>
        <p className="text-[12.5px] text-[#64748B] mt-1">
          Soft-archived students, registers, subjects, classes, semesters, periods, and timetable slots appear here for 1-tap restore. Historical monthly reports always retain archived students automatically.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 bg-white">
      {archivedSessions && archivedSessions.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Attendance Registers ({archivedSessions.length})
          </div>
          {archivedSessions.map((sess) => (
            <div
              key={sess.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {formatShortDate(sess.date)} • {periodMap.get(sess.period_id) ?? "P"} •{" "}
                  {subjectMap.get(sess.subject_id) ?? "Subject"}
                </div>
                <div className="text-[12px] text-[#64748B] truncate">
                  {formatClassWithSem(sess.class_id)} • Archived by {sess.updated_by}{" "}
                  {formatTimeStampShort(sess.updated_at)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleRestoreSession(sess)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {archivedStudents.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Students ({archivedStudents.length})
          </div>
          {archivedStudents.map((stu) => {
            const recordCount = recordCountsByStudent?.[stu.id];
            const countsReady = recordCount !== undefined;
            const hasRecords = (recordCount ?? 0) > 0;
            const confirmKey = `students:${stu.id}`;
            const isConfirmOpen = confirmDeleteKey === confirmKey;
            const isDeleting = deletingKey === confirmKey;
            const nameMatches =
              confirmNameInput.trim().toLowerCase() ===
              stu.name.trim().toLowerCase();
            const blockedOffline = cloudConfigured && !isOnline;

            return (
              <div key={stu.id} className="px-4 py-3 hairline-b space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                      {stu.name}
                    </div>
                    <div className="text-[12px] text-[#64748B] tabular-mono">
                      {stu.roll_no} • {formatClassWithSem(stu.class_id)} •{" "}
                      <span className="font-sans">
                        Archived by {stu.updated_by}{" "}
                        {formatTimeStampShort(stu.updated_at)}
                      </span>
                    </div>
                    <div className="text-[11.5px] text-[#64748B] mt-0.5 tabular-mono">
                      {!countsReady
                        ? "Checking attendance records..."
                        : hasRecords
                          ? `${recordCount} attendance record${recordCount === 1 ? "" : "s"} — kept for history`
                          : "0 attendance records"}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => void handleRestoreStudent(stu)}
                      className="utility-chip shrink-0 disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                      <span>Restore</span>
                    </button>

                    {countsReady && !hasRecords && canDeleteArchived ? (
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => {
                          if (isConfirmOpen) {
                            setConfirmDeleteKey(null);
                            setConfirmNameInput("");
                          } else {
                            setConfirmDeleteKey(confirmKey);
                            setConfirmNameInput("");
                          }
                        }}
                        className="h-10 px-3 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] hover:bg-[#FADADA] text-[#C93636] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete Permanently</span>
                      </button>
                    ) : countsReady && !hasRecords && !canDeleteArchived ? (
                      <span className="text-[11px] font-medium text-[#64748B] px-1">
                        HOD / Admin only
                      </span>
                    ) : null}
                  </div>
                </div>

                {isConfirmOpen && (
                  <div className="p-3 rounded-[4px] bg-[#FDECEC] border border-[#F5C2C2] space-y-2.5">
                    <p className="text-[12px] text-[#1A2233] leading-[1.45]">
                      This permanently deletes{" "}
                      <strong>{stu.name}</strong> (
                      <span className="tabular-mono">{stu.roll_no}</span>) and their custom subject enrollments from this device and the college cloud, and records a deletion tombstone so offline devices drop it on their next sync.
                    </p>

                    {blockedOffline && (
                      <p className="text-[11.5px] font-semibold text-[#B45309]">
                        Connect to the internet to verify zero cloud attendance records before deleting permanently.
                      </p>
                    )}

                    <div>
                      <label
                        htmlFor={`confirm-delete-${stu.id}`}
                        className="block text-[11.5px] font-semibold text-[#475569] mb-1"
                      >
                        Type <strong className="text-[#1A2233]">{stu.name}</strong>{" "}
                        to confirm
                      </label>
                      <input
                        id={`confirm-delete-${stu.id}`}
                        type="text"
                        autoFocus
                        autoComplete="off"
                        value={confirmNameInput}
                        onChange={(e) => setConfirmNameInput(e.target.value)}
                        placeholder={stu.name}
                        className="w-full h-9 px-2.5 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#C93636]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!nameMatches || blockedOffline || isDeleting}
                        onClick={() => void handleConfirmPermanentDelete(stu)}
                        className="h-9 px-3 rounded-[4px] bg-[#C93636] text-white text-[12px] font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {isDeleting
                          ? "Deleting..."
                          : "Confirm Delete Permanently"}
                      </button>
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => {
                          setConfirmDeleteKey(null);
                          setConfirmNameInput("");
                        }}
                        className="h-9 px-3 rounded-[4px] border border-[#CBD5E1] bg-white text-[#475569] text-[12px] font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {archivedSubjects.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Subjects ({archivedSubjects.length})
          </div>
          {archivedSubjects.map((subj) => {
            const counts = refCountsBySubject?.[subj.id];
            const countsReady = counts !== undefined;
            const hasSessions = (counts?.sessions ?? 0) > 0;
            const enrollmentCount = counts?.enrollments ?? 0;
            const timetableCount = counts?.timetable ?? 0;
            const confirmKey = `subjects:${subj.id}`;
            const isConfirmOpen = confirmDeleteKey === confirmKey;
            const isDeleting = deletingKey === confirmKey;
            const canDeleteSubject =
              Boolean(isAdmin) ||
              Boolean(currentUserId && subj.created_by_user_id === currentUserId);
            const nameMatches =
              confirmNameInput.trim().toLowerCase() ===
              subj.name.trim().toLowerCase();
            const blockedOffline = cloudConfigured && !isOnline;

            const cleanupParts: string[] = [];
            if (enrollmentCount > 0) {
              cleanupParts.push(
                `${enrollmentCount} custom enrollment${enrollmentCount === 1 ? "" : "s"}`
              );
            }
            if (timetableCount > 0) {
              cleanupParts.push(
                `${timetableCount} timetable slot${timetableCount === 1 ? "" : "s"}`
              );
            }

            return (
              <div key={subj.id} className="px-4 py-3 hairline-b space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                      {subj.name}
                    </div>
                    <div className="text-[12px] text-[#64748B]">
                      {subj.code ? `${subj.code} • ` : ""}
                      {formatClassWithSem(subj.class_id)} • Archived by {subj.updated_by}
                    </div>
                    <div className="text-[11.5px] text-[#64748B] mt-0.5 tabular-mono">
                      {!countsReady
                        ? "Checking attendance registers..."
                        : hasSessions
                          ? `${counts.sessions} attendance register${counts.sessions === 1 ? "" : "s"} — kept for history`
                          : [
                              "0 attendance registers",
                              ...cleanupParts,
                            ].join(" • ")}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() =>
                        void handleRestoreList("subjects", subj.id, subj.name)
                      }
                      className="utility-chip shrink-0 disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                      <span>Restore</span>
                    </button>

                    {countsReady && !hasSessions && canDeleteSubject ? (
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => {
                          if (isConfirmOpen) {
                            setConfirmDeleteKey(null);
                            setConfirmNameInput("");
                          } else {
                            setConfirmDeleteKey(confirmKey);
                            setConfirmNameInput("");
                          }
                        }}
                        className="h-10 px-3 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] hover:bg-[#FADADA] text-[#C93636] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete Permanently</span>
                      </button>
                    ) : countsReady && !hasSessions && !canDeleteSubject ? (
                      <span className="text-[11px] font-medium text-[#64748B] px-1">
                        Creator / Admin only
                      </span>
                    ) : null}
                  </div>
                </div>

                {isConfirmOpen && (
                  <div className="p-3 rounded-[4px] bg-[#FDECEC] border border-[#F5C2C2] space-y-2.5">
                    <p className="text-[12px] text-[#1A2233] leading-[1.45]">
                      This permanently deletes <strong>{subj.name}</strong>
                      {cleanupParts.length > 0
                        ? ` and removes ${cleanupParts.join(" and ")}`
                        : ""}{" "}
                      from this device and the college cloud, and records a deletion tombstone so offline devices drop it on their next sync.
                    </p>

                    {blockedOffline && (
                      <p className="text-[11.5px] font-semibold text-[#B45309]">
                        Connect to the internet to verify zero cloud attendance registers before deleting permanently.
                      </p>
                    )}

                    <div>
                      <label
                        htmlFor={`confirm-delete-subj-${subj.id}`}
                        className="block text-[11.5px] font-semibold text-[#475569] mb-1"
                      >
                        Type <strong className="text-[#1A2233]">{subj.name}</strong>{" "}
                        to confirm
                      </label>
                      <input
                        id={`confirm-delete-subj-${subj.id}`}
                        type="text"
                        autoFocus
                        autoComplete="off"
                        value={confirmNameInput}
                        onChange={(e) => setConfirmNameInput(e.target.value)}
                        placeholder={subj.name}
                        className="w-full h-9 px-2.5 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#C93636]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!nameMatches || blockedOffline || isDeleting}
                        onClick={() => void handleConfirmPermanentDeleteSubject(subj)}
                        className="h-9 px-3 rounded-[4px] bg-[#C93636] text-white text-[12px] font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {isDeleting
                          ? "Deleting..."
                          : "Confirm Delete Permanently"}
                      </button>
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => {
                          setConfirmDeleteKey(null);
                          setConfirmNameInput("");
                        }}
                        className="h-9 px-3 rounded-[4px] border border-[#CBD5E1] bg-white text-[#475569] text-[12px] font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {archivedClasses.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Classes ({archivedClasses.length})
          </div>
          {archivedClasses.map((cls) => (
            <div
              key={cls.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {semMap.get(cls.semester_id)
                    ? `${semMap.get(cls.semester_id)} • ${cls.name}`
                    : cls.name}
                </div>
                <div className="text-[12px] text-[#64748B]">
                  Archived by {cls.updated_by}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreList("classes", cls.id, cls.name)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {archivedSemesters.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Semesters ({archivedSemesters.length})
          </div>
          {archivedSemesters.map((sem) => (
            <div
              key={sem.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {sem.name}
                </div>
                <div className="text-[12px] text-[#64748B]">
                  Archived by {sem.updated_by}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreList("semesters", sem.id, sem.name)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {archivedPeriods.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Periods ({archivedPeriods.length})
          </div>
          {archivedPeriods.map((per) => (
            <div
              key={per.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {per.name}
                </div>
                <div className="text-[12px] text-[#64748B]">
                  {per.time_label ? `${per.time_label} • ` : ""}
                  Archived by {per.updated_by}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreList("periods", per.id, per.name)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {archivedTimetable.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Timetable Slots ({archivedTimetable.length})
          </div>
          {archivedTimetable.map((slot) => (
            <div
              key={slot.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {getDayOfWeekLabel(slot.day_of_week, true)} •{" "}
                  {periodMap.get(slot.period_id) ?? "P"} •{" "}
                  {subjectMap.get(slot.subject_id) ?? "Subject"}
                </div>
                <div className="text-[12px] text-[#64748B]">
                  {formatClassWithSem(slot.class_id)} • Archived by {slot.updated_by}
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await setTimetableSlotArchived(slot.id, false, facultyName);
                    onFeedback("Restored timetable slot.");
                  } catch (err) {
                    onFeedback(
                      err instanceof Error
                        ? err.message
                        : "Could not restore timetable slot.",
                      true
                    );
                  }
                }}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {tombstones && tombstones.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Deletion Tombstones ({tombstones.length} — Latest 25)
          </div>
          <div className="divide-y divide-[#E5E9F0] hairline-b">
            {tombstones.map((t) => (
              <div
                key={t.id}
                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#64748B]"
              >
                <span className="tabular-mono truncate">
                  <span className="font-sans font-semibold text-[#475569] mr-1.5">
                    {t.table_name === "subjects" ? "Subject" : "Student"}
                  </span>
                  {t.record_id}
                </span>
                <span>
                  Deleted by {t.deleted_by} {formatTimeStampShort(t.deleted_at)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
