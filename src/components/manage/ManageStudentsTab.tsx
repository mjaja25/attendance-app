"use client";

import { useMemo, useRef, useState } from "react";
import { Pencil, Search, X } from "lucide-react";
import { resolveEnrolledStudentIdsForSubject } from "@/lib/academic";
import { getMonogramInitial, sortStudentsByRoll } from "@/lib/attendance-math";
import { formatAuditStampCompact } from "@/lib/date-utils";
import {
  addStudent,
  bulkPromoteStudents,
  setStudentArchived,
  updateStudent,
} from "@/lib/db";
import type {
  ClassRecord,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectRecord,
} from "@/lib/types";
import { ArchiveIcon } from "../Icons";
import { InlineFilterStrip, InlineSelectSlot } from "../InlineFilterStrip";
import { useModalA11y } from "../useModalA11y";

interface ManageStudentsTabProps {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  enrollments: SubjectEnrollmentRecord[];
  students: StudentRecord[];
  selectedSemId: string;
  onSelectSemId: (id: string) => void;
  selectedClassId: string;
  onSelectClassId: (id: string) => void;
  facultyName: string;
  addModalOpen: boolean;
  onCloseAddModal: () => void;
  onOpenAddModal: () => void;
  onFeedback: (msg: string, isError?: boolean, undoAction?: () => Promise<void>) => void;
}

