"use client";

import { useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import {
  PAPER_TYPE_SHORT_LABELS,
  formatSubjectOptionLabel,
  getSubjectEnrollmentMode,
  isWholeClassSubject,
  resolveEnrolledStudentIdsForSubject,
  resolveSubjectsForClassMonthly,
} from "@/lib/academic";
import {
  buildMonthlyConsolidation,
  formatPercentageOrDash,
  getMonogramInitial,
} from "@/lib/attendance-math";
import {
  buildRecentMonthOptions,
  formatFullMonthLabel,
  formatShortDate,
  formatTimeStampShort,
} from "@/lib/date-utils";
import { db, getCurrentYearMonth, toggleMonthLock } from "@/lib/db";
import { generateMonthlyStatementPdf } from "@/lib/pdf-generator";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  ClassRecord,
  LockedMonthRecord,
  MonthlyPaperScope,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectRecord,
} from "@/lib/types";
import { viewCache, type MonthlyReportSnapshot } from "@/lib/view-cache";
import { AppShell } from "./AppShell";
import { useInstitutionSettings } from "./FacultyModal";
import { LockMonthIcon, PdfExportIcon, UnlockMonthIcon } from "./Icons";
import { InlineFilterStrip, InlineSelectSlot } from "./InlineFilterStrip";
import { useAppBootstrap } from "./useAppBootstrap";
import { useModalA11y } from "./useModalA11y";

type MonthlyViewOption = "class-all" | "class-core" | "class-custom" | "subject";

const EMPTY_SEMESTERS: SemesterRecord[] = [];
const EMPTY_CLASSES: ClassRecord[] = [];
const EMPTY_SUBJECTS: SubjectRecord[] = [];
const EMPTY_ENROLLMENTS: SubjectEnrollmentRecord[] = [];
const EMPTY_PERIODS: PeriodRecord[] = [];
const EMPTY_STUDENTS: StudentRecord[] = [];
const EMPTY_SESSIONS: AttendanceSessionRecord[] = [];
const EMPTY_RECORDS: AttendanceRecord[] = [];
const EMPTY_IDS: string[] = [];

