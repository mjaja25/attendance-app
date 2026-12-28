"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { X } from "lucide-react";
import { db } from "@/lib/db";
import { viewCache, type AllMasterListsSnapshot } from "@/lib/view-cache";
import type {
  ClassRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectRecord,
  TimetableSlotRecord,
} from "@/lib/types";
import { AppShell } from "./AppShell";
import { useInstitutionSettings } from "./FacultyModal";
import { ImportExcelIcon } from "./Icons";
import { ImportExcelModal } from "./manage/ImportExcelModal";
import { ManageArchivedTab } from "./manage/ManageArchivedTab";
import { ManageCollegeTab } from "./manage/ManageCollegeTab";
import { ManageListsTab, type ListCategory } from "./manage/ManageListsTab";
import { ManageStudentsTab } from "./manage/ManageStudentsTab";
import { useAppBootstrap } from "./useAppBootstrap";

type ManageSubTab = "students" | "lists" | "archived" | "college";

const EMPTY_SEMESTERS: SemesterRecord[] = [];
const EMPTY_CLASSES: ClassRecord[] = [];
const EMPTY_SUBJECTS: SubjectRecord[] = [];
const EMPTY_ENROLLMENTS: SubjectEnrollmentRecord[] = [];
const EMPTY_PERIODS: PeriodRecord[] = [];
const EMPTY_TIMETABLE: TimetableSlotRecord[] = [];
const EMPTY_STUDENTS: StudentRecord[] = [];

const SUB_TABS: Array<{ id: ManageSubTab; label: string }> = [
  { id: "students", label: "Students" },
  { id: "lists", label: "Lists" },
  { id: "archived", label: "Archived" },
  { id: "college", label: "College" },
];

