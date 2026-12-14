"use client";

import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { parseBulkCsvStudents } from "@/lib/attendance-math";
import { bulkImportStudents } from "@/lib/db";
import type { ClassRecord, SemesterRecord, StudentRecord } from "@/lib/types";
import { BulkCsvIcon } from "../Icons";

interface BulkCsvModalProps {
  open: boolean;
  onClose: () => void;
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  students: StudentRecord[];
  defaultClassId: string;
  facultyName: string;
  onImported: (count: number, className: string) => void;
}

export function BulkCsvModal({
  open,
  onClose,
  semesters,
  classes,
  students,
  defaultClassId,
  facultyName,
  onImported,
}: BulkCsvModalProps) {
  const [targetClassId, setTargetClassId] = useState<string>(defaultClassId);
  const [rawText, setRawText] = useState("");
  const [importing, setImporting] = useState(false);

  const effectiveClassId = useMemo(() => {
    if (classes.some((c) => c.id === targetClassId)) return targetClassId;
    if (classes.some((c) => c.id === defaultClassId)) return defaultClassId;
    return classes[0]?.id ?? "";
  }, [classes, targetClassId, defaultClassId]);

  const classStudents = useMemo(
    () => students.filter((s) => s.class_id === effectiveClassId),
    [students, effectiveClassId]
  );

  const parsedRows = useMemo(
    () => parseBulkCsvStudents(rawText, classStudents),
    [rawText, classStudents]
  );

  const validRows = useMemo(
    () => parsedRows.filter((r) => r.status === "valid"),
    [parsedRows]
  );

  if (!open) return null;

  const semMap = new Map(semesters.map((s) => [s.id, s.name]));
  const selectedClass = classes.find((c) => c.id === effectiveClassId);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setRawText(text);
    e.target.value = "";
  };

  const handleImport = async () => {
    if (!effectiveClassId || validRows.length === 0) return;
    setImporting(true);
    try {
      const added = await bulkImportStudents({
        class_id: effectiveClassId,
        rows: validRows.map((r) => ({ roll_no: r.roll_no, name: r.name })),
        faculty_name: facultyName,
      });
      setRawText("");
      onImported(added.length, selectedClass?.name ?? "Class");
      onClose();
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-csv-title"
      onClick={onClose}
    >
      <div
        className="modal-panel w-full sm:max-w-[520px] max-h-[90dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 hairline-b flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <BulkCsvIcon duotone className="w-5 h-5 text-[#103778] shrink-0" />
            <div className="min-w-0">
              <h2 id="bulk-csv-title" className="text-[15px] font-bold text-[#1A2233]">
                Bulk Paste / CSV Student Import
              </h2>
              <p className="text-[12px] text-[#64748B] mt-0.5">
                One student per line: <span className="tabular-mono">Roll No, Full Name</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-9 h-9 inline-flex items-center justify-center text-[#475569] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-3">
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                Target Class
              </label>
              <select
                value={effectiveClassId}
                onChange={(e) => setTargetClassId(e.target.value)}
                className="w-full h-10 px-2.5 text-[16px] md:text-[13px] font-semibold border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
              >
                {classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.name} ({semMap.get(cls.semester_id) ?? ""})
                  </option>
                ))}
              </select>
            </div>

            <div className="pt-4">
              <label className="utility-chip cursor-pointer">
                <BulkCsvIcon duotone className="w-[15px] h-[15px] text-[#103778]" />
                <span>CSV File</span>
                <input
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
              Paste Rows
            </label>
            <textarea
              rows={5}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={"112A011, Priya Sharma\n112A012, Tenzin Wangchuk\n112A013, Lobsang Dorjee"}
              className="w-full p-2.5 text-[16px] md:text-[12.5px] tabular-mono border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
            />
          </div>

          {parsedRows.length > 0 && (
            <div className="border border-[#E5E9F0] rounded-[4px] overflow-hidden">
              <div className="px-3 py-1.5 bg-[#F6F8FB] hairline-b flex items-center justify-between text-[11.5px] font-semibold text-[#475569]">
                <span>Preview ({parsedRows.length} lines)</span>
                <span className="text-[#1E7E57] tabular-mono">
                  {validRows.length} ready to import
                </span>
              </div>
              <div className="max-h-[170px] overflow-y-auto divide-y divide-[#E5E9F0]">
                {parsedRows.map((row) => (
                  <div
                    key={`${row.lineNumber}-${row.roll_no}`}
                    className="px-3 py-1.5 flex items-center justify-between gap-2 text-[12px]"
                  >
                    <div className="min-w-0 truncate">
                      <span className="tabular-mono font-semibold text-[#1A2233] mr-2">
                        {row.roll_no || "—"}
                      </span>
                      <span className="text-[#475569]">{row.name || "—"}</span>
                    </div>
                    <span
                      className="text-[11px] font-semibold shrink-0"
                      style={{
                        color:
                          row.status === "valid"
                            ? "#1E7E57"
                            : row.status === "duplicate_batch"
                              ? "#B45309"
                              : "#C93636",
                      }}
                    >
                      {row.status === "valid"
                        ? "Valid"
                        : row.status === "duplicate_existing"
                          ? "Exists"
                          : row.status === "duplicate_batch"
                            ? "Duplicate"
                            : "Invalid"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4 hairline-t flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-[44px] px-4 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={importing || validRows.length === 0 || !effectiveClassId}
            onClick={handleImport}
            className="btn-navy-cta flex-1 h-[44px]"
          >
            {importing
              ? "Importing..."
              : `IMPORT ${validRows.length} ${validRows.length === 1 ? "STUDENT" : "STUDENTS"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
