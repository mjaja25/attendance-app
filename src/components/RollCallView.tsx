"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Check,
  CheckCheck,
  ChevronDown,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  buildBaselineNoteMap,
  buildBaselineStatusMap,
  buildMonthlyConsolidation,
  calculateSummaryFromStatuses,
  getEffectiveStudentsForSession,
  getMonogramInitial,
  hasUnsavedRegisterChanges,
  mergeNewStudentsIntoNoteMap,
  mergeNewStudentsIntoStatusMap,
} from "@/lib/attendance-math";
import {
  formatShortDate,
  formatTimeStampShort,
  getShortMonthName,
} from "@/lib/date-utils";
import {
  addStudent,
  db,
  getTodayLocalDate,
  saveAttendanceRegister,
  seedDatabaseWithSample,
  seedStarterMasterData,
} from "@/lib/db";
import { triggerHaptic } from "@/lib/haptics";
import { generateDailyAttendancePdf } from "@/lib/pdf-generator";
import {
  viewCache,
  type ActiveMasterListsSnapshot,
  type RollCallSessionSnapshot,
} from "@/lib/view-cache";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  AttendanceStatus,
  ClassRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
} from "@/lib/types";
import { AppShell } from "./AppShell";
import { useInstitutionSettings } from "./FacultyModal";
import { LockMonthIcon, PdfExportIcon } from "./Icons";
import { InlineFilterStrip, InlineSelectSlot } from "./InlineFilterStrip";
import { SyncStatusChip } from "./SyncStatusChip";
import { useAppBootstrap } from "./useAppBootstrap";

const STATUS_BUTTONS: AttendanceStatus[] = ["P", "A", "L"];
const LEAVE_REASON_PRESETS = [
  "Medical",
  "Official Duty",
  "Sports",
  "NSS/NCC",
] as const;
const EMPTY_SEMESTERS: SemesterRecord[] = [];
const EMPTY_CLASSES: ClassRecord[] = [];
const EMPTY_SUBJECTS: SubjectRecord[] = [];
const EMPTY_PERIODS: PeriodRecord[] = [];
const EMPTY_STUDENTS: StudentRecord[] = [];
const EMPTY_RECORDS: AttendanceRecord[] = [];
const EMPTY_SESSIONS: AttendanceSessionRecord[] = [];

interface StudentRollRowProps {
  student: StudentRecord;
  status: AttendanceStatus;
  note: string;
  isNoteEditorOpen: boolean;
  monthPct: number | null;
  monthLabel: string;
  isLocked: boolean;
  onToggleStatus: (studentId: string, nextStatus: AttendanceStatus) => void;
  onToggleNoteEditor: (studentId: string) => void;
  onUpdateNote: (studentId: string, value: string) => void;
}