export function ManageView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParamsKey = searchParams?.toString() ?? "";
  const { ready, isOnline, authState, swUpdateReady, applySwUpdate, refreshAuthState } =
    useAppBootstrap();
  const settings = useInstitutionSettings();
  const actorName = authState.user?.displayName || settings.faculty_name || "Faculty";

  const [activeSubTab, setActiveSubTab] = useState<ManageSubTab>("students");
  const [selectedSemId, setSelectedSemId] = useState<string>("");
  const [selectedClassId, setSelectedClassId] = useState<string>("");
  const [initialListCategory, setInitialListCategory] =
    useState<ListCategory>("subjects");
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [addStudentModalOpen, setAddStudentModalOpen] = useState(false);
  const [facultyModalOpen, setFacultyModalOpen] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError?: boolean;
    undoAction?: () => Promise<void>;
  } | null>(null);

  // Sync optional ?tab=lists|college|archived&list=subjects|classes|semesters|periods|timetable&sem=...&class=... query params
  useEffect(() => {
    const query =
      searchParamsKey ||
      (typeof window !== "undefined" ? window.location.search : "");
    const params = new URLSearchParams(query);
    const tab = params.get("tab");
    if (
      tab === "lists" ||
      tab === "archived" ||
      tab === "college" ||
      tab === "students"
    ) {
      setActiveSubTab(tab);
    }
    const list = params.get("list");
    if (
      list === "semesters" ||
      list === "classes" ||
      list === "subjects" ||
      list === "periods" ||
      list === "timetable"
    ) {
      setInitialListCategory(list);
    }
    const sem = params.get("sem");
    if (sem) setSelectedSemId(sem);
    const cls = params.get("class");
    if (cls) setSelectedClassId(cls);
  }, [searchParamsKey]);

  const manageData = useLiveQuery(
    async (): Promise<AllMasterListsSnapshot> => {
      const [sems, clss, subjs, enrs, pers, tts, stus] = await Promise.all([
        db.semesters.toArray(),
        db.classes.toArray(),
        db.subjects.toArray(),
        db.subject_enrollments.toArray(),
        db.periods.toArray(),
        db.timetable_slots.toArray(),
        db.students.toArray(),
      ]);
      const snapshot: AllMasterListsSnapshot = {
        semesters: sems.sort((a, b) => a.sort_order - b.sort_order),
        classes: clss.sort((a, b) => a.sort_order - b.sort_order),
        subjects: subjs.sort((a, b) => a.sort_order - b.sort_order),
        subjectEnrollments: enrs,
        periods: pers.sort((a, b) => a.sort_order - b.sort_order),
        timetableSlots: tts,
        students: stus,
      };
      viewCache.manageMaster = snapshot;
      return snapshot;
    },
    [],
    viewCache.manageMaster ?? undefined
  );

  const allSemesters = manageData?.semesters ?? EMPTY_SEMESTERS;
  const allClasses = manageData?.classes ?? EMPTY_CLASSES;
  const allSubjects = manageData?.subjects ?? EMPTY_SUBJECTS;
  const allEnrollments = manageData?.subjectEnrollments ?? EMPTY_ENROLLMENTS;
  const allPeriods = manageData?.periods ?? EMPTY_PERIODS;
  const allTimetableSlots = manageData?.timetableSlots ?? EMPTY_TIMETABLE;
  const allStudents = manageData?.students ?? EMPTY_STUDENTS;

  const activeSemesters = useMemo(
    () => allSemesters.filter((s) => !s.is_archived),
    [allSemesters]
  );
  const activeClasses = useMemo(
    () => allClasses.filter((c) => !c.is_archived),
    [allClasses]
  );
  const activeSubjects = useMemo(
    () => allSubjects.filter((s) => !s.is_archived),
    [allSubjects]
  );
  const activePeriods = useMemo(
    () => allPeriods.filter((p) => !p.is_archived),
    [allPeriods]
  );
  const activeTimetableSlots = useMemo(
    () => allTimetableSlots.filter((t) => !t.is_archived),
    [allTimetableSlots]
  );

  const effectiveSemId = useMemo(() => {
    if (activeSemesters.some((s) => s.id === selectedSemId)) return selectedSemId;
    return activeSemesters[0]?.id ?? "";
  }, [activeSemesters, selectedSemId]);

  const classesForSem = useMemo(
    () => activeClasses.filter((c) => c.semester_id === effectiveSemId),
    [activeClasses, effectiveSemId]
  );

  const effectiveClassId = useMemo(() => {
    if (classesForSem.some((c) => c.id === selectedClassId)) {
      return selectedClassId;
    }
    return classesForSem[0]?.id ?? "";
  }, [classesForSem, selectedClassId]);

  const showFeedback = (
    text: string,
    isError = false,
    undoAction?: () => Promise<void>
  ) => {
    setFeedback({ text, isError, undoAction });
  };

  return (
    <AppShell
      activeRoute="manage"
      swUpdateReady={swUpdateReady}
      onApplySwUpdate={applySwUpdate}
      facultyModalOpen={facultyModalOpen}
      onFacultyModalOpenChange={setFacultyModalOpen}
      onAuthChanged={() => void refreshAuthState()}
      rightUtilityChip={
        <button
          type="button"
          onClick={() => setBulkModalOpen(true)}
          disabled={activeClasses.length === 0}
          className="utility-chip disabled:opacity-50"
        >
          <ImportExcelIcon duotone className="w-[15px] h-[15px] text-[#103778]" />
          <span>Import Excel</span>
        </button>
      }
      subTabsOverride={
        <div role="tablist" aria-label="Manage sections" className="flex items-center gap-5">
          {SUB_TABS.map((tab, tabIdx) => {
            const isActive = tab.id === activeSubTab;
            return (
              <button
                key={tab.id}
                id={`manage-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                onClick={() => {
                  setActiveSubTab(tab.id);
                  router.replace(`/manage?tab=${tab.id}`, { scroll: false });
                }}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                  e.preventDefault();
                  const nextIdx =
                    e.key === "ArrowRight"
                      ? (tabIdx + 1) % SUB_TABS.length
                      : (tabIdx - 1 + SUB_TABS.length) % SUB_TABS.length;
                  const nextTab = SUB_TABS[nextIdx]!;
                  setActiveSubTab(nextTab.id);
                  router.replace(`/manage?tab=${nextTab.id}`, { scroll: false });
                  document.getElementById(`manage-tab-${nextTab.id}`)?.focus();
                }}
                className={`relative py-2.5 text-[14px] font-semibold whitespace-nowrap cursor-pointer transition-colors duration-100 ${
                  isActive
                    ? "text-[#103778]"
                    : "text-[#64748B] hover:text-[#1A2233]"
                }`}
              >
                {tab.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 right-0 bottom-0 h-[2px] bg-[#103778]"
                  />
                )}
              </button>
            );
          })}
        </div>
      }
    >
      {feedback && (
        <div
          role="status"
          className={`px-4 py-2 hairline-b flex items-center justify-between gap-2 text-[12.5px] font-medium ${
            feedback.isError
              ? "bg-[#FDECEC] text-[#C93636]"
              : "bg-[#ECF8F2] text-[#1A2233]"
          }`}
        >
          <span>{feedback.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            {feedback.undoAction && (
              <button
                type="button"
                onClick={async () => {
                  const fn = feedback.undoAction;
                  setFeedback(null);
                  if (fn) {
                    try {
                      await fn();
                    } catch (err) {
                      showFeedback(
                        err instanceof Error ? err.message : "Could not undo action.",
                        true
                      );
                    }
                  }
                }}
                className="min-h-[40px] px-1 inline-flex items-center font-bold text-[#103778] underline cursor-pointer"
              >
                Undo
              </button>
            )}
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss notification"
              className="w-10 h-10 -my-2 -mr-2 inline-flex items-center justify-center text-[#475569] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {!ready ? (
        <div className="px-4 py-10 text-center text-[13px] text-[#64748B]">
          Loading roster manager...
        </div>
      ) : !manageData ? (
        <div className="min-h-[160px]" aria-hidden="true" />
      ) : activeSubTab === "students" ? (
        <ManageStudentsTab
          semesters={activeSemesters}
          classes={activeClasses}
          subjects={activeSubjects}
          enrollments={allEnrollments}
          students={allStudents}
          selectedSemId={effectiveSemId}
          onSelectSemId={setSelectedSemId}
          selectedClassId={effectiveClassId}
          onSelectClassId={setSelectedClassId}
          facultyName={actorName}
          addModalOpen={addStudentModalOpen}
          onOpenAddModal={() => setAddStudentModalOpen(true)}
          onCloseAddModal={() => setAddStudentModalOpen(false)}
          onFeedback={showFeedback}
        />
      ) : activeSubTab === "lists" ? (
        <ManageListsTab
          semesters={activeSemesters}
          classes={activeClasses}
          subjects={activeSubjects}
          enrollments={allEnrollments}
          periods={activePeriods}
          timetableSlots={activeTimetableSlots}
          students={allStudents}
          facultyName={actorName}
          currentUserId={authState.user?.id}
          initialCategory={initialListCategory}
          initialSemId={selectedSemId}
          initialClassId={selectedClassId}
          onFeedback={showFeedback}
        />
      ) : activeSubTab === "archived" ? (
        <ManageArchivedTab
          semesters={allSemesters}
          classes={allClasses}
          subjects={allSubjects}
          periods={allPeriods}
          timetableSlots={allTimetableSlots}
          students={allStudents}
          facultyName={actorName}
          actorRole={authState.user?.role}
          canDeleteArchived={
            authState.user?.role === "admin" || authState.user?.role === "hod"
          }
          currentUserId={authState.user?.id}
          isAdmin={authState.user?.role === "admin"}
          isOnline={isOnline}
          cloudConfigured={authState.configured}
          onFeedback={showFeedback}
        />
      ) : (
        <ManageCollegeTab
          onFeedback={showFeedback}
          onOpenAuthModal={() => setFacultyModalOpen(true)}
        />
      )}

      <ImportExcelModal
        open={bulkModalOpen}
        onClose={() => setBulkModalOpen(false)}
        semesters={activeSemesters}
        classes={activeClasses}
        students={allStudents}
        defaultClassId={effectiveClassId}
        facultyName={actorName}
        onImported={(count, className, skippedCount = 0) =>
          showFeedback(
            skippedCount > 0
              ? `Imported ${count} ${count === 1 ? "student" : "students"} into ${className} (${skippedCount} skipped as already existing).`
              : `Imported ${count} ${count === 1 ? "student" : "students"} into ${className}.`
          )
        }
      />
    </AppShell>
  );
}
