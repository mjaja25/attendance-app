"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Lock, Unlock, X } from "lucide-react";
import {
  buildMonthlyConsolidation,
  getMonogramInitial,
} from "@/lib/attendance-math";
import {
  buildRecentMonthOptions,
  formatFullMonthLabel,
  formatShortDate,
  formatTimeStampShort,
} from "@/lib/date-utils";
import { db, getCurrentYearMonth, isMonthLocked, toggleMonthLock } from "@/lib/db";
import { generateMonthlyStatementPdf } from "@/lib/pdf-generator";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  ClassRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
} from "@/lib/types";
import { AppShell } from "./AppShell";
import { useInstitutionSettings } from "./FacultyModal";
import { InlineFilterStrip, InlineSelectSlot } from "./InlineFilterStrip";
import { useAppBootstrap } from "./useAppBootstrap";

const EMPTY_SEMESTERS: SemesterRecord[] = [];
const EMPTY_CLASSES: ClassRecord[] = [];
const EMPTY_SUBJECTS: SubjectRecord[] = [];
const EMPTY_PERIODS: PeriodRecord[] = [];
const EMPTY_STUDENTS: StudentRecord[] = [];
const EMPTY_SESSIONS: AttendanceSessionRecord[] = [];
const EMPTY_RECORDS: AttendanceRecord[] = [];

