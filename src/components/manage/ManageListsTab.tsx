"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Check, Pencil, X } from "lucide-react";
import { sortStudentsByRoll } from "@/lib/attendance-math";
import {
  reorderMasterItems,
  setMasterItemArchived,
  upsertClass,
  upsertPeriod,
  upsertSemester,
  upsertSubject,
} from "@/lib/db";
import type {
  ClassRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
} from "@/lib/types";
import { ArchiveIcon } from "../Icons";
import { InlineFilterStrip, InlineSelectSlot } from "../InlineFilterStrip";

type ListCategory = "semesters" | "classes" | "subjects" | "periods";

interface ManageListsTabProps {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  periods: PeriodRecord[];
  students: StudentRecord[];
  facultyName: string;
  onFeedback: (msg: string, isError?: boolean) => void;
}

export function ManageListsTab({
  semesters,
  classes,
  subjects,
  periods,
  students,
  facultyName,
  onFeedback,
}: ManageListsTabProps) {
  const [category, setCategory] = useState<ListCategory>("subjects");
  const [classSemFilter, setClassSemFilter] = useState<string>("");
  const [subjectSemFilter, setSubjectSemFilter] = useState<string>("ALL");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);

  // Form fields
  const [itemName, setItemName] = useState("");
  const [itemCodeOrTime, setItemCodeOrTime] = useState("");
  const [itemSemId, setItemSemId] = useState("");
  const [itemClassId, setItemClassId] = useState("");
  const [isElective, setIsElective] = useState(false);
  const [electiveStudentIds, setElectiveStudentIds] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const semMap = useMemo(
    () => new Map(semesters.map((s) => [s.id, s.name])),
    [semesters]
  );
  const clsMap = useMemo(
    () => new Map(classes.map((c) => [c.id, c])),
    [classes]
  );

  const effectiveClassSemFilter = useMemo(() => {
    if (classSemFilter === "ALL") return "ALL";
    if (semesters.some((s) => s.id === classSemFilter)) return classSemFilter;
    return semesters[0]?.id ?? "ALL";
  }, [classSemFilter, semesters]);

  const activeItems = useMemo(() => {
    if (category === "semesters") return semesters;
    if (category === "classes") {
      return effectiveClassSemFilter === "ALL"
        ? classes
        : classes.filter((c) => c.semester_id === effectiveClassSemFilter);
    }
    if (category === "subjects") {
      return subjectSemFilter === "ALL"
        ? subjects
        : subjects.filter((s) => s.semester_id === subjectSemFilter);
    }
    return periods;
  }, [category, semesters, classes, subjects, periods, effectiveClassSemFilter, subjectSemFilter]);

  const effectiveFormSemId = useMemo(() => {
    if (semesters.some((s) => s.id === itemSemId)) return itemSemId;
    return semesters[0]?.id ?? "";
  }, [semesters, itemSemId]);

  const classesForFormSem = useMemo(
    () => classes.filter((c) => c.semester_id === effectiveFormSemId),
    [classes, effectiveFormSemId]
  );

  const effectiveFormClassId = useMemo(() => {
    if (classesForFormSem.some((c) => c.id === itemClassId)) return itemClassId;
    return classesForFormSem[0]?.id ?? classes[0]?.id ?? "";
  }, [classesForFormSem, classes, itemClassId]);

  const studentsInFormClass = useMemo(() => {
    return sortStudentsByRoll(
      students.filter((s) => !s.is_archived && s.class_id === effectiveFormClassId)
    );
  }, [students, effectiveFormClassId]);

  const openCreateModal = () => {
    setEditingId(undefined);
    setItemName("");
    setItemCodeOrTime("");
    const defaultSemId =
      category === "classes" && effectiveClassSemFilter !== "ALL"
        ? effectiveClassSemFilter
        : category === "subjects" && subjectSemFilter !== "ALL"
          ? subjectSemFilter
          : semesters[0]?.id ?? "";
    const defaultClass =
      classes.find((c) => c.semester_id === defaultSemId) ?? classes[0];
    setItemSemId(defaultSemId);
    setItemClassId(defaultClass?.id ?? "");
    setIsElective(false);
    setElectiveStudentIds([]);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (id: string) => {
    setEditingId(id);
    setFormError(null);
    if (category === "semesters") {
      const found = semesters.find((s) => s.id === id);
      if (!found) return;
      setItemName(found.name);
    } else if (category === "classes") {
      const found = classes.find((c) => c.id === id);
      if (!found) return;
      setItemName(found.name);
      setItemSemId(found.semester_id);
    } else if (category === "subjects") {
      const found = subjects.find((s) => s.id === id);
      if (!found) return;
      setItemName(found.name);
      setItemCodeOrTime(found.code);
      setItemSemId(found.semester_id);
      setItemClassId(found.class_id);
      setIsElective(found.is_elective);
      setElectiveStudentIds(found.elective_student_ids);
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
        const semId = itemSemId || semesters[0]?.id;
        if (!semId) throw new Error("Create a Semester first.");
        await upsertClass({
          id: editingId,
          semester_id: semId,
          name: itemName,
          faculty_name: facultyName,
        });
      } else if (category === "subjects") {
        const cls = clsMap.get(effectiveFormClassId);
        if (!cls) throw new Error("Create a Class first.");
        await upsertSubject({
          id: editingId,
          semester_id: cls.semester_id,
          class_id: cls.id,
          name: itemName,
          code: itemCodeOrTime,
          is_elective: isElective,
          elective_student_ids: electiveStudentIds,
          faculty_name: facultyName,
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
    const ids = activeItems.map((item) => item.id);
    const swapIdx = index + dir;
    if (swapIdx < 0 || swapIdx >= ids.length) return;
    const currentId = ids[index];
    const targetId = ids[swapIdx];
    if (!currentId || !targetId) return;
    ids[index] = targetId;
    ids[swapIdx] = currentId;
    await reorderMasterItems(category, ids, facultyName);
  };

  const handleArchive = async (id: string, name: string) => {
    await setMasterItemArchived(category, id, true, facultyName);
    onFeedback(`Archived "${name}". Restore anytime from the Archived tab.`);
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
          : "Period";

  return (
    <div className="flex-1 flex flex-col">
      <InlineFilterStrip>
        <InlineSelectSlot
          label="List Type"
          value={category}
          options={[
            { value: "semesters", label: `Semesters (${semesters.length})` },
            { value: "classes", label: `Classes (${classes.length})` },
            { value: "subjects", label: `Subjects (${subjects.length})` },
            { value: "periods", label: `Periods (${periods.length})` },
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
          <InlineSelectSlot
            label="Semester"
            value={subjectSemFilter}
            options={[
              { value: "ALL", label: "All Sems" },
              ...semesters.map((s) => ({ value: s.id, label: s.name })),
            ]}
            onChange={(val) => setSubjectSemFilter(val)}
          />
        )}
      </InlineFilterStrip>

      {category === "periods" && (
        <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11.5px] text-[#475569] leading-[1.4]">
          Shared across all signed-in faculty when Cloud Sync is connected. Adding a period or changing timings updates every device.
        </div>
      )}

      <div className="flex-1 bg-white">
        {activeItems.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-[14px] font-semibold text-[#1A2233]">
              No active {category} configured.
            </p>
            <p className="text-[12.5px] text-[#64748B] mt-1">
              Tap + Add Item below to add one.
            </p>
          </div>
        ) : (
          <div>
            {activeItems.map((item, idx) => {
              let subline = `Order #${idx + 1}`;
              if (category === "classes") {
                const c = item as ClassRecord;
                subline = semMap.get(c.semester_id) ?? "Semester";
              } else if (category === "subjects") {
                const s = item as SubjectRecord;
                const clsName = clsMap.get(s.class_id)?.name ?? "Class";
                subline = [
                  s.code || null,
                  clsName,
                  s.is_elective
                    ? `Elective (${s.elective_student_ids.length} enrolled)`
                    : "Core",
                ]
                  .filter(Boolean)
                  .join(" • ");
              } else if (category === "periods") {
                const p = item as PeriodRecord;
                subline = p.time_label || `Slot ${idx + 1}`;
              }

              return (
                <div
                  key={item.id}
                  className="register-row px-4 py-3 hairline-b flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-semibold text-[#1A2233] leading-[1.3] truncate">
                      {item.name}
                    </div>
                    <div className="text-[12px] text-[#64748B] mt-0.5 truncate">
                      {subline}
                    </div>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMove(idx, -1)}
                      aria-label={`Move ${item.name} up`}
                      className="w-9 h-9 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#103778] disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === activeItems.length - 1}
                      onClick={() => handleMove(idx, 1)}
                      aria-label={`Move ${item.name} down`}
                      className="w-9 h-9 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#103778] disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(item.id)}
                      aria-label={`Edit ${item.name}`}
                      className="w-9 h-9 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#103778] cursor-pointer"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleArchive(item.id, item.name)}
                      aria-label={`Archive ${item.name}`}
                      className="w-9 h-9 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#E14C4C] cursor-pointer"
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
          + ADD ITEM ({categorySingular.toUpperCase()})
        </button>
      </div>

      {/* Add / Edit List Item Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="list-item-modal-title"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="modal-panel w-full sm:max-w-[440px] max-h-[90dvh] flex flex-col"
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
                onClick={() => setModalOpen(false)}
                aria-label="Close modal"
                className="w-9 h-9 inline-flex items-center justify-center text-[#475569] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4 overflow-y-auto space-y-3">
              {category === "classes" && (
                <div>
                  <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                    Semester
                  </label>
                  <select
                    value={itemSemId || semesters[0]?.id || ""}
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
              )}

              {category === "subjects" && (
                <>
                  <div>
                    <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                      Semester
                    </label>
                    <select
                      value={effectiveFormSemId}
                      onChange={(e) => {
                        const nextSemId = e.target.value;
                        setItemSemId(nextSemId);
                        const firstCls = classes.find((c) => c.semester_id === nextSemId);
                        setItemClassId(firstCls?.id ?? "");
                        setElectiveStudentIds([]);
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
                    <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                      Class
                    </label>
                    <select
                      value={effectiveFormClassId}
                      onChange={(e) => {
                        setItemClassId(e.target.value);
                        setElectiveStudentIds([]);
                      }}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                    >
                      {classesForFormSem.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              <div>
                <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                  {categorySingular} Name
                </label>
                <input
                  type="text"
                  required
                  value={itemName}
                  onChange={(e) => setItemName(e.target.value)}
                  placeholder={
                    category === "semesters"
                      ? "e.g. Sem IV"
                      : category === "classes"
                        ? "e.g. B.A Sem III"
                        : category === "subjects"
                          ? "e.g. Microeconomics"
                          : "e.g. P6"
                  }
                  className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              {(category === "subjects" || category === "periods") && (
                <div>
                  <label className="block text-[12px] font-semibold text-[#475569] mb-1">
                    {category === "subjects" ? "Paper Code (Optional)" : "Timing (Optional)"}
                  </label>
                  <input
                    type="text"
                    value={itemCodeOrTime}
                    onChange={(e) => setItemCodeOrTime(e.target.value)}
                    placeholder={
                      category === "subjects" ? "e.g. ECO-301" : "e.g. 15:00–15:50"
                    }
                    className="w-full h-10 px-3 text-[16px] md:text-[13.5px] tabular-mono border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                  />
                </div>
              )}

              {category === "subjects" && (
                <div className="pt-1">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={isElective}
                      onChange={(e) => setIsElective(e.target.checked)}
                      className="w-4 h-4 accent-[#103778]"
                    />
                    <span className="text-[13px] font-semibold text-[#1A2233]">
                      Elective / Custom Student Subset
                    </span>
                  </label>
                  <p className="text-[11.5px] text-[#64748B] mt-0.5 ml-6">
                    Only checked students appear in Roll Call & Subject-wise stats.
                  </p>

                  {isElective && (
                    <div className="mt-2.5 border border-[#E5E9F0] rounded-[4px] overflow-hidden">
                      <div className="px-3 py-1.5 bg-[#F6F8FB] hairline-b flex items-center justify-between text-[11.5px] font-semibold text-[#475569]">
                        <span>
                          Enrolled Students ({electiveStudentIds.length}/
                          {studentsInFormClass.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setElectiveStudentIds(
                              electiveStudentIds.length === studentsInFormClass.length
                                ? []
                                : studentsInFormClass.map((s) => s.id)
                            )
                          }
                          className="text-[#103778] cursor-pointer"
                        >
                          {electiveStudentIds.length === studentsInFormClass.length
                            ? "Clear All"
                            : "Select All"}
                        </button>
                      </div>
                      <div className="max-h-[160px] overflow-y-auto divide-y divide-[#E5E9F0]">
                        {studentsInFormClass.length === 0 ? (
                          <div className="px-3 py-3 text-[12px] text-[#64748B]">
                            No active students in this class yet.
                          </div>
                        ) : (
                          studentsInFormClass.map((stu) => {
                            const checked = electiveStudentIds.includes(stu.id);
                            return (
                              <button
                                key={stu.id}
                                type="button"
                                onClick={() => toggleElectiveStudent(stu.id)}
                                className="w-full px-3 py-2 flex items-center justify-between text-left hover:bg-[#F8FAFC] cursor-pointer"
                              >
                                <span className="text-[12.5px] text-[#1A2233] truncate">
                                  <span className="tabular-mono text-[#64748B] mr-2">
                                    {stu.roll_no}
                                  </span>
                                  {stu.name}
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
              )}

              {formError && (
                <p className="text-[12px] font-medium text-[#E14C4C]">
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
                  disabled={saving}
                  className="flex-1 h-10 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[13px] font-bold cursor-pointer disabled:opacity-50"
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
