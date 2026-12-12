"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Lock, Unlock } from "lucide-react";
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

  const monthOptions = useMemo(() => {
    const sessionMonths = allSessions.map((s) => s.date.slice(0, 7));
    return buildRecentMonthOptions(currentMonth, sessionMonths);
  }, [currentMonth, allSessions]);

  const classStudents = useLiveQuery(
    async (): Promise<StudentRecord[]> =>
      activeClassId
        ? db.students.where("class_id").equals(activeClassId).toArray()
        : EMPTY_STUDENTS,
    [activeClassId],
    EMPTY_STUDENTS
  );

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

  const consolidatedRows = useMemo(
    () =>
      buildMonthlyConsolidation({
        students: classStudents,
        classId: activeClassId,
        sessions: filteredSessions,
        records: filteredRecords,
        subject: activeSubject,
      }),
    [classStudents, activeClassId, filteredSessions, filteredRecords, activeSubject]
  );

  const shortageCount = useMemo(
    () => consolidatedRows.filter((r) => r.isShortage).length,
    [consolidatedRows]
  );

  const periodMap = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods]
  );
  const subjectMap = useMemo(
    () => new Map(allSubjects.map((s) => [s.id, s])),
    [allSubjects]
  );

  const isLocked = Boolean(monthLockRecord?.is_locked);

  const handleToggleLock = async () => {
    if (!activeClassId) return;
    await toggleMonthLock(selectedMonth, activeClassId, settings.faculty_name);
  };

  const handleExportMonthlyPdf = async () => {
    if (!activeClassId) return;
    setExporting(true);
    try {
      const semName =
        semesters.find((s) => s.id === activeSemId)?.name ?? "Semester";
      const clsName =
        classesForSem.find((c) => c.id === activeClassId)?.name ?? "Class";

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
          onClick={handleToggleLock}
          disabled={!activeClassId}
          className="utility-chip"
          style={
            isLocked
              ? {
                  backgroundColor: "#FDECEC",
                  borderColor: "#F5C2C2",
                  color: "#E14C4C",
                }
              : undefined
          }
        >
          {isLocked ? (
            <>
              <Lock className="w-3.5 h-3.5 text-[#E14C4C]" />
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
      {/* Borderless Inline Filter Strip */}
      <InlineFilterStrip>
        <InlineSelectSlot
          label="Month"
          value={selectedMonth}
          minWidthClass="flex-[1.05]"
          options={monthOptions}
          onChange={(val) => setSelectedMonth(val)}
        />
        <InlineSelectSlot
          label="View"
          value={viewMode}
          minWidthClass="flex-[1.1]"
          options={[
            { value: "class", label: "Class-wise" },
            { value: "subject", label: "Subject-wise" },
          ]}
          onChange={(val) =>
            setViewMode(val === "subject" ? "subject" : "class")
          }
        />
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
        {viewMode === "subject" && (
          <InlineSelectSlot
            label="Subj"
            value={activeSubjectId}
            minWidthClass="flex-[1.2]"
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
        <div className="px-4 py-1.5 bg-[#FDECEC] hairline-b flex items-center justify-between text-[11.5px] text-[#E14C4C] font-medium">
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
              <span className="text-[#E14C4C] font-semibold">
                {shortageCount} below 75%
              </span>
            </>
          )}
        </div>

        {viewMode === "subject" && (
          <div className="inline-flex border border-[#E5E9F0] rounded-[4px] overflow-hidden">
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
                  <th className="sticky left-0 z-10 bg-[#F6F8FB] px-3 py-2 text-[11px] font-bold uppercase tracking-[0.04em] text-[#475569] border-r border-[#E5E9F0] min-w-[140px]">
                    Student
                  </th>
                  {filteredSessions.map((sess) => (
                    <th
                      key={sess.id}
                      className="px-2 py-1.5 text-center text-[10.5px] font-semibold text-[#475569] tabular-mono border-r border-[#E5E9F0] whitespace-nowrap"
                    >
                      <div>{formatShortDate(sess.date)}</div>
                      <div className="text-[#94A3B8]">
                        {periodMap.get(sess.period_id)?.name ?? "P"}
                      </div>
                    </th>
                  ))}
                  <th className="px-3 py-2 text-right text-[11px] font-bold uppercase text-[#475569] tabular-mono whitespace-nowrap">
                    %
                  </th>
                </tr>
              </thead>
              <tbody>
                {consolidatedRows.map((row) => (
                  <tr key={row.student.id} className="hairline-b register-row">
                    <td className="sticky left-0 z-10 bg-white px-3 py-2 border-r border-[#E5E9F0]">
                      <div className="text-[13px] font-semibold text-[#1A2233] truncate max-w-[145px]">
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
                          ? "#3CB381"
                          : st === "A"
                            ? "#E14C4C"
                            : st === "L"
                              ? "#E89830"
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
                    <td
                      className="px-3 py-2 text-right text-[12.5px] font-bold tabular-mono whitespace-nowrap"
                      style={{
                        color:
                          row.held === 0
                            ? "#64748B"
                            : row.isShortage
                              ? "#E14C4C"
                              : "#3CB381",
                      }}
                    >
                      {row.held === 0 ? "0.0%" : `${row.percentage.toFixed(1)}%`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div>
            {/* Compact Tabular Header Row */}
            <div className="px-4 py-2 hairline-b flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-[0.04em] text-[#475569]">
              <span>STUDENT</span>
              <div className="grid grid-cols-[34px_26px_26px_26px_50px] sm:grid-cols-[44px_34px_34px_34px_56px] text-right tabular-mono shrink-0">
                <span>HELD</span>
                <span>P</span>
                <span>L</span>
                <span>A</span>
                <span>%</span>
              </div>
            </div>

            {/* Consolidation Rows */}
            {consolidatedRows.map((row) => {
              const avatarColor = row.isShortage ? "#E14C4C" : "#103778";
              const pctColor =
                row.held === 0
                  ? "#64748B"
                  : row.isShortage
                    ? "#E14C4C"
                    : "#3CB381";

              return (
                <div
                  key={row.student.id}
                  className="register-row px-4 py-3 hairline-b flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div
                      className="monogram-avatar"
                      style={{ backgroundColor: avatarColor }}
                      aria-hidden="true"
                    >
                      {getMonogramInitial(row.student.name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[14px] sm:text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                          {row.student.name}
                        </span>
                        {row.student.is_archived && (
                          <span className="px-1 py-0.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] text-[10px] font-semibold text-[#64748B] shrink-0">
                            Archived
                          </span>
                        )}
                      </div>
                      <div className="text-[12px] text-[#64748B] tabular-mono mt-0.5">
                        {row.student.roll_no}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-[34px_26px_26px_26px_50px] sm:grid-cols-[44px_34px_34px_34px_56px] items-center text-right tabular-mono text-[12.5px] sm:text-[13px] shrink-0">
                    <span className="text-[#475569] font-medium">{row.held}</span>
                    <span className="text-[#1A2233] font-semibold">{row.present}</span>
                    <span className="text-[#E89830] font-semibold">{row.leave}</span>
                    <span className="text-[#E14C4C] font-semibold">{row.absent}</span>
                    <span className="font-bold" style={{ color: pctColor }}>
                      {row.held === 0 ? "0.0%" : `${row.percentage.toFixed(1)}%`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Footnote */}
        <div className="px-4 py-3 text-[12px] text-[#94A3B8] italic">
          Note: Leave (L) is counted as Present in % calculation.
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
    </AppShell>
  );
}
