"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Pencil, Search, X } from "lucide-react";
import {
  DAY_OF_WEEK_OPTIONS,
  PAPER_TYPE_OPTIONS,
  PAPER_TYPE_SHORT_LABELS,
  getDayOfWeekLabel,
  getSubjectEnrollmentMode,
  getSubjectPaperType,
  inferDepartmentForClassName,
  inferStreamForClassName,
  resolveEnrolledStudentIdsForSubject,
} from "@/lib/academic";
import { sortStudentsByRoll } from "@/lib/attendance-math";
import {
  reorderMasterItems,
  setMasterItemArchived,
  setTimetableSlotArchived,
  upsertClass,
  upsertPeriod,
  upsertSemester,
  upsertSubject,
  upsertTimetableSlot,
} from "@/lib/db";
import { getCachedDepartmentNames } from "@/lib/departments";
import type {
  ClassRecord,
  ClassStream,
  DayOfWeek,
  EnrollmentMode,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectPaperType,
  SubjectRecord,
  TimetableSlotRecord,
} from "@/lib/types";
import { ArchiveIcon } from "../Icons";
import { InlineFilterStrip, InlineSelectSlot } from "../InlineFilterStrip";
import { useModalA11y } from "../useModalA11y";

export type ListCategory =
  | "semesters"
  | "classes"
  | "subjects"
  | "periods"
  | "timetable";

interface ManageListsTabProps {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  enrollments: SubjectEnrollmentRecord[];
  periods: PeriodRecord[];
  timetableSlots: TimetableSlotRecord[];
  students: StudentRecord[];
  facultyName: string;
  currentUserId?: string;
  initialCategory?: ListCategory;
  initialSemId?: string;
  initialClassId?: string;
  onFeedback: (msg: string, isError?: boolean) => void;
}