export function ManageStudentsTab({
  semesters,
  classes,
  subjects,
  enrollments,
  students,
  selectedSemId,
  onSelectSemId,
  selectedClassId,
  onSelectClassId,
  facultyName,
  addModalOpen,
  onCloseAddModal,
  onOpenAddModal,
  onFeedback,
}: ManageStudentsTabProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [editingStudent, setEditingStudent] = useState<StudentRecord | null>(null);
  const [formRoll, setFormRoll] = useState("");
  const [formName, setFormName] = useState("");
  const [formSemId, setFormSemId] = useState("");
  const [formClassId, setFormClassId] = useState("");
  const [enrollmentPolicy, setEnrollmentPolicy] = useState<
    "keep" | "archive_old_class"
  >("archive_old_class");
  const [formError, setFormError] = useState<string | null>(null);
  const [promoteModalOpen, setPromoteModalOpen] = useState(false);
  const [promoteSemId, setPromoteSemId] = useState("");
  const [promoteClassId, setPromoteClassId] = useState("");
  const [promoteSelectedIds, setPromoteSelectedIds] = useState<Set<string>>(
    () => new Set()
  );
  const [promoteEnrollmentPolicy, setPromoteEnrollmentPolicy] = useState<
    "keep" | "archive_old_class"
  >("archive_old_class");
  const [promoteBusy, setPromoteBusy] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const promoteModalRef = useRef<HTMLDivElement>(null);
  const studentModalRef = useRef<HTMLDivElement>(null);

  const isModalVisible = Boolean(editingStudent) || addModalOpen;

  useModalA11y({
    open: promoteModalOpen,
    onClose: () => setPromoteModalOpen(false),
    containerRef: promoteModalRef,
    disabled: promoteBusy,
  });

  useModalA11y({
    open: isModalVisible,
    onClose: () => {
      setEditingStudent(null);
      onCloseAddModal();
    },
    containerRef: studentModalRef,
  });

  const classesForSem = useMemo(
    () => classes.filter((c) => c.semester_id === selectedSemId),
    [classes, selectedSemId]
  );

  const formClassesForSem = useMemo(
    () => classes.filter((c) => c.semester_id === formSemId),
    [classes, formSemId]
  );

  const customPapersByStudentId = useMemo(() => {
    const map = new Map<string, SubjectRecord[]>();
    for (const subj of subjects) {
      if (subj.is_archived) continue;
      if (subj.enrollment_mode !== "custom" && !subj.is_elective) continue;
      const ids = resolveEnrolledStudentIdsForSubject(subj, enrollments);
      for (const sid of ids) {
        const list = map.get(sid) ?? [];
        list.push(subj);
        map.set(sid, list);
      }
    }
    return map;
  }, [subjects, enrollments]);

  const activeStudentsInClass = useMemo(() => {
    const list = students.filter(
      (s) => !s.is_archived && s.class_id === selectedClassId
    );
    return sortStudentsByRoll(list);
  }, [students, selectedClassId]);

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeStudentsInClass;
    return activeStudentsInClass.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.roll_no.toLowerCase().includes(q)
    );
  }, [activeStudentsInClass, searchQuery]);

  const activeClass = classes.find((c) => c.id === selectedClassId);

  const editingCustomPapers = editingStudent
    ? customPapersByStudentId.get(editingStudent.id) ?? []
    : [];
  const editingMovedClass =
    Boolean(editingStudent) && formClassId !== editingStudent?.class_id;
  const editingOldClass = editingStudent
    ? classes.find((c) => c.id === editingStudent.class_id)
    : undefined;
  const editingTargetClass = formClassesForSem.find((c) => c.id === formClassId);
  const editingMovedSem =
    Boolean(editingOldClass && editingTargetClass) &&
    editingOldClass?.semester_id !== editingTargetClass?.semester_id;

  const openEditModal = (student: StudentRecord) => {
    const studentClass = classes.find((c) => c.id === student.class_id);
    setEditingStudent(student);
    setFormRoll(student.roll_no);
    setFormName(student.name);
    setFormSemId(studentClass?.semester_id ?? selectedSemId);
    setFormClassId(student.class_id);
    setEnrollmentPolicy("keep");
    setFormError(null);
  };

  const handleFormSemChange = (nextSemId: string) => {
    setFormSemId(nextSemId);
    const nextClasses = classes.filter((c) => c.semester_id === nextSemId);
    const currentClassName = classes.find((c) => c.id === formClassId)?.name;
    const sameNameMatch = currentClassName
      ? nextClasses.find((c) => c.name === currentClassName)
      : undefined;
    setFormClassId(sameNameMatch?.id ?? nextClasses[0]?.id ?? "");
    const oldSemId = editingOldClass?.semester_id;
    setEnrollmentPolicy(oldSemId && oldSemId !== nextSemId ? "archive_old_class" : "keep");
    setFormError(null);
  };

  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      if (editingStudent) {
        const targetClass = formClassesForSem.find((c) => c.id === formClassId);
        if (!targetClass) {
          setFormError("Select a class for the chosen semester.");
          return;
        }
        const moved = targetClass.id !== editingStudent.class_id;
        const updated = await updateStudent({
          id: editingStudent.id,
          roll_no: formRoll,
          name: formName,
          class_id: targetClass.id,
          faculty_name: facultyName,
          enrollmentPolicy: moved ? enrollmentPolicy : undefined,
        });
        const targetSem = moved
          ? semesters.find((s) => s.id === targetClass.semester_id)
          : undefined;
        setEditingStudent(null);
        onFeedback(
          moved
            ? `Moved ${updated.roll_no} — ${updated.name} to ${
                targetSem ? `${targetSem.name} • ` : ""
              }${targetClass.name}.`
            : `Updated ${updated.roll_no} — ${updated.name}.`
        );
      } else {
        if (!selectedClassId) return;
        const created = await addStudent({
          class_id: selectedClassId,
          roll_no: formRoll,
          name: formName,
          faculty_name: facultyName,
        });
        setFormRoll("");
        setFormName("");
        onCloseAddModal();
        onFeedback(`Added ${created.roll_no} — ${created.name}.`);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save student.");
    }
  };

  const handleArchive = async (student: StudentRecord) => {
    try {
      await setStudentArchived(student.id, true, facultyName);
      onFeedback(`Archived ${student.roll_no} — ${student.name}.`, false, async () => {
        try {
          await setStudentArchived(student.id, false, facultyName);
        } catch (err) {
          onFeedback(
            err instanceof Error ? err.message : "Could not restore student.",
            true
          );
        }
      });
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : "Could not archive student.",
        true
      );
    }
  };

  const promoteTargetClasses = useMemo(
    () =>
      classes.filter(
        (c) => c.semester_id === promoteSemId && c.id !== selectedClassId
      ),
    [classes, promoteSemId, selectedClassId]
  );

  const promoteTargetClass = useMemo(
    () => promoteTargetClasses.find((c) => c.id === promoteClassId) ?? null,
    [promoteTargetClasses, promoteClassId]
  );

  const promoteMovingAcrossSem = Boolean(
    activeClass &&
      promoteTargetClass &&
      activeClass.semester_id !== promoteTargetClass.semester_id
  );

  const targetActiveRollSet = useMemo(() => {
    const set = new Set<string>();
    if (!promoteClassId) return set;
    for (const s of students) {
      if (!s.is_archived && s.class_id === promoteClassId) {
        set.add(s.roll_no.trim().toUpperCase());
      }
    }
    return set;
  }, [students, promoteClassId]);

  const promoteRowStatusById = useMemo(() => {
    const map = new Map<string, { conflict: boolean; reason?: string }>();
    const claimedRolls = new Set<string>(targetActiveRollSet);
    for (const s of activeStudentsInClass) {
      const norm = s.roll_no.trim().toUpperCase();
      if (!promoteClassId) {
        map.set(s.id, { conflict: false });
        continue;
      }
      if (!norm) {
        map.set(s.id, { conflict: true, reason: "Blank roll no" });
        continue;
      }
      if (targetActiveRollSet.has(norm)) {
        map.set(s.id, { conflict: true, reason: "Exists in target" });
        continue;
      }
      if (promoteSelectedIds.has(s.id)) {
        if (claimedRolls.has(norm)) {
          map.set(s.id, { conflict: true, reason: "Duplicate roll in selection" });
          continue;
        }
        claimedRolls.add(norm);
      }
      map.set(s.id, { conflict: false });
    }
    return map;
  }, [activeStudentsInClass, promoteClassId, promoteSelectedIds, targetActiveRollSet]);

  const promoteStats = useMemo(() => {
    let selected = 0;
    let ready = 0;
    let conflicts = 0;
    let customCount = 0;
    for (const s of activeStudentsInClass) {
      if (!promoteSelectedIds.has(s.id)) continue;
      selected++;
      const status = promoteRowStatusById.get(s.id);
      if (status?.conflict) {
        conflicts++;
      } else {
        ready++;
        customCount += customPapersByStudentId.get(s.id)?.length ?? 0;
      }
    }
    return { selected, ready, conflicts, customCount };
  }, [
    activeStudentsInClass,
    promoteSelectedIds,
    promoteRowStatusById,
    customPapersByStudentId,
  ]);

  const pickDefaultTargetClassId = (
    targetSemId: string,
    sourceClass: ClassRecord | undefined
  ): string => {
    const candidates = classes.filter(
      (c) => c.semester_id === targetSemId && c.id !== sourceClass?.id
    );
    if (candidates.length === 0) return "";
    const match = sourceClass
      ? candidates.find(
          (c) => c.name.trim().toLowerCase() === sourceClass.name.trim().toLowerCase()
        )
      : undefined;
    return match?.id ?? candidates[0]?.id ?? "";
  };

  const openPromoteModal = () => {
    const currentSemIdx = semesters.findIndex((s) => s.id === selectedSemId);
    const nextSem =
      currentSemIdx >= 0 && semesters[currentSemIdx + 1]
        ? semesters[currentSemIdx + 1]
        : semesters.find((s) => s.id === selectedSemId) ?? semesters[0];
    const defaultSemId = nextSem?.id ?? "";
    const defaultClassId = pickDefaultTargetClassId(defaultSemId, activeClass);
    setPromoteSemId(defaultSemId);
    setPromoteClassId(defaultClassId);
    setPromoteSelectedIds(new Set(activeStudentsInClass.map((s) => s.id)));
    setPromoteEnrollmentPolicy(
      defaultSemId && defaultSemId !== selectedSemId
        ? "archive_old_class"
        : "keep"
    );
    setPromoteError(null);
    setPromoteModalOpen(true);
  };

  const handlePromoteSemChange = (nextSemId: string) => {
    setPromoteSemId(nextSemId);
    setPromoteClassId(pickDefaultTargetClassId(nextSemId, activeClass));
    setPromoteEnrollmentPolicy(
      activeClass && activeClass.semester_id !== nextSemId
        ? "archive_old_class"
        : "keep"
    );
    setPromoteError(null);
  };

  const togglePromoteStudent = (studentId: string) => {
    setPromoteSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
    setPromoteError(null);
  };

  const handleConfirmPromote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClassId || !promoteSemId || !promoteClassId) {
      setPromoteError("Select a target semester and class.");
      return;
    }
    const orderedSelectedIds = activeStudentsInClass
      .filter((s) => promoteSelectedIds.has(s.id))
      .map((s) => s.id);
    if (orderedSelectedIds.length === 0) {
      setPromoteError("Select at least one student to promote or move.");
      return;
    }
    setPromoteError(null);
    setPromoteBusy(true);
    try {
      const result = await bulkPromoteStudents({
        studentIds: orderedSelectedIds,
        sourceClassId: selectedClassId,
        targetSemesterId: promoteSemId,
        targetClassId: promoteClassId,
        faculty_name: facultyName,
        enrollmentPolicy: promoteEnrollmentPolicy,
      });

      if (result.moved.length === 0) {
        const reason =
          result.conflicts.length > 0
            ? `No students were moved. ${result.conflicts.length} roll conflict${
                result.conflicts.length === 1 ? "" : "s"
              } found: ${result.conflicts
                .slice(0, 5)
                .map((c) => c.roll_no)
                .join(", ")}${result.conflicts.length > 5 ? "…" : ""}.`
            : "No eligible active students were moved.";
        setPromoteError(reason);
        return;
      }

      const targetSem = semesters.find((s) => s.id === result.targetSemesterId);
      const targetCls = classes.find((c) => c.id === result.targetClassId);
      const destLabel = `${targetSem ? `${targetSem.name} • ` : ""}${
        targetCls?.name ?? "target class"
      }`;
      const parts: string[] = [
        `Moved ${result.moved.length} ${
          result.moved.length === 1 ? "student" : "students"
        } to ${destLabel}`,
      ];
      if (result.archivedEnrollmentsCount > 0) {
        parts.push(
          `(${result.archivedEnrollmentsCount} old custom enrollment${
            result.archivedEnrollmentsCount === 1 ? "" : "s"
          } archived)`
        );
      }
      let message = `${parts.join(" ")}.`;
      if (result.conflicts.length > 0) {
        const preview = result.conflicts
          .slice(0, 5)
          .map((c) => `${c.roll_no} (${c.name})`)
          .join(", ");
        const more =
          result.conflicts.length > 5
            ? ` and ${result.conflicts.length - 5} more`
            : "";
        message += ` Skipped ${result.conflicts.length} roll conflict${
          result.conflicts.length === 1 ? "" : "s"
        }: ${preview}${more}.`;
      }
      if (result.skippedMissingOrArchived.length > 0) {
        message += ` Skipped ${result.skippedMissingOrArchived.length} unavailable record${
          result.skippedMissingOrArchived.length === 1 ? "" : "s"
        }.`;
      }
      setPromoteModalOpen(false);
      onFeedback(message, false);
    } catch (err) {
      setPromoteError(
        err instanceof Error ? err.message : "Could not promote students."
      );
    } finally {
      setPromoteBusy(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col">
      {/* Borderless Inline Filter Strip: Sem | Class (count) */}
      <InlineFilterStrip>
        <InlineSelectSlot
          label="Sem"
          value={selectedSemId}
          minWidthClass="flex-[0.8]"
          options={semesters.map((s) => ({ value: s.id, label: s.name }))}
          onChange={(val) => {
            onSelectSemId(val);
            onSelectClassId("");
          }}
        />
        <InlineSelectSlot
          label="Class"
          value={selectedClassId}
          minWidthClass="flex-[1.2]"
          options={classesForSem.map((c) => {
            const count = students.filter(
              (s) => !s.is_archived && s.class_id === c.id
            ).length;
            return { value: c.id, label: `${c.name} (${count})` };
          })}
          onChange={(val) => onSelectClassId(val)}
        />
      </InlineFilterStrip>

      {/* Dedicated Full-Width Search Bar (16px mobile input prevents iOS zoom) */}
      <div className="px-4 py-2 bg-white hairline-b">
        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-[#94A3B8] absolute left-0 pointer-events-none" />
          <input
            id="manage-students-search"
            name="manage_students_search"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search roll no or student name..."
            aria-label="Search students by roll or name"
            className="w-full h-9 pl-6 pr-9 bg-transparent border-none text-[16px] md:text-[13.5px] font-medium text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="w-10 h-10 inline-flex items-center justify-center absolute right-0 text-[#64748B] hover:text-[#1A2233] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Editable Student Rows */}
      <div className="flex-1 bg-white">
        {filteredStudents.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-[14px] font-semibold text-[#1A2233]">
              {activeStudentsInClass.length === 0
                ? `No active students in ${activeClass?.name ?? "this class"}.`
                : "No students match your search."}
            </p>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              Use + Add Student below or Import Excel in the top-right corner.
            </p>
          </div>
        ) : (
          <div>
            {filteredStudents.map((student) => {
              const customCount = customPapersByStudentId.get(student.id)?.length ?? 0;
              return (
                <div
                  key={student.id}
                  className="register-row px-3 sm:px-4 py-3 hairline-b flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                    <div
                      className="monogram-avatar"
                      style={{ backgroundColor: "#103778" }}
                      aria-hidden="true"
                    >
                      {getMonogramInitial(student.name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] sm:text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                        {student.name}
                      </div>
                      <div className="text-[12px] text-[#64748B] tabular-mono mt-0.5 flex flex-wrap items-center gap-x-1.5">
                        <span>{student.roll_no}</span>
                        {customCount > 0 && (
                          <>
                            <span className="text-[#CBD5E1]">•</span>
                            <span className="font-sans text-[#103778] font-medium">
                              {customCount} custom {customCount === 1 ? "paper" : "papers"}
                            </span>
                          </>
                        )}
                        <span className="text-[#CBD5E1]">•</span>
                        <span className="font-sans">
                          {formatAuditStampCompact(
                            student.updated_by,
                            student.updated_at
                          )}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditModal(student)}
                      aria-label={`Edit ${student.name}`}
                      title="Edit semester, class, roll number, or name"
                      className="w-11 h-11 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#103778] hover:bg-[#F6F8FB] cursor-pointer"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleArchive(student)}
                      aria-label={`Archive ${student.name}`}
                      title="Soft-archive student (recoverable in Archived tab)"
                      className="w-11 h-11 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#C93636] hover:bg-[#FDECEC] cursor-pointer"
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
      <div className="sticky-bottom-bar flex gap-2">
        <button
          type="button"
          disabled={
            !selectedClassId ||
            activeStudentsInClass.length === 0 ||
            classes.length < 2
          }
          onClick={openPromoteModal}
          className="btn-navy-outline px-2.5 sm:px-4 shrink-0 whitespace-nowrap text-[11.5px] sm:text-[13px]"
        >
          <span className="sm:hidden">Promote</span>
          <span className="hidden sm:inline">Promote / Move</span>
        </button>
        <button
          type="button"
          disabled={!selectedClassId}
          onClick={() => {
            setEditingStudent(null);
            setFormRoll("");
            setFormName("");
            setFormClassId(selectedClassId);
            setFormError(null);
            onOpenAddModal();
          }}
          className="btn-navy-cta flex-1 min-w-0 whitespace-nowrap text-[11.5px] sm:text-[13.5px]"
        >
          + ADD STUDENT
        </button>
      </div>

      {/* Bulk Promote / Move Cohort Modal */}
      {promoteModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="promote-cohort-title"
          onClick={() => {
            if (!promoteBusy) setPromoteModalOpen(false);
          }}
        >
          <div
            ref={promoteModalRef}
            className="modal-panel w-full sm:max-w-[460px] max-h-[90dvh] flex flex-col p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 hairline-b shrink-0">
              <div className="min-w-0 pr-2">
                <h2
                  id="promote-cohort-title"
                  className="text-[15px] font-bold text-[#1A2233]"
                >
                  Promote / Move Cohort
                </h2>
                <p className="text-[12px] text-[#64748B] mt-0.5 truncate">
                  From {semesters.find((s) => s.id === selectedSemId)?.name ?? "Semester"} •{" "}
                  {activeClass?.name ?? "Class"} ({activeStudentsInClass.length} active)
                </p>
              </div>
              <button
                type="button"
                disabled={promoteBusy}
                onClick={() => setPromoteModalOpen(false)}
                aria-label="Close modal"
                className="w-10 h-10 inline-flex items-center justify-center text-[#475569] cursor-pointer disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleConfirmPromote}
              className="pt-3 flex-1 min-h-0 flex flex-col gap-3 overflow-y-auto"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 shrink-0">
                <div>
                  <label
                    htmlFor="promote-target-semester"
                    className="block text-[12px] font-semibold text-[#475569] mb-1"
                  >
                    Target Semester
                  </label>
                  <select
                    id="promote-target-semester"
                    value={promoteSemId}
                    disabled={promoteBusy}
                    onChange={(e) => handlePromoteSemChange(e.target.value)}
                    className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                  >
                    {semesters.length === 0 ? (
                      <option value="">No semesters available</option>
                    ) : (
                      semesters.map((sem) => (
                        <option key={sem.id} value={sem.id}>
                          {sem.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="promote-target-class"
                    className="block text-[12px] font-semibold text-[#475569] mb-1"
                  >
                    Target Class
                  </label>
                  <select
                    id="promote-target-class"
                    value={promoteClassId}
                    disabled={promoteBusy || promoteTargetClasses.length === 0}
                    onChange={(e) => {
                      setPromoteClassId(e.target.value);
                      setPromoteError(null);
                    }}
                    className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778] disabled:bg-[#F6F8FB] disabled:text-[#475569]"
                  >
                    {promoteTargetClasses.length === 0 ? (
                      <option value="">No other classes in this semester</option>
                    ) : (
                      promoteTargetClasses.map((cls) => (
                        <option key={cls.id} value={cls.id}>
                          {cls.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              {promoteStats.customCount > 0 && promoteTargetClass && (
                <div className="p-2.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] space-y-1.5 text-[12px] shrink-0">
                  <div className="font-semibold text-[#1A2233]">
                    Custom paper enrollments ({promoteStats.customCount} across selected students)
                  </div>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="promote_enr_policy"
                      checked={promoteEnrollmentPolicy === "archive_old_class"}
                      onChange={() => setPromoteEnrollmentPolicy("archive_old_class")}
                      className="accent-[#103778] mt-0.5"
                    />
                    <span>
                      Remove from old {promoteMovingAcrossSem ? "semester" : "class"} custom rosters (past attendance stays safe)
                    </span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="promote_enr_policy"
                      checked={promoteEnrollmentPolicy === "keep"}
                      onChange={() => setPromoteEnrollmentPolicy("keep")}
                      className="accent-[#103778] mt-0.5"
                    />
                    <span>Keep existing custom enrollments (cross-class)</span>
                  </label>
                </div>
              )}

              <div className="space-y-1.5 shrink-0">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold text-[#475569]">
                    Students ({promoteStats.selected}/{activeStudentsInClass.length} selected)
                  </span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={promoteBusy}
                      onClick={() =>
                        setPromoteSelectedIds(
                          new Set(activeStudentsInClass.map((s) => s.id))
                        )
                      }
                      className="font-semibold text-[#103778] hover:underline cursor-pointer disabled:opacity-50"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      disabled={promoteBusy}
                      onClick={() => setPromoteSelectedIds(new Set())}
                      className="font-semibold text-[#64748B] hover:underline cursor-pointer disabled:opacity-50"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="max-h-[210px] overflow-y-auto border border-[#E5E9F0] rounded-[4px] divide-y divide-[#E5E9F0] bg-white">
                  {activeStudentsInClass.map((stu) => {
                    const checked = promoteSelectedIds.has(stu.id);
                    const status = promoteRowStatusById.get(stu.id);
                    const isConflict = Boolean(status?.conflict);
                    const paperCount = customPapersByStudentId.get(stu.id)?.length ?? 0;
                    return (
                      <label
                        key={stu.id}
                        className={`px-2.5 py-2 flex items-start gap-2 text-[12.5px] cursor-pointer ${
                          isConflict ? "bg-[#FDECEC]" : "bg-white hover:bg-[#F8FAFC]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={promoteBusy}
                          onChange={() => togglePromoteStudent(stu.id)}
                          className="accent-[#103778] w-4 h-4 shrink-0 mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2 min-w-0">
                            <span className="text-[#1A2233] font-medium truncate min-w-0 flex-1">
                              {stu.name}
                            </span>
                            {paperCount > 0 && !isConflict && (
                              <span className="text-[10.5px] font-semibold text-[#103778] bg-[#F6F8FB] border border-[#E5E9F0] px-1.5 py-0.5 rounded-[3px] shrink-0">
                                {paperCount} custom
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                            <span className="tabular-mono text-[11.5px] font-semibold text-[#475569] truncate max-w-full">
                              {stu.roll_no || "No roll no"}
                            </span>
                            {isConflict && (
                              <span className="text-[11px] font-bold text-[#C93636]">
                                • {status?.reason ?? "Roll conflict"}
                              </span>
                            )}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11.5px] text-[#475569] tabular-mono">
                  <span>
                    Ready to move: <strong className="text-[#1E7E57]">{promoteStats.ready}</strong>
                  </span>
                  {promoteStats.conflicts > 0 && (
                    <span className="text-[#C93636] font-semibold">
                      Conflicts (will skip): {promoteStats.conflicts}
                    </span>
                  )}
                </div>
              </div>

              {promoteError && (
                <p className="text-[12px] font-medium text-[#C93636] shrink-0">
                  {promoteError}
                </p>
              )}

              <div className="pt-2 flex gap-2 hairline-t shrink-0">
                <button
                  type="button"
                  disabled={promoteBusy}
                  onClick={() => setPromoteModalOpen(false)}
                  className="flex-1 h-10 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    promoteBusy ||
                    !promoteTargetClass ||
                    promoteStats.ready === 0
                  }
                  className="flex-1 h-10 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[13px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {promoteBusy
                    ? "Moving..."
                    : `Move ${promoteStats.ready} Student${
                        promoteStats.ready === 1 ? "" : "s"
                      }`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Student Modal */}
      {isModalVisible && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="student-crud-title"
          onClick={() => {
            setEditingStudent(null);
            onCloseAddModal();
          }}
        >
          <div
            ref={studentModalRef}
            className="modal-panel w-full sm:max-w-[400px] p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 hairline-b">
              <div>
                <h2
                  id="student-crud-title"
                  className="text-[15px] font-bold text-[#1A2233]"
                >
                  {editingStudent
                    ? "Edit Student Details"
                    : `Add Student to ${activeClass?.name ?? "Class"}`}
                </h2>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  Unique active roll number enforced per class
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingStudent(null);
                  onCloseAddModal();
                }}
                aria-label="Close modal"
                className="w-10 h-10 inline-flex items-center justify-center text-[#475569] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveModal} className="pt-3 space-y-3">
              {editingStudent && (
                <>
                  <div>
                    <label
                      htmlFor="edit-student-semester"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Semester
                    </label>
                    <select
                      id="edit-student-semester"
                      value={formSemId}
                      onChange={(e) => handleFormSemChange(e.target.value)}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                    >
                      {semesters.length === 0 ? (
                        <option value="">No semesters available</option>
                      ) : (
                        semesters.map((sem) => (
                          <option key={sem.id} value={sem.id}>
                            {sem.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="edit-student-class"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Class
                    </label>
                    <select
                      id="edit-student-class"
                      value={formClassId}
                      disabled={formClassesForSem.length === 0}
                      onChange={(e) => {
                        const nextClsId = e.target.value;
                        setFormClassId(nextClsId);
                        const nextCls = formClassesForSem.find((c) => c.id === nextClsId);
                        const movingAcrossSem =
                          Boolean(editingOldClass && nextCls) &&
                          editingOldClass?.semester_id !== nextCls?.semester_id;
                        setEnrollmentPolicy(movingAcrossSem ? "archive_old_class" : "keep");
                        setFormError(null);
                      }}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778] disabled:bg-[#F6F8FB] disabled:text-[#475569]"
                    >
                      {formClassesForSem.length === 0 ? (
                        <option value="">No classes in this semester</option>
                      ) : (
                        formClassesForSem.map((cls) => (
                          <option key={cls.id} value={cls.id}>
                            {cls.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  {editingMovedClass && editingCustomPapers.length > 0 && (
                    <div className="p-2.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] space-y-1.5 text-[12px]">
                      <div className="font-semibold text-[#1A2233]">
                        Enrolled in {editingCustomPapers.length} custom paper
                        {editingCustomPapers.length === 1 ? "" : "s"}
                      </div>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="enr_move_policy"
                          checked={enrollmentPolicy === "archive_old_class"}
                          onChange={() => setEnrollmentPolicy("archive_old_class")}
                          className="accent-[#103778]"
                        />
                        <span>
                          Remove from old {editingMovedSem ? "semester" : "class"} custom rosters (past attendance stays safe)
                        </span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="enr_move_policy"
                          checked={enrollmentPolicy === "keep"}
                          onChange={() => setEnrollmentPolicy("keep")}
                          className="accent-[#103778]"
                        />
                        <span>Keep existing custom enrollments (cross-class)</span>
                      </label>
                    </div>
                  )}
                </>
              )}

              <div>
                <label
                  htmlFor="student-form-roll"
                  className="block text-[12px] font-semibold text-[#475569] mb-1"
                >
                  Roll Number
                </label>
                <input
                  id="student-form-roll"
                  type="text"
                  required
                  value={formRoll}
                  onChange={(e) => setFormRoll(e.target.value)}
                  placeholder="e.g. 112A011"
                  className="w-full h-10 px-3 text-[16px] md:text-[13.5px] tabular-mono border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              <div>
                <label
                  htmlFor="student-form-name"
                  className="block text-[12px] font-semibold text-[#475569] mb-1"
                >
                  Full Name
                </label>
                <input
                  id="student-form-name"
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Ananya Sharma"
                  className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              {formError && (
                <p className="text-[12px] font-medium text-[#C93636]">
                  {formError}
                </p>
              )}

              <div className="pt-1 flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingStudent(null);
                    onCloseAddModal();
                  }}
                  className="flex-1 h-10 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 h-10 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[13px] font-bold cursor-pointer"
                >
                  {editingStudent ? "Save Changes" : "Add Student"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
