"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Calendar,
  Check,
  CheckCheck,
  ChevronDown,
  FileDown,
  Lock,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  buildMonthlyConsolidation,
  calculateSummaryFromStatuses,
  getEffectiveStudentsForSession,
  getMonogramInitial,
} from "@/lib/attendance-math";
import { formatShortDate, formatTimeStampShort } from "@/lib/date-utils";
import {
  addStudent,
  db,
  getTodayLocalDate,
  isMonthLocked,
  saveAttendanceRegister,
  seedDatabaseWithSample,
} from "@/lib/db";
import { generateDailyAttendancePdf } from "@/lib/pdf-generator";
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
import { InlineFilterStrip, InlineSelectSlot } from "./InlineFilterStrip";
import { SyncStatusChip } from "./SyncStatusChip";
import { useAppBootstrap } from "./useAppBootstrap";

const STATUS_BUTTONS: AttendanceStatus[] = ["P", "A", "L"];
const EMPTY_SEMESTERS: SemesterRecord[] = [];
const EMPTY_CLASSES: ClassRecord[] = [];
const EMPTY_SUBJECTS: SubjectRecord[] = [];
const EMPTY_PERIODS: PeriodRecord[] = [];
const EMPTY_STUDENTS: StudentRecord[] = [];
const EMPTY_RECORDS: AttendanceRecord[] = [];
const EMPTY_SESSIONS: AttendanceSessionRecord[] = [];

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
  const [toolsOpen, setToolsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newRollNo, setNewRollNo] = useState("");
  const [newStudentName, setNewStudentName] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  const [saveSheetOpen, setSaveSheetOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [bannerFeedback, setBannerFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const semesters =
    useLiveQuery(
      () =>
        db.semesters
          .toArray()
          .then((rows) =>
            rows
              .filter((r) => !r.is_archived)
              .sort((a, b) => a.sort_order - b.sort_order)
          ),
      [],
      EMPTY_SEMESTERS
    );

  const allClasses =
    useLiveQuery(
      () =>
        db.classes
          .toArray()
          .then((rows) =>
            rows
              .filter((r) => !r.is_archived)
              .sort((a, b) => a.sort_order - b.sort_order)
          ),
      [],
      EMPTY_CLASSES
    );

  const allSubjects =
    useLiveQuery(
      () =>
        db.subjects
          .toArray()
          .then((rows) =>
            rows
              .filter((r) => !r.is_archived)
              .sort((a, b) => a.sort_order - b.sort_order)
          ),
      [],
      EMPTY_SUBJECTS
    );

  const periods =
    useLiveQuery(
      () =>
        db.periods
          .toArray()
          .then((rows) =>
            rows
              .filter((r) => !r.is_archived)
              .sort((a, b) => a.sort_order - b.sort_order)
          ),
      [],
      EMPTY_PERIODS
    );

  // Derive valid cascading selections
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

  const classStudents = useLiveQuery(
    async (): Promise<StudentRecord[]> =>
      activeClassId
        ? db.students.where("class_id").equals(activeClassId).toArray()
        : EMPTY_STUDENTS,
    [activeClassId],
    EMPTY_STUDENTS
  );

  const existingSession = useLiveQuery(async () => {
    if (!selectedDate || !activeClassId || !activeSubjectId || !activePeriodId) {
      return null;
    }
    const matches = await db.attendance_sessions
      .where("[date+class_id+subject_id+period_id]")
      .equals([selectedDate, activeClassId, activeSubjectId, activePeriodId])
      .toArray();
    return matches.find((s) => !s.is_archived) ?? null;
  }, [selectedDate, activeClassId, activeSubjectId, activePeriodId]);

  const existingRecords = useLiveQuery(
    async (): Promise<AttendanceRecord[]> =>
      existingSession
        ? db.attendance_records
            .where("session_id")
            .equals(existingSession.id)
            .toArray()
        : EMPTY_RECORDS,
    [existingSession?.id],
    EMPTY_RECORDS
  );

  const monthLockRecord = useLiveQuery(
    () =>
      activeClassId
        ? isMonthLocked(selectedDate, activeClassId)
        : Promise.resolve(null),
    [selectedDate, activeClassId]
  );

  // Live monthly percentage indicator for each student in the selected date's month
  const selectedYearMonth = selectedDate.slice(0, 7);
  const monthSessionsForClass = useLiveQuery(
    async () => {
      if (!activeClassId || !selectedYearMonth) return EMPTY_SESSIONS;
      const allForClass = await db.attendance_sessions
        .where("class_id")
        .equals(activeClassId)
        .toArray();
      return allForClass.filter(
        (s) => !s.is_archived && s.date.startsWith(selectedYearMonth)
      );
    },
    [activeClassId, selectedYearMonth],
    EMPTY_SESSIONS
  );

  const monthRecordsForClass = useLiveQuery(
    async () => {
      if (monthSessionsForClass.length === 0) return EMPTY_RECORDS;
      const ids = monthSessionsForClass.map((s) => s.id);
      return db.attendance_records.where("session_id").anyOf(ids).toArray();
    },
    [monthSessionsForClass],
    EMPTY_RECORDS
  );

  const monthlyPercentByStudentId = useMemo(() => {
    const consolidated = buildMonthlyConsolidation({
      students: classStudents,
      classId: activeClassId,
      sessions: monthSessionsForClass,
      records: monthRecordsForClass,
    });
    const map = new Map<string, { held: number; percentage: number }>();
    for (const row of consolidated) {
      map.set(row.student.id, { held: row.held, percentage: row.percentage });
    }
    return map;
  }, [classStudents, activeClassId, monthSessionsForClass, monthRecordsForClass]);

  const effectiveStudents = useMemo(
    () =>
      getEffectiveStudentsForSession({
        allClassStudents: classStudents,
        subject: activeSubject,
        existingRecords,
      }),
    [classStudents, activeSubject, existingRecords]
  );

  // Sync statusMap cleanly when session context or saved records load
  const sessionKey = `${selectedDate}__${activeClassId}__${activeSubjectId}__${activePeriodId}__${existingSession?.id ?? "new"}__${existingRecords.length}`;
  useEffect(() => {
    const recordMap = new Map(
      existingRecords.map((rec) => [rec.student_id, rec.status])
    );
    const next: Record<string, AttendanceStatus> = {};
    for (const student of effectiveStudents) {
      next[student.id] = recordMap.get(student.id) ?? "P";
    }
    setStatusMap(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, effectiveStudents.length]);

  const visibleStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return effectiveStudents;
    return effectiveStudents.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.roll_no.toLowerCase().includes(q)
    );
  }, [effectiveStudents, searchQuery]);

  const liveTally = useMemo(() => {
    const statuses = effectiveStudents.map((s) => statusMap[s.id] ?? "P");
    return calculateSummaryFromStatuses(statuses);
  }, [effectiveStudents, statusMap]);

  const isLocked = Boolean(monthLockRecord?.is_locked);

  const handleToggleStatus = (studentId: string, nextStatus: AttendanceStatus) => {
    if (isLocked) return;
    setStatusMap((prev) => ({ ...prev, [studentId]: nextStatus }));
  };

  const handleMarkAllPresent = () => {
    if (isLocked) return;
    setStatusMap((prev) => {
      const next = { ...prev };
      for (const s of effectiveStudents) {
        next[s.id] = "P";
      }
      return next;
    });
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
        faculty_name: settings.faculty_name,
      });
      setStatusMap((prev) => ({ ...prev, [created.id]: "P" }));
      setNewRollNo("");
      setNewStudentName("");
      setAddModalOpen(false);
      setBannerFeedback({
        kind: "success",
        text: `Added ${created.roll_no} — ${created.name} to ${activeClass?.name ?? "class"}.`,
      });
      setTimeout(() => setBannerFeedback(null), 3000);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not add student.");
    }
  };

  const persistCurrentRegister = async (): Promise<boolean> => {
    if (!activeSemId || !activeClassId || !activeSubjectId || !activePeriodId) {
      setBannerFeedback({
        kind: "error",
        text: "Select Semester, Class, Subject, and Period before saving.",
      });
      return false;
    }
    if (effectiveStudents.length === 0) {
      setBannerFeedback({
        kind: "error",
        text: "No active students enrolled for this selection.",
      });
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
        faculty_name: settings.faculty_name,
        entries: effectiveStudents.map((s) => ({
          student_id: s.id,
          status: statusMap[s.id] ?? "P",
        })),
      });
      setBannerFeedback({
        kind: "success",
        text: `Saved offline • ${activeClass?.name ?? ""} • ${activePeriod?.name ?? ""} (${formatShortDate(selectedDate)})`,
      });
      return true;
    } catch (err) {
      setBannerFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to save register.",
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handlePrimaryCta = async () => {
    if (isLocked) {
      setSaveSheetOpen(true);
      return;
    }
    const ok = await persistCurrentRegister();
    if (ok) {
      setSaveSheetOpen(true);
    }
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
          const clsStudents = allStudents.filter(
            (st) => st.class_id === sess.class_id
          );
          const orderedStudents = getEffectiveStudentsForSession({
            allClassStudents: clsStudents,
            subject: subj,
            existingRecords: recs,
          });
          const recStatusMap = new Map(recs.map((r) => [r.student_id, r.status]));
          return {
            session: sess,
            className: clsMap.get(sess.class_id)?.name ?? "Class",
            semesterName: semMap.get(sess.semester_id)?.name ?? "Semester",
            subjectName: subj?.name ?? "Subject",
            subjectCode: subj?.code ?? "",
            periodName: perMap.get(sess.period_id)?.name ?? "Period",
            rows: orderedStudents
              .map((student) => ({
                student: stuMap.get(student.id) ?? student,
                status: recStatusMap.get(student.id) ?? ("P" as AttendanceStatus),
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
      setBannerFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "PDF export failed.",
      });
      setSaveSheetOpen(false);
    } finally {
      setPdfGenerating(false);
    }
  };

  return (
    <AppShell
      activeRoute="roll-call"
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
      {/* Borderless Inline Filter Strip: Sem | Class | Subj | Period */}
      <InlineFilterStrip>
        <InlineSelectSlot
          label="Sem"
          value={activeSemId}
          minWidthClass="flex-[0.8]"
          options={semesters.map((s) => ({ value: s.id, label: s.name }))}
          onChange={(val) => {
            setSelectedSemId(val);
            setSelectedClassId("");
            setSelectedSubjectId("");
          }}
        />
        <InlineSelectSlot
          label="Class"
          value={activeClassId}
          minWidthClass="flex-[1.15]"
          options={classesForSem.map((c) => ({ value: c.id, label: c.name }))}
          onChange={(val) => {
            setSelectedClassId(val);
            setSelectedSubjectId("");
          }}
        />
        <InlineSelectSlot
          label="Subj"
          value={activeSubjectId}
          minWidthClass="flex-[1.35]"
          options={subjectsForClass.map((s) => ({
            value: s.id,
            label: s.is_elective ? `${s.name}` : s.name,
          }))}
          onChange={(val) => setSelectedSubjectId(val)}
        />
        <InlineSelectSlot
          label="Period"
          value={activePeriodId}
          minWidthClass="flex-[0.68]"
          options={periods.map((p) => ({
            value: p.id,
            label: p.time_label ? `${p.name} (${p.time_label})` : p.name,
          }))}
          displayValue={activePeriod?.name ?? "—"}
          onChange={(val) => setSelectedPeriodId(val)}
        />
      </InlineFilterStrip>

      {/* Inline Live Tally & Date Strip */}
      <div className="px-3 sm:px-4 py-2.5 bg-white hairline-b flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 text-[11px] sm:text-[12.5px] text-[#1A2233] tabular-mono whitespace-nowrap min-w-0">
          <span className="font-semibold">Total {effectiveStudents.length}</span>
          <span className="hidden sm:inline text-[#CBD5E1]">•</span>
          <span className="inline-flex items-center gap-1 font-medium">
            <span className="w-[5px] h-[5px] sm:w-[6px] sm:h-[6px] rounded-full bg-[#3CB381]" />
            P {liveTally.present}
          </span>
          <span className="hidden sm:inline text-[#CBD5E1]">•</span>
          <span className="inline-flex items-center gap-1 font-medium">
            <span className="w-[5px] h-[5px] sm:w-[6px] sm:h-[6px] rounded-full bg-[#E14C4C]" />
            A {liveTally.absent}
          </span>
          <span className="hidden sm:inline text-[#CBD5E1]">•</span>
          <span className="inline-flex items-center gap-1 font-medium">
            <span className="w-[5px] h-[5px] sm:w-[6px] sm:h-[6px] rounded-full bg-[#E89830]" />
            L {liveTally.leave}
          </span>
          <span className="hidden sm:inline text-[#CBD5E1]">•</span>
          <span
            className="font-bold"
            style={{
              color: liveTally.isShortage ? "#E14C4C" : "#3CB381",
            }}
          >
            {effectiveStudents.length > 0 ? `${liveTally.percentage.toFixed(1)}%` : "0.0%"}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* Compact Outlined Date Trigger backed by native date input */}
          <label
            htmlFor="rollcall-date-input"
            className="relative h-[28px] sm:h-[30px] px-1.5 sm:px-2.5 rounded-[4px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] inline-flex items-center gap-1 text-[11px] sm:text-[12px] font-semibold text-[#1A2233] tabular-mono cursor-pointer"
          >
            <Calendar className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#475569] shrink-0" />
            <span>{formatShortDate(selectedDate)}</span>
            <ChevronDown className="w-3 h-3 text-[#64748B] shrink-0" />
            <input
              id="rollcall-date-input"
              name="rollcall_date"
              type="date"
              aria-label="Attendance date"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) setSelectedDate(e.target.value);
              }}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
          </label>

          {/* Expandable Search & Quick Actions Trigger */}
          <button
            type="button"
            onClick={() => setToolsOpen((v) => !v)}
            aria-expanded={toolsOpen}
            aria-label="Toggle student search and quick tools"
            className={`w-[28px] h-[28px] sm:w-[30px] sm:h-[30px] rounded-[4px] border inline-flex items-center justify-center cursor-pointer transition-colors duration-100 ${
              toolsOpen
                ? "border-[#103778] bg-[#F6F8FB] text-[#103778]"
                : "border-[#E5E9F0] bg-[#F6F8FB] text-[#475569] hover:border-[#CBD5E1]"
            }`}
          >
            <Search className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Expandable Inline Search + Quick Tools Strip */}
      {toolsOpen && (
        <div className="px-4 py-2.5 bg-[#F6F8FB] hairline-b flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search roll no or name..."
              className="w-full h-8 pl-8 pr-7 text-[13px] bg-white border border-[#CBD5E1] rounded-[4px] text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#1A2233] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={isLocked || effectiveStudents.length === 0}
            onClick={handleMarkAllPresent}
            className="h-8 px-2.5 rounded-[4px] bg-white border border-[#CBD5E1] text-[12px] font-semibold text-[#1A2233] hover:bg-[#F8FAFC] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <CheckCheck className="w-3.5 h-3.5 text-[#3CB381]" />
            Mark All P
          </button>

          <button
            type="button"
            disabled={!activeClassId}
            onClick={() => {
              setAddError(null);
              setAddModalOpen(true);
            }}
            className="h-8 px-2.5 rounded-[4px] bg-white border border-[#CBD5E1] text-[12px] font-semibold text-[#103778] hover:bg-[#F8FAFC] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Student
          </button>

          <Link
            href="/manage?tab=lists"
            className="h-8 px-2 inline-flex items-center text-[12px] font-semibold text-[#64748B] hover:text-[#103778]"
          >
            + Edit Lists
          </Link>
        </div>
      )}

      {/* Contextual Saved / Locked / Feedback Notices */}
      {isLocked && monthLockRecord && (
        <div className="px-4 py-2 bg-[#FDECEC] hairline-b flex items-center justify-between gap-2 text-[12px] text-[#E14C4C] font-semibold">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 shrink-0" />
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
              Editing Saved Register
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

      {bannerFeedback && (
        <div
          role="status"
          className={`px-4 py-2 hairline-b flex items-center justify-between gap-2 text-[12.5px] font-medium ${
            bannerFeedback.kind === "success"
              ? "bg-[#ECF8F2] text-[#1A2233]"
              : "bg-[#FDECEC] text-[#E14C4C]"
          }`}
        >
          <span>{bannerFeedback.text}</span>
          <button
            type="button"
            onClick={() => setBannerFeedback(null)}
            aria-label="Dismiss notification"
            className="text-[#64748B] hover:text-[#1A2233] cursor-pointer"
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
        ) : visibleStudents.length === 0 ? (
          <div className="px-4 py-12 text-center max-w-[440px] mx-auto">
            <p className="text-[14.5px] font-bold text-[#1A2233]">
              {semesters.length === 0
                ? "Ready for Your College Roster"
                : effectiveStudents.length === 0
                  ? "No students enrolled for this class/subject."
                  : "No students match your search."}
            </p>
            <p className="text-[12.5px] text-[#64748B] mt-1.5 leading-[1.5]">
              {semesters.length === 0
                ? "Add semesters, classes, subjects, and students in Manage, sign in to sync your department cloud register, or load sample demo data to explore."
                : effectiveStudents.length === 0
                  ? "Add students or configure lists in Manage."
                  : "Try clearing the roll number or name filter."}
            </p>
            {semesters.length === 0 ? (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Link
                  href="/manage?tab=lists"
                  className="h-9 px-3 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center"
                >
                  Set Up Lists & Students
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
                    setBannerFeedback({
                      kind: "success",
                      text: "Sample demo data loaded (2 Semesters, 2 Classes, 15 Students, 5 Days).",
                    });
                  }}
                  className="utility-chip h-9 px-3"
                >
                  Load Demo Data
                </button>
              </div>
            ) : (
              effectiveStudents.length === 0 && (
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
              )
            )}
          </div>
        ) : (
          <div>
            {visibleStudents.map((student) => {
              const status = statusMap[student.id] ?? "P";
              const avatarBg =
                status === "A"
                  ? "#E14C4C"
                  : status === "L"
                    ? "#E89830"
                    : "#103778";
              const monthStats = monthlyPercentByStudentId.get(student.id);

              return (
                <div
                  key={student.id}
                  className="register-row px-4 py-3 hairline-b flex items-center justify-between gap-3"
                >
                  {/* Left: 38x38 4px monogram + Name + Roll/Monthly % */}
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div
                      className="monogram-avatar"
                      style={{ backgroundColor: avatarBg }}
                      aria-hidden="true"
                    >
                      {getMonogramInitial(student.name)}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                          {student.name}
                        </span>
                        {student.is_archived && (
                          <span className="px-1.5 py-0.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] text-[10px] font-semibold text-[#64748B] shrink-0">
                            Archived
                          </span>
                        )}
                      </div>
                      <div className="text-[12px] text-[#64748B] tabular-mono mt-0.5 flex items-center gap-1.5">
                        <span>{student.roll_no}</span>
                        {monthStats && monthStats.held > 0 && (
                          <>
                            <span className="text-[#CBD5E1]">•</span>
                            <span
                              style={{
                                color:
                                  monthStats.percentage < 75
                                    ? "#E14C4C"
                                    : "#64748B",
                              }}
                            >
                              {monthStats.percentage.toFixed(0)}%
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Three 36x36 P / A / L toggles inside 40x40 tap wrappers */}
                  <div
                    className="flex items-center gap-0.5 shrink-0"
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
                          aria-pressed={active}
                          aria-label={`Mark ${student.name} as ${
                            btnStatus === "P"
                              ? "Present"
                              : btnStatus === "A"
                                ? "Absent"
                                : "Leave"
                          }`}
                          onClick={() => handleToggleStatus(student.id, btnStatus)}
                          className="pal-btn-wrap disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          <span className="pal-btn-box">{btnStatus}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Sticky Bottom Full-Width #103778 CTA */}
      <div className="sticky-bottom-bar">
        <button
          type="button"
          onClick={handlePrimaryCta}
          disabled={saving || effectiveStudents.length === 0}
          className="btn-navy-cta"
        >
          {saving
            ? "Saving Offline..."
            : isLocked
              ? "EXPORT LOCKED DAILY PDF"
              : "SAVE & EXPORT DAILY PDF"}
        </button>
      </div>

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
            className="modal-panel w-full sm:max-w-[400px] p-4"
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
                className="w-9 h-9 inline-flex items-center justify-center text-[#475569] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleQuickAddStudent} className="pt-3 space-y-3">
              <div>
                <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                  Roll Number
                </label>
                <input
                  type="text"
                  required
                  value={newRollNo}
                  onChange={(e) => setNewRollNo(e.target.value)}
                  placeholder="e.g. 112A011"
                  className="w-full h-10 px-3 text-[13.5px] tabular-mono border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              <div>
                <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={newStudentName}
                  onChange={(e) => setNewStudentName(e.target.value)}
                  placeholder="e.g. Priya Sharma"
                  className="w-full h-10 px-3 text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              {addError && (
                <p className="text-[12px] font-medium text-[#E14C4C]">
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

      {/* Post-Save Export Options Sheet */}
      {saveSheetOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-daily-title"
          onClick={() => setSaveSheetOpen(false)}
        >
          <div
            className="modal-panel w-full sm:max-w-[420px] p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between pb-3 hairline-b">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-[4px] bg-[#ECF8F2] text-[#3CB381] inline-flex items-center justify-center shrink-0">
                  <Check className="w-4 h-4" />
                </span>
                <div>
                  <h2
                    id="export-daily-title"
                    className="text-[15px] font-bold text-[#1A2233]"
                  >
                    {isLocked ? "Export Daily Register A4 PDF" : "Register Saved Offline"}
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
                className="w-9 h-9 inline-flex items-center justify-center text-[#475569] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-3 space-y-2">
              <button
                type="button"
                disabled={pdfGenerating}
                onClick={() => handleExportDailyPdf("class-wise")}
                className="w-full px-3 py-2.5 rounded-[4px] border border-[#E5E9F0] bg-[#F6F8FB] hover:border-[#CBD5E1] flex items-center justify-between text-left cursor-pointer disabled:opacity-60"
              >
                <div>
                  <div className="text-[13.5px] font-bold text-[#1A2233]">
                    Class-wise Register (This Period)
                  </div>
                  <div className="text-[11.5px] text-[#64748B]">
                    A4 Portrait • {activeClass?.name} — {activeSubject?.name} ({activePeriod?.name})
                  </div>
                </div>
                <FileDown className="w-4 h-4 text-[#103778] shrink-0" />
              </button>

              <button
                type="button"
                disabled={pdfGenerating}
                onClick={() => handleExportDailyPdf("date-wise")}
                className="w-full px-3 py-2.5 rounded-[4px] border border-[#E5E9F0] bg-[#F6F8FB] hover:border-[#CBD5E1] flex items-center justify-between text-left cursor-pointer disabled:opacity-60"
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
                <FileDown className="w-4 h-4 text-[#103778] shrink-0" />
              </button>

              <button
                type="button"
                disabled={pdfGenerating}
                onClick={() => handleExportDailyPdf("period-wise")}
                className="w-full px-3 py-2.5 rounded-[4px] border border-[#E5E9F0] bg-[#F6F8FB] hover:border-[#CBD5E1] flex items-center justify-between text-left cursor-pointer disabled:opacity-60"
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
                <FileDown className="w-4 h-4 text-[#103778] shrink-0" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setSaveSheetOpen(false)}
              className="btn-navy-cta"
            >
              {pdfGenerating ? "Generating PDF..." : "Done (Saved Only)"}
            </button>
          </div>
        </div>
      )}
    </AppShell>
  );
}