const StudentRollRow = memo(function StudentRollRow({
  student,
  status,
  note,
  isNoteEditorOpen,
  monthPct,
  monthLabel,
  isLocked,
  onToggleStatus,
  onToggleNoteEditor,
  onUpdateNote,
}: StudentRollRowProps) {
  const [popStatus, setPopStatus] = useState<AttendanceStatus | null>(null);
  const trimmedNote = note.trim();

  const avatarBg =
    status === "A"
      ? "#C93636"
      : status === "L"
        ? "#B45309"
        : "#103778";

  return (
    <div className="hairline-b">
      <div className="register-row px-3 sm:px-4 py-3 flex items-center justify-between gap-2 sm:gap-3">
        {/* Left: 4px square monogram + Name + Roll/Monthly % + optional Leave note pill */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          <div
            className="monogram-avatar"
            style={{ backgroundColor: avatarBg }}
            aria-hidden="true"
          >
            {getMonogramInitial(student.name)}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[14px] sm:text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                {student.name}
              </span>
              {student.is_archived && (
                <span className="px-1.5 py-0.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] text-[10px] font-semibold text-[#64748B] shrink-0">
                  Archived
                </span>
              )}
            </div>
            <div className="text-[11.5px] sm:text-[12px] text-[#64748B] tabular-mono mt-0.5 flex items-center gap-1 whitespace-nowrap overflow-hidden">
              <span>{student.roll_no}</span>
              {monthPct !== null && (
                <>
                  <span className="text-[#CBD5E1]">•</span>
                  <span
                    className="truncate"
                    style={{
                      color: monthPct < 75 ? "#C93636" : "#64748B",
                      fontWeight: monthPct < 75 ? 600 : 500,
                    }}
                  >
                    {monthPct.toFixed(1)}% ({monthLabel})
                  </span>
                </>
              )}
            </div>
            {status === "L" && (!isLocked || trimmedNote) && (
              <div className="mt-1">
                {isLocked ? (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-[4px] bg-[#FEF5E7] border border-[#F5D0A9] text-[11px] font-semibold text-[#B45309] max-w-full truncate">
                    {trimmedNote}
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-expanded={isNoteEditorOpen}
                    onClick={() => onToggleNoteEditor(student.id)}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] border text-[11px] font-semibold cursor-pointer max-w-full transition-colors duration-100 ${
                      trimmedNote
                        ? "bg-[#FEF5E7] border-[#F5D0A9] text-[#B45309]"
                        : isNoteEditorOpen
                          ? "bg-[#F6F8FB] border-[#103778] text-[#103778]"
                          : "bg-[#F6F8FB] border-[#E5E9F0] text-[#64748B] hover:border-[#CBD5E1] hover:text-[#1A2233]"
                    }`}
                  >
                    <span className="truncate">
                      {trimmedNote || "+ Reason"}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right: Three 36x36 P / A / L toggles inside 44x44 tap wrappers */}
        <div
          className="flex items-center gap-0 shrink-0"
          role="group"
          aria-label={`Attendance status for ${student.name}`}
        >
          {STATUS_BUTTONS.map((btnStatus) => {
            const active = status === btnStatus;
            return (
              <button
                key={btnStatus}
                type="button"
                disabled={isLocked}
                data-status={btnStatus}
                data-active={active ? "true" : "false"}
                data-pop={active && popStatus === btnStatus ? "true" : undefined}
                aria-pressed={active}
                aria-label={`Mark ${student.name} as ${
                  btnStatus === "P"
                    ? "Present"
                    : btnStatus === "A"
                      ? "Absent"
                      : "Leave"
                }`}
                onClick={() => {
                  if (isLocked) return;
                  if (btnStatus !== status) {
                    setPopStatus(btnStatus);
                  }
                  onToggleStatus(student.id, btnStatus);
                }}
                onAnimationEnd={() => {
                  if (popStatus === btnStatus) {
                    setPopStatus(null);
                  }
                }}
                className="pal-btn-wrap disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <span className="pal-btn-box">{btnStatus}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Inline Leave Remark Editor (zero overflow on 360px viewports) */}
      {status === "L" && isNoteEditorOpen && !isLocked && (
        <div className="px-3 sm:px-4 py-2.5 bg-[#F6F8FB] hairline-t space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {LEAVE_REASON_PRESETS.map((preset) => {
              const selected =
                trimmedNote.toLowerCase() === preset.toLowerCase();
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onUpdateNote(student.id, preset)}
                  className={`h-7 px-2 rounded-[4px] border text-[11.5px] font-semibold cursor-pointer transition-colors duration-100 ${
                    selected
                      ? "bg-[#B45309] border-[#B45309] text-white"
                      : "bg-white border-[#CBD5E1] text-[#475569] hover:border-[#B45309] hover:text-[#B45309]"
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={note}
              maxLength={80}
              aria-label={`Leave remark for ${student.name}`}
              placeholder="Custom reason (optional)..."
              onChange={(e) => onUpdateNote(student.id, e.target.value)}
              className="flex-1 min-w-0 h-9 px-2.5 text-[16px] md:text-[12.5px] bg-white border border-[#CBD5E1] rounded-[4px] text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
            />
            {trimmedNote && (
              <button
                type="button"
                onClick={() => onUpdateNote(student.id, "")}
                className="h-9 px-2.5 rounded-[4px] bg-white border border-[#CBD5E1] text-[12px] font-semibold text-[#C93636] hover:bg-[#FDECEC] cursor-pointer shrink-0"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => onToggleNoteEditor(student.id)}
              className="h-9 px-2.5 rounded-[4px] bg-[#103778] text-white text-[12px] font-bold cursor-pointer shrink-0"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
});

export function RollCallView() {
  const {
    ready,
    isOnline,
    authState,
    swUpdateReady,
    applySwUpdate,
    refreshAuthState,
  } = useAppBootstrap();
  const settings = useInstitutionSettings();
  const [facultyModalOpen, setFacultyModalOpen] = useState(false);

  const [selectedDate, setSelectedDate] = useState<string>(() =>
    getTodayLocalDate()
  );
  const [selectedSemId, setSelectedSemId] = useState<string>("");
  const [selectedClassId, setSelectedClassId] = useState<string>("");
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>("");
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>("");

  const [statusMap, setStatusMap] = useState<Record<string, AttendanceStatus>>(
    {}
  );
  const statusMapRef = useRef<Record<string, AttendanceStatus>>({});
  statusMapRef.current = statusMap;
  const [noteMap, setNoteMap] = useState<Record<string, string>>({});
  const [editingNoteStudentId, setEditingNoteStudentId] = useState<string | null>(
    null
  );
  const [statusFilter, setStatusFilter] = useState<"ALL" | "A" | "L">("ALL");
  const [dismissedCopyKeys, setDismissedCopyKeys] = useState<
    Record<string, boolean>
  >({});
  const [toolsOpen, setToolsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newRollNo, setNewRollNo] = useState("");
  const [newStudentName, setNewStudentName] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  const [saveSheetOpen, setSaveSheetOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [pendingSwitchPrompt, setPendingSwitchPrompt] = useState<{
    description: string;
    apply: () => void;
  } | null>(null);
  const [toastFeedback, setToastFeedback] = useState<{
    kind: "success" | "error";
    text: string;
    undoAction?: () => void;
  } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback(
    (
      kind: "success" | "error",
      text: string,
      options?: { undoAction?: () => void; durationMs?: number }
    ) => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      if (kind === "error") {
        setErrorBanner(text);
        setToastFeedback(null);
        return;
      }
      setErrorBanner(null);
      setToastFeedback({ kind, text, undoAction: options?.undoAction });
      toastTimerRef.current = setTimeout(() => {
        setToastFeedback(null);
      }, options?.durationMs ?? 2800);
    },
    []
  );

  const masterData = useLiveQuery(
    async (): Promise<ActiveMasterListsSnapshot> => {
      const [rawSems, rawClasses, rawSubjects, rawPeriods] = await Promise.all([
        db.semesters.toArray(),
        db.classes.toArray(),
        db.subjects.toArray(),
        db.periods.toArray(),
      ]);
      const snapshot: ActiveMasterListsSnapshot = {
        semesters: rawSems
          .filter((r) => !r.is_archived)
          .sort((a, b) => a.sort_order - b.sort_order),
        classes: rawClasses
          .filter((r) => !r.is_archived)
          .sort((a, b) => a.sort_order - b.sort_order),
        subjects: rawSubjects
          .filter((r) => !r.is_archived)
          .sort((a, b) => a.sort_order - b.sort_order),
        periods: rawPeriods
          .filter((r) => !r.is_archived)
          .sort((a, b) => a.sort_order - b.sort_order),
      };
      viewCache.activeMaster = snapshot;
      return snapshot;
    },
    [],
    viewCache.activeMaster ?? undefined
  );

  const semesters = masterData?.semesters ?? EMPTY_SEMESTERS;
  const allClasses = masterData?.classes ?? EMPTY_CLASSES;
  const allSubjects = masterData?.subjects ?? EMPTY_SUBJECTS;
  const periods = masterData?.periods ?? EMPTY_PERIODS;

  const activeSemId = useMemo(() => {
    if (semesters.some((s) => s.id === selectedSemId)) return selectedSemId;
    return semesters[0]?.id ?? "";
  }, [semesters, selectedSemId]);

  const classesForSem = useMemo(
    () => allClasses.filter((c) => c.semester_id === activeSemId),
    [allClasses, activeSemId]
  );

  const activeClassId = useMemo(() => {
    if (classesForSem.some((c) => c.id === selectedClassId)) {
      return selectedClassId;
    }
    return classesForSem[0]?.id ?? "";
  }, [classesForSem, selectedClassId]);

  const subjectsForClass = useMemo(
    () => allSubjects.filter((s) => s.class_id === activeClassId),
    [allSubjects, activeClassId]
  );

  const activeSubjectId = useMemo(() => {
    if (subjectsForClass.some((s) => s.id === selectedSubjectId)) {
      return selectedSubjectId;
    }
    return subjectsForClass[0]?.id ?? "";
  }, [subjectsForClass, selectedSubjectId]);

  const activePeriodId = useMemo(() => {
    if (periods.some((p) => p.id === selectedPeriodId)) return selectedPeriodId;
    return periods[0]?.id ?? "";
  }, [periods, selectedPeriodId]);

  const activeSubject = useMemo(
    () => subjectsForClass.find((s) => s.id === activeSubjectId) ?? null,
    [subjectsForClass, activeSubjectId]
  );

  const activeClass = useMemo(
    () => classesForSem.find((c) => c.id === activeClassId) ?? null,
    [classesForSem, activeClassId]
  );

  const activeSem = useMemo(
    () => semesters.find((s) => s.id === activeSemId) ?? null,
    [semesters, activeSemId]
  );

  const activePeriod = useMemo(
    () => periods.find((p) => p.id === activePeriodId) ?? null,
    [periods, activePeriodId]
  );

  const selectedYearMonth = selectedDate.slice(0, 7);
  const selectedMonthShort = useMemo(
    () => getShortMonthName(selectedDate),
    [selectedDate]
  );

  const queriedContextKey = `${selectedDate}__${activeClassId}__${activeSubjectId}__${activePeriodId}`;

  const sessionData = useLiveQuery(
    async (): Promise<RollCallSessionSnapshot> => {
      if (!selectedDate || !activeClassId || !activeSubjectId || !activePeriodId) {
        const emptySnapshot: RollCallSessionSnapshot = {
          contextKey: queriedContextKey,
          existingSession: null,
          existingRecords: EMPTY_RECORDS,
          classStudents: EMPTY_STUDENTS,
          monthLockRecord: null,
          monthSessionsForClass: EMPTY_SESSIONS,
          monthRecordsForClass: EMPTY_RECORDS,
        };
        viewCache.rollCallSession = emptySnapshot;
        return emptySnapshot;
      }

      const [
        matchingSessions,
        inClassStudents,
        specificLock,
        globalLock,
        allSessionsForClass,
      ] = await Promise.all([
        db.attendance_sessions
          .where("[date+class_id+subject_id+period_id]")
          .equals([selectedDate, activeClassId, activeSubjectId, activePeriodId])
          .toArray(),
        db.students.where("class_id").equals(activeClassId).toArray(),
        db.locked_months.get(`${selectedYearMonth}__${activeClassId}`),
        db.locked_months.get(`${selectedYearMonth}__ALL`),
        db.attendance_sessions.where("class_id").equals(activeClassId).toArray(),
      ]);

      const existingSession = matchingSessions.find((s) => !s.is_archived) ?? null;
      const monthLockRecord = specificLock?.is_locked
        ? specificLock
        : globalLock?.is_locked
          ? globalLock
          : null;

      const monthSessionsForClass = selectedYearMonth
        ? allSessionsForClass.filter(
            (s) => !s.is_archived && s.date.startsWith(selectedYearMonth)
          )
        : EMPTY_SESSIONS;

      const sessionIds = Array.from(
        new Set([
          ...monthSessionsForClass.map((s) => s.id),
          ...(existingSession ? [existingSession.id] : []),
        ])
      );

      const allRecordsForSessions =
        sessionIds.length > 0
          ? await db.attendance_records.where("session_id").anyOf(sessionIds).toArray()
          : EMPTY_RECORDS;

      const monthSessionIdSet = new Set(monthSessionsForClass.map((s) => s.id));
      const existingRecords = existingSession
        ? allRecordsForSessions.filter((r) => r.session_id === existingSession.id)
        : EMPTY_RECORDS;
      const monthRecordsForClass =
        monthSessionsForClass.length > 0
          ? allRecordsForSessions.filter((r) => monthSessionIdSet.has(r.session_id))
          : EMPTY_RECORDS;

      const inClassIds = new Set(inClassStudents.map((s) => s.id));
      const missingIds = Array.from(
        new Set(
          existingRecords
            .map((r) => r.student_id)
            .filter((id) => !inClassIds.has(id))
        )
      );
      const extras =
        missingIds.length > 0
          ? (await db.students.bulkGet(missingIds)).filter(
              (s): s is StudentRecord => Boolean(s)
            )
          : EMPTY_STUDENTS;

      const snapshot: RollCallSessionSnapshot = {
        contextKey: queriedContextKey,
        existingSession,
        existingRecords,
        classStudents:
          extras.length > 0 ? [...inClassStudents, ...extras] : inClassStudents,
        monthLockRecord,
        monthSessionsForClass,
        monthRecordsForClass,
      };
      viewCache.rollCallSession = snapshot;
      return snapshot;
    },
    [
      queriedContextKey,
      selectedDate,
      selectedYearMonth,
      activeClassId,
      activeSubjectId,
      activePeriodId,
    ],
    viewCache.rollCallSession ?? undefined
  );

  const existingSession = sessionData?.existingSession ?? null;
  const existingRecords = sessionData?.existingRecords ?? EMPTY_RECORDS;
  const classStudents = sessionData?.classStudents ?? EMPTY_STUDENTS;
  const monthLockRecord = sessionData?.monthLockRecord ?? null;
  const monthSessionsForClass =
    sessionData?.monthSessionsForClass ?? EMPTY_SESSIONS;
  const monthRecordsForClass = sessionData?.monthRecordsForClass ?? EMPTY_RECORDS;

  const scopedClassStudents = useMemo(() => {
    const existingIds = new Set(existingRecords.map((r) => r.student_id));
    return classStudents.filter(
      (s) => s.class_id === activeClassId || existingIds.has(s.id)
    );
  }, [classStudents, activeClassId, existingRecords]);

  const monthlyPercentByStudentId = useMemo(() => {
    const consolidated = buildMonthlyConsolidation({
      students: scopedClassStudents,
      classId: activeClassId,
      sessions: monthSessionsForClass,
      records: monthRecordsForClass,
    });
    const map = new Map<string, { held: number; percentage: number }>();
    for (const row of consolidated) {
      map.set(row.student.id, { held: row.held, percentage: row.percentage });
    }
    return map;
  }, [scopedClassStudents, activeClassId, monthSessionsForClass, monthRecordsForClass]);

  const effectiveStudents = useMemo(
    () =>
      getEffectiveStudentsForSession({
        allClassStudents: scopedClassStudents,
        subject: activeSubject,
        existingRecords,
      }),
    [scopedClassStudents, activeSubject, existingRecords]
  );

  const loadedRecordsSignature = useMemo(
    () =>
      existingRecords
        .map((r) => `${r.student_id}:${r.status}:${(r.note ?? "").trim()}`)
        .sort()
        .join("|"),
    [existingRecords]
  );
  const sessionSnapshotKey =
    sessionData && sessionData.contextKey === queriedContextKey
      ? `${sessionData.contextKey}__${existingSession?.id ?? "new"}__${loadedRecordsSignature}`
      : null;

  // Effect 1: Reset statusMap & noteMap only when switching session context or saved session records reload.
  useEffect(() => {
    if (!sessionSnapshotKey) return;
    setStatusMap(buildBaselineStatusMap(effectiveStudents, existingRecords));
    setNoteMap(buildBaselineNoteMap(effectiveStudents, existingRecords));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionSnapshotKey]);

  // Reset transient filter / remark editor UI whenever switching date, class, subject, or period.
  useEffect(() => {
    setStatusFilter("ALL");
    setEditingNoteStudentId(null);
  }, [queriedContextKey]);

  // Effect 2: Merge newly added students (e.g. Quick Add) without overwriting unsaved A/L marks or remarks.
  useEffect(() => {
    if (!sessionData || sessionData.contextKey !== queriedContextKey) return;
    setStatusMap((prev) =>
      mergeNewStudentsIntoStatusMap(prev, effectiveStudents, existingRecords)
    );
    setNoteMap((prev) =>
      mergeNewStudentsIntoNoteMap(prev, effectiveStudents, existingRecords)
    );
  }, [sessionData, queriedContextKey, effectiveStudents, existingRecords]);

  const isLocked = Boolean(monthLockRecord?.is_locked);

  const hasUnsavedChanges = useMemo(
    () =>
      !isLocked &&
      hasUnsavedRegisterChanges({
        students: effectiveStudents,
        statusMap,
        noteMap,
        existingRecords,
      }),
    [isLocked, effectiveStudents, statusMap, noteMap, existingRecords]
  );

  // Query earlier saved session for the same date & class (Copy Previous Period shortcut)
  const prevPeriodSessionData = useLiveQuery(
    async (): Promise<{
      sessionId: string;
      periodName: string;
      records: AttendanceRecord[];
    } | null> => {
      if (
        !selectedDate ||
        !activeClassId ||
        !activePeriod ||
        existingSession ||
        isLocked
      ) {
        return null;
      }
      const sameDaySessions = await db.attendance_sessions
        .where("[date+class_id]")
        .equals([selectedDate, activeClassId])
        .toArray();
      const perMap = new Map(periods.map((p) => [p.id, p]));
      const earlier = sameDaySessions
        .filter((s) => {
          if (s.is_archived || s.period_id === activePeriodId) return false;
          const sortOrder = perMap.get(s.period_id)?.sort_order;
          return sortOrder !== undefined && sortOrder < activePeriod.sort_order;
        })
        .sort((a, b) => {
          const orderDiff =
            (perMap.get(b.period_id)?.sort_order ?? -1) -
            (perMap.get(a.period_id)?.sort_order ?? -1);
          if (orderDiff !== 0) return orderDiff;
          return b.updated_at.localeCompare(a.updated_at);
        });

      const best = earlier[0];
      if (!best) return null;
      const records = await db.attendance_records
        .where("session_id")
        .equals(best.id)
        .toArray();
      if (records.length === 0) return null;
      return {
        sessionId: best.id,
        periodName: perMap.get(best.period_id)?.name ?? "Previous Period",
        records,
      };
    },
    [
      selectedDate,
      activeClassId,
      activePeriodId,
      activePeriod?.sort_order,
      existingSession?.id,
      isLocked,
      periods,
    ]
  );

  const prevPeriodOffer = useMemo(() => {
    if (
      !prevPeriodSessionData ||
      existingSession ||
      isLocked ||
      hasUnsavedChanges
    ) {
      return null;
    }
    const copyKey = `${queriedContextKey}__${prevPeriodSessionData.sessionId}`;
    if (dismissedCopyKeys[copyKey]) return null;

    const effectiveIdSet = new Set(effectiveStudents.map((s) => s.id));
    let matchedCount = 0;
    let absentCount = 0;
    let leaveCount = 0;
    for (const rec of prevPeriodSessionData.records) {
      if (!effectiveIdSet.has(rec.student_id)) continue;
      matchedCount++;
      if (rec.status === "A") absentCount++;
      else if (rec.status === "L") leaveCount++;
    }
    if (matchedCount === 0) return null;
    return {
      ...prevPeriodSessionData,
      copyKey,
      absentCount,
      leaveCount,
    };
  }, [
    prevPeriodSessionData,
    existingSession,
    isLocked,
    hasUnsavedChanges,
    queriedContextKey,
    dismissedCopyKeys,
    effectiveStudents,
  ]);

  const visibleStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return effectiveStudents.filter((s) => {
      if (statusFilter !== "ALL") {
        const st = statusMap[s.id] ?? "P";
        if (st !== statusFilter) return false;
      }
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !s.roll_no.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [effectiveStudents, searchQuery, statusFilter, statusMap]);

  const liveTally = useMemo(() => {
    const statuses = effectiveStudents.map((s) => statusMap[s.id] ?? "P");
    return calculateSummaryFromStatuses(statuses);
  }, [effectiveStudents, statusMap]);

  const handleToggleStatus = useCallback(
    (studentId: string, nextStatus: AttendanceStatus) => {
      if (isLocked) return;
      const prevStatus = statusMapRef.current[studentId] ?? "P";
      if ((nextStatus === "A" || nextStatus === "L") && prevStatus !== nextStatus) {
        triggerHaptic(8);
      }
      if (nextStatus !== "L") {
        setEditingNoteStudentId((curr) => (curr === studentId ? null : curr));
      }
      setStatusMap((prev) => ({ ...prev, [studentId]: nextStatus }));
    },
    [isLocked]
  );

  const handleToggleNoteEditor = useCallback(
    (studentId: string) => {
      if (isLocked) return;
      setEditingNoteStudentId((curr) => (curr === studentId ? null : studentId));
    },
    [isLocked]
  );

  const handleUpdateNote = useCallback(
    (studentId: string, value: string) => {
      if (isLocked) return;
      setNoteMap((prev) => ({ ...prev, [studentId]: value }));
    },
    [isLocked]
  );

  const handleMarkAllPresent = () => {
    if (isLocked || effectiveStudents.length === 0) return;
    const prevSnapshot = { ...statusMapRef.current };
    const anyChanged = effectiveStudents.some(
      (s) => (prevSnapshot[s.id] ?? "P") !== "P"
    );
    if (!anyChanged) {
      showToast("success", "All students are already marked Present.");
      return;
    }
    setEditingNoteStudentId(null);
    setStatusMap((prev) => {
      const next = { ...prev };
      for (const s of effectiveStudents) {
        next[s.id] = "P";
      }
      return next;
    });
    showToast("success", "Marked all Present", {
      durationMs: 5000,
      undoAction: () => {
        triggerHaptic(8);
        setStatusMap(prevSnapshot);
      },
    });
  };

  const handleApplyPrevPeriod = () => {
    if (!prevPeriodOffer || isLocked) return;
    const prevStatuses = { ...statusMapRef.current };
    const prevNotes = { ...noteMap };
    const byStudent = new Map(
      prevPeriodOffer.records.map((r) => [r.student_id, r])
    );

    const nextStatuses = { ...prevStatuses };
    const nextNotes = { ...prevNotes };
    for (const s of effectiveStudents) {
      const matched = byStudent.get(s.id);
      if (!matched) continue;
      nextStatuses[s.id] = matched.status;
      nextNotes[s.id] = matched.status === "L" ? (matched.note ?? "").trim() : "";
    }

    triggerHaptic(8);
    setEditingNoteStudentId(null);
    setStatusMap(nextStatuses);
    setNoteMap(nextNotes);
    showToast(
      "success",
      `Copied ${prevPeriodOffer.periodName} marks`,
      {
        durationMs: 5000,
        undoAction: () => {
          triggerHaptic(8);
          setStatusMap(prevStatuses);
          setNoteMap(prevNotes);
        },
      }
    );
  };

  const guardSwitch = (description: string, apply: () => void) => {
    if (hasUnsavedChanges) {
      setPendingSwitchPrompt({ description, apply });
      return;
    }
    apply();
  };

  const handleQuickAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    if (!activeClassId) return;
    try {
      const created = await addStudent({
        class_id: activeClassId,
        roll_no: newRollNo,
        name: newStudentName,
        faculty_name: settings.faculty_name || "Faculty",
      });
      setStatusMap((prev) => ({ ...prev, [created.id]: "P" }));
      setNewRollNo("");
      setNewStudentName("");
      setAddModalOpen(false);
      showToast(
        "success",
        `Added ${created.roll_no} — ${created.name} to ${activeClass?.name ?? "class"}.`
      );
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not add student.");
    }
  };

  const persistCurrentRegister = async (): Promise<boolean> => {
    if (!activeSemId || !activeClassId || !activeSubjectId || !activePeriodId) {
      showToast(
        "error",
        "Select Semester, Class, Subject, and Period before saving."
      );
      return false;
    }
    if (effectiveStudents.length === 0) {
      showToast("error", "No active students enrolled for this selection.");
      return false;
    }

    setSaving(true);
    try {
      await saveAttendanceRegister({
        date: selectedDate,
        semester_id: activeSemId,
        class_id: activeClassId,
        subject_id: activeSubjectId,
        period_id: activePeriodId,
        faculty_name: settings.faculty_name || "Faculty",
        entries: effectiveStudents.map((s) => {
          const st = statusMap[s.id] ?? "P";
          return {
            student_id: s.id,
            status: st,
            note: st === "L" ? (noteMap[s.id]?.trim() ?? "") : "",
          };
        }),
      });
      triggerHaptic([10, 35, 10]);
      setEditingNoteStudentId(null);
      showToast(
        "success",
        `Saved offline • ${activeClass?.name ?? ""} • ${activePeriod?.name ?? ""} (${formatShortDate(selectedDate)})`
      );
      return true;
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Failed to save register."
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRegisterClick = async () => {
    if (isLocked) return;
    if (existingSession && !hasUnsavedChanges) return;
    await persistCurrentRegister();
  };

  const handleOpenPdfSheet = async () => {
    if (!isLocked && (hasUnsavedChanges || !existingSession)) {
      const ok = await persistCurrentRegister();
      if (!ok) return;
    }
    setSaveSheetOpen(true);
  };

  const handleExportDailyPdf = async (
    exportMode: "class-wise" | "period-wise" | "date-wise"
  ) => {
    setPdfGenerating(true);
    try {
      const [allStudents, allSems, classesList, subjectsList, periodsList] =
        await Promise.all([
          db.students.toArray(),
          db.semesters.toArray(),
          db.classes.toArray(),
          db.subjects.toArray(),
          db.periods.toArray(),
        ]);

      const semMap = new Map(allSems.map((x) => [x.id, x]));
      const clsMap = new Map(classesList.map((x) => [x.id, x]));
      const subMap = new Map(subjectsList.map((x) => [x.id, x]));
      const perMap = new Map(periodsList.map((x) => [x.id, x]));
      const stuMap = new Map(allStudents.map((x) => [x.id, x]));

      let targetSessions: AttendanceSessionRecord[] = [];

      if (exportMode === "class-wise") {
        const matches = await db.attendance_sessions
          .where("[date+class_id+subject_id+period_id]")
          .equals([selectedDate, activeClassId, activeSubjectId, activePeriodId])
          .toArray();
        const found = matches.find((s) => !s.is_archived);
        if (found) targetSessions = [found];
      } else if (exportMode === "date-wise") {
        const matches = await db.attendance_sessions
          .where("[date+class_id]")
          .equals([selectedDate, activeClassId])
          .toArray();
        targetSessions = matches
          .filter((s) => !s.is_archived)
          .sort(
            (a, b) =>
              (perMap.get(a.period_id)?.sort_order ?? 99) -
              (perMap.get(b.period_id)?.sort_order ?? 99)
          );
      } else {
        const matches = await db.attendance_sessions
          .where("[date+period_id]")
          .equals([selectedDate, activePeriodId])
          .toArray();
        targetSessions = matches
          .filter((s) => !s.is_archived)
          .sort(
            (a, b) =>
              (clsMap.get(a.class_id)?.sort_order ?? 99) -
              (clsMap.get(b.class_id)?.sort_order ?? 99)
          );
      }

      const sessionBlocks = await Promise.all(
        targetSessions.map(async (sess) => {
          const recs = await db.attendance_records
            .where("session_id")
            .equals(sess.id)
            .toArray();
          const subj = subMap.get(sess.subject_id) ?? null;
          const per = perMap.get(sess.period_id) ?? null;
          const recStudentIds = new Set(recs.map((r) => r.student_id));
          const clsStudents = allStudents.filter(
            (st) => st.class_id === sess.class_id || recStudentIds.has(st.id)
          );
          const orderedStudents = getEffectiveStudentsForSession({
            allClassStudents: clsStudents,
            subject: subj,
            existingRecords: recs,
          });
          const recStatusMap = new Map(recs.map((r) => [r.student_id, r.status]));
          const recNoteMap = new Map(recs.map((r) => [r.student_id, r.note]));
          return {
            session: sess,
            className: clsMap.get(sess.class_id)?.name ?? "Class",
            semesterName: semMap.get(sess.semester_id)?.name ?? "Semester",
            subjectName: subj?.name ?? "Subject",
            subjectCode: subj?.code ?? "",
            periodName: per?.name ?? "Period",
            periodTimeLabel: per?.time_label ?? "",
            rows: orderedStudents.map((student) => ({
              student: stuMap.get(student.id) ?? student,
              status: recStatusMap.get(student.id) ?? ("P" as AttendanceStatus),
              note: recNoteMap.get(student.id),
            })),
          };
        })
      );

      await generateDailyAttendancePdf({
        mode: exportMode,
        date: selectedDate,
        settings,
        semester: activeSem,
        classItem: activeClass,
        subject: activeSubject,
        period: activePeriod,
        sessions: sessionBlocks,
      });
      setSaveSheetOpen(false);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "PDF export failed."
      );
      setSaveSheetOpen(false);
    } finally {
      setPdfGenerating(false);
    }
  };

  const todayDate = getTodayLocalDate();
  const isSavedClean = Boolean(existingSession) && !hasUnsavedChanges && !isLocked;
  const totalStudentsCount = effectiveStudents.length;
  const presentBarPct =
    totalStudentsCount > 0 ? (liveTally.present / totalStudentsCount) * 100 : 0;
  const leaveBarPct =
    totalStudentsCount > 0 ? (liveTally.leave / totalStudentsCount) * 100 : 0;
  const absentBarPct =
    totalStudentsCount > 0 ? (liveTally.absent / totalStudentsCount) * 100 : 0;

  return (
    <AppShell
      activeRoute="roll-call"
      isBusy={pdfGenerating}
      swUpdateReady={swUpdateReady}
      onApplySwUpdate={applySwUpdate}
      facultyModalOpen={facultyModalOpen}
      onFacultyModalOpenChange={setFacultyModalOpen}
      onAuthChanged={() => void refreshAuthState()}
      rightUtilityChip={
        <SyncStatusChip
          isOnline={isOnline}
          authState={authState}
          onOpenAuthModal={() => setFacultyModalOpen(true)}
        />
      }
    >
      {/* Borderless 2-Row Mobile / 1-Row Desktop Filter Strip */}
      <InlineFilterStrip className="rollcall-filter-strip">
        <InlineSelectSlot
          label="Sem"
          value={activeSemId}
          minWidthClass="sm:flex-[0.75]"
          slotClassName="col-span-4 sm:order-1"
          options={semesters.map((s) => ({ value: s.id, label: s.name }))}
          onChange={(val) =>
            guardSwitch("switch Semester", () => {
              setSelectedSemId(val);
              setSelectedClassId("");
              setSelectedSubjectId("");
            })
          }
        />
        <InlineSelectSlot
          label="Class"
          value={activeClassId}
          minWidthClass="sm:flex-[1.1]"
          slotClassName="col-span-5 sm:order-2"
          options={classesForSem.map((c) => ({ value: c.id, label: c.name }))}
          onChange={(val) =>
            guardSwitch("switch Class", () => {
              setSelectedClassId(val);
              setSelectedSubjectId("");
            })
          }
        />
        <InlineSelectSlot
          label="Period"
          value={activePeriodId}
          minWidthClass="sm:flex-[0.6]"
          slotClassName="col-span-3 sm:order-4"
          options={periods.map((p) => ({
            value: p.id,
            label: p.time_label ? `${p.name} (${p.time_label})` : p.name,
          }))}
          displayValue={activePeriod?.name ?? "—"}
          onChange={(val) =>
            guardSwitch("switch Period", () => {
              setSelectedPeriodId(val);
            })
          }
        />
        <InlineSelectSlot
          label="Subject"
          value={activeSubjectId}
          minWidthClass="sm:flex-[1.25]"
          slotClassName="rollcall-row2-first col-span-8 sm:order-3"
          options={subjectsForClass.map((s) => ({
            value: s.id,
            label: s.name,
          }))}
          onChange={(val) =>
            guardSwitch("switch Subject", () => {
              setSelectedSubjectId(val);
            })
          }
        />
        <div className="inline-filter-slot rollcall-row2-second col-span-4 sm:flex-[0.9] sm:order-5">
          <div className="flex items-center justify-between gap-1 mb-[2px] min-h-[13.2px]">
            <label
              htmlFor="rollcall-date-input"
              className="inline-filter-label"
              style={{ marginBottom: 0 }}
            >
              Date
            </label>
            {selectedDate !== todayDate && (
              <button
                type="button"
                onClick={() =>
                  guardSwitch("switch to Today", () => {
                    setSelectedDate(getTodayLocalDate());
                  })
                }
                className="px-1.5 py-[1px] rounded-[3px] border border-[#CBD5E1] bg-[#F6F8FB] hover:bg-white text-[10px] font-bold text-[#103778] leading-none shrink-0 cursor-pointer whitespace-nowrap"
              >
                Today
              </button>
            )}
          </div>
          <div className="relative flex items-center min-w-0 cursor-pointer">
            <span className="text-[13px] sm:text-[13.5px] font-bold text-[#1A2233] leading-[1.3] truncate pr-3.5 font-sans tabular-nums pointer-events-none">
              {formatShortDate(selectedDate)}
            </span>
            <ChevronDown
              className="w-3 h-3 text-[#64748B] shrink-0 absolute right-0 pointer-events-none"
              strokeWidth={2.5}
            />
            <input
              id="rollcall-date-input"
              name="rollcall_date"
              type="date"
              aria-label="Attendance date"
              value={selectedDate}
              onChange={(e) => {
                const nextDate = e.target.value;
                if (!nextDate) return;
                guardSwitch("switch Date", () => {
                  setSelectedDate(nextDate);
                });
              }}
              className="absolute inset-0 w-full h-full opacity-0 text-[16px] cursor-pointer"
            />
          </div>
        </div>
      </InlineFilterStrip>

      {/* Inline Live Tally & Search Strip */}
      <div className="px-3 sm:px-4 py-2 sm:py-2.5 bg-white flex items-center justify-between gap-2">
        <div className="flex items-center flex-wrap gap-x-2.5 sm:gap-x-1.5 gap-y-0.5 text-[11.5px] sm:text-[12.5px] text-[#1A2233] tabular-mono min-w-0">
          <span className="font-semibold whitespace-nowrap">
            Total {effectiveStudents.length}
          </span>
          <span className="inline-flex items-center gap-1 font-medium whitespace-nowrap">
            <span className="hidden sm:inline text-[#CBD5E1]">•</span>
            <span className="w-[5px] h-[5px] sm:w-[6px] sm:h-[6px] rounded-full bg-[#3CB381]" />
            P {liveTally.present}
          </span>
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <span className="hidden sm:inline text-[#CBD5E1]">•</span>
            <button
              type="button"
              aria-pressed={statusFilter === "A"}
              onClick={() =>
                setStatusFilter((prev) => (prev === "A" ? "ALL" : "A"))
              }
              title="Filter roster to Absent students"
              className={`inline-flex items-center gap-1 rounded-[4px] border cursor-pointer transition-colors duration-100 ${
                statusFilter === "A"
                  ? "px-1.5 py-0.5 -my-0.5 bg-[#FDECEC] border-[#F5C2C2] text-[#C93636] font-bold"
                  : "border-transparent font-medium hover:text-[#C93636]"
              }`}
            >
              <span className="w-[5px] h-[5px] sm:w-[6px] sm:h-[6px] rounded-full bg-[#E14C4C]" />
              A {liveTally.absent}
            </button>
          </span>
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <span className="hidden sm:inline text-[#CBD5E1]">•</span>
            <button
              type="button"
              aria-pressed={statusFilter === "L"}
              onClick={() =>
                setStatusFilter((prev) => (prev === "L" ? "ALL" : "L"))
              }
              title="Filter roster to On Leave students"
              className={`inline-flex items-center gap-1 rounded-[4px] border cursor-pointer transition-colors duration-100 ${
                statusFilter === "L"
                  ? "px-1.5 py-0.5 -my-0.5 bg-[#FEF5E7] border-[#F5D0A9] text-[#B45309] font-bold"
                  : "border-transparent font-medium hover:text-[#B45309]"
              }`}
            >
              <span className="w-[5px] h-[5px] sm:w-[6px] sm:h-[6px] rounded-full bg-[#B45309]" />
              L {liveTally.leave}
            </button>
          </span>
          <span className="inline-flex items-center gap-1 font-bold whitespace-nowrap">
            <span className="hidden sm:inline text-[#CBD5E1]">•</span>
            <span
              style={{
                color: liveTally.isShortage ? "#C93636" : "#1E7E57",
              }}
            >
              {effectiveStudents.length > 0
                ? `${liveTally.percentage.toFixed(1)}%`
                : "0.0%"}
            </span>
          </span>
        </div>

        {/* Expandable Search & Quick Actions Trigger */}
        <button
          type="button"
          onClick={() => setToolsOpen((v) => !v)}
          aria-expanded={toolsOpen}
          aria-label="Toggle student search and quick tools"
          className={`w-[30px] h-[30px] shrink-0 rounded-[4px] border inline-flex items-center justify-center cursor-pointer transition-colors duration-100 ${
            toolsOpen
              ? "border-[#103778] bg-[#F6F8FB] text-[#103778]"
              : "border-[#E5E9F0] bg-[#F6F8FB] text-[#475569] hover:border-[#CBD5E1]"
          }`}
        >
          <Search className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 3px Live Turnout Segmented Hairline (zero layout shift) */}
      <div className="turnout-bar hairline-b" aria-hidden="true">
        <span
          className="turnout-bar-segment bg-[#3CB381]"
          style={{ width: `${presentBarPct}%` }}
        />
        <span
          className="turnout-bar-segment bg-[#B45309]"
          style={{ width: `${leaveBarPct}%` }}
        />
        <span
          className="turnout-bar-segment bg-[#E14C4C]"
          style={{ width: `${absentBarPct}%` }}
        />
      </div>

      {statusFilter !== "ALL" && (
        <div
          className={`px-3 sm:px-4 py-1.5 hairline-b flex items-center justify-between gap-2 text-[11.5px] font-medium ${
            statusFilter === "A"
              ? "bg-[#FDECEC]/65 text-[#C93636]"
              : "bg-[#FEF5E7] text-[#B45309]"
          }`}
        >
          <span>
            Showing {statusFilter === "A" ? "Absent" : "On Leave"} (
            {statusFilter === "A" ? liveTally.absent : liveTally.leave})
          </span>
          <button
            type="button"
            onClick={() => setStatusFilter("ALL")}
            className="font-bold text-[#103778] underline cursor-pointer shrink-0"
          >
            Show All
          </button>
        </div>
      )}

      {/* Expandable Inline Search + Quick Tools Strip */}
      {toolsOpen && (
        <div className="px-4 py-2.5 bg-[#F6F8FB] hairline-b flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[190px]">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              id="rollcall-search-input"
              name="rollcall_search"
              type="text"
              aria-label="Search students by roll number or name"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search roll or name..."
              className="w-full h-9 pl-8 pr-8 text-[16px] md:text-[13px] bg-white border border-[#CBD5E1] rounded-[4px] text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#1A2233] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={isLocked || effectiveStudents.length === 0}
            onClick={handleMarkAllPresent}
            className="h-9 px-2.5 rounded-[4px] bg-white border border-[#CBD5E1] text-[12px] font-semibold text-[#1A2233] hover:bg-[#F8FAFC] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <CheckCheck className="w-3.5 h-3.5 text-[#1E7E57]" />
            Mark All P
          </button>

          <button
            type="button"
            disabled={!activeClassId}
            onClick={() => {
              setAddError(null);
              setAddModalOpen(true);
            }}
            className="h-9 px-2.5 rounded-[4px] bg-white border border-[#CBD5E1] text-[12px] font-semibold text-[#103778] hover:bg-[#F8FAFC] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Student
          </button>

          <Link
            href="/manage?tab=lists"
            className="h-9 px-2 inline-flex items-center text-[12px] font-semibold text-[#64748B] hover:text-[#103778]"
          >
            + Edit Lists
          </Link>
        </div>
      )}

      {/* Contextual Saved / Locked / Copy Previous Period / Error Notices */}
      {isLocked && monthLockRecord && (
        <div className="px-4 py-2 bg-[#FDECEC] hairline-b flex items-center justify-between gap-2 text-[12px] text-[#C93636] font-semibold">
          <span className="inline-flex items-center gap-1.5">
            <LockMonthIcon duotone className="w-4 h-4 shrink-0" />
            Month {monthLockRecord.month} locked by {monthLockRecord.locked_by} — Read-only view.
          </span>
          <Link href="/monthly" className="underline shrink-0">
            Unlock
          </Link>
        </div>
      )}

      {!isLocked && existingSession && (
        <div className="px-4 py-1.5 bg-[#F6F8FB] hairline-b flex items-center justify-between gap-2 text-[11.5px] text-[#475569]">
          <span>
            <strong className="text-[#103778] font-semibold">
              {hasUnsavedChanges ? "Editing Saved Register (Unsaved)" : "Editing Saved Register"}
            </strong>{" "}
            • Saved by {existingSession.updated_by}{" "}
            {formatTimeStampShort(existingSession.updated_at)}
          </span>
          {activeSubject?.is_elective && (
            <span className="tabular-mono text-[#64748B]">
              Elective ({effectiveStudents.length})
            </span>
          )}
        </div>
      )}

      {!isLocked && !existingSession && activeSubject?.is_elective && (
        <div className="px-4 py-1.5 bg-[#F6F8FB] hairline-b flex items-center justify-between gap-2 text-[11.5px] text-[#475569]">
          <span>
            Elective Subject • Showing {effectiveStudents.length} enrolled students
          </span>
          <Link href="/manage?tab=lists" className="text-[#103778] font-semibold">
            Edit Subset
          </Link>
        </div>
      )}

      {!isLocked && !existingSession && prevPeriodOffer && (
        <div className="px-3 sm:px-4 py-1.5 bg-[#F6F8FB] hairline-b flex items-center justify-between gap-2 text-[11.5px] text-[#475569]">
          <span className="truncate">
            Copy <strong className="text-[#1A2233]">{prevPeriodOffer.periodName}</strong> marks (
            <span className="tabular-mono">
              {prevPeriodOffer.absentCount}A, {prevPeriodOffer.leaveCount}L
            </span>
            )
          </span>
          <div className="flex items-center justify-end gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleApplyPrevPeriod}
              className="h-7 px-2.5 rounded-[4px] bg-white border border-[#103778] text-[11.5px] font-bold text-[#103778] hover:bg-[#DCE6F7]/40 cursor-pointer"
            >
              Apply
            </button>
            <button
              type="button"
              onClick={() =>
                setDismissedCopyKeys((prev) => ({
                  ...prev,
                  [prevPeriodOffer.copyKey]: true,
                }))
              }
              aria-label="Dismiss copy previous period prompt"
              className="w-7 h-7 inline-flex items-center justify-center text-[#64748B] hover:text-[#1A2233] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="px-4 py-2 bg-[#FDECEC] text-[#C93636] hairline-b flex items-center justify-between gap-2 text-[12.5px] font-medium"
        >
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label="Dismiss error"
            className="text-[#C93636] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Airy Hairline-Divided Student Roll List */}
      <div className="flex-1 bg-white">
        {!ready ? (
          <div className="px-4 py-10 text-center text-[13px] text-[#64748B]">
            Loading offline register...
          </div>
        ) : !masterData || (activeClassId && !sessionData) ? (
          <div className="min-h-[180px]" aria-hidden="true" />
        ) : visibleStudents.length === 0 ? (
          <div className="px-4 py-12 text-center max-w-[440px] mx-auto">
            <p className="text-[14.5px] font-bold text-[#1A2233]">
              {semesters.length === 0
                ? "Ready for Your College Roster"
                : subjectsForClass.length === 0
                  ? "No subjects added for this class yet."
                  : effectiveStudents.length === 0
                    ? "No students enrolled for this class/subject."
                    : statusFilter !== "ALL" && !searchQuery.trim()
                      ? `No students currently marked ${statusFilter === "A" ? "Absent" : "On Leave"}.`
                      : "No students match your search."}
            </p>
            <p className="text-[12.5px] text-[#64748B] mt-1.5 leading-[1.5]">
              {semesters.length === 0
                ? "Restore Mount Tiyi College starter lists (Sem I–VIII, 7 classes per semester, P1–P5), add items manually, or load sample demo data."
                : subjectsForClass.length === 0
                  ? "Add a subject paper for this class in Manage, then paste or add your student roll list."
                  : effectiveStudents.length === 0
                    ? "Add students or configure lists in Manage."
                    : statusFilter !== "ALL" && !searchQuery.trim()
                      ? "Switch back to show the full class roster."
                      : "Try clearing the roll number or name filter."}
            </p>
            {semesters.length === 0 ? (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await seedStarterMasterData(db, { enqueueForSync: false });
                    showToast(
                      "success",
                      "Starter lists restored (Sem I–VIII, 7 classes per sem, Periods P1–P5)."
                    );
                  }}
                  className="h-9 px-3 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center cursor-pointer"
                >
                  Load Starter Lists
                </button>
                <Link
                  href="/manage?tab=lists"
                  className="utility-chip h-9 px-3"
                >
                  Set Up Manually
                </Link>
                {authState.configured && !authState.user && (
                  <button
                    type="button"
                    onClick={() => setFacultyModalOpen(true)}
                    className="utility-chip h-9 px-3"
                  >
                    Sign In to Cloud
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    await seedDatabaseWithSample(db);
                    showToast(
                      "success",
                      "Sample demo data loaded (2 Semesters, 2 Classes, 15 Students, 5 Days)."
                    );
                  }}
                  className="utility-chip h-9 px-3"
                >
                  Load Demo Data
                </button>
              </div>
            ) : subjectsForClass.length === 0 ? (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Link
                  href="/manage?tab=lists"
                  className="h-9 px-3 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center"
                >
                  Add Subject
                </Link>
                <button
                  type="button"
                  onClick={() => setAddModalOpen(true)}
                  disabled={!activeClassId}
                  className="utility-chip h-9 px-3"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Student
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await seedDatabaseWithSample(db);
                    showToast(
                      "success",
                      "Sample demo data loaded (2 Semesters, 2 Classes, 15 Students, 5 Days)."
                    );
                  }}
                  className="utility-chip h-9 px-3"
                >
                  Load Demo Data
                </button>
              </div>
            ) : effectiveStudents.length === 0 ? (
              <div className="mt-4 flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(true)}
                  disabled={!activeClassId}
                  className="utility-chip"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Student
                </button>
                <Link href="/manage" className="utility-chip">
                  Open Manage
                </Link>
              </div>
            ) : (
              statusFilter !== "ALL" && (
                <div className="mt-4 flex items-center justify-center">
                  <button
                    type="button"
                    onClick={() => setStatusFilter("ALL")}
                    className="utility-chip"
                  >
                    Show All Students
                  </button>
                </div>
              )
            )}
          </div>
        ) : (
          <div>
            {visibleStudents.map((student) => {
              const status = statusMap[student.id] ?? "P";
              const monthStats = monthlyPercentByStudentId.get(student.id);
              const monthPct =
                monthStats && monthStats.held > 0 ? monthStats.percentage : null;

              return (
                <StudentRollRow
                  key={student.id}
                  student={student}
                  status={status}
                  note={noteMap[student.id] ?? ""}
                  isNoteEditorOpen={editingNoteStudentId === student.id}
                  monthPct={monthPct}
                  monthLabel={selectedMonthShort}
                  isLocked={isLocked}
                  onToggleStatus={handleToggleStatus}
                  onToggleNoteEditor={handleToggleNoteEditor}
                  onUpdateNote={handleUpdateNote}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* Sticky Bottom Split Action Bar + Floating Auto-Dismiss Toast (Zero Layout Shift) */}
      <div className="sticky-bottom-bar">
        {toastFeedback && (
          <div
            role="status"
            className="absolute bottom-full left-4 right-4 mb-2 z-30 pointer-events-none flex justify-center"
          >
            <div className="pointer-events-auto modal-panel px-3 py-2 bg-[#ECF8F2] border-[#CBEAD9] text-[#1A2233] text-[12.5px] font-semibold flex items-center gap-2 max-w-full">
              <Check className="w-4 h-4 text-[#1E7E57] shrink-0" />
              <span className="truncate">{toastFeedback.text}</span>
              {toastFeedback.undoAction && (
                <button
                  type="button"
                  onClick={() => {
                    const undo = toastFeedback.undoAction;
                    if (toastTimerRef.current) {
                      clearTimeout(toastTimerRef.current);
                    }
                    setToastFeedback(null);
                    undo?.();
                  }}
                  className="font-bold text-[#103778] underline cursor-pointer shrink-0"
                >
                  Undo
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (toastTimerRef.current) {
                    clearTimeout(toastTimerRef.current);
                  }
                  setToastFeedback(null);
                }}
                aria-label="Dismiss notification"
                className="text-[#475569] hover:text-[#1A2233] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSaveRegisterClick}
            disabled={saving || isLocked || effectiveStudents.length === 0}
            aria-disabled={isSavedClean || undefined}
            className={`btn-navy-cta basis-[68%] flex-1 ${
              isSavedClean ? "btn-saved-state" : ""
            }`}
          >
            {saving
              ? "SAVING..."
              : isLocked
                ? "MONTH LOCKED"
                : isSavedClean
                  ? "SAVED ✓"
                  : existingSession && hasUnsavedChanges
                    ? "SAVE CHANGES"
                    : "SAVE REGISTER"}
          </button>

          <button
            type="button"
            onClick={handleOpenPdfSheet}
            disabled={saving || pdfGenerating || effectiveStudents.length === 0}
            data-loading={pdfGenerating ? "true" : undefined}
            className="btn-navy-outline btn-progress-sweep basis-[32%] shrink-0 px-3"
          >
            <PdfExportIcon duotone className="w-[18px] h-[18px] shrink-0" />
            <span>PDF</span>
          </button>
        </div>
      </div>

      {/* Unsaved Edits Guard Confirmation Modal */}
      {pendingSwitchPrompt && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-guard-title"
          onClick={() => setPendingSwitchPrompt(null)}
        >
          <div
            className="modal-panel w-full sm:max-w-[400px] p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="unsaved-guard-title"
              className="text-[15px] font-bold text-[#1A2233]"
            >
              Unsaved Attendance Marks
            </h2>
            <p className="text-[12.5px] text-[#475569] mt-1.5 leading-[1.45]">
              You have unsaved marks for{" "}
              <strong className="text-[#1A2233]">
                {activeClass?.name} • {activePeriod?.name}
              </strong>
              . Save before you {pendingSwitchPrompt.description}?
            </p>
            <div className="pt-4 flex flex-col gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  const ok = await persistCurrentRegister();
                  if (ok) {
                    const fn = pendingSwitchPrompt.apply;
                    setPendingSwitchPrompt(null);
                    fn();
                  }
                }}
                className="btn-navy-cta h-10"
              >
                {saving ? "SAVING..." : "SAVE & SWITCH"}
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPendingSwitchPrompt(null)}
                  className="flex-1 h-10 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer"
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fn = pendingSwitchPrompt.apply;
                    setPendingSwitchPrompt(null);
                    fn();
                  }}
                  className="flex-1 h-10 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] text-[13px] font-semibold text-[#C93636] cursor-pointer"
                >
                  Discard Marks
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quick Add Student Modal */}
      {addModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="quick-add-student-title"
          onClick={() => setAddModalOpen(false)}
        >
          <div
            className="modal-panel w-full sm:max-w-[400px] p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 hairline-b">
              <div>
                <h2
                  id="quick-add-student-title"
                  className="text-[15px] font-bold text-[#1A2233]"
                >
                  Add Student to {activeClass?.name ?? "Class"}
                </h2>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  Enforces unique active roll number in this class
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                aria-label="Close modal"
                className="w-10 h-10 inline-flex items-center justify-center text-[#475569] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleQuickAddStudent} className="pt-3 space-y-3">
              <div>
                <label
                  htmlFor="quick-add-roll-input"
                  className="block text-[12px] font-semibold text-[#475569] mb-1"
                >
                  Roll Number
                </label>
                <input
                  id="quick-add-roll-input"
                  name="quick_add_roll_no"
                  type="text"
                  required
                  value={newRollNo}
                  onChange={(e) => setNewRollNo(e.target.value)}
                  placeholder="e.g. 112A011"
                  className="w-full h-10 px-3 text-[16px] md:text-[13.5px] tabular-mono border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              <div>
                <label
                  htmlFor="quick-add-name-input"
                  className="block text-[12px] font-semibold text-[#475569] mb-1"
                >
                  Full Name
                </label>
                <input
                  id="quick-add-name-input"
                  name="quick_add_name"
                  type="text"
                  required
                  value={newStudentName}
                  onChange={(e) => setNewStudentName(e.target.value)}
                  placeholder="e.g. Priya Sharma"
                  className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              {addError && (
                <p className="text-[12px] font-medium text-[#C93636]">
                  {addError}
                </p>
              )}

              <div className="pt-1 flex gap-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="flex-1 h-10 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 h-10 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[13px] font-bold cursor-pointer"
                >
                  Add Student
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Daily Register A4 PDF Export Sheet */}
      {saveSheetOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-daily-title"
          onClick={() => setSaveSheetOpen(false)}
        >
          <div
            className="modal-panel w-full sm:max-w-[420px] p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between pb-3 hairline-b">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-[4px] bg-[#ECF8F2] text-[#1E7E57] inline-flex items-center justify-center shrink-0">
                  <Check className="w-4 h-4" />
                </span>
                <div>
                  <h2
                    id="export-daily-title"
                    className="text-[15px] font-bold text-[#1A2233]"
                  >
                    Export Daily Register A4 PDF
                  </h2>
                  <p className="text-[12px] text-[#64748B] mt-0.5">
                    {activeClass?.name} • {activeSubject?.name} • {activePeriod?.name} •{" "}
                    {formatShortDate(selectedDate)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSaveSheetOpen(false)}
                aria-label="Close export options"
                className="w-10 h-10 inline-flex items-center justify-center text-[#475569] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-3 space-y-2">
              <button
                type="button"
                disabled={pdfGenerating}
                data-loading={pdfGenerating ? "true" : undefined}
                onClick={() => handleExportDailyPdf("class-wise")}
                className="btn-progress-sweep w-full px-3 py-2.5 rounded-[4px] border border-[#E5E9F0] bg-[#F6F8FB] hover:border-[#CBD5E1] flex items-center justify-between text-left cursor-pointer disabled:opacity-60"
              >
                <div>
                  <div className="text-[13.5px] font-bold text-[#1A2233]">
                    Class-wise Register (This Period)
                  </div>
                  <div className="text-[11.5px] text-[#64748B]">
                    A4 Portrait • {activeClass?.name} — {activeSubject?.name} ({activePeriod?.name})
                  </div>
                </div>
                <PdfExportIcon duotone className="w-5 h-5 text-[#103778] shrink-0" />
              </button>

              <button
                type="button"
                disabled={pdfGenerating}
                data-loading={pdfGenerating ? "true" : undefined}
                onClick={() => handleExportDailyPdf("date-wise")}
                className="btn-progress-sweep w-full px-3 py-2.5 rounded-[4px] border border-[#E5E9F0] bg-[#F6F8FB] hover:border-[#CBD5E1] flex items-center justify-between text-left cursor-pointer disabled:opacity-60"
              >
                <div>
                  <div className="text-[13.5px] font-bold text-[#1A2233]">
                    Date-wise Register (All Periods of Class)
                  </div>
                  <div className="text-[11.5px] text-[#64748B]">
                    A4 Portrait • Every period saved for {activeClass?.name} on{" "}
                    {formatShortDate(selectedDate)}
                  </div>
                </div>
                <PdfExportIcon duotone className="w-5 h-5 text-[#103778] shrink-0" />
              </button>

              <button
                type="button"
                disabled={pdfGenerating}
                data-loading={pdfGenerating ? "true" : undefined}
                onClick={() => handleExportDailyPdf("period-wise")}
                className="btn-progress-sweep w-full px-3 py-2.5 rounded-[4px] border border-[#E5E9F0] bg-[#F6F8FB] hover:border-[#CBD5E1] flex items-center justify-between text-left cursor-pointer disabled:opacity-60"
              >
                <div>
                  <div className="text-[13.5px] font-bold text-[#1A2233]">
                    Period-wise Register (All Classes)
                  </div>
                  <div className="text-[11.5px] text-[#64748B]">
                    A4 Portrait • All classes recorded in {activePeriod?.name} on{" "}
                    {formatShortDate(selectedDate)}
                  </div>
                </div>
                <PdfExportIcon duotone className="w-5 h-5 text-[#103778] shrink-0" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setSaveSheetOpen(false)}
              className="btn-navy-outline w-full"
            >
              {pdfGenerating ? "Generating PDF..." : "Close"}
            </button>
          </div>
        </div>
      )}
    </AppShell>
  );
}