export function MonthlyView() {
  const { ready, authState, swUpdateReady, applySwUpdate, refreshAuthState } =
    useAppBootstrap();
  const settings = useInstitutionSettings();
  const actorName = authState.user?.displayName || settings.faculty_name || "Faculty";

  const currentMonth = useMemo(() => getCurrentYearMonth(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
  const [viewOption, setViewOption] = useState<MonthlyViewOption>("class-all");
  const [selectedSemId, setSelectedSemId] = useState<string>("");
  const [selectedClassId, setSelectedClassId] = useState<string>("");
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>("");
  const [subjectDisplayMode, setSubjectDisplayMode] = useState<"summary" | "grid">(
    "summary"
  );
  const [expandedStudentId, setExpandedStudentId] = useState<string | null>(null);
  const [onlyShortage, setOnlyShortage] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lockConfirmOpen, setLockConfirmOpen] = useState(false);
  const [lockScope, setLockScope] = useState<"class" | "all">("class");
  const [lockError, setLockError] = useState<string | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const lockModalRef = useRef<HTMLDivElement>(null);

  useModalA11y({
    open: lockConfirmOpen,
    onClose: () => setLockConfirmOpen(false),
    containerRef: lockModalRef,
    disabled: lockBusy,
  });

  const viewMode: "class" | "subject" =
    viewOption === "subject" ? "subject" : "class";
  const paperScope: MonthlyPaperScope =
    viewOption === "class-core"
      ? "core"
      : viewOption === "class-custom"
        ? "custom"
        : "all";

  const masterData = useLiveQuery(
    async () => {
      const [
        rawSems,
        rawClasses,
        rawSubjects,
        rawEnrollments,
        rawStudents,
        rawPeriods,
        rawDateKeys,
      ] = await Promise.all([
        db.semesters.toArray(),
        db.classes.toArray(),
        db.subjects.toArray(),
        db.subject_enrollments.toArray(),
        db.students.toArray(),
        db.periods.toArray(),
        db.attendance_sessions.orderBy("date").uniqueKeys(),
      ]);
      const sessionMonths = Array.from(
        new Set(
          rawDateKeys
            .map((k) => String(k).slice(0, 7))
            .filter((m) => /^\d{4}-\d{2}$/.test(m))
        )
      );
      const sortedSubjects = rawSubjects.sort((a, b) => a.sort_order - b.sort_order);
      const snapshot = {
        semesters: rawSems
          .filter((r) => !r.is_archived)
          .sort((a, b) => a.sort_order - b.sort_order),
        allClasses: rawClasses
          .filter((r) => !r.is_archived)
          .sort((a, b) => a.sort_order - b.sort_order),
        allSubjects: sortedSubjects,
        activeSubjects: sortedSubjects.filter((r) => !r.is_archived),
        subjectEnrollments: rawEnrollments,
        students: rawStudents.map(({ id, class_id, is_archived }) => ({
          id,
          class_id,
          is_archived,
        })),
        periods: rawPeriods,
        sessionMonths,
      };
      viewCache.monthlyMaster = snapshot;
      return snapshot;
    },
    [],
    viewCache.monthlyMaster ?? undefined
  );

  const semesters = masterData?.semesters ?? EMPTY_SEMESTERS;
  const allClasses = masterData?.allClasses ?? EMPTY_CLASSES;
  const allSubjects = masterData?.allSubjects ?? EMPTY_SUBJECTS;
  const activeSubjects = masterData?.activeSubjects ?? EMPTY_SUBJECTS;
  const subjectEnrollments = masterData?.subjectEnrollments ?? EMPTY_ENROLLMENTS;
  const studentRefs = masterData?.students ?? EMPTY_STUDENTS;
  const periods = masterData?.periods ?? EMPTY_PERIODS;

  const subjectMap = useMemo(
    () => new Map(allSubjects.map((s) => [s.id, s])),
    [allSubjects]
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

  const crossClassQueryKey = `${selectedMonth}__${activeClassId}`;
  const crossClassMonthState = useLiveQuery(
    async (): Promise<{ key: string; ids: string[] }> => {
      if (!activeClassId || !selectedMonth) {
        return { key: crossClassQueryKey, ids: EMPTY_IDS };
      }
      const [classStudents, monthSessions] = await Promise.all([
        db.students.where("class_id").equals(activeClassId).toArray(),
        db.attendance_sessions
          .where("date")
          .between(`${selectedMonth}-01`, `${selectedMonth}-31`, true, true)
          .toArray(),
      ]);
      if (classStudents.length === 0) {
        return { key: crossClassQueryKey, ids: EMPTY_IDS };
      }
      const otherCustomSessions = monthSessions.filter((s) => {
        if (s.is_archived || s.class_id === activeClassId) return false;
        const subj = subjectMap.get(s.subject_id);
        return Boolean(
          subj && !subj.is_archived && getSubjectEnrollmentMode(subj) === "custom"
        );
      });
      if (otherCustomSessions.length === 0) {
        return { key: crossClassQueryKey, ids: EMPTY_IDS };
      }
      const classStudentIdSet = new Set(classStudents.map((s) => s.id));
      const otherSessionSubjectMap = new Map(
        otherCustomSessions.map((s) => [s.id, s.subject_id])
      );
      const recs = await db.attendance_records
        .where("session_id")
        .anyOf(otherCustomSessions.map((s) => s.id))
        .toArray();
      const found = new Set<string>();
      for (const r of recs) {
        if (!classStudentIdSet.has(r.student_id)) continue;
        const subjId = otherSessionSubjectMap.get(r.session_id);
        if (subjId) found.add(subjId);
      }
      return { key: crossClassQueryKey, ids: Array.from(found) };
    },
    [crossClassQueryKey, activeClassId, selectedMonth, subjectMap]
  );

  const crossClassMonthSubjectIds =
    crossClassMonthState?.key === crossClassQueryKey
      ? crossClassMonthState.ids
      : EMPTY_IDS;

  const subjectOptionsForClass = useMemo(
    () =>
      resolveSubjectsForClassMonthly({
        classId: activeClassId,
        subjects: activeSubjects,
        classes: allClasses,
        semesters,
        students: studentRefs,
        enrollments: subjectEnrollments,
        extraSubjectIds: new Set(crossClassMonthSubjectIds),
      }),
    [
      activeClassId,
      activeSubjects,
      allClasses,
      semesters,
      studentRefs,
      subjectEnrollments,
      crossClassMonthSubjectIds,
    ]
  );

  const activeSubjectId = useMemo(() => {
    if (subjectOptionsForClass.some((opt) => opt.subject.id === selectedSubjectId)) {
      return selectedSubjectId;
    }
    return subjectOptionsForClass[0]?.subject.id ?? "";
  }, [subjectOptionsForClass, selectedSubjectId]);

  const activeSubjectOption = useMemo(
    () =>
      viewMode === "subject"
        ? subjectOptionsForClass.find((opt) => opt.subject.id === activeSubjectId) ??
          null
        : null,
    [viewMode, subjectOptionsForClass, activeSubjectId]
  );

  const activeSubject = activeSubjectOption?.subject ?? null;

  const activeClass = useMemo(
    () => classesForSem.find((c) => c.id === activeClassId) ?? null,
    [classesForSem, activeClassId]
  );

  const monthOptions = useMemo(
    () => buildRecentMonthOptions(currentMonth, masterData?.sessionMonths ?? []),
    [currentMonth, masterData?.sessionMonths]
  );

  const reportQueryKey = `${selectedMonth}__${activeClassId}__${viewOption}__${activeSubjectId}`;

  const reportData = useLiveQuery(
    async (): Promise<MonthlyReportSnapshot> => {
      if (!activeClassId || !selectedMonth) {
        const emptySnapshot: MonthlyReportSnapshot = {
          queryKey: reportQueryKey,
          filteredSessions: EMPTY_SESSIONS,
          filteredRecords: EMPTY_RECORDS,
          studentsForReport: EMPTY_STUDENTS,
          monthLockRecord: null,
        };
        viewCache.monthlyReport = emptySnapshot;
        return emptySnapshot;
      }

      const perMap = new Map(periods.map((p) => [p.id, p]));
      const [classStudents, allMonthSessions, specificLock, globalLock] =
        await Promise.all([
          db.students.where("class_id").equals(activeClassId).toArray(),
          db.attendance_sessions
            .where("date")
            .between(`${selectedMonth}-01`, `${selectedMonth}-31`, true, true)
            .toArray(),
          db.locked_months.get(`${selectedMonth}__${activeClassId}`),
          db.locked_months.get(`${selectedMonth}__ALL`),
        ]);

      const monthLockRecord: LockedMonthRecord | null = globalLock?.is_locked
        ? globalLock
        : specificLock?.is_locked
          ? specificLock
          : null;

      const activeMonthSessions = allMonthSessions.filter((s) => !s.is_archived);
      const classStudentIds = new Set(classStudents.map((s) => s.id));

      let filteredSessions: AttendanceSessionRecord[] = [];
      let filteredRecords: AttendanceRecord[] = EMPTY_RECORDS;
      let studentsPool: StudentRecord[] = classStudents;
      let hostClassLockRecord: LockedMonthRecord | null = null;

      if (viewMode === "subject") {
        filteredSessions = activeSubjectId
          ? activeMonthSessions.filter((s) => s.subject_id === activeSubjectId)
          : EMPTY_SESSIONS;

        filteredRecords =
          filteredSessions.length > 0
            ? await db.attendance_records
                .where("session_id")
                .anyOf(filteredSessions.map((s) => s.id))
                .toArray()
            : EMPTY_RECORDS;

        const targetSubject = allSubjects.find((s) => s.id === activeSubjectId);
        if (targetSubject && targetSubject.class_id !== activeClassId) {
          const hostLockRaw = await db.locked_months.get(
            `${selectedMonth}__${targetSubject.class_id}`
          );
          hostClassLockRecord = globalLock?.is_locked
            ? globalLock
            : hostLockRaw?.is_locked
              ? hostLockRaw
              : null;
        }
        const enrolledIds =
          targetSubject && getSubjectEnrollmentMode(targetSubject) === "custom"
            ? resolveEnrolledStudentIdsForSubject(
                targetSubject,
                subjectEnrollments
              )
            : [];
        const extraIds = Array.from(
          new Set([
            ...filteredRecords.map((r) => r.student_id),
            ...enrolledIds,
          ])
        ).filter((id) => !classStudentIds.has(id));
        const extras =
          extraIds.length > 0
            ? (await db.students.bulkGet(extraIds)).filter(
                (s): s is StudentRecord => Boolean(s)
              )
            : EMPTY_STUDENTS;
        studentsPool = extras.length > 0 ? [...classStudents, ...extras] : classStudents;
      } else {
        // Include class sessions AND cross-class sessions where students of this class have records
        const classMonthSessions = activeMonthSessions.filter(
          (s) => s.class_id === activeClassId
        );
        const classMonthIds = new Set(classMonthSessions.map((s) => s.id));
        const otherMonthSessions = activeMonthSessions.filter(
          (s) => s.class_id !== activeClassId
        );

        const [classSessRecs, crossClassStuRecs] = await Promise.all([
          classMonthSessions.length > 0
            ? db.attendance_records
                .where("session_id")
                .anyOf(classMonthSessions.map((s) => s.id))
                .toArray()
            : Promise.resolve(EMPTY_RECORDS),
          classStudentIds.size > 0 && otherMonthSessions.length > 0
            ? db.attendance_records
                .where("student_id")
                .anyOf(Array.from(classStudentIds))
                .toArray()
            : Promise.resolve(EMPTY_RECORDS),
        ]);

        const otherMonthIdSet = new Set(otherMonthSessions.map((s) => s.id));
        const relevantCrossRecs = crossClassStuRecs.filter(
          (r) =>
            otherMonthIdSet.has(r.session_id) && !classMonthIds.has(r.session_id)
        );
        const relevantCrossSessionIds = new Set(
          relevantCrossRecs.map((r) => r.session_id)
        );

        const combinedSessions = [
          ...classMonthSessions,
          ...otherMonthSessions.filter((s) => relevantCrossSessionIds.has(s.id)),
        ];

        const subjectById = new Map(allSubjects.map((s) => [s.id, s]));
        filteredSessions = combinedSessions.filter((s) => {
          if (paperScope === "all") return true;
          const subj = subjectById.get(s.subject_id);
          if (!subj) return paperScope === "core";
          return paperScope === "core"
            ? isWholeClassSubject(subj)
            : !isWholeClassSubject(subj);
        });

        const keptIds = new Set(filteredSessions.map((s) => s.id));
        filteredRecords = [...classSessRecs, ...relevantCrossRecs].filter((r) =>
          keptIds.has(r.session_id)
        );

        const missingIds = Array.from(
          new Set(
            filteredRecords
              .map((r) => r.student_id)
              .filter((id) => !classStudentIds.has(id))
          )
        );
        const extras =
          missingIds.length > 0
            ? (await db.students.bulkGet(missingIds)).filter(
                (s): s is StudentRecord => Boolean(s)
              )
            : EMPTY_STUDENTS;
        studentsPool = extras.length > 0 ? [...classStudents, ...extras] : classStudents;
      }

      filteredSessions.sort((a, b) => {
        const dCmp = a.date.localeCompare(b.date);
        if (dCmp !== 0) return dCmp;
        return (
          (perMap.get(a.period_id)?.sort_order ?? 99) -
          (perMap.get(b.period_id)?.sort_order ?? 99)
        );
      });

      const snapshot: MonthlyReportSnapshot = {
        queryKey: reportQueryKey,
        filteredSessions,
        filteredRecords,
        studentsForReport: studentsPool,
        monthLockRecord,
        hostClassLockRecord,
      };
      viewCache.monthlyReport = snapshot;
      return snapshot;
    },
    [
      reportQueryKey,
      activeClassId,
      selectedMonth,
      viewMode,
      paperScope,
      activeSubjectId,
      periods,
      allSubjects,
      subjectEnrollments,
    ],
    viewCache.monthlyReport ?? undefined
  );

  const isFreshReport = reportData?.queryKey === reportQueryKey;
  const monthLockRecord = isFreshReport ? reportData.monthLockRecord : null;
  const hostClassLockRecord = isFreshReport
    ? reportData.hostClassLockRecord ?? null
    : null;
  const filteredSessions = isFreshReport ? reportData.filteredSessions : EMPTY_SESSIONS;
  const filteredRecords = isFreshReport ? reportData.filteredRecords : EMPTY_RECORDS;
  const studentsForReport = isFreshReport ? reportData.studentsForReport : EMPTY_STUDENTS;

  const consolidatedRows = useMemo(
    () =>
      buildMonthlyConsolidation({
        students: studentsForReport,
        classId: activeClassId,
        sessions: filteredSessions,
        records: filteredRecords,
        subject: activeSubject,
        subjects: allSubjects,
        enrollments: subjectEnrollments,
        paperScope,
      }),
    [
      studentsForReport,
      activeClassId,
      filteredSessions,
      filteredRecords,
      activeSubject,
      allSubjects,
      subjectEnrollments,
      paperScope,
    ]
  );

  const shortageCount = useMemo(
    () => consolidatedRows.filter((r) => r.isShortage).length,
    [consolidatedRows]
  );

  const effectiveOnlyShortage = onlyShortage && shortageCount > 0;
  const displayedRows = useMemo(
    () =>
      effectiveOnlyShortage
        ? consolidatedRows.filter((r) => r.isShortage)
        : consolidatedRows,
    [effectiveOnlyShortage, consolidatedRows]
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

  const isLocked = Boolean(monthLockRecord?.is_locked);
  const isGlobalLock = monthLockRecord?.class_id === "ALL";
  const canUnlockCurrent = useMemo(() => {
    if (!isLocked || !monthLockRecord) return true;
    if (!authState.configured || !authState.user) return true;
    if (authState.user.role === "admin" || authState.user.role === "hod") {
      return true;
    }
    if (monthLockRecord.locked_by_user_id) {
      return monthLockRecord.locked_by_user_id === authState.user.id;
    }
    return (
      monthLockRecord.locked_by.trim().toLowerCase() ===
      actorName.trim().toLowerCase()
    );
  }, [isLocked, monthLockRecord, authState.configured, authState.user, actorName]);

  const handleOpenLockModal = () => {
    setLockError(null);
    setLockScope(isGlobalLock ? "all" : "class");
    setLockConfirmOpen(true);
  };

  const handleConfirmToggleLock = async () => {
    if (!activeClassId) return;
    setLockError(null);
    setLockBusy(true);
    try {
      const targetClassId = isLocked
        ? monthLockRecord?.class_id ?? activeClassId
        : lockScope === "all"
          ? "ALL"
          : activeClassId;
      await toggleMonthLock(selectedMonth, targetClassId, actorName, db, {
        actorRole: authState.user?.role,
        actorUserId: authState.user?.id,
        enforceUnlockPermission: Boolean(authState.configured && authState.user),
      });
      setLockConfirmOpen(false);
    } catch (err) {
      setLockError(
        err instanceof Error ? err.message : "Could not update month lock."
      );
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
        paperScope,
        settings: { ...settings, faculty_name: actorName },
        semesterName: semName,
        className: clsName,
        subjectName:
          activeSubject && activeSubjectOption?.isCrossClass && activeSubjectOption.hostClassLabel
            ? `${activeSubject.name} (Host: ${activeSubjectOption.hostClassLabel})`
            : activeSubject?.name,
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
      isBusy={exporting}
      swUpdateReady={swUpdateReady}
      onApplySwUpdate={applySwUpdate}
      onAuthChanged={() => void refreshAuthState()}
      rightUtilityChip={
        <button
          type="button"
          onClick={handleOpenLockModal}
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
              <LockMonthIcon duotone className="w-[15px] h-[15px] text-[#C93636]" />
              <span>{isGlobalLock ? "All Locked" : "Month Locked"}</span>
            </>
          ) : (
            <>
              <UnlockMonthIcon duotone className="w-[15px] h-[15px] text-[#103778]" />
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
          minWidthClass="md:flex-[1.0]"
          slotClassName="col-span-4 md:order-1"
          options={monthOptions}
          onChange={(val) => {
            setSelectedMonth(val);
            setExpandedStudentId(null);
          }}
        />
        <InlineSelectSlot
          label="Sem"
          value={activeSemId}
          minWidthClass="md:flex-[0.75]"
          slotClassName="col-span-3 md:order-3"
          options={semesters.map((s) => ({ value: s.id, label: s.name }))}
          onChange={(val) => {
            setSelectedSemId(val);
            setSelectedClassId("");
            setSelectedSubjectId("");
            setExpandedStudentId(null);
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
            setExpandedStudentId(null);
          }}
        />
        <InlineSelectSlot
          label="Scope"
          value={viewOption}
          minWidthClass="md:flex-[1.15]"
          slotClassName={`monthly-row2-first md:order-2 ${
            viewMode === "subject" ? "col-span-5" : "col-span-12"
          }`}
          options={[
            { value: "class-all", label: "All Papers" },
            { value: "class-core", label: "Core / Whole-Class" },
            { value: "class-custom", label: "Elective / Custom" },
            { value: "subject", label: "Subject-wise" },
          ]}
          onChange={(val) => {
            setViewOption(val as MonthlyViewOption);
            setExpandedStudentId(null);
          }}
        />
        {viewMode === "subject" && (
          <InlineSelectSlot
            label="Subject"
            value={activeSubjectId}
            minWidthClass="md:flex-[1.3]"
            slotClassName="monthly-row2-second col-span-7 md:order-5"
            options={subjectOptionsForClass.map((opt) => ({
              value: opt.subject.id,
              label:
                opt.isCrossClass && opt.hostClassLabel
                  ? `${formatSubjectOptionLabel(opt.subject)} — ${opt.hostClassLabel}`
                  : formatSubjectOptionLabel(opt.subject),
            }))}
            displayValue={
              activeSubject
                ? activeSubjectOption?.isCrossClass && activeSubjectOption.hostClassLabel
                  ? `${activeSubject.name} (${activeSubjectOption.hostClassLabel})`
                  : activeSubject.name
                : "—"
            }
            onChange={(val) => setSelectedSubjectId(val)}
          />
        )}
      </InlineFilterStrip>

      {viewMode === "subject" && activeSubjectOption?.isCrossClass && activeSubjectOption.hostClassLabel && (
        <div className="px-4 py-1.5 bg-[#F6F8FB] hairline-b text-[11.5px] text-[#475569] font-medium space-y-0.5">
          <div>
            Cross-class custom paper hosted under{" "}
            <strong className="text-[#1A2233]">{activeSubjectOption.hostClassLabel}</strong> — showing full enrolled roster for this paper.
          </div>
          {hostClassLockRecord?.is_locked &&
            hostClassLockRecord.class_id !== "ALL" &&
            !isLocked && (
              <div className="text-[#C93636]">
                Host class locked by <strong>{hostClassLockRecord.locked_by}</strong> for{" "}
                {formatFullMonthLabel(selectedMonth)} (read-only in Roll Call).
              </div>
            )}
          {isLocked && !isGlobalLock && !hostClassLockRecord && (
            <div className="text-[#475569]">
              Lock shown below applies to {activeClass?.name ?? "this class"}; host class is unlocked in Roll Call.
            </div>
          )}
        </div>
      )}

      {/* Lock Audit Banner */}
      {isLocked && monthLockRecord && (
        <div className="px-4 py-1.5 bg-[#FDECEC] hairline-b flex items-center justify-between text-[11.5px] text-[#C93636] font-medium">
          <span>
            {isGlobalLock ? "All classes locked" : "Locked"} by{" "}
            <strong>{monthLockRecord.locked_by}</strong> •{" "}
            {formatTimeStampShort(monthLockRecord.locked_at)}
          </span>
          <span className="tabular-mono">{formatFullMonthLabel(selectedMonth)}</span>
        </div>
      )}

      <div className="px-4 py-2 bg-white hairline-b flex items-center justify-between gap-2 text-[12px] text-[#64748B]">
        <div className="tabular-mono flex items-center flex-wrap gap-y-1">
          <span>
            {filteredSessions.length}{" "}
            {filteredSessions.length === 1 ? "session" : "sessions"}
          </span>
          <span className="text-[#CBD5E1] mx-1.5">•</span>
          <span>{consolidatedRows.length} students</span>
          {shortageCount > 0 && (
            <>
              <span className="text-[#CBD5E1] mx-1.5">•</span>
              <button
                type="button"
                aria-pressed={effectiveOnlyShortage}
                onClick={() => setOnlyShortage((v) => !v)}
                className={`cursor-pointer transition-colors duration-100 ${
                  effectiveOnlyShortage
                    ? "px-1.5 py-0.5 rounded-[4px] bg-[#FDECEC] border border-[#F5C2C2] text-[#C93636] font-bold"
                    : "text-[#C93636] font-semibold hover:underline"
                }`}
              >
                {shortageCount} below 75%
              </button>
            </>
          )}
        </div>

        {viewMode === "subject" && (
          <div
            role="group"
            aria-label="Subject display mode"
            className="inline-flex border border-[#E5E9F0] rounded-[4px] overflow-hidden shrink-0"
          >
            <button
              type="button"
              aria-pressed={subjectDisplayMode === "summary"}
              onClick={() => setSubjectDisplayMode("summary")}
              className={`min-h-[38px] px-3 py-1 text-[11.5px] font-semibold cursor-pointer ${
                subjectDisplayMode === "summary"
                  ? "bg-[#103778] text-white"
                  : "bg-[#F6F8FB] text-[#475569]"
              }`}
            >
              Summary
            </button>
            <button
              type="button"
              aria-pressed={subjectDisplayMode === "grid"}
              onClick={() => setSubjectDisplayMode("grid")}
              className={`min-h-[38px] px-3 py-1 text-[11.5px] font-semibold cursor-pointer ${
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

      {effectiveOnlyShortage && (
        <div className="px-4 py-1.5 bg-[#FDECEC]/65 hairline-b flex items-center justify-between gap-2 text-[11.5px] text-[#C93636] font-medium">
          <span>
            Showing {displayedRows.length} student
            {displayedRows.length === 1 ? "" : "s"} below 75% (PDF exports full
            class roster)
          </span>
          <button
            type="button"
            onClick={() => setOnlyShortage(false)}
            className="font-bold text-[#103778] underline cursor-pointer shrink-0"
          >
            Show All
          </button>
        </div>
      )}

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
            className="w-10 h-10 -my-2 -mr-2 inline-flex items-center justify-center text-[#C93636] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Consolidation Table or Subject Date Matrix */}
      <div className="flex-1 bg-white">
        {!ready ? (
          <div className="px-4 py-10 text-center text-[13px] text-[#64748B]">
            Calculating monthly statement...
          </div>
        ) : !masterData || !isFreshReport ? (
          <div className="min-h-[160px]" aria-hidden="true" />
        ) : consolidatedRows.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-[14px] font-semibold text-[#1A2233]">
              No students or sessions found for {formatFullMonthLabel(selectedMonth)}.
            </p>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              Record classes in Roll Call or switch Scope / Class / Month above.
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
                      <div className="text-[#475569]">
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
                {displayedRows.map((row) => {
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
                          row.leave > 0
                            ? "text-[#B45309]"
                            : row.isShortage
                              ? "text-[#475569]"
                              : "text-[#64748B]"
                        }`}
                      >
                        {row.leave}
                      </td>
                      <td
                        className={`px-2.5 py-2 text-right text-[12px] font-semibold tabular-mono border-r border-[#E5E9F0] whitespace-nowrap ${
                          row.absent > 0
                            ? "text-[#C93636]"
                            : row.isShortage
                              ? "text-[#475569]"
                              : "text-[#64748B]"
                        }`}
                      >
                        {row.absent}
                      </td>
                      <td
                        className="px-3 py-2 text-right text-[12.5px] font-bold tabular-mono whitespace-nowrap"
                        style={{
                          color:
                            row.held === 0
                              ? "#94A3B8"
                              : row.isShortage
                                ? "#C93636"
                                : "#1E7E57",
                        }}
                      >
                        {formatPercentageOrDash(row)}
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
              <span>
                STUDENT{viewMode === "class" ? " (TAP FOR PAPERS)" : ""}
              </span>
              <div className="grid grid-cols-[36px_28px_28px_28px_56px] sm:grid-cols-[44px_34px_34px_34px_60px] gap-x-1 text-right tabular-mono shrink-0">
                <span>HELD</span>
                <span>P</span>
                <span>L</span>
                <span>A</span>
                <span>%</span>
              </div>
            </div>

            {/* Consolidation Rows (with expandable per-subject breakdown in Class-wise mode) */}
            {displayedRows.map((row) => {
              const avatarColor = row.isShortage ? "#C93636" : "#103778";
              const pctColor =
                row.held === 0
                  ? "#94A3B8"
                  : row.isShortage
                    ? "#C93636"
                    : "#1E7E57";
              const canExpand =
                viewMode === "class" &&
                Array.isArray(row.bySubject) &&
                row.bySubject.length > 0;
              const isExpanded = canExpand && expandedStudentId === row.student.id;

              return (
                <div key={row.student.id} className="hairline-b">
                  <button
                    type="button"
                    disabled={!canExpand}
                    aria-expanded={canExpand ? isExpanded : undefined}
                    onClick={() => {
                      if (!canExpand) return;
                      setExpandedStudentId((curr) =>
                        curr === row.student.id ? null : row.student.id
                      );
                    }}
                    className={`w-full text-left register-row px-3 sm:px-4 py-3 flex items-center justify-between gap-1.5 ${
                      row.isShortage ? "bg-[#FDECEC]" : "bg-white"
                    } ${canExpand ? "cursor-pointer" : "cursor-default"}`}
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
                            <span className="px-1 py-0.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] text-[10px] font-semibold text-[#475569] shrink-0">
                              Archived
                            </span>
                          )}
                          {canExpand &&
                            (isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-[#475569] shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                            ))}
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
                          row.leave > 0
                            ? "text-[#B45309]"
                            : row.isShortage
                              ? "text-[#475569]"
                              : "text-[#64748B]"
                        }`}
                      >
                        {row.leave}
                      </span>
                      <span
                        className={`font-semibold ${
                          row.absent > 0
                            ? "text-[#C93636]"
                            : row.isShortage
                              ? "text-[#475569]"
                              : "text-[#64748B]"
                        }`}
                      >
                        {row.absent}
                      </span>
                      <span className="font-bold" style={{ color: pctColor }}>
                        {formatPercentageOrDash(row)}
                      </span>
                    </div>
                  </button>

                  {isExpanded && row.bySubject && (
                    <div className="bg-[#F6F8FB] hairline-t divide-y divide-[#E5E9F0]">
                      {row.bySubject.map((sub) => (
                        <div
                          key={sub.subjectId}
                          className="pl-12 sm:pl-14 pr-3 sm:pr-4 py-2 flex items-center justify-between gap-1.5 text-[12px]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-[#1A2233] truncate">
                              {sub.subjectName}
                            </div>
                            <div className="text-[11px] text-[#475569] truncate">
                              {[
                                sub.subjectCode || null,
                                PAPER_TYPE_SHORT_LABELS[sub.paperType],
                              ]
                                .filter(Boolean)
                                .join(" • ")}
                            </div>
                          </div>
                          <div className="grid grid-cols-[36px_28px_28px_28px_56px] sm:grid-cols-[44px_34px_34px_34px_60px] gap-x-1 items-center text-right tabular-mono shrink-0">
                            <span className="text-[#475569]">{sub.held}</span>
                            <span className="text-[#1A2233]">{sub.present}</span>
                            <span
                              className={
                                sub.leave > 0 ? "text-[#B45309]" : "text-[#475569]"
                              }
                            >
                              {sub.leave}
                            </span>
                            <span
                              className={
                                sub.absent > 0 ? "text-[#C93636]" : "text-[#475569]"
                              }
                            >
                              {sub.absent}
                            </span>
                            <span
                              className="font-bold"
                              style={{
                                color:
                                  sub.held === 0
                                    ? "#94A3B8"
                                    : sub.isShortage
                                      ? "#C93636"
                                      : "#1E7E57",
                              }}
                            >
                              {formatPercentageOrDash(sub)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Footnotes */}
        <div className="px-4 py-3 text-[12px] text-[#64748B] space-y-1">
          {hasVariableHeld && (
            <p className="font-medium text-[#475569]">
              Held varies by elective/custom paper enrollment. Switch Scope to{" "}
              <strong>Core / Whole-Class</strong> for uniform class-wide counts or tap a student row for paper-wise totals.
            </p>
          )}
          <p className="text-[#64748B] italic">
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
          data-loading={exporting ? "true" : undefined}
          className="btn-navy-cta btn-progress-sweep"
        >
          <PdfExportIcon duotone={false} className="w-[18px] h-[18px] shrink-0" />
          <span>
            {exporting
              ? "Generating A4 Landscape PDF..."
              : "EXPORT MONTHLY A4 PDF"}
          </span>
        </button>
      </div>

      {/* Month Lock / Unlock Confirmation Modal */}
      {lockConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lock-confirm-title"
          onClick={() => {
            if (!lockBusy) setLockConfirmOpen(false);
          }}
        >
          <div
            ref={lockModalRef}
            className="modal-panel w-full sm:max-w-[400px] p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="lock-confirm-title"
              className="text-[15px] font-bold text-[#1A2233]"
            >
              {isLocked
                ? `Unlock ${formatFullMonthLabel(selectedMonth)}?`
                : `Lock ${formatFullMonthLabel(selectedMonth)}?`}
            </h2>
            <p className="text-[12.5px] text-[#475569] mt-1.5 leading-[1.45]">
              {isLocked
                ? isGlobalLock
                  ? `This month was locked for all classes by ${monthLockRecord?.locked_by}.`
                  : `This month was locked for ${activeClass?.name ?? "this class"} by ${monthLockRecord?.locked_by}.`
                : "Locking prevents accidental edits in Roll Call while keeping PDF exports available."}
            </p>

            {!isLocked && (
              <div className="mt-3 space-y-1.5">
                <label className="flex items-center gap-2 text-[12.5px] font-medium text-[#1A2233] cursor-pointer">
                  <input
                    type="radio"
                    name="lock_scope"
                    checked={lockScope === "class"}
                    onChange={() => setLockScope("class")}
                    className="accent-[#103778]"
                  />
                  <span>This class only ({activeClass?.name ?? "Class"})</span>
                </label>
                {(authState.user?.role === "admin" ||
                  authState.user?.role === "hod" ||
                  !authState.configured) && (
                  <label className="flex items-center gap-2 text-[12.5px] font-medium text-[#1A2233] cursor-pointer">
                    <input
                      type="radio"
                      name="lock_scope"
                      checked={lockScope === "all"}
                      onChange={() => setLockScope("all")}
                      className="accent-[#103778]"
                    />
                    <span>All classes (college-wide month lock)</span>
                  </label>
                )}
              </div>
            )}

            {isLocked && !canUnlockCurrent && (
              <p className="text-[12px] font-semibold text-[#C93636] mt-2.5">
                Only {monthLockRecord?.locked_by}, an HOD, or an Admin can unlock this month.
              </p>
            )}

            {lockError && (
              <p className="text-[12px] font-medium text-[#C93636] mt-2">
                {lockError}
              </p>
            )}

            <div className="pt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setLockConfirmOpen(false)}
                className="flex-1 h-10 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={lockBusy || (isLocked && !canUnlockCurrent)}
                onClick={() => void handleConfirmToggleLock()}
                className={`flex-1 h-10 rounded-[4px] text-white text-[13px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  isLocked ? "bg-[#C93636]" : "bg-[#103778] hover:bg-[#0B2859]"
                }`}
              >
                {lockBusy
                  ? "Updating..."
                  : isLocked
                    ? "Confirm Unlock"
                    : "Confirm Lock"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
