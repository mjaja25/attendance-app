"use client";

import { useMemo, useState } from "react";
import { Pencil, Search, X } from "lucide-react";
import { getMonogramInitial, sortStudentsByRoll } from "@/lib/attendance-math";
import { formatAuditStampCompact } from "@/lib/date-utils";
import { addStudent, setStudentArchived, updateStudent } from "@/lib/db";
import type { ClassRecord, SemesterRecord, StudentRecord } from "@/lib/types";
import { ArchiveIcon } from "../Icons";
import { InlineFilterStrip, InlineSelectSlot } from "../InlineFilterStrip";

interface ManageStudentsTabProps {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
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
  const [formError, setFormError] = useState<string | null>(null);

  const classesForSem = useMemo(
    () => classes.filter((c) => c.semester_id === selectedSemId),
    [classes, selectedSemId]
  );

  const formClassesForSem = useMemo(
    () => classes.filter((c) => c.semester_id === formSemId),
    [classes, formSemId]
  );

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

  const openEditModal = (student: StudentRecord) => {
    const studentClass = classes.find((c) => c.id === student.class_id);
    setEditingStudent(student);
    setFormRoll(student.roll_no);
    setFormName(student.name);
    setFormSemId(studentClass?.semester_id ?? selectedSemId);
    setFormClassId(student.class_id);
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
        const updated = await updateStudent({
          id: editingStudent.id,
          roll_no: formRoll,
          name: formName,
          class_id: targetClass.id,
          faculty_name: facultyName,
        });
        const moved = targetClass.id !== editingStudent.class_id;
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
    await setStudentArchived(student.id, true, facultyName);
    onFeedback(`Archived ${student.roll_no} — ${student.name}.`, false, async () => {
      await setStudentArchived(student.id, false, facultyName);
    });
  };

  const isModalVisible = Boolean(editingStudent) || addModalOpen;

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
              className="w-9 h-9 inline-flex items-center justify-center absolute right-0 text-[#64748B] hover:text-[#1A2233] cursor-pointer"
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
              Use + Add New Student below or Bulk CSV in the top-right corner.
            </p>
          </div>
        ) : (
          <div>
            {filteredStudents.map((student) => (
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
            ))}
          </div>
        )}
      </div>

      {/* Sticky Bottom CTA */}
      <div className="sticky-bottom-bar">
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
          className="btn-navy-cta"
        >
          + ADD NEW STUDENT
        </button>
      </div>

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
                        setFormClassId(e.target.value);
                        setFormError(null);
                      }}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778] disabled:bg-[#F6F8FB] disabled:text-[#64748B]"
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
                </>
              )}

              <div>
                <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                  Roll Number
                </label>
                <input
                  type="text"
                  required
                  value={formRoll}
                  onChange={(e) => setFormRoll(e.target.value)}
                  placeholder="e.g. 112A011"
                  className="w-full h-10 px-3 text-[16px] md:text-[13.5px] tabular-mono border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              <div>
                <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                  Full Name
                </label>
                <input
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
