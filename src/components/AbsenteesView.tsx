"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Check, ChevronDown, Copy } from "lucide-react";
import {
  buildDailyAbsenteesReport,
  formatWhatsAppAbsenteesText,
  getMonogramInitial,
} from "@/lib/attendance-math";
import { formatLongDate, formatShortDate } from "@/lib/date-utils";
import { db, getTodayLocalDate } from "@/lib/db";
import { generateDailyAbsenteesPdf } from "@/lib/pdf-generator";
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

export function AbsenteesView() {
  const { ready, swUpdateReady, applySwUpdate, refreshAuthState } =
    useAppBootstrap();
  const settings = useInstitutionSettings();

  const [selectedDate, setSelectedDate] = useState<string>(() =>
    getTodayLocalDate()
  );
  const [groupMode, setGroupMode] = useState<"class" | "period">("class");
  const [selectedSemId, setSelectedSemId] = useState<string>("ALL");
  const [selectedClassId, setSelectedClassId] = useState<string>("ALL");
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>("ALL");
  const [copied, setCopied] = useState(false);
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

  const classes = useLiveQuery(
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

  const subjects = useLiveQuery(
    () => db.subjects.toArray(),
    [],
    EMPTY_SUBJECTS
  );

  const periods = useLiveQuery(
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

  const students = useLiveQuery(
    () => db.students.toArray(),
    [],
    EMPTY_STUDENTS
  );

  const sessionsOnDate = useLiveQuery(
    async () => {
      const list = await db.attendance_sessions
        .where("date")
        .equals(selectedDate)
        .toArray();
      return list.filter((s) => !s.is_archived);
    },
    [selectedDate],
    EMPTY_SESSIONS
  );

  const recordsOnDate = useLiveQuery(
    async () => {
      if (sessionsOnDate.length === 0) return EMPTY_RECORDS;
      const ids = sessionsOnDate.map((s) => s.id);
      return db.attendance_records.where("session_id").anyOf(ids).toArray();
    },
    [sessionsOnDate],
    EMPTY_RECORDS
  );

  const filteredClassesForSem = useMemo(() => {
    if (selectedSemId === "ALL") return classes;
    return classes.filter((c) => c.semester_id === selectedSemId);
  }, [classes, selectedSemId]);

  const activeClassId = useMemo(() => {
    if (selectedClassId === "ALL") return "ALL";
    if (filteredClassesForSem.some((c) => c.id === selectedClassId)) {
      return selectedClassId;
    }
    return "ALL";
  }, [filteredClassesForSem, selectedClassId]);

  const filteredSessions = useMemo(() => {
    return sessionsOnDate.filter((s) => {
      if (selectedSemId !== "ALL" && s.semester_id !== selectedSemId) {
        return false;
      }
      if (groupMode === "class") {
        if (activeClassId !== "ALL" && s.class_id !== activeClassId) {
          return false;
        }
      } else {
        if (selectedPeriodId !== "ALL" && s.period_id !== selectedPeriodId) {
          return false;
        }
      }
      return true;
    });
  }, [
    sessionsOnDate,
    selectedSemId,
    groupMode,
    activeClassId,
    selectedPeriodId,
  ]);

  const report = useMemo(
    () =>
      buildDailyAbsenteesReport({
        mode: groupMode,
        sessions: filteredSessions,
        records: recordsOnDate,
        students,
        classes,
        subjects,
        periods,
      }),
    [
      groupMode,
      filteredSessions,
      recordsOnDate,
      students,
      classes,
      subjects,
      periods,
    ]
  );

  const scopeLabel = useMemo(() => {
    const semName =
      selectedSemId === "ALL"
        ? "All Semesters"
        : semesters.find((s) => s.id === selectedSemId)?.name ?? "Semester";
    if (groupMode === "class") {
      const clsName =
        activeClassId === "ALL"
          ? "All Classes"
          : classes.find((c) => c.id === activeClassId)?.name ?? "Class";
      return `${semName} • ${clsName} (Class-wise)`;
    }
    const perName =
      selectedPeriodId === "ALL"
        ? "All Periods"
        : periods.find((p) => p.id === selectedPeriodId)?.name ?? "Period";
    return `${semName} • ${perName} (Period-wise)`;
  }, [
    selectedSemId,
    semesters,
    groupMode,
    activeClassId,
    classes,
    selectedPeriodId,
    periods,
  ]);

  const handleCopyWhatsApp = async () => {
    const text = formatWhatsAppAbsenteesText({
      date: formatLongDate(selectedDate),
      collegeName: settings.college_name,
      departmentName: settings.department_name,
      scopeLabel,
      absentList: report.absentItems,
      leaveList: report.leaveItems,
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2400);
    } catch {
      // Fallback textarea copy if clipboard API is restricted
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2400);
    }
  };

  const handleExportPdf = async () => {
    setExporting(true);
    try {
      await generateDailyAbsenteesPdf({
        date: selectedDate,
        mode: groupMode,
        scopeLabel,
        settings,
        absentItems: report.absentItems,
        leaveItems: report.leaveItems,
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <AppShell
      activeRoute="absentees"
      swUpdateReady={swUpdateReady}
      onApplySwUpdate={applySwUpdate}
      onAuthChanged={() => void refreshAuthState()}
      rightUtilityChip={
        <button
          type="button"
          onClick={handleCopyWhatsApp}
          className="utility-chip"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-[#3CB381]" />
              <span className="text-[#3CB381]">Copied!</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 text-[#475569]" />
              <span>Copy WhatsApp</span>
            </>
          )}
        </button>
      }
    >
      {/* Borderless Inline Filter Strip: Date | Group | Sem | Class (or Period) */}
      <InlineFilterStrip>
        <div className="inline-filter-slot flex-[0.85]">
          <label htmlFor="absentees-date-input" className="inline-filter-label">
            Date
          </label>
          <div className="relative flex items-center min-w-0 cursor-pointer">
            <span className="text-[13px] sm:text-[13.5px] font-bold text-[#1A2233] leading-[1.3] truncate pr-3.5 tabular-mono pointer-events-none">
              {formatShortDate(selectedDate)}
            </span>
            <ChevronDown
              className="w-3 h-3 text-[#64748B] shrink-0 absolute right-0 pointer-events-none"
              strokeWidth={2.5}
            />
            <input
              id="absentees-date-input"
              name="absentees_date"
              type="date"
              aria-label="Filter date"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) setSelectedDate(e.target.value);
              }}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
          </div>
        </div>

        <InlineSelectSlot
          label="Group"
          value={groupMode}
          minWidthClass="flex-[1.15]"
          options={[
            { value: "class", label: "Class-wise" },
            { value: "period", label: "Period-wise" },
          ]}
          onChange={(val) => setGroupMode(val === "period" ? "period" : "class")}
        />

        <InlineSelectSlot
          label="Sem"
          value={selectedSemId}
          minWidthClass="flex-[0.85]"
          options={[
            { value: "ALL", label: "All Sem" },
            ...semesters.map((s) => ({ value: s.id, label: s.name })),
          ]}
          onChange={(val) => {
            setSelectedSemId(val);
            setSelectedClassId("ALL");
          }}
        />

        {groupMode === "class" ? (
          <InlineSelectSlot
            label="Class"
            value={activeClassId}
            minWidthClass="flex-[1.15]"
            options={[
              { value: "ALL", label: "All Classes" },
              ...filteredClassesForSem.map((c) => ({
                value: c.id,
                label: c.name,
              })),
            ]}
            onChange={(val) => setSelectedClassId(val)}
          />
        ) : (
          <InlineSelectSlot
            label="Period"
            value={selectedPeriodId}
            minWidthClass="flex-[1.15]"
            options={[
              { value: "ALL", label: "All Periods" },
              ...periods.map((p) => ({ value: p.id, label: p.name })),
            ]}
            onChange={(val) => setSelectedPeriodId(val)}
          />
        )}
      </InlineFilterStrip>

      {/* Main Absentees & On-Leave Content */}
      <div className="flex-1 bg-white">
        {!ready ? (
          <div className="px-4 py-10 text-center text-[13px] text-[#64748B]">
            Loading daily absentees...
          </div>
        ) : filteredSessions.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-[14px] font-semibold text-[#1A2233]">
              No attendance registers saved for {formatLongDate(selectedDate)}.
            </p>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              Choose another date or record attendance on the Roll Call tab.
            </p>
          </div>
        ) : (
          <>
            {/* Section 1 — Absent (A) */}
            <section aria-labelledby="absent-section-heading">
              <div className="px-4 pt-4 pb-2 hairline-b flex items-center justify-between">
                <h2
                  id="absent-section-heading"
                  className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#E14C4C]"
                >
                  ABSENT (A) — {report.absentItems.length}{" "}
                  {report.absentItems.length === 1 ? "STUDENT" : "STUDENTS"}
                </h2>
                <span className="text-[11.5px] text-[#64748B] tabular-mono">
                  {filteredSessions.length}{" "}
                  {filteredSessions.length === 1 ? "session" : "sessions"}
                </span>
              </div>

              {report.absentItems.length === 0 ? (
                <div className="px-4 py-6 hairline-b text-[13px] text-[#64748B]">
                  100% attended — zero absentees recorded for this filter.
                </div>
              ) : (
                <div>
                  {report.absentItems.map((item) => (
                    <div
                      key={item.groupKey}
                      className="register-row px-4 py-3 hairline-b flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div
                          className="monogram-avatar"
                          style={{ backgroundColor: "#E14C4C" }}
                          aria-hidden="true"
                        >
                          {getMonogramInitial(item.student.name)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                            {item.student.name}
                          </div>
                          <div className="text-[12px] text-[#64748B] tabular-mono mt-0.5 truncate">
                            {item.student.roll_no}
                            <span className="text-[#CBD5E1]"> • </span>
                            <span className="font-sans">{item.classLabel}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                        <span className="px-2 py-1 rounded-[4px] bg-[#F1F5F9] text-[12px] font-semibold text-[#475569] tabular-mono">
                          {item.periodLabels.join(", ")}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Section 2 — On Leave (L) — Counted as Present */}
            <section
              aria-labelledby="leave-section-heading"
              className="mt-3 hairline-t"
            >
              <div className="px-4 pt-4 pb-2 hairline-b flex items-center justify-between">
                <h2
                  id="leave-section-heading"
                  className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#E89830]"
                >
                  ON LEAVE (L) — COUNTED AS PRESENT ({report.leaveItems.length})
                </h2>
              </div>

              {report.leaveItems.length === 0 ? (
                <div className="px-4 py-6 hairline-b text-[13px] text-[#64748B]">
                  No students marked on Leave (L) for this filter.
                </div>
              ) : (
                <div>
                  {report.leaveItems.map((item) => (
                    <div
                      key={item.groupKey}
                      className="register-row px-4 py-3 hairline-b flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div
                          className="monogram-avatar"
                          style={{ backgroundColor: "#E89830" }}
                          aria-hidden="true"
                        >
                          {getMonogramInitial(item.student.name)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                            {item.student.name}
                          </div>
                          <div className="text-[12px] text-[#64748B] tabular-mono mt-0.5 truncate">
                            {item.student.roll_no}
                            <span className="text-[#CBD5E1]"> • </span>
                            <span className="font-sans">{item.classLabel}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                        <span className="px-2 py-1 rounded-[4px] bg-[#F1F5F9] text-[12px] font-semibold text-[#475569] tabular-mono">
                          {item.periodLabels.join(", ")}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* Sticky Bottom CTA */}
      <div className="sticky-bottom-bar">
        <button
          type="button"
          onClick={handleExportPdf}
          disabled={exporting || filteredSessions.length === 0}
          className="btn-navy-cta"
        >
          {exporting ? "Generating A4 PDF..." : "EXPORT ABSENTEES A4 PDF"}
        </button>
      </div>
    </AppShell>
  );
}