export function MonthlyView() {
  const { ready, swUpdateReady, applySwUpdate, refreshAuthState } =
    useAppBootstrap();
  const settings = useInstitutionSettings();

  const currentMonth = useMemo(() => getCurrentYearMonth(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
  const [viewMode, setViewMode] = useState<"class" | "subject">("class");
  const [selectedSemId, setSelectedSemId] = useState<string>("");
  const [selectedClassId, setSelectedClassId] = useState<string>("");
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>("");
  const [subjectDisplayMode, setSubjectDisplayMode] = useState<"summary" | "grid">(
    "summary"
  );
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lockConfirmOpen, setLockConfirmOpen] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);

  const semesters = useLiveQuery(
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

  const allClasses = useLiveQuery(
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

  const allSubjects = useLiveQuery(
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

  const periods = useLiveQuery(
    () => db.periods.toArray(),
    [],
    EMPTY_PERIODS
  );

  const allSessions = useLiveQuery(
    () =>
      db.attendance_sessions
        .toArray()
        .then((rows) => rows.filter((r) => !r.is_archived)),
    [],
    EMPTY_SESSIONS
  );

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

  const activeSubject = useMemo(
    () =>
      viewMode === "subject"
        ? subjectsForClass.find((s) => s.id === activeSubjectId) ?? null
        : null,
    [viewMode, subjectsForClass, activeSubjectId]
  );

  const activeClass = useMemo(
    () => classesForSem.find((c) => c.id === activeClassId) ?? null,
    [classesForSem, activeClassId]
  );

  const monthOptions = useMemo(() => {
    const sessionMonths = allSessions.map((s) => s.date.slice(0, 7));
    return buildRecentMonthOptions(currentMonth, sessionMonths);
  }, [currentMonth, allSessions]);

  const monthLockRecord = useLiveQuery(
    () =>
      activeClassId
        ? isMonthLocked(selectedMonth, activeClassId)
        : Promise.resolve(null),
    [selectedMonth, activeClassId]
  );

  const filteredSessions = useMemo(() => {
    const perMap = new Map(periods.map((p) => [p.id, p]));
    return allSessions
      .filter((s) => {
        if (!s.date.startsWith(selectedMonth)) return false;
        if (s.class_id !== activeClassId) return false;
        if (viewMode === "subject" && s.subject_id !== activeSubjectId) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dCmp = a.date.localeCompare(b.date);
        if (dCmp !== 0) return dCmp;
        return (
          (perMap.get(a.period_id)?.sort_order ?? 99) -
          (perMap.get(b.period_id)?.sort_order ?? 99)
        );
      });
  }, [allSessions, selectedMonth, activeClassId, viewMode, activeSubjectId, periods]);

  const filteredRecords = useLiveQuery(
    async (): Promise<AttendanceRecord[]> => {
      if (filteredSessions.length === 0) return EMPTY_RECORDS;
      const ids = filteredSessions.map((s) => s.id);
      return db.attendance_records.where("session_id").anyOf(ids).toArray();
    },
    [filteredSessions],
    EMPTY_RECORDS
  );

  // Retain active class students + archived + transferred students who have records in this month
  const studentsForReport = useLiveQuery(
    async (): Promise<StudentRecord[]> => {
      if (!activeClassId) return EMPTY_STUDENTS;
      const inClass = await db.students
        .where("class_id")
        .equals(activeClassId)
        .toArray();
      const inClassIds = new Set(inClass.map((s) => s.id));
      const missingIds = Array.from(
        new Set(
          filteredRecords
            .map((r) => r.student_id)
            .filter((id) => !inClassIds.has(id))
        )
      );
      if (missingIds.length === 0) return inClass;
      const extras = (await db.students.bulkGet(missingIds)).filter(
        (s): s is StudentRecord => Boolean(s)
      );
      return [...inClass, ...extras];
    },
    [activeClassId, filteredRecords],
    EMPTY_STUDENTS
  );

  const consolidatedRows = useMemo(
    () =>
      buildMonthlyConsolidation({
        students: studentsForReport,
        classId: activeClassId,
        sessions: filteredSessions,
        records: filteredRecords,
        subject: activeSubject,
      }),
    [studentsForReport, activeClassId, filteredSessions, filteredRecords, activeSubject]
  );

  const shortageCount = useMemo(
    () => consolidatedRows.filter((r) => r.isShortage).length,
    [consolidatedRows]
  );

  const hasVariableHeld = useMemo(() => {
    if (consolidatedRows.length <= 1) return false;
    const heldSet = new Set(consolidatedRows.map((r) => r.held));
    return heldSet.size > 1;
  }, [consolidatedRows]);

  const periodMap = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods]
  );
  const subjectMap = useMemo(
    () => new Map(allSubjects.map((s) => [s.id, s])),
    [allSubjects]
  );

  const isLocked = Boolean(monthLockRecord?.is_locked);

  const handleConfirmToggleLock = async () => {
    if (!activeClassId) return;
    setLockBusy(true);
    try {
      await toggleMonthLock(selectedMonth, activeClassId, settings.faculty_name);
      setLockConfirmOpen(false);
    } finally {
      setLockBusy(false);
    }
  };

  const handleExportMonthlyPdf = async () => {
    if (!activeClassId) return;
    setExportError(null);
    setExporting(true);
    try {
      const semName =
        semesters.find((s) => s.id === activeSemId)?.name ?? "Semester";
      const clsName = activeClass?.name ?? "Class";

      await generateMonthlyStatementPdf({
        month: selectedMonth,
        mode: viewMode === "subject" ? "subject-wise" : "class-wise",
        settings,
        semesterName: semName,
        className: clsName,
        subjectName: activeSubject?.name,
        isLocked,
        lockedBy: monthLockRecord?.locked_by,
        rows: consolidatedRows,
        sessions: filteredSessions.map((s) => ({
          session: s,
          dateLabel: formatShortDate(s.date),
          periodLabel: periodMap.get(s.period_id)?.name ?? "P",
          subjectCode: subjectMap.get(s.subject_id)?.code ?? "",
        })),
      });
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : "Could not generate Monthly A4 PDF. Please try again."
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <AppShell
      activeRoute="monthly"
      swUpdateReady={swUpdateReady}
      onApplySwUpdate={applySwUpdate}
      onAuthChanged={() => void refreshAuthState()}
      rightUtilityChip={
        <button
          type="button"
          onClick={() => setLockConfirmOpen(true)}
          disabled={!activeClassId}
          className="utility-chip"
          style={
            isLocked
              ? {
                  backgroundColor: "#FDECEC",
                  borderColor: "#F5C2C2",
                  color: "#C93636",
                }
              : undefined
          }
        >
          {isLocked ? (
            <>
              <Lock className="w-3.5 h-3.5 text-[#C93636]" />
              <span>Month Locked</span>
            </>
          ) : (
            <>
              <Unlock className="w-3.5 h-3.5 text-[#475569]" />
              <span>Lock Month</span>
            </>
          )}
        </button>
      }
    >
      {/* Borderless Inline Filter Strip (2-row responsive below md) */}
      <InlineFilterStrip className="monthly-filter-strip">
        <InlineSelectSlot
          label="Month"
          value={selectedMonth}
          minWidthClass="md:flex-[1.05]"
          slotClassName="col-span-4 md:order-1"
          options={monthOptions}
          onChange={(val) => setSelectedMonth(val)}
        />
        <InlineSelectSlot
          label="Sem"
          value={activeSemId}
          minWidthClass="md:flex-[0.8]"
          slotClassName="col-span-3 md:order-3"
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
          minWidthClass="md:flex-[1.15]"
          slotClassName="col-span-5 md:order-4"
          options={classesForSem.map((c) => ({ value: c.id, label: c.name }))}
          onChange={(val) => {
            setSelectedClassId(val);
            setSelectedSubjectId("");
          }}
        />
        <InlineSelectSlot
          label="View"
          value={viewMode}
          minWidthClass="md:flex-[1.1]"
          slotClassName={`monthly-row2-first md:order-2 ${
            viewMode === "subject" ? "col-span-5" : "col-span-12"
          }`}
          options={[
            { value: "class", label: "Class-wise" },
            { value: "subject", label: "Subject-wise" },
          ]}
          onChange={(val) =>
            setViewMode(val === "subject" ? "subject" : "class")
          }
        />
        {viewMode === "subject" && (
          <InlineSelectSlot
            label="Subject"
            value={activeSubjectId}
            minWidthClass="md:flex-[1.25]"
            slotClassName="monthly-row2-second col-span-7 md:order-5"
            options={subjectsForClass.map((s) => ({
              value: s.id,
              label: s.name,
            }))}
            onChange={(val) => setSelectedSubjectId(val)}
          />
        )}
      </InlineFilterStrip>

      {/* Lock Audit Banner & Subject Sub-View Toggle */}
      {isLocked && monthLockRecord && (
        <div className="px-4 py-1.5 bg-[#FDECEC] hairline-b flex items-center justify-between text-[11.5px] text-[#C93636] font-medium">
          <span>
            Locked by <strong>{monthLockRecord.locked_by}</strong> •{" "}
            {formatTimeStampShort(monthLockRecord.locked_at)}
          </span>
          <span className="tabular-mono">{formatFullMonthLabel(selectedMonth)}</span>
        </div>
      )}

      <div className="px-4 py-2 bg-white hairline-b flex items-center justify-between gap-2 text-[12px] text-[#64748B]">
        <div className="tabular-mono">
          <span>
            {filteredSessions.length}{" "}
            {filteredSessions.length === 1 ? "session" : "sessions"}
          </span>
          <span className="text-[#CBD5E1] mx-1.5">•</span>
          <span>{consolidatedRows.length} students</span>
          {shortageCount > 0 && (
            <>
              <span className="text-[#CBD5E1] mx-1.5">•</span>
              <span className="text-[#C93636] font-semibold">
                {shortageCount} below 75%
              </span>
            </>
          )}
        </div>

        {viewMode === "subject" && (
          <div className="inline-flex border border-[#E5E9F0] rounded-[4px] overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() => setSubjectDisplayMode("summary")}
              className={`px-2 py-0.5 text-[11.5px] font-semibold cursor-pointer ${
                subjectDisplayMode === "summary"
                  ? "bg-[#103778] text-white"
                  : "bg-[#F6F8FB] text-[#475569]"
              }`}
            >
              Summary
            </button>
            <button
              type="button"
              onClick={() => setSubjectDisplayMode("grid")}
              className={`px-2 py-0.5 text-[11.5px] font-semibold cursor-pointer ${
                subjectDisplayMode === "grid"
                  ? "bg-[#103778] text-white"
                  : "bg-[#F6F8FB] text-[#475569]"
              }`}
            >
              Date Grid
            </button>
          </div>
        )}
      </div>

      {exportError && (
        <div
          role="alert"
          className="px-4 py-2 bg-[#FDECEC] text-[#C93636] hairline-b flex items-center justify-between gap-2 text-[12.5px] font-medium"
        >
          <span>{exportError}</span>
          <button
            type="button"
            onClick={() => setExportError(null)}
            aria-label="Dismiss error"
            className="text-[#C93636] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Consolidation Table or Subject Date Matrix */}
      <div className="flex-1 bg-white">
        {!ready ? (
          <div className="px-4 py-10 text-center text-[13px] text-[#64748B]">
            Calculating monthly statement...
          </div>
        ) : consolidatedRows.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-[14px] font-semibold text-[#1A2233]">
              No students or sessions found for {formatFullMonthLabel(selectedMonth)}.
            </p>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              Record classes in Roll Call or switch Class / Month above.
            </p>
          </div>
        ) : viewMode === "subject" && subjectDisplayMode === "grid" ? (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="hairline-b bg-[#F6F8FB]">
                  <th className="sticky left-0 z-10 bg-[#F6F8FB] px-3 py-2 text-[11px] font-bold uppercase tracking-[0.04em] text-[#475569] border-r border-[#E5E9F0] min-w-[136px]">
                    Student
                  </th>
                  {filteredSessions.map((sess) => (
                    <th
                      key={sess.id}
                      className="px-2 py-1.5 text-center text-[10.5px] font-semibold text-[#475569] tabular-mono border-r border-[#E5E9F0] whitespace-nowrap"
                    >
                      <div>{formatShortDate(sess.date)}</div>
                      <div className="text-[#64748B]">
                        {periodMap.get(sess.period_id)?.name ?? "P"}
                      </div>
                    </th>
                  ))}
                  <th className="px-2.5 py-2 text-right text-[11px] font-bold uppercase text-[#475569] tabular-mono border-r border-[#E5E9F0] whitespace-nowrap">
                    Held
                  </th>
                  <th className="px-2.5 py-2 text-right text-[11px] font-bold uppercase text-[#475569] tabular-mono border-r border-[#E5E9F0] whitespace-nowrap">
                    P
                  </th>
                  <th className="px-2.5 py-2 text-right text-[11px] font-bold uppercase text-[#475569] tabular-mono border-r border-[#E5E9F0] whitespace-nowrap">
                    L
                  </th>
                  <th className="px-2.5 py-2 text-right text-[11px] font-bold uppercase text-[#475569] tabular-mono border-r border-[#E5E9F0] whitespace-nowrap">
                    A
                  </th>
                  <th className="px-3 py-2 text-right text-[11px] font-bold uppercase text-[#475569] tabular-mono whitespace-nowrap">
                    %
                  </th>
                </tr>
              </thead>
              <tbody>
                {consolidatedRows.map((row) => {
                  const rowBg = row.isShortage ? "bg-[#FDECEC]" : "bg-white";
                  return (
                    <tr
                      key={row.student.id}
                      className={`hairline-b register-row ${rowBg}`}
                    >
                      <td
                        className={`sticky left-0 z-10 px-3 py-2 border-r border-[#E5E9F0] ${rowBg}`}
                      >
                        <div className="text-[13px] font-semibold text-[#1A2233] truncate max-w-[140px]">
                          {row.student.name}
                        </div>
                        <div className="text-[11px] text-[#64748B] tabular-mono">
                          {row.student.roll_no}
                        </div>
                      </td>
                      {filteredSessions.map((sess) => {
                        const st = row.bySessionId[sess.id];
                        const color =
                          st === "P"
                            ? "#1E7E57"
                            : st === "A"
                              ? "#C93636"
                              : st === "L"
                                ? "#B45309"
                                : "#94A3B8";
                        return (
                          <td
                            key={sess.id}
                            className="px-2 py-2 text-center text-[12px] font-bold tabular-mono border-r border-[#E5E9F0]"
                            style={{ color }}
                          >
                            {st ?? "—"}
                          </td>
                        );
                      })}
                      <td className="px-2.5 py-2 text-right text-[12px] font-medium text-[#475569] tabular-mono border-r border-[#E5E9F0] whitespace-nowrap">
                        {row.held}
                      </td>
                      <td className="px-2.5 py-2 text-right text-[12px] font-semibold text-[#1A2233] tabular-mono border-r border-[#E5E9F0] whitespace-nowrap">
                        {row.present}
                      </td>
                      <td
                        className={`px-2.5 py-2 text-right text-[12px] font-semibold tabular-mono border-r border-[#E5E9F0] whitespace-nowrap ${
                          row.leave > 0 ? "text-[#B45309]" : "text-[#CBD5E1]"
                        }`}
                      >
                        {row.leave}
                      </td>
                      <td
                        className={`px-2.5 py-2 text-right text-[12px] font-semibold tabular-mono border-r border-[#E5E9F0] whitespace-nowrap ${
                          row.absent > 0 ? "text-[#C93636]" : "text-[#CBD5E1]"
                        }`}
                      >
                        {row.absent}
                      </td>
                      <td
                        className="px-3 py-2 text-right text-[12.5px] font-bold tabular-mono whitespace-nowrap"
                        style={{
                          color:
                            row.held === 0
                              ? "#64748B"
                              : row.isShortage
                                ? "#C93636"
                                : "#1E7E57",
                        }}
                      >
                        {row.held === 0 ? "0.0%" : `${row.percentage.toFixed(1)}%`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div>
            {/* Compact Tabular Header Row */}
            <div className="px-3 sm:px-4 py-2 hairline-b flex items-center justify-between gap-1.5 text-[11px] font-bold uppercase tracking-[0.04em] text-[#475569]">
              <span>STUDENT</span>
              <div className="grid grid-cols-[36px_28px_28px_28px_56px] sm:grid-cols-[44px_34px_34px_34px_60px] gap-x-1 text-right tabular-mono shrink-0">
                <span>HELD</span>
                <span>P</span>
                <span>L</span>
                <span>A</span>
                <span>%</span>
              </div>
            </div>

            {/* Consolidation Rows */}
            {consolidatedRows.map((row) => {
              const avatarColor = row.isShortage ? "#C93636" : "#103778";
              const pctColor =
                row.held === 0
                  ? "#64748B"
                  : row.isShortage
                    ? "#C93636"
                    : "#1E7E57";

              return (
                <div
                  key={row.student.id}
                  className={`register-row px-3 sm:px-4 py-3 hairline-b flex items-center justify-between gap-1.5 ${
                    row.isShortage ? "bg-[#FDECEC]" : "bg-white"
                  }`}
                >
                  <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
                    <div
                      className="monogram-avatar"
                      style={{ backgroundColor: avatarColor }}
                      aria-hidden="true"
                    >
                      {getMonogramInitial(row.student.name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[13.5px] sm:text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                          {row.student.name}
                        </span>
                        {row.student.is_archived && (
                          <span className="px-1 py-0.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] text-[10px] font-semibold text-[#64748B] shrink-0">
                            Archived
                          </span>
                        )}
                      </div>
                      <div className="text-[12px] text-[#64748B] tabular-mono mt-0.5 truncate">
                        {row.student.roll_no}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-[36px_28px_28px_28px_56px] sm:grid-cols-[44px_34px_34px_34px_60px] gap-x-1 items-center text-right tabular-mono text-[12px] sm:text-[13px] shrink-0">
                    <span className="text-[#475569] font-medium">{row.held}</span>
                    <span className="text-[#1A2233] font-semibold">{row.present}</span>
                    <span
                      className={`font-semibold ${
                        row.leave > 0 ? "text-[#B45309]" : "text-[#CBD5E1]"
                      }`}
                    >
                      {row.leave}
                    </span>
                    <span
                      className={`font-semibold ${
                        row.absent > 0 ? "text-[#C93636]" : "text-[#CBD5E1]"
                      }`}
                    >
                      {row.absent}
                    </span>
                    <span className="font-bold" style={{ color: pctColor }}>
                      {row.held === 0 ? "0.0%" : `${row.percentage.toFixed(1)}%`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Footnotes */}
        <div className="px-4 py-3 text-[12px] text-[#64748B] space-y-1">
          {hasVariableHeld && (
            <p className="font-medium text-[#475569]">
              Note: Held varies by elective enrollment across students.
            </p>
          )}
          <p className="text-[#94A3B8] italic">
            Note: Leave (L) is counted as Present in % calculation.
          </p>
        </div>
      </div>

      {/* Sticky Bottom CTA */}
      <div className="sticky-bottom-bar">
        <button
          type="button"
          onClick={handleExportMonthlyPdf}
          disabled={exporting || consolidatedRows.length === 0}
          className="btn-navy-cta"
        >
          {exporting ? "Generating A4 Landscape PDF..." : "EXPORT MONTHLY A4 PDF"}
        </button>
      </div>

      {/* Month Lock / Unlock Confirmation Modal */}
      {lockConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lock-confirm-title"
          onClick={() => setLockConfirmOpen(false)}
        >
          <div
            className="modal-panel w-full sm:max-w-[400px] p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="lock-confirm-title"
              className="text-[15px] font-bold text-[#1A2233]"
            >
              {isLocked ? "Unlock Month Register?" : "Lock & Finalize Month?"}
            </h2>
            <p className="text-[12.5px] text-[#475569] mt-1.5 leading-[1.45]">
              {isLocked ? (
                <>
                  Unlocking{" "}
                  <strong className="text-[#1A2233]">
                    {formatFullMonthLabel(selectedMonth)} ({activeClass?.name})
                  </strong>{" "}
                  will re-enable Roll Call edits for this class and month.
                </>
              ) : (
                <>
                  Locking{" "}
                  <strong className="text-[#1A2233]">
                    {formatFullMonthLabel(selectedMonth)} ({activeClass?.name})
                  </strong>{" "}
                  freezes all Roll Call edits for this class under{" "}
                  <strong className="text-[#1A2233]">
                    {settings.faculty_name}
                  </strong>
                  .
                </>
              )}
            </p>
            <div className="pt-4 flex gap-2">
              <button
                type="button"
                disabled={lockBusy}
                onClick={() => setLockConfirmOpen(false)}
                className="flex-1 h-10 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={lockBusy}
                onClick={handleConfirmToggleLock}
                className={`flex-1 h-10 rounded-[4px] text-[13px] font-bold text-white cursor-pointer ${
                  isLocked
                    ? "bg-[#103778] hover:bg-[#0B2859]"
                    : "bg-[#C93636] hover:bg-[#A62626]"
                }`}
              >
                {lockBusy
                  ? "Updating..."
                  : isLocked
                    ? "Unlock Month"
                    : "Confirm Lock"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