export function ManageListsTab({
  semesters,
  classes,
  subjects,
  enrollments,
  periods,
  timetableSlots,
  students,
  facultyName,
  currentUserId,
  initialCategory = "subjects",
  initialSemId = "",
  initialClassId = "",
  onFeedback,
}: ManageListsTabProps) {
  const [category, setCategory] = useState<ListCategory>(initialCategory);
  const [classSemFilter, setClassSemFilter] = useState<string>(initialSemId);
  const [subjectSemFilter, setSubjectSemFilter] = useState<string>(
    initialSemId || "ALL"
  );
  const [subjectClassFilter, setSubjectClassFilter] = useState<string>(
    initialClassId || "ALL"
  );
  const [subjectTypeFilter, setSubjectTypeFilter] = useState<string>("ALL");
  const [ttDayFilter, setTtDayFilter] = useState<DayOfWeek | "ALL">(1);
  const [ttSemFilter, setTtSemFilter] = useState<string>(initialSemId || "ALL");

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);

  // Sync deep-link props when arriving from Roll Call
  useEffect(() => {
    if (initialCategory) setCategory(initialCategory);
  }, [initialCategory]);
  useEffect(() => {
    if (initialSemId) {
      setClassSemFilter(initialSemId);
      setSubjectSemFilter(initialSemId);
      setTtSemFilter(initialSemId);
    }
  }, [initialSemId]);
  useEffect(() => {
    if (initialClassId) setSubjectClassFilter(initialClassId);
  }, [initialClassId]);

  // Shared form fields
  const [itemName, setItemName] = useState("");
  const [itemCodeOrTime, setItemCodeOrTime] = useState("");
  const [itemSemId, setItemSemId] = useState("");
  const [itemClassId, setItemClassId] = useState("");
  const [itemDepartment, setItemDepartment] = useState("");
  const [itemStream, setItemStream] = useState<ClassStream>("general");
  const [itemPaperType, setItemPaperType] = useState<SubjectPaperType>("core");
  const [itemEnrollmentMode, setItemEnrollmentMode] =
    useState<EnrollmentMode>("class");
  const [itemAssignedFaculty, setItemAssignedFaculty] = useState("");
  const [electiveStudentIds, setElectiveStudentIds] = useState<string[]>([]);
  const [includeCrossClassStudents, setIncludeCrossClassStudents] =
    useState(false);
  const [studentPickerSearch, setStudentPickerSearch] = useState("");

  // Timetable-specific form fields
  const [ttDay, setTtDay] = useState<DayOfWeek>(1);
  const [ttPeriodId, setTtPeriodId] = useState("");
  const [ttSubjectId, setTtSubjectId] = useState("");
  const [ttFaculty, setTtFaculty] = useState("");
  const [ttRoom, setTtRoom] = useState("");

  const [formError, setFormError] = useState<string | null>(null);
  const [classChangeNotice, setClassChangeNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [departmentOptions, setDepartmentOptions] = useState<string[]>(() =>
    getCachedDepartmentNames()
  );
  const listModalRef = useRef<HTMLDivElement>(null);

  useModalA11y({
    open: modalOpen,
    onClose: () => setModalOpen(false),
    containerRef: listModalRef,
    disabled: saving,
  });

  useEffect(() => {
    if (modalOpen) {
      setDepartmentOptions(getCachedDepartmentNames());
    }
  }, [modalOpen]);

  const semMap = useMemo(
    () => new Map(semesters.map((s) => [s.id, s.name])),
    [semesters]
  );
  const clsMap = useMemo(
    () => new Map(classes.map((c) => [c.id, c])),
    [classes]
  );
  const subMap = useMemo(
    () => new Map(subjects.map((s) => [s.id, s])),
    [subjects]
  );
  const perMap = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods]
  );

  const effectiveClassSemFilter = useMemo(() => {
    if (classSemFilter === "ALL") return "ALL";
    if (semesters.some((s) => s.id === classSemFilter)) return classSemFilter;
    return semesters[0]?.id ?? "ALL";
  }, [classSemFilter, semesters]);

  const classesForSubjectFilter = useMemo(() => {
    if (subjectSemFilter === "ALL") return classes;
    return classes.filter((c) => c.semester_id === subjectSemFilter);
  }, [classes, subjectSemFilter]);

  const effectiveSubjectClassFilter = useMemo(() => {
    if (subjectClassFilter === "ALL") return "ALL";
    if (classesForSubjectFilter.some((c) => c.id === subjectClassFilter)) {
      return subjectClassFilter;
    }
    return "ALL";
  }, [classesForSubjectFilter, subjectClassFilter]);

  const activeItems = useMemo(() => {
    if (category === "semesters") return semesters;
    if (category === "classes") {
      return effectiveClassSemFilter === "ALL"
        ? classes
        : classes.filter((c) => c.semester_id === effectiveClassSemFilter);
    }
    if (category === "subjects") {
      return subjects.filter((s) => {
        if (subjectSemFilter !== "ALL" && s.semester_id !== subjectSemFilter) {
          return false;
        }
        if (
          effectiveSubjectClassFilter !== "ALL" &&
          s.class_id !== effectiveSubjectClassFilter
        ) {
          return false;
        }
        if (
          subjectTypeFilter !== "ALL" &&
          getSubjectPaperType(s) !== subjectTypeFilter
        ) {
          return false;
        }
        return true;
      });
    }
    if (category === "timetable") {
      return timetableSlots
        .filter((t) => {
          if (ttDayFilter !== "ALL" && t.day_of_week !== ttDayFilter) {
            return false;
          }
          if (ttSemFilter !== "ALL" && t.semester_id !== ttSemFilter) {
            return false;
          }
          return true;
        })
        .sort(
          (a, b) =>
            a.day_of_week - b.day_of_week ||
            (perMap.get(a.period_id)?.sort_order ?? 99) -
              (perMap.get(b.period_id)?.sort_order ?? 99) ||
            (clsMap.get(a.class_id)?.sort_order ?? 99) -
              (clsMap.get(b.class_id)?.sort_order ?? 99)
        );
    }
    return periods;
  }, [
    category,
    semesters,
    classes,
    subjects,
    periods,
    timetableSlots,
    effectiveClassSemFilter,
    subjectSemFilter,
    effectiveSubjectClassFilter,
    subjectTypeFilter,
    ttDayFilter,
    ttSemFilter,
    perMap,
    clsMap,
  ]);

  const effectiveFormSemId = useMemo(() => {
    if (semesters.some((s) => s.id === itemSemId)) return itemSemId;
    return semesters[0]?.id ?? "";
  }, [semesters, itemSemId]);

  const classesForFormSem = useMemo(
    () => classes.filter((c) => c.semester_id === effectiveFormSemId),
    [classes, effectiveFormSemId]
  );

  // Strict semester scoping — NEVER silently fall back to another semester's class!
  const effectiveFormClassId = useMemo(() => {
    if (classesForFormSem.some((c) => c.id === itemClassId)) return itemClassId;
    return classesForFormSem[0]?.id ?? "";
  }, [classesForFormSem, itemClassId]);

  const subjectsForFormClass = useMemo(
    () => subjects.filter((s) => s.class_id === effectiveFormClassId),
    [subjects, effectiveFormClassId]
  );

  const effectiveTtSubjectId = useMemo(() => {
    if (subjectsForFormClass.some((s) => s.id === ttSubjectId)) {
      return ttSubjectId;
    }
    return subjectsForFormClass[0]?.id ?? "";
  }, [subjectsForFormClass, ttSubjectId]);

  const effectiveTtPeriodId = useMemo(() => {
    if (periods.some((p) => p.id === ttPeriodId)) return ttPeriodId;
    return periods[0]?.id ?? "";
  }, [periods, ttPeriodId]);

  const studentPoolForSubject = useMemo(() => {
    const classIdSet = includeCrossClassStudents
      ? new Set(classesForFormSem.map((c) => c.id))
      : new Set(effectiveFormClassId ? [effectiveFormClassId] : []);
    const selectedSet = new Set(electiveStudentIds);
    const q = studentPickerSearch.trim().toLowerCase();

    const pool = students.filter((s) => {
      const isSelected = selectedSet.has(s.id);
      if (s.is_archived && !isSelected) return false;
      const inPool = classIdSet.has(s.class_id) || isSelected;
      if (!inPool) return false;
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !s.roll_no.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
    return sortStudentsByRoll(pool);
  }, [
    students,
    classesForFormSem,
    effectiveFormClassId,
    includeCrossClassStudents,
    electiveStudentIds,
    studentPickerSearch,
  ]);

  const duplicateCodeWarning = useMemo(() => {
    if (category !== "subjects") return null;
    const normCode = itemCodeOrTime.trim().toUpperCase();
    if (!normCode) return null;
    const clash = subjects.find(
      (s) =>
        s.id !== editingId &&
        s.semester_id === effectiveFormSemId &&
        s.code.trim().toUpperCase() === normCode
    );
    if (!clash) return null;
    const clsName = clsMap.get(clash.class_id)?.name ?? "another class";
    return `Note: Code "${normCode}" is already used by "${clash.name}" in ${clsName}.`;
  }, [category, itemCodeOrTime, subjects, editingId, effectiveFormSemId, clsMap]);

  const openCreateModal = () => {
    setEditingId(undefined);
    setItemName("");
    setItemCodeOrTime("");
    setStudentPickerSearch("");
    setIncludeCrossClassStudents(false);

    const defaultSemId =
      category === "classes" && effectiveClassSemFilter !== "ALL"
        ? effectiveClassSemFilter
        : category === "subjects" && subjectSemFilter !== "ALL"
          ? subjectSemFilter
          : category === "timetable" && ttSemFilter !== "ALL"
            ? ttSemFilter
            : semesters[0]?.id ?? "";

    const defaultClasses = classes.filter((c) => c.semester_id === defaultSemId);
    const defaultClass =
      (category === "subjects" &&
      effectiveSubjectClassFilter !== "ALL" &&
      defaultClasses.some((c) => c.id === effectiveSubjectClassFilter)
        ? defaultClasses.find((c) => c.id === effectiveSubjectClassFilter)
        : defaultClasses[0]) ?? undefined;

    setItemSemId(defaultSemId);
    setItemClassId(defaultClass?.id ?? "");
    setItemDepartment(defaultClass?.department_name ?? "");
    setItemStream("general");
    setItemPaperType("core");
    setItemEnrollmentMode("class");
    setItemAssignedFaculty(facultyName);
    setElectiveStudentIds([]);

    setTtDay(ttDayFilter === "ALL" ? 1 : ttDayFilter);
    setTtPeriodId(periods[0]?.id ?? "");
    const firstSubj = defaultClass
      ? subjects.find((s) => s.class_id === defaultClass.id)
      : undefined;
    setTtSubjectId(firstSubj?.id ?? "");
    setTtFaculty(firstSubj?.assigned_faculty_name || facultyName);
    setTtRoom("");

    setFormError(null);
    setClassChangeNotice(null);
    setModalOpen(true);
  };

  const openEditModal = (id: string) => {
    setEditingId(id);
    setFormError(null);
    setClassChangeNotice(null);
    setStudentPickerSearch("");
    if (category === "semesters") {
      const found = semesters.find((s) => s.id === id);
      if (!found) return;
      setItemName(found.name);
    } else if (category === "classes") {
      const found = classes.find((c) => c.id === id);
      if (!found) return;
      setItemName(found.name);
      setItemSemId(found.semester_id);
      setItemDepartment(found.department_name ?? inferDepartmentForClassName(found.name));
      setItemStream(
        found.stream === "general" || found.stream === "honours"
          ? found.stream
          : inferStreamForClassName(found.name)
      );
    } else if (category === "subjects") {
      const found = subjects.find((s) => s.id === id);
      if (!found) return;
      const hostCls = clsMap.get(found.class_id);
      const enrolledIds = resolveEnrolledStudentIdsForSubject(found, enrollments);
      const hasCrossClass = enrolledIds.some((sid) => {
        const stu = students.find((x) => x.id === sid);
        return stu && stu.class_id !== found.class_id;
      });
      setItemName(found.name);
      setItemCodeOrTime(found.code);
      // Reconcile semester_id to host class's real semester_id if inconsistent
      setItemSemId(hostCls?.semester_id ?? found.semester_id);
      setItemClassId(found.class_id);
      setItemDepartment(found.department_name ?? "");
      setItemPaperType(getSubjectPaperType(found));
      setItemEnrollmentMode(getSubjectEnrollmentMode(found));
      setItemAssignedFaculty(found.assigned_faculty_name ?? "");
      setElectiveStudentIds(enrolledIds);
      setIncludeCrossClassStudents(hasCrossClass);
    } else if (category === "timetable") {
      const found = timetableSlots.find((t) => t.id === id);
      if (!found) return;
      const hostCls = classes.find((c) => c.id === found.class_id);
      setTtDay(found.day_of_week);
      setItemSemId(hostCls?.semester_id ?? found.semester_id);
      setItemClassId(found.class_id);
      setTtPeriodId(found.period_id);
      setTtSubjectId(found.subject_id);
      setTtFaculty(found.faculty_name);
      setTtRoom(found.room ?? "");
    } else {
      const found = periods.find((p) => p.id === id);
      if (!found) return;
      setItemName(found.name);
      setItemCodeOrTime(found.time_label);
    }
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError(null);
    setSaving(true);
    try {
      if (category === "semesters") {
        await upsertSemester({
          id: editingId,
          name: itemName,
          faculty_name: facultyName,
        });
      } else if (category === "classes") {
        const semId = effectiveFormSemId;
        if (!semId) throw new Error("Create a Semester first.");
        await upsertClass({
          id: editingId,
          semester_id: semId,
          name: itemName,
          department_name: itemDepartment,
          stream: itemStream,
          faculty_name: facultyName,
        });
      } else if (category === "subjects") {
        const cls = classesForFormSem.find((c) => c.id === effectiveFormClassId);
        if (!cls) {
          throw new Error(
            "No active class exists in the selected semester. Create a class first."
          );
        }
        const existingSubj = editingId ? subMap.get(editingId) : undefined;
        const trimmedOwner = itemAssignedFaculty.trim();
        const matchesActor =
          Boolean(trimmedOwner) &&
          trimmedOwner.toLowerCase() === facultyName.trim().toLowerCase();
        const matchesExistingOwner =
          Boolean(existingSubj) &&
          trimmedOwner.toLowerCase() ===
            (existingSubj?.assigned_faculty_name ?? "").trim().toLowerCase();
        const nextOwnerUserId: string | null | undefined = !trimmedOwner
          ? null
          : matchesActor
            ? currentUserId ?? (matchesExistingOwner ? undefined : null)
            : matchesExistingOwner
              ? undefined
              : null;

        await upsertSubject({
          id: editingId,
          semester_id: cls.semester_id,
          class_id: cls.id,
          name: itemName,
          code: itemCodeOrTime,
          department_name: itemDepartment,
          paper_type: itemPaperType,
          enrollment_mode: itemEnrollmentMode,
          assigned_faculty_name: trimmedOwner,
          assigned_faculty_user_id: nextOwnerUserId,
          created_by_user_id: editingId ? undefined : currentUserId,
          is_elective: itemEnrollmentMode === "custom",
          elective_student_ids:
            itemEnrollmentMode === "custom" ? electiveStudentIds : [],
          faculty_name: facultyName,
        });
      } else if (category === "timetable") {
        const cls = classesForFormSem.find((c) => c.id === effectiveFormClassId);
        if (!cls) throw new Error("Select a valid class in this semester.");
        if (!effectiveTtSubjectId) {
          throw new Error("Add a subject for this class before assigning a slot.");
        }
        if (!effectiveTtPeriodId) throw new Error("Create a period first.");
        const existingSlot = editingId
          ? timetableSlots.find((t) => t.id === editingId)
          : undefined;
        const chosenSubj = subMap.get(effectiveTtSubjectId);
        const trimmedTtFaculty = ttFaculty.trim();
        const matchesActor =
          Boolean(trimmedTtFaculty) &&
          trimmedTtFaculty.toLowerCase() === facultyName.trim().toLowerCase();
        const matchesExistingSlotFaculty =
          Boolean(existingSlot) &&
          trimmedTtFaculty.toLowerCase() ===
            (existingSlot?.faculty_name ?? "").trim().toLowerCase();
        const matchesSubjectOwner =
          !existingSlot &&
          Boolean(chosenSubj) &&
          trimmedTtFaculty.toLowerCase() ===
            (chosenSubj?.assigned_faculty_name ?? "").trim().toLowerCase();
        const nextTtFacultyUserId: string | null | undefined = !trimmedTtFaculty
          ? null
          : matchesActor
            ? currentUserId ??
              (matchesExistingSlotFaculty || matchesSubjectOwner ? undefined : null)
            : matchesExistingSlotFaculty || matchesSubjectOwner
              ? undefined
              : null;

        await upsertTimetableSlot({
          id: editingId,
          day_of_week: ttDay,
          semester_id: cls.semester_id,
          class_id: cls.id,
          subject_id: effectiveTtSubjectId,
          period_id: effectiveTtPeriodId,
          faculty_name: trimmedTtFaculty,
          faculty_user_id: nextTtFacultyUserId,
          room: ttRoom,
          actor_name: facultyName,
        });
      } else {
        await upsertPeriod({
          id: editingId,
          name: itemName,
          time_label: itemCodeOrTime,
          faculty_name: facultyName,
        });
      }
      setModalOpen(false);
      onFeedback(editingId ? "List item updated." : "New list item added.");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save item.");
    } finally {
      setSaving(false);
    }
  };

  const handleMove = async (index: number, dir: -1 | 1) => {
    if (category === "timetable") return;
    const ids = activeItems.map((item) => item.id);
    const swapIdx = index + dir;
    if (swapIdx < 0 || swapIdx >= ids.length) return;
    const currentId = ids[index];
    const targetId = ids[swapIdx];
    if (!currentId || !targetId) return;
    ids[index] = targetId;
    ids[swapIdx] = currentId;
    try {
      await reorderMasterItems(category, ids, facultyName);
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : "Could not reorder items.",
        true
      );
    }
  };

  const handleArchive = async (id: string, name: string) => {
    try {
      if (category === "timetable") {
        await setTimetableSlotArchived(id, true, facultyName);
        onFeedback(`Archived timetable slot "${name}". Restore anytime from Archived.`);
        return;
      }
      let impactSuffix = "";
      if (category === "classes") {
        const stuCount = students.filter((s) => !s.is_archived && s.class_id === id).length;
        if (stuCount > 0) impactSuffix = ` (${stuCount} students stay safe in history)`;
      } else if (category === "semesters") {
        const clsCount = classes.filter((c) => !c.is_archived && c.semester_id === id).length;
        if (clsCount > 0) impactSuffix = ` (${clsCount} classes remain safe in history)`;
      }
      await setMasterItemArchived(category, id, true, facultyName);
      onFeedback(`Archived "${name}"${impactSuffix}. Restore anytime from Archived.`);
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : `Could not archive "${name}".`,
        true
      );
    }
  };

  const toggleElectiveStudent = (studentId: string) => {
    setElectiveStudentIds((prev) =>
      prev.includes(studentId)
        ? prev.filter((id) => id !== studentId)
        : [...prev, studentId]
    );
  };

  const categorySingular =
    category === "semesters"
      ? "Semester"
      : category === "classes"
        ? "Class"
        : category === "subjects"
          ? "Subject"
          : category === "timetable"
            ? "Schedule Slot"
            : "Period";

  const canSaveSubject =
    category !== "subjects" || classesForFormSem.length > 0;
  const canSaveTimetable =
    category !== "timetable" ||
    (classesForFormSem.length > 0 && subjectsForFormClass.length > 0 && periods.length > 0);

  return (
    <div className="flex-1 flex flex-col">
      <InlineFilterStrip className={category === "subjects" ? "monthly-filter-strip" : "inline-filter-strip"}>
        <InlineSelectSlot
          label="List Type"
          value={category}
          slotClassName={category === "subjects" ? "col-span-6" : undefined}
          minWidthClass={category === "subjects" ? "md:flex-[1.1]" : "flex-1"}
          options={[
            { value: "semesters", label: `Semesters (${semesters.length})` },
            { value: "classes", label: `Classes (${classes.length})` },
            { value: "subjects", label: `Subjects (${subjects.length})` },
            { value: "periods", label: `Periods (${periods.length})` },
            { value: "timetable", label: `Timetable (${timetableSlots.length})` },
          ]}
          onChange={(val) => setCategory(val as ListCategory)}
        />
        {category === "classes" && semesters.length > 0 && (
          <InlineSelectSlot
            label="Semester"
            value={effectiveClassSemFilter}
            options={[
              ...semesters.map((s) => ({ value: s.id, label: s.name })),
              { value: "ALL", label: "All Sems" },
            ]}
            onChange={(val) => setClassSemFilter(val)}
          />
        )}
        {category === "subjects" && semesters.length > 0 && (
          <>
            <InlineSelectSlot
              label="Semester"
              value={subjectSemFilter}
              slotClassName="col-span-6"
              minWidthClass="md:flex-[0.85]"
              options={[
                { value: "ALL", label: "All Sems" },
                ...semesters.map((s) => ({ value: s.id, label: s.name })),
              ]}
              onChange={(val) => {
                setSubjectSemFilter(val);
                setSubjectClassFilter("ALL");
              }}
            />
            <InlineSelectSlot
              label="Class"
              value={effectiveSubjectClassFilter}
              slotClassName="monthly-row2-first col-span-7"
              minWidthClass="md:flex-[1.15]"
              options={[
                { value: "ALL", label: "All Classes" },
                ...classesForSubjectFilter.map((c) => ({
                  value: c.id,
                  label:
                    subjectSemFilter === "ALL" && semMap.get(c.semester_id)
                      ? `${semMap.get(c.semester_id)} • ${c.name}`
                      : c.name,
                })),
              ]}
              onChange={(val) => setSubjectClassFilter(val)}
            />
            <InlineSelectSlot
              label="Type"
              value={subjectTypeFilter}
              slotClassName="monthly-row2-second col-span-5"
              minWidthClass="md:flex-[0.8]"
              options={[
                { value: "ALL", label: "All Types" },
                ...PAPER_TYPE_OPTIONS.map((p) => ({
                  value: p.value,
                  label: p.shortLabel,
                })),
              ]}
              onChange={(val) => setSubjectTypeFilter(val)}
            />
          </>
        )}
        {category === "timetable" && (
          <>
            <InlineSelectSlot
              label="Day"
              value={String(ttDayFilter)}
              options={[
                { value: "ALL", label: "All Days" },
                ...DAY_OF_WEEK_OPTIONS.map((d) => ({
                  value: String(d.value),
                  label: d.shortLabel,
                })),
              ]}
              onChange={(val) =>
                setTtDayFilter(val === "ALL" ? "ALL" : (Number(val) as DayOfWeek))
              }
            />
            <InlineSelectSlot
              label="Sem"
              value={ttSemFilter}
              options={[
                { value: "ALL", label: "All Sems" },
                ...semesters.map((s) => ({ value: s.id, label: s.name })),
              ]}
              onChange={(val) => setTtSemFilter(val)}
            />
          </>
        )}
      </InlineFilterStrip>

      {category === "periods" && (
        <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11.5px] text-[#475569] leading-[1.4]">
          Shared across all signed-in faculty when Cloud Sync is connected. Adding a period or changing timings updates every device.
        </div>
      )}

      {category === "timetable" && (
        <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11.5px] text-[#475569] leading-[1.4]">
          Slots appear automatically as a 1-tap Schedule bar in Roll Call on matching weekdays.
        </div>
      )}

      <div className="flex-1 bg-white">
        {activeItems.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-[14px] font-semibold text-[#1A2233]">
              No active {category} found for this filter.
            </p>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              Tap + Add {categorySingular} below to create one.
            </p>
          </div>
        ) : (
          <div>
            {activeItems.map((item, idx) => {
              let title = "";
              let subline = `Order #${idx + 1}`;
              if (category === "semesters") {
                title = (item as SemesterRecord).name;
              } else if (category === "classes") {
                const c = item as ClassRecord;
                title = c.name;
                subline = [
                  semMap.get(c.semester_id) ?? "Semester",
                  c.stream === "honours" ? "Honours" : "General",
                  c.department_name || null,
                ]
                  .filter(Boolean)
                  .join(" • ");
              } else if (category === "subjects") {
                const s = item as SubjectRecord;
                const clsObj = clsMap.get(s.class_id);
                const semName = clsObj ? semMap.get(clsObj.semester_id) : semMap.get(s.semester_id);
                const mode = getSubjectEnrollmentMode(s);
                const enrolledCount =
                  mode === "custom"
                    ? resolveEnrolledStudentIdsForSubject(s, enrollments).length
                    : 0;
                title = s.name;
                subline = [
                  s.code || null,
                  PAPER_TYPE_SHORT_LABELS[getSubjectPaperType(s)],
                  semName && subjectSemFilter === "ALL"
                    ? `${semName} ${clsObj?.name ?? ""}`
                    : clsObj?.name ?? "Class",
                  mode === "custom" ? `Custom (${enrolledCount})` : "Whole Class",
                  s.assigned_faculty_name || null,
                ]
                  .filter(Boolean)
                  .join(" • ");
              } else if (category === "timetable") {
                const t = item as TimetableSlotRecord;
                const subj = subMap.get(t.subject_id);
                const cls = clsMap.get(t.class_id);
                const per = perMap.get(t.period_id);
                title = `${getDayOfWeekLabel(t.day_of_week, true)} • ${per?.name ?? "P"} • ${subj?.name ?? "Subject"}`;
                subline = [
                  cls ? `${semMap.get(cls.semester_id) ?? ""} ${cls.name}`.trim() : "Class",
                  t.faculty_name || null,
                  t.room || null,
                ]
                  .filter(Boolean)
                  .join(" • ");
              } else {
                const p = item as PeriodRecord;
                title = p.name;
                subline = p.time_label || `Slot ${idx + 1}`;
              }

              return (
                <div
                  key={item.id}
                  className="register-row px-4 py-3 hairline-b flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                      {title}
                    </div>
                    <div className="text-[12px] text-[#64748B] mt-0.5 truncate">
                      {subline}
                    </div>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {category !== "timetable" && (
                      <>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMove(idx, -1)}
                          aria-label={`Move ${title} up`}
                          className="w-10 h-10 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#103778] disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowUp className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === activeItems.length - 1}
                          onClick={() => handleMove(idx, 1)}
                          aria-label={`Move ${title} down`}
                          className="w-10 h-10 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#103778] disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowDown className="w-4 h-4" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditModal(item.id)}
                      aria-label={`Edit ${title}`}
                      className="w-10 h-10 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#103778] cursor-pointer"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleArchive(item.id, title)}
                      aria-label={`Archive ${title}`}
                      className="w-10 h-10 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#C93636] cursor-pointer"
                    >
                      <ArchiveIcon duotone={false} className="w-[17px] h-[17px]" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Sticky Bottom CTA */}
      <div className="sticky-bottom-bar">
        <button type="button" onClick={openCreateModal} className="btn-navy-cta">
          + ADD {categorySingular.toUpperCase()}
        </button>
      </div>

      {/* Add / Edit List Item Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="list-item-modal-title"
          onClick={() => {
            if (!saving) setModalOpen(false);
          }}
        >
          <div
            ref={listModalRef}
            className="modal-panel w-full sm:max-w-[460px] max-h-[90dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 hairline-b flex items-center justify-between">
              <h2
                id="list-item-modal-title"
                className="text-[15px] font-bold text-[#1A2233]"
              >
                {editingId ? `Edit ${categorySingular}` : `Add ${categorySingular}`}
              </h2>
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalOpen(false)}
                aria-label="Close modal"
                className="w-10 h-10 inline-flex items-center justify-center text-[#475569] cursor-pointer disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSave}
              className="p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4 overflow-y-auto space-y-3"
            >
              {category === "classes" && (
                <>
                  <div>
                    <label
                      htmlFor="list-form-class-sem"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Semester
                    </label>
                    <select
                      id="list-form-class-sem"
                      value={effectiveFormSemId}
                      onChange={(e) => setItemSemId(e.target.value)}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                    >
                      {semesters.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="list-form-class-stream"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Stream
                      </label>
                      <select
                        id="list-form-class-stream"
                        value={itemStream}
                        onChange={(e) =>
                          setItemStream(e.target.value as ClassStream)
                        }
                        className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      >
                        <option value="general">General</option>
                        <option value="honours">Honours</option>
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="list-form-class-dept"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Department
                      </label>
                      <select
                        id="list-form-class-dept"
                        value={itemDepartment}
                        onChange={(e) => setItemDepartment(e.target.value)}
                        className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      >
                        <option value="">General</option>
                        {itemDepartment && !departmentOptions.includes(itemDepartment) && (
                          <option value={itemDepartment}>
                            {itemDepartment.replace(/^Department of\s+/i, "")}
                          </option>
                        )}
                        {departmentOptions.map((d) => (
                          <option key={d} value={d}>
                            {d.replace(/^Department of\s+/i, "")}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </>
              )}

              {(category === "subjects" || category === "timetable") && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="list-form-sem"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Semester
                    </label>
                    <select
                      id="list-form-sem"
                      value={effectiveFormSemId}
                      onChange={(e) => {
                        const nextSemId = e.target.value;
                        setItemSemId(nextSemId);
                        const firstCls = classes.find(
                          (c) => c.semester_id === nextSemId
                        );
                        setItemClassId(firstCls?.id ?? "");
                        const firstSubj = firstCls
                          ? subjects.find((s) => s.class_id === firstCls.id)
                          : undefined;
                        setTtSubjectId(firstSubj?.id ?? "");
                        if (category === "timetable") {
                          setTtFaculty(firstSubj?.assigned_faculty_name ?? "");
                        }
                        if (
                          category === "subjects" &&
                          editingId &&
                          electiveStudentIds.length > 0
                        ) {
                          setClassChangeNotice(
                            "Changing semester keeps currently checked students below — verify the roster before saving."
                          );
                        } else {
                          setClassChangeNotice(null);
                          setElectiveStudentIds([]);
                        }
                      }}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                    >
                      {semesters.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="list-form-class"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Class
                    </label>
                    <select
                      id="list-form-class"
                      value={effectiveFormClassId}
                      disabled={classesForFormSem.length === 0}
                      onChange={(e) => {
                        const nextClsId = e.target.value;
                        if (
                          category === "subjects" &&
                          editingId &&
                          electiveStudentIds.length > 0 &&
                          nextClsId !== itemClassId
                        ) {
                          setClassChangeNotice(
                            "Changing host class keeps currently checked students below — verify the roster before saving."
                          );
                        } else {
                          setClassChangeNotice(null);
                        }
                        setItemClassId(nextClsId);
                        const nextSubj = subjects.find((s) => s.class_id === nextClsId);
                        setTtSubjectId(nextSubj?.id ?? "");
                        if (category === "timetable") {
                          setTtFaculty(nextSubj?.assigned_faculty_name ?? "");
                        }
                      }}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] disabled:bg-[#F6F8FB] disabled:text-[#475569]"
                    >
                      {classesForFormSem.length === 0 ? (
                        <option value="">No classes in semester</option>
                      ) : (
                        classesForFormSem.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                </div>
              )}

              {category === "subjects" && classesForFormSem.length === 0 && (
                <p className="text-[12px] font-semibold text-[#C93636]">
                  No active classes exist in this semester. Switch List Type to Classes and add one first.
                </p>
              )}

              {category === "timetable" && (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="list-form-tt-day"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Weekday
                      </label>
                      <select
                        id="list-form-tt-day"
                        value={String(ttDay)}
                        onChange={(e) =>
                          setTtDay(Number(e.target.value) as DayOfWeek)
                        }
                        className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      >
                        {DAY_OF_WEEK_OPTIONS.map((d) => (
                          <option key={d.value} value={String(d.value)}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="list-form-tt-period"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Period
                      </label>
                      <select
                        id="list-form-tt-period"
                        value={effectiveTtPeriodId}
                        onChange={(e) => setTtPeriodId(e.target.value)}
                        className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      >
                        {periods.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.time_label ? `${p.name} (${p.time_label})` : p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="list-form-tt-subject"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Subject
                    </label>
                    <select
                      id="list-form-tt-subject"
                      value={effectiveTtSubjectId}
                      disabled={subjectsForFormClass.length === 0}
                      onChange={(e) => {
                        setTtSubjectId(e.target.value);
                        const chosen = subMap.get(e.target.value);
                        setTtFaculty(chosen?.assigned_faculty_name ?? "");
                      }}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] disabled:bg-[#F6F8FB] disabled:text-[#475569]"
                    >
                      {subjectsForFormClass.length === 0 ? (
                        <option value="">No subjects in this class</option>
                      ) : (
                        subjectsForFormClass.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.code ? `${s.name} (${s.code})` : s.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="list-form-tt-faculty"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Faculty (Optional)
                      </label>
                      <input
                        id="list-form-tt-faculty"
                        type="text"
                        value={ttFaculty}
                        onChange={(e) => setTtFaculty(e.target.value)}
                        placeholder="Assigned teacher"
                        className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="list-form-tt-room"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Room (Optional)
                      </label>
                      <input
                        id="list-form-tt-room"
                        type="text"
                        value={ttRoom}
                        onChange={(e) => setTtRoom(e.target.value)}
                        placeholder="e.g. R-101"
                        className="w-full h-10 px-3 text-[16px] md:text-[13.5px] tabular-mono border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      />
                    </div>
                  </div>
                </>
              )}

              {category !== "timetable" && (
                <div>
                  <label
                    htmlFor="list-form-item-name"
                    className="block text-[12px] font-semibold text-[#475569] mb-1"
                  >
                    {categorySingular} Name
                  </label>
                  <input
                    id="list-form-item-name"
                    type="text"
                    required
                    value={itemName}
                    onChange={(e) => setItemName(e.target.value)}
                    placeholder={
                      category === "semesters"
                        ? "e.g. Sem IV"
                        : category === "classes"
                          ? "e.g. English (Hons)"
                          : category === "subjects"
                            ? "e.g. Microeconomics"
                            : "e.g. P6"
                    }
                    className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                  />
                </div>
              )}

              {(category === "subjects" || category === "periods") && (
                <div className={category === "subjects" ? "grid grid-cols-2 gap-2.5" : undefined}>
                  <div>
                    <label
                      htmlFor="list-form-code-or-time"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      {category === "subjects"
                        ? "Paper Code (Optional)"
                        : "Timing (Optional)"}
                    </label>
                    <input
                      id="list-form-code-or-time"
                      type="text"
                      value={itemCodeOrTime}
                      onChange={(e) => setItemCodeOrTime(e.target.value)}
                      placeholder={
                        category === "subjects"
                          ? "e.g. ECO-301"
                          : "e.g. 15:00–15:50"
                      }
                      className="w-full h-10 px-3 text-[16px] md:text-[13.5px] tabular-mono border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                    />
                  </div>
                  {category === "subjects" && (
                    <div>
                      <label
                        htmlFor="list-form-paper-type"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Paper Type
                      </label>
                      <select
                        id="list-form-paper-type"
                        value={itemPaperType}
                        onChange={(e) => {
                          const nextType = e.target.value as SubjectPaperType;
                          setItemPaperType(nextType);
                          const opt = PAPER_TYPE_OPTIONS.find(
                            (o) => o.value === nextType
                          );
                          if (opt && !editingId) {
                            setItemEnrollmentMode(opt.defaultEnrollmentMode);
                          }
                        }}
                        className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      >
                        {PAPER_TYPE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {duplicateCodeWarning && (
                <p className="text-[11.5px] font-medium text-[#B45309]">
                  {duplicateCodeWarning}
                </p>
              )}

              {category === "subjects" && (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="list-form-subj-dept"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Department
                      </label>
                      <select
                        id="list-form-subj-dept"
                        value={itemDepartment}
                        onChange={(e) => setItemDepartment(e.target.value)}
                        className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      >
                        <option value="">General</option>
                        {itemDepartment && !departmentOptions.includes(itemDepartment) && (
                          <option value={itemDepartment}>
                            {itemDepartment.replace(/^Department of\s+/i, "")}
                          </option>
                        )}
                        {departmentOptions.map((d) => (
                          <option key={d} value={d}>
                            {d.replace(/^Department of\s+/i, "")}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="list-form-subj-faculty"
                        className="block text-[12px] font-semibold text-[#475569] mb-1"
                      >
                        Faculty Owner
                      </label>
                      <input
                        id="list-form-subj-faculty"
                        type="text"
                        value={itemAssignedFaculty}
                        onChange={(e) => setItemAssignedFaculty(e.target.value)}
                        placeholder="Optional"
                        className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                      />
                    </div>
                  </div>

                  <div className="pt-1">
                    <div className="text-[12px] font-semibold text-[#475569] mb-1">
                      Roster Scope
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="subject_enrollment_mode"
                          checked={itemEnrollmentMode === "class"}
                          onChange={() => setItemEnrollmentMode("class")}
                          className="accent-[#103778]"
                        />
                        <span>Whole Class</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="subject_enrollment_mode"
                          checked={itemEnrollmentMode === "custom"}
                          onChange={() => setItemEnrollmentMode("custom")}
                          className="accent-[#103778]"
                        />
                        <span>Custom Student Subset (NEP / Elective)</span>
                      </label>
                    </div>

                    {itemEnrollmentMode === "custom" && (
                      <div className="mt-2.5 border border-[#E5E9F0] rounded-[4px] overflow-hidden">
                        <div className="px-3 py-1.5 bg-[#F6F8FB] hairline-b flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-semibold text-[#475569]">
                          <span>
                            Enrolled ({electiveStudentIds.length} selected)
                          </span>
                          <div className="flex items-center gap-2">
                            <label className="inline-flex items-center gap-1 font-medium text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={includeCrossClassStudents}
                                onChange={(e) =>
                                  setIncludeCrossClassStudents(e.target.checked)
                                }
                                className="accent-[#103778]"
                              />
                              <span>All classes in sem</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                const visibleIds = studentPoolForSubject.map((s) => s.id);
                                const allVisibleSelected =
                                  visibleIds.length > 0 &&
                                  visibleIds.every((id) => electiveStudentIds.includes(id));
                                setElectiveStudentIds(
                                  allVisibleSelected
                                    ? electiveStudentIds.filter(
                                        (id) => !visibleIds.includes(id)
                                      )
                                    : Array.from(
                                        new Set([...electiveStudentIds, ...visibleIds])
                                      )
                                );
                              }}
                              className="min-h-[36px] px-1.5 -my-1.5 inline-flex items-center text-[#103778] cursor-pointer"
                            >
                              Toggle All
                            </button>
                          </div>
                        </div>
                        <div className="px-2.5 py-1.5 hairline-b bg-white relative">
                          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-4 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            aria-label="Filter enrolled students by roll number or name"
                            value={studentPickerSearch}
                            onChange={(e) => setStudentPickerSearch(e.target.value)}
                            placeholder="Filter students by roll or name..."
                            className="w-full h-8 pl-6 pr-2 text-[12px] bg-transparent border-none text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none"
                          />
                        </div>
                        <div className="max-h-[170px] overflow-y-auto divide-y divide-[#E5E9F0]">
                          {studentPoolForSubject.length === 0 ? (
                            <div className="px-3 py-3 text-[12px] text-[#64748B]">
                              No matching active students.
                            </div>
                          ) : (
                            studentPoolForSubject.map((stu) => {
                              const checked = electiveStudentIds.includes(stu.id);
                              const isCrossClass = stu.class_id !== effectiveFormClassId;
                              return (
                                <button
                                  key={stu.id}
                                  type="button"
                                  aria-pressed={checked}
                                  onClick={() => toggleElectiveStudent(stu.id)}
                                  className="w-full px-3 py-2 flex items-center justify-between text-left hover:bg-[#F8FAFC] cursor-pointer"
                                >
                                  <span className="text-[12.5px] text-[#1A2233] truncate pr-2">
                                    <span className="tabular-mono text-[#64748B] mr-2">
                                      {stu.roll_no}
                                    </span>
                                    {stu.name}
                                    {stu.is_archived && (
                                      <span className="ml-1.5 text-[10.5px] font-semibold text-[#C93636]">
                                        (Archived)
                                      </span>
                                    )}
                                    {isCrossClass && (
                                      <span className="ml-1.5 text-[10.5px] text-[#64748B]">
                                        ({clsMap.get(stu.class_id)?.name ?? "Other"})
                                      </span>
                                    )}
                                  </span>
                                  <span
                                    className={`w-4 h-4 rounded-[3px] border inline-flex items-center justify-center shrink-0 ${
                                      checked
                                        ? "bg-[#103778] border-[#103778] text-white"
                                        : "border-[#CBD5E1] bg-white"
                                    }`}
                                  >
                                    {checked && <Check className="w-3 h-3" />}
                                  </span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {classChangeNotice && (
                <p className="text-[11.5px] font-medium text-[#B45309]">
                  {classChangeNotice}
                </p>
              )}

              {formError && (
                <p className="text-[12px] font-medium text-[#C93636]">
                  {formError}
                </p>
              )}

              <div className="pt-2 flex gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setModalOpen(false)}
                  className="flex-1 h-10 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !canSaveSubject || !canSaveTimetable}
                  className="flex-1 h-10 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[13px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {saving ? "Saving..." : editingId ? "Save Changes" : "Add Item"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
