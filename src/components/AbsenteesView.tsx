"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Check, ChevronDown, X } from "lucide-react";
import {
  buildDailyAbsenteesReport,
  formatWhatsAppAbsenteesText,
  getMonogramInitial,
} from "@/lib/attendance-math";
import { formatLongDate, formatShortDate } from "@/lib/date-utils";
import { db, getTodayLocalDate } from "@/lib/db";
import { generateDailyAbsenteesPdf } from "@/lib/pdf-generator";
import { viewCache, type AbsenteesDaySnapshot } from "@/lib/view-cache";
import type {
  AbsenteesGroupItem,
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
import { CopyWhatsAppIcon, PdfExportIcon } from "./Icons";
import { InlineFilterStrip, InlineSelectSlot } from "./InlineFilterStrip";
import { useAppBootstrap } from "./useAppBootstrap";

const EMPTY_SEMESTERS: SemesterRecord[] = [];
const EMPTY_CLASSES: ClassRecord[] = [];
const EMPTY_SUBJECTS: SubjectRecord[] = [];
const EMPTY_PERIODS: PeriodRecord[] = [];
const EMPTY_STUDENTS: StudentRecord[] = [];
const EMPTY_SESSIONS: AttendanceSessionRecord[] = [];
const EMPTY_RECORDS: AttendanceRecord[] = [];

function groupItemsBySection(
  items: readonly AbsenteesGroupItem[]
): Array<{ key: string; title: string; items: AbsenteesGroupItem[] }> {
  const sections: Array<{
    key: string;
    title: string;
    items: AbsenteesGroupItem[];
  }> = [];
  const byKey = new Map<string, AbsenteesGroupItem[]>();

  for (const item of items) {
    const key = item.sectionKey ?? item.groupTitle;
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = [];
      byKey.set(key, bucket);
      sections.push({ key, title: item.groupTitle, items: bucket });
    }
    bucket.push(item);
  }
  return sections;
}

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
  const [exportError, setExportError] = useState<string | null>(null);

  const masterData = useLiveQuery(
    async () => {
      const [rawSems, rawClasses, rawSubjects, rawPeriods] = await Promise.all([
        db.semesters.toArray(),
        db.classes.toArray(),
        db.subjects.toArray(),
        db.periods.toArray(),
      ]);
      const snapshot = {
        semesters: rawSems
          .filter((r) => !r.is_archived)
          .sort((a, b) => a.sort_order - b.sort_order),
        allClasses: rawClasses.sort((a, b) => a.sort_order - b.sort_order),
        subjects: rawSubjects,
        periods: rawPeriods
          .filter((r) => !r.is_archived)
          .sort((a, b) => a.sort_order - b.sort_order),
      };
      viewCache.absenteesMaster = snapshot;
      return snapshot;
    },
    [],
    viewCache.absenteesMaster ?? undefined
  );

  const semesters = masterData?.semesters ?? EMPTY_SEMESTERS;
  const allClasses = masterData?.allClasses ?? EMPTY_CLASSES;
  const subjects = masterData?.subjects ?? EMPTY_SUBJECTS;
  const periods = masterData?.periods ?? EMPTY_PERIODS;

  const activeSemesterIds = useMemo(
    () => new Set(semesters.map((s) => s.id)),
    [semesters]
  );

  const activeClasses = useMemo(
    () =>
      allClasses.filter(
        (c) => !c.is_archived && activeSemesterIds.has(c.semester_id)
      ),
    [allClasses, activeSemesterIds]
  );

  const dayData = useLiveQuery(
    async (): Promise<AbsenteesDaySnapshot> => {
      const rawSessions = await db.attendance_sessions
        .where("date")
        .equals(selectedDate)
        .toArray();
      const sessionsOnDate = rawSessions.filter((s) => !s.is_archived);
      if (sessionsOnDate.length === 0) {
        const emptySnapshot: AbsenteesDaySnapshot = {
          date: selectedDate,
          sessionsOnDate: EMPTY_SESSIONS,
          recordsOnDate: EMPTY_RECORDS,
          studentsOnDate: EMPTY_STUDENTS,
        };
        viewCache.absenteesDay = emptySnapshot;
        return emptySnapshot;
      }

      const sessionIds = sessionsOnDate.map((s) => s.id);
      const recordsOnDate = await db.attendance_records
        .where("session_id")
        .anyOf(sessionIds)
        .toArray();

      const uniqueAbsentOrLeaveStudentIds = Array.from(
        new Set(
          recordsOnDate
            .filter((r) => r.status === "A" || r.status === "L")
            .map((r) => r.student_id)
        )
      );

      const studentsOnDate =
        uniqueAbsentOrLeaveStudentIds.length > 0
          ? (await db.students.bulkGet(uniqueAbsentOrLeaveStudentIds)).filter(
              (s): s is StudentRecord => Boolean(s)
            )
          : EMPTY_STUDENTS;

      const snapshot: AbsenteesDaySnapshot = {
        date: selectedDate,
        sessionsOnDate,
        recordsOnDate,
        studentsOnDate,
      };
      viewCache.absenteesDay = snapshot;
      return snapshot;
    },
    [selectedDate],
    viewCache.absenteesDay ?? undefined
  );

  const sessionsOnDate = dayData?.sessionsOnDate ?? EMPTY_SESSIONS;
  const recordsOnDate = dayData?.recordsOnDate ?? EMPTY_RECORDS;
  const students = dayData?.studentsOnDate ?? EMPTY_STUDENTS;

  const filteredClassesForSem = useMemo(() => {
    if (selectedSemId === "ALL") return activeClasses;
    return activeClasses.filter((c) => c.semester_id === selectedSemId);
  }, [activeClasses, selectedSemId]);

  const activeClassId = useMemo(() => {
    if (selectedClassId === "ALL") return "ALL";
    if (filteredClassesForSem.some((c) => c.id === selectedClassId)) {
      return selectedClassId;
    }
    return "ALL";
  }, [filteredClassesForSem, selectedClassId]);

  const filteredSessions = useMemo(() => {
    return sessionsOnDate.filter((s) => {
      if (selectedSemId === "ALL") {
        if (semesters.length > 0 && !activeSemesterIds.has(s.semester_id)) {
          return false;
        }
      } else if (s.semester_id !== selectedSemId) {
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
    semesters.length,
    activeSemesterIds,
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
        classes: allClasses,
        subjects,
        periods,
      }),
    [
      groupMode,
      filteredSessions,
      recordsOnDate,
      students,
      allClasses,
      subjects,
      periods,
    ]
  );

  const absentSections = useMemo(
    () => groupItemsBySection(report.absentItems),
    [report.absentItems]
  );
  const leaveSections = useMemo(
    () => groupItemsBySection(report.leaveItems),
    [report.leaveItems]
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
          : activeClasses.find((c) => c.id === activeClassId)?.name ?? "Class";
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
    activeClasses,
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
    setExportError(null);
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
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : "Could not export Absentees PDF. Please try again."
      );
    } finally {
      setExporting(false);
    }
  };

  const renderSectionItems = (
    sections: Array<{ key: string; title: string; items: AbsenteesGroupItem[] }>,
    kind: "A" | "L"
  ) => {
    const avatarBg = kind === "A" ? "#C93636" : "#B45309";
    return sections.map((sec, secIdx) => {
      const isLastSection = secIdx === sections.length - 1;
      const showSubheader =
        groupMode === "period" ||
        (groupMode === "class" && activeClassId === "ALL") ||
        sections.length > 1;

      return (
        <div key={sec.key}>
          {showSubheader && (
            <div className="px-4 py-1.5 bg-[#F6F8FB] hairline-b text-[11.5px] font-bold text-[#103778] uppercase tracking-[0.04em]">
              {sec.title}
            </div>
          )}
          {sec.items.map((item, idx) => {
            const isVeryLastRow = isLastSection && idx === sec.items.length - 1;
            const subtitle =
              groupMode === "period"
                ? `${item.student.roll_no} • ${item.classLabel} • ${item.subjectLabels.join(", ")}`
                : showSubheader
                  ? item.subjectLabels.length > 0
                    ? `${item.student.roll_no} • ${item.subjectLabels.join(", ")}`
                    : item.student.roll_no
                  : `${item.student.roll_no} • ${item.classLabel}`;

            return (
              <div
                key={item.groupKey}
                className={`register-row px-4 py-3 flex items-center justify-between gap-3 ${
                  isVeryLastRow ? "" : "hairline-b"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div
                    className="monogram-avatar"
                    style={{ backgroundColor: avatarBg }}
                    aria-hidden="true"
                  >
                    {getMonogramInitial(item.student.name)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                      {item.student.name}
                    </div>
                    <div className="text-[12px] text-[#64748B] font-sans tabular-nums mt-0.5 truncate">
                      {subtitle}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end max-w-[110px]">
                  {item.periodLabels.map((per) => (
                    <span
                      key={per}
                      className="px-2 py-0.5 rounded-[4px] bg-[#F1F5F9] text-[11.5px] font-semibold text-[#475569] tabular-mono"
                    >
                      {per}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      );
    });
  };

  return (
    <AppShell
      activeRoute="absentees"
      isBusy={exporting}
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
              <Check className="w-3.5 h-3.5 text-[#1E7E57]" />
              <span className="text-[#1E7E57]">Copied!</span>
            </>
          ) : (
            <>
              <CopyWhatsAppIcon duotone className="w-[15px] h-[15px] text-[#1E7E57]" />
              <span>Copy WhatsApp</span>
            </>
          )}
        </button>
      }
    >
      {/* Borderless Inline Filter Strip: Date | Sem | Class (or Period) */}
      <InlineFilterStrip>
        <div className="inline-filter-slot flex-[1.0]">
          <div className="flex items-center justify-between gap-1 mb-[2px]">
            <label
              htmlFor="absentees-date-input"
              className="inline-filter-label"
              style={{ marginBottom: 0 }}
            >
              Date
            </label>
            {selectedDate !== getTodayLocalDate() && (
              <button
                type="button"
                onClick={() => setSelectedDate(getTodayLocalDate())}
                className="px-1.5 py-[1px] rounded-[3px] border border-[#CBD5E1] bg-[#F6F8FB] hover:bg-white text-[10px] font-bold text-[#103778] leading-tight shrink-0 cursor-pointer whitespace-nowrap"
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
              id="absentees-date-input"
              name="absentees_date"
              type="date"
              aria-label="Filter date"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) setSelectedDate(e.target.value);
              }}
              className="absolute inset-0 w-full h-full opacity-0 text-[16px] cursor-pointer"
            />
          </div>
        </div>

        <InlineSelectSlot
          label="Sem"
          value={selectedSemId}
          minWidthClass="flex-[0.9]"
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
            minWidthClass="flex-[1.2]"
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
            minWidthClass="flex-[1.2]"
            options={[
              { value: "ALL", label: "All Periods" },
              ...periods.map((p) => ({
                value: p.id,
                label: p.time_label ? `${p.name} (${p.time_label})` : p.name,
              })),
            ]}
            onChange={(val) => setSelectedPeriodId(val)}
          />
        )}
      </InlineFilterStrip>

      {/* Sub-bar: Session count + Inline Segmented Control (Class-wise | Period-wise) */}
      <div className="px-4 py-2 bg-white hairline-b flex items-center justify-between gap-2 text-[12px] text-[#64748B]">
        <span className="tabular-mono">
          {filteredSessions.length}{" "}
          {filteredSessions.length === 1 ? "session" : "sessions"}
        </span>

        <div
          role="group"
          aria-label="Absentees grouping mode"
          className="inline-flex border border-[#E5E9F0] rounded-[4px] overflow-hidden"
        >
          <button
            type="button"
            onClick={() => setGroupMode("class")}
            className={`px-2.5 py-1 text-[11.5px] font-semibold cursor-pointer ${
              groupMode === "class"
                ? "bg-[#103778] text-white"
                : "bg-[#F6F8FB] text-[#475569]"
            }`}
          >
            Class-wise
          </button>
          <button
            type="button"
            onClick={() => setGroupMode("period")}
            className={`px-2.5 py-1 text-[11.5px] font-semibold cursor-pointer ${
              groupMode === "period"
                ? "bg-[#103778] text-white"
                : "bg-[#F6F8FB] text-[#475569]"
            }`}
          >
            Period-wise
          </button>
        </div>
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

      {/* Main Absentees & On-Leave Content */}
      <div className="flex-1 bg-white">
        {!ready ? (
          <div className="px-4 py-10 text-center text-[13px] text-[#64748B]">
            Loading daily absentees...
          </div>
        ) : !masterData || !dayData ? (
          <div className="min-h-[160px]" aria-hidden="true" />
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
                  className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#C93636]"
                >
                  ABSENT (A) — {report.absentItems.length}
                </h2>
              </div>

              {report.absentItems.length === 0 ? (
                <div className="px-4 py-6 text-[13px] text-[#64748B]">
                  100% attended — zero absentees recorded for this filter.
                </div>
              ) : (
                <div>{renderSectionItems(absentSections, "A")}</div>
              )}
            </section>

            {/* Clean 8px Section Divider (Zero Double Hairlines) */}
            <div
              className="h-2 bg-[#F6F8FB] border-t border-b border-[#E5E9F0]"
              aria-hidden="true"
            />

            {/* Section 2 — On Leave (L) — Counted as Present */}
            <section aria-labelledby="leave-section-heading">
              <div className="px-4 pt-4 pb-2 hairline-b flex items-center justify-between">
                <h2
                  id="leave-section-heading"
                  className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#B45309]"
                >
                  ON LEAVE (L, COUNTED PRESENT) — {report.leaveItems.length}
                </h2>
              </div>

              {report.leaveItems.length === 0 ? (
                <div className="px-4 py-6 hairline-b text-[13px] text-[#64748B]">
                  No students marked on Leave (L) for this filter.
                </div>
              ) : (
                <div className="hairline-b">
                  {renderSectionItems(leaveSections, "L")}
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
          data-loading={exporting ? "true" : undefined}
          className="btn-navy-cta btn-progress-sweep"
        >
          <PdfExportIcon duotone={false} className="w-[18px] h-[18px] shrink-0" />
          <span>
            {exporting ? "Generating A4 PDF..." : "EXPORT ABSENTEES A4 PDF"}
          </span>
        </button>
      </div>
    </AppShell>
  );
}
