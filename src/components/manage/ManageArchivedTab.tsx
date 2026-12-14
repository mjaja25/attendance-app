"use client";

import { RotateCcw } from "lucide-react";
import { formatTimeStampShort } from "@/lib/date-utils";
import { setMasterItemArchived, setStudentArchived } from "@/lib/db";
import type {
  ClassRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
} from "@/lib/types";
import { ArchiveIcon } from "../Icons";

interface ManageArchivedTabProps {
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  subjects: SubjectRecord[];
  periods: PeriodRecord[];
  students: StudentRecord[];
  facultyName: string;
  onFeedback: (msg: string, isError?: boolean) => void;
}

export function ManageArchivedTab({
  semesters,
  classes,
  subjects,
  periods,
  students,
  facultyName,
  onFeedback,
}: ManageArchivedTabProps) {
  const archivedStudents = students.filter((s) => s.is_archived);
  const archivedSubjects = subjects.filter((s) => s.is_archived);
  const archivedClasses = classes.filter((c) => c.is_archived);
  const archivedSemesters = semesters.filter((s) => s.is_archived);
  const archivedPeriods = periods.filter((p) => p.is_archived);

  const totalCount =
    archivedStudents.length +
    archivedSubjects.length +
    archivedClasses.length +
    archivedSemesters.length +
    archivedPeriods.length;

  const classMap = new Map(classes.map((c) => [c.id, c.name]));

  const handleRestoreStudent = async (stu: StudentRecord) => {
    try {
      await setStudentArchived(stu.id, false, facultyName);
      onFeedback(`Restored ${stu.roll_no} — ${stu.name}.`);
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : "Could not restore student.",
        true
      );
    }
  };

  const handleRestoreList = async (
    table: "semesters" | "classes" | "subjects" | "periods",
    id: string,
    label: string
  ) => {
    await setMasterItemArchived(table, id, false, facultyName);
    onFeedback(`Restored "${label}".`);
  };

  if (totalCount === 0) {
    return (
      <div className="flex-1 bg-white px-4 py-12 text-center">
        <ArchiveIcon duotone className="w-7 h-7 text-[#103778] mx-auto mb-2.5" />
        <p className="text-[14px] font-semibold text-[#1A2233]">
          Recently Archived is empty.
        </p>
        <p className="text-[12.5px] text-[#64748B] mt-1">
          Soft-archived students, subjects, classes, semesters, and periods appear here for 1-tap restore. Historical monthly reports always retain archived students automatically.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 bg-white divide-y divide-[#E5E9F0]">
      {archivedStudents.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Students ({archivedStudents.length})
          </div>
          {archivedStudents.map((stu) => (
            <div
              key={stu.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {stu.name}
                </div>
                <div className="text-[12px] text-[#64748B] tabular-mono truncate">
                  {stu.roll_no} • {classMap.get(stu.class_id) ?? "Class"} •{" "}
                  <span className="font-sans">
                    Archived by {stu.updated_by} {formatTimeStampShort(stu.updated_at)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreStudent(stu)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {archivedSubjects.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Subjects ({archivedSubjects.length})
          </div>
          {archivedSubjects.map((subj) => (
            <div
              key={subj.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {subj.name}
                </div>
                <div className="text-[12px] text-[#64748B]">
                  {subj.code ? `${subj.code} • ` : ""}
                  Archived by {subj.updated_by}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreList("subjects", subj.id, subj.name)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {archivedClasses.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Classes ({archivedClasses.length})
          </div>
          {archivedClasses.map((cls) => (
            <div
              key={cls.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {cls.name}
                </div>
                <div className="text-[12px] text-[#64748B]">
                  Archived by {cls.updated_by}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreList("classes", cls.id, cls.name)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {archivedSemesters.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Semesters ({archivedSemesters.length})
          </div>
          {archivedSemesters.map((sem) => (
            <div
              key={sem.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {sem.name}
                </div>
                <div className="text-[12px] text-[#64748B]">
                  Archived by {sem.updated_by}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreList("semesters", sem.id, sem.name)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {archivedPeriods.length > 0 && (
        <section>
          <div className="px-4 py-2 bg-[#F6F8FB] hairline-b text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Archived Periods ({archivedPeriods.length})
          </div>
          {archivedPeriods.map((per) => (
            <div
              key={per.id}
              className="px-4 py-3 hairline-b flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-[#1A2233] truncate">
                  {per.name}
                </div>
                <div className="text-[12px] text-[#64748B]">
                  {per.time_label ? `${per.time_label} • ` : ""}
                  Archived by {per.updated_by}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRestoreList("periods", per.id, per.name)}
                className="utility-chip shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#103778]" />
                <span>Restore</span>
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
