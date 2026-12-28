"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, AlertTriangle, Download, FileSpreadsheet, Loader2, Upload, X } from "lucide-react";
import { bulkImportStudents } from "@/lib/db";
import {
  ExcelImportError,
  columnIndexToExcelLetter,
  detectSheetMapping,
  downloadStudentImportTemplate,
  formatFileSize,
  parseExcelFile,
  validateExcelStudentRows,
  type ParsedExcelSheet,
  type ParsedExcelWorkbook,
} from "@/lib/excel-import";
import type { ClassRecord, SemesterRecord, StudentRecord } from "@/lib/types";
import { ImportExcelIcon } from "../Icons";
import { useModalA11y } from "../useModalA11y";

interface ImportExcelModalProps {
  open: boolean;
  onClose: () => void;
  semesters: SemesterRecord[];
  classes: ClassRecord[];
  students: StudentRecord[];
  defaultClassId: string;
  facultyName: string;
  onImported: (count: number, className: string, skippedCount?: number) => void;
}

type PreviewFilter = "all" | "valid" | "issues";
const PREVIEW_PAGE_SIZE = 200;

function formatColumnSample(sheet: ParsedExcelSheet, colIdx: number, headerRowNumber: number | null): string {
  const letter = columnIndexToExcelLetter(colIdx);
  if (headerRowNumber !== null) {
    const headerRow = sheet.rows.find((r) => r.excelRowNumber === headerRowNumber);
    const label = headerRow?.cells[colIdx]?.text?.trim();
    if (label) {
      const clipped = label.length > 26 ? `${label.slice(0, 25)}…` : label;
      return `Col ${letter} — ${clipped}`;
    }
  }
  const firstVal = sheet.rows.find((r) => (r.cells[colIdx]?.text ?? "").trim().length > 0)?.cells[colIdx]?.text?.trim();
  if (firstVal) {
    const clipped = firstVal.length > 22 ? `${firstVal.slice(0, 21)}…` : firstVal;
    return `Col ${letter} (e.g. ${clipped})`;
  }
  return `Col ${letter} (empty)`;
}

export function hasDraggedFiles(
  dataTransfer: Pick<DataTransfer, "types"> | null | undefined
): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes("Files");
}

function formatRowPreview(cells: ReadonlyArray<{ text: string }>): string {
  const preview = cells
    .map((c) => c.text.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" | ");
  if (!preview) return "(blank)";
  return preview.length > 34 ? `${preview.slice(0, 33)}…` : preview;
}

export function ImportExcelModal({
  open,
  onClose,
  semesters,
  classes,
  students,
  defaultClassId,
  facultyName,
  onImported,
}: ImportExcelModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modalPanelRef = useRef<HTMLDivElement>(null);
  const parseRequestIdRef = useRef(0);
  const wasOpenRef = useRef(false);

  const [targetClassId, setTargetClassId] = useState<string>(defaultClassId);
  const [workbook, setWorkbook] = useState<ParsedExcelWorkbook | null>(null);
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(0);
  const [sheetIndex, setSheetIndex] = useState<number>(0);
  const [headerRowNumber, setHeaderRowNumber] = useState<number | null>(null);
  const [rollColIndex, setRollColIndex] = useState<number>(-1);
  const [nameColIndex, setNameColIndex] = useState<number>(-1);
  const [mappingConfidence, setMappingConfidence] = useState<"high" | "medium" | "low">("high");

  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>("all");
  const [visiblePreviewCount, setVisiblePreviewCount] = useState<number>(PREVIEW_PAGE_SIZE);

  const effectiveClassId = useMemo(() => {
    if (classes.some((c) => c.id === targetClassId)) return targetClassId;
    if (classes.some((c) => c.id === defaultClassId)) return defaultClassId;
    return classes[0]?.id ?? "";
  }, [classes, targetClassId, defaultClassId]);

  const activeSheet = useMemo<ParsedExcelSheet | null>(() => {
    if (!workbook) return null;
    return workbook.sheets[sheetIndex] ?? workbook.sheets[workbook.defaultSheetIndex] ?? null;
  }, [workbook, sheetIndex]);

  const classStudents = useMemo(
    () => students.filter((s) => s.class_id === effectiveClassId),
    [students, effectiveClassId]
  );

  const hasMappingError = useMemo(() => {
    if (!activeSheet) return false;
    if (activeSheet.columnCount < 2) return true;
    if (rollColIndex < 0 || nameColIndex < 0) return true;
    return rollColIndex === nameColIndex;
  }, [activeSheet, rollColIndex, nameColIndex]);

  const validation = useMemo(() => {
    if (!activeSheet || hasMappingError) {
      return {
        rows: [],
        summary: {
          total: 0,
          valid: 0,
          duplicateExisting: 0,
          duplicateBatch: 0,
          invalid: 0,
        },
      };
    }
    return validateExcelStudentRows({
      sheet: activeSheet,
      headerRowNumber,
      rollColIndex,
      nameColIndex,
      existingActiveStudentsInClass: classStudents,
    });
  }, [activeSheet, hasMappingError, headerRowNumber, rollColIndex, nameColIndex, classStudents]);

  const validRows = useMemo(
    () => validation.rows.filter((r) => r.status === "valid"),
    [validation.rows]
  );

  const issueCount =
    validation.summary.duplicateExisting +
    validation.summary.duplicateBatch +
    validation.summary.invalid;

  const filteredPreviewRows = useMemo(() => {
    if (previewFilter === "valid") return validation.rows.filter((r) => r.status === "valid");
    if (previewFilter === "issues") return validation.rows.filter((r) => r.status !== "valid");
    return validation.rows;
  }, [validation.rows, previewFilter]);

  const renderedPreviewRows = useMemo(
    () => filteredPreviewRows.slice(0, visiblePreviewCount),
    [filteredPreviewRows, visiblePreviewCount]
  );

  const resetFileState = useCallback(() => {
    parseRequestIdRef.current++;
    setWorkbook(null);
    setFileSizeBytes(0);
    setSheetIndex(0);
    setHeaderRowNumber(null);
    setRollColIndex(-1);
    setNameColIndex(-1);
    setMappingConfidence("high");
    setParsing(false);
    setFileError(null);
    setImportError(null);
    setPreviewFilter("all");
    setVisiblePreviewCount(PREVIEW_PAGE_SIZE);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const handleClose = useCallback(() => {
    if (importing) return;
    parseRequestIdRef.current++;
    setParsing(false);
    setIsDragging(false);
    onClose();
  }, [importing, onClose]);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    setTargetClassId(defaultClassId);
    setIsDragging(false);
    resetFileState();
  }, [open, defaultClassId, resetFileState]);

  useModalA11y({
    open,
    onClose: handleClose,
    containerRef: modalPanelRef,
    disabled: importing,
  });

  if (!open) return null;

  const semMap = new Map(semesters.map((s) => [s.id, s.name]));
  const selectedClass = classes.find((c) => c.id === effectiveClassId);

  const applySheetMapping = (sheet: ParsedExcelSheet) => {
    const detected = detectSheetMapping(sheet);
    setHeaderRowNumber(detected.headerRowNumber);
    setRollColIndex(detected.rollColIndex);
    setNameColIndex(detected.nameColIndex);
    setMappingConfidence(detected.confidence);
    setPreviewFilter("all");
    setVisiblePreviewCount(PREVIEW_PAGE_SIZE);
  };

  const processFile = async (file: File) => {
    const reqId = ++parseRequestIdRef.current;
    setParsing(true);
    setFileError(null);
    setImportError(null);

    try {
      const parsed = await parseExcelFile(file);
      if (parseRequestIdRef.current !== reqId) return;

      const defaultSheet = parsed.sheets[parsed.defaultSheetIndex];
      setWorkbook(parsed);
      setFileSizeBytes(file.size);
      setSheetIndex(parsed.defaultSheetIndex);
      if (defaultSheet) {
        applySheetMapping(defaultSheet);
      }
    } catch (err) {
      if (parseRequestIdRef.current !== reqId) return;
      setWorkbook(null);
      setFileSizeBytes(0);
      setSheetIndex(0);
      setHeaderRowNumber(null);
      setRollColIndex(-1);
      setNameColIndex(-1);
      setMappingConfidence("high");
      if (err instanceof ExcelImportError) {
        setFileError(err.message);
      } else {
        setFileError(
          "Could not read the selected Excel file. Please verify it is a valid .xlsx or .xls file and try again."
        );
      }
    } finally {
      if (parseRequestIdRef.current === reqId) {
        setParsing(false);
      }
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await processFile(file);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const canAcceptFiles =
      !parsing && !importing && hasDraggedFiles(e.dataTransfer);
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = canAcceptFiles ? "copy" : "none";
    }
    setIsDragging(canAcceptFiles);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const canAcceptFiles =
      !parsing && !importing && hasDraggedFiles(e.dataTransfer);
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = canAcceptFiles ? "copy" : "none";
    }
    setIsDragging(canAcceptFiles);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (
      typeof Node !== "undefined" &&
      e.relatedTarget instanceof Node &&
      e.currentTarget.contains(e.relatedTarget)
    ) {
      return;
    }
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (parsing || importing) return;
    const types = e.dataTransfer?.types;
    if (types && types.length > 0 && !hasDraggedFiles(e.dataTransfer)) return;
    const items = e.dataTransfer?.items;
    if (items && items.length === 1) {
      const firstItem = items[0];
      if (firstItem && typeof firstItem.webkitGetAsEntry === "function") {
        try {
          if (firstItem.webkitGetAsEntry()?.isDirectory) {
            setFileError(
              "Folders cannot be imported. Please drop a single Excel file (.xlsx or .xls)."
            );
            return;
          }
        } catch {
          // Ignore non-standard DataTransferItem implementations.
        }
      }
    }
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    if (files.length > 1) {
      setFileError("Please drop one Excel file (.xlsx or .xls) at a time.");
      return;
    }
    const file = files[0];
    if (file) {
      await processFile(file);
    }
  };

  const handleSheetChange = (nextIdx: number) => {
    if (!workbook) return;
    const nextSheet = workbook.sheets[nextIdx];
    if (!nextSheet) return;
    setSheetIndex(nextIdx);
    setImportError(null);
    applySheetMapping(nextSheet);
  };

  const handleDownloadTemplate = async () => {
    if (downloadingTemplate) return;
    setDownloadingTemplate(true);
    setFileError(null);
    try {
      await downloadStudentImportTemplate();
    } catch (err) {
      setFileError(
        err instanceof Error
          ? err.message
          : "Could not generate the sample Excel template."
      );
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const handleImport = async () => {
    if (parsing || importing) return;
    if (!effectiveClassId || !selectedClass) {
      setImportError("Please select a valid target class before importing.");
      return;
    }
    if (hasMappingError) {
      setImportError("Please select two different columns for Roll No and Student Name.");
      return;
    }
    if (validRows.length === 0) {
      setImportError("There are no valid new students ready to import.");
      return;
    }

    setImporting(true);
    setImportError(null);
    try {
      const added = await bulkImportStudents({
        class_id: effectiveClassId,
        rows: validRows.map((r) => ({ roll_no: r.roll_no, name: r.name })),
        faculty_name: facultyName,
      });

      if (added.length === 0) {
        setImportError(
          "No students were imported because those roll numbers already exist in the selected class. Please refresh and check the roster."
        );
        return;
      }

      const skipped = Math.max(0, validRows.length - added.length);
      resetFileState();
      onImported(added.length, selectedClass.name, skipped);
      onClose();
    } catch (err) {
      setImportError(
        err instanceof Error
          ? `Failed to save imported students: ${err.message}`
          : "Failed to save imported students to local storage. Please try again."
      );
    } finally {
      setImporting(false);
    }
  };

  const headerRowOptions = activeSheet ? activeSheet.rows.slice(0, 20) : [];
  const columnIndices = activeSheet
    ? Array.from({ length: activeSheet.columnCount }, (_, i) => i)
    : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-excel-title"
      onClick={handleClose}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div
        ref={modalPanelRef}
        className="modal-panel w-full sm:max-w-[560px] max-h-[92dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 hairline-b flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ImportExcelIcon duotone className="w-5 h-5 text-[#103778] shrink-0" />
            <div className="min-w-0">
              <h2 id="import-excel-title" className="text-[15px] font-bold text-[#1A2233]">
                Import Students from Excel
              </h2>
              <p className="text-[12px] text-[#64748B] mt-0.5">
                Supports Microsoft Excel <span className="tabular-mono">.xlsx</span> and{" "}
                <span className="tabular-mono">.xls</span> files
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={handleClose}
            aria-label="Close modal"
            className="w-10 h-10 inline-flex items-center justify-center text-[#475569] cursor-pointer disabled:opacity-50 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto space-y-3 min-h-0">
          {/* Target Class */}
          <div>
            <label
              htmlFor="import-excel-class"
              className="block text-[11px] font-semibold text-[#64748B] uppercase tracking-[0.04em] mb-1"
            >
              Target Class
            </label>
            <select
              id="import-excel-class"
              value={effectiveClassId}
              disabled={importing}
              onChange={(e) => {
                setTargetClassId(e.target.value);
                setImportError(null);
              }}
              className="w-full h-10 px-2.5 text-[16px] md:text-[13px] font-semibold border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778] disabled:opacity-60"
            >
              {classes.length === 0 ? (
                <option value="">No classes available</option>
              ) : (
                classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.name} ({semMap.get(cls.semester_id) ?? ""})
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Hidden File Input */}
          <input
            ref={fileInputRef}
            id="import-excel-file-input"
            type="file"
            accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            onChange={handleFileInputChange}
            className="hidden"
          />

          {/* File Picker / Dropzone OR Loaded File Summary */}
          {!workbook ? (
            <div className="space-y-2">
              <div
                onClick={() => {
                  if (!parsing && !importing) fileInputRef.current?.click();
                }}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && !parsing && !importing) {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                role="button"
                tabIndex={parsing || importing ? -1 : 0}
                aria-disabled={parsing || importing}
                aria-busy={parsing}
                aria-label="Choose Excel file to import"
                className={`border border-dashed rounded-[4px] px-4 py-6 text-center cursor-pointer transition-colors duration-100 ${
                  isDragging
                    ? "border-[#103778] bg-[#EEF3FA]"
                    : "border-[#CBD5E1] bg-[#F6F8FB] hover:border-[#103778]"
                }`}
              >
                {parsing ? (
                  <div role="status" className="flex flex-col items-center gap-2 text-[#103778]">
                    <Loader2 className="w-6 h-6 animate-spin" />
                    <div className="text-[13.5px] font-semibold">Reading Excel file…</div>
                    <div className="text-[11.5px] text-[#64748B]">
                      Checking workbook format and detecting columns
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-1.5">
                    <div className="w-10 h-10 rounded-[4px] bg-white border border-[#E5E9F0] flex items-center justify-center text-[#103778]">
                      <Upload className="w-5 h-5" />
                    </div>
                    <div className="text-[13.5px] font-bold text-[#1A2233] mt-0.5">
                      Choose Excel File (.xlsx or .xls)
                    </div>
                    <div className="text-[11.5px] text-[#64748B]">
                      Tap to browse or drag &amp; drop here • Max 10 MB
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748B]">
                <span>Columns needed: Roll No &amp; Student Name</span>
                <button
                  type="button"
                  disabled={downloadingTemplate}
                  onClick={handleDownloadTemplate}
                  className="inline-flex items-center gap-1 font-semibold text-[#103778] hover:underline cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{downloadingTemplate ? "Creating…" : "Sample .xlsx"}</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`border rounded-[4px] px-3 py-2.5 flex items-center justify-between gap-2 ${
                isDragging
                  ? "border-dashed border-[#103778] bg-[#EEF3FA]"
                  : "border-[#E5E9F0] bg-[#F6F8FB]"
              }`}
              aria-busy={parsing}
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                {parsing ? (
                  <Loader2 className="w-5 h-5 text-[#103778] animate-spin shrink-0" />
                ) : (
                  <FileSpreadsheet className="w-5 h-5 text-[#103778] shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[13px] font-bold text-[#1A2233] truncate">
                      {parsing ? "Reading replacement file…" : workbook.fileName}
                    </span>
                    {!parsing && (
                      <span className="px-1.5 py-0.5 rounded-[2px] bg-white border border-[#CBD5E1] text-[10px] font-bold uppercase tabular-mono text-[#103778] shrink-0">
                        {workbook.fileFormat}
                      </span>
                    )}
                  </div>
                  <div
                    role={parsing ? "status" : undefined}
                    className="text-[11.5px] text-[#64748B] tabular-mono mt-0.5"
                  >
                    {parsing
                      ? "Checking workbook format and detecting columns"
                      : isDragging
                        ? "Drop Excel file (.xlsx or .xls) to replace"
                        : `${formatFileSize(fileSizeBytes)} • ${workbook.sheets.length} ${
                            workbook.sheets.length === 1 ? "sheet" : "sheets"
                          } • ${activeSheet?.rows.length ?? 0} non-empty rows`}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={parsing || importing}
                  onClick={() => fileInputRef.current?.click()}
                  className="utility-chip h-10 px-3 text-[11.5px] cursor-pointer disabled:opacity-50"
                >
                  Replace
                </button>
                <button
                  type="button"
                  disabled={parsing || importing}
                  onClick={resetFileState}
                  aria-label="Remove selected file"
                  className="w-10 h-10 inline-flex items-center justify-center rounded-[4px] border border-[#E5E9F0] bg-white text-[#475569] hover:text-[#C93636] cursor-pointer disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* File / Parse Error Banner */}
          {fileError && (
            <div
              role="alert"
              className="rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] px-3 py-2.5 flex items-start gap-2 text-[12.5px] text-[#C93636]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 leading-[1.4]">{fileError}</div>
            </div>
          )}

          {/* Non-fatal Workbook Warnings */}
          {workbook && workbook.warnings.length > 0 && (
            <div
              role="status"
              className="rounded-[4px] border border-[#F5D9A8] bg-[#FEF5E7] px-3 py-2 space-y-1 text-[12px] text-[#B45309]"
            >
              {workbook.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2 leading-[1.4]">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="min-w-0 flex-1">{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Sheet & Column Mapping Controls */}
          {workbook && activeSheet && (
            <div className="border border-[#E5E9F0] rounded-[4px] p-3 space-y-2.5 bg-white">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-[0.05em] text-[#475569]">
                  Sheet &amp; Column Mapping
                </span>
                {mappingConfidence !== "high" && activeSheet.columnCount >= 2 && (
                  <span className="text-[11px] font-semibold text-[#B45309]">
                    Please verify columns
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {workbook.sheets.length > 1 && (
                  <div className="min-w-0">
                    <label
                      htmlFor="import-excel-sheet"
                      className="block text-[11px] font-semibold text-[#64748B] mb-1"
                    >
                      Worksheet
                    </label>
                    <select
                      id="import-excel-sheet"
                      value={sheetIndex}
                      disabled={importing}
                      onChange={(e) => handleSheetChange(Number(e.target.value))}
                      className="w-full h-9 px-2 text-[16px] md:text-[12.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                    >
                      {workbook.sheets.map((s, idx) => (
                        <option key={`${s.name}-${idx}`} value={idx}>
                          {s.name} ({s.rows.length} rows{s.isHidden ? ", hidden" : ""})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className={workbook.sheets.length > 1 ? "min-w-0" : "min-w-0 sm:col-span-2"}>
                  <label
                    htmlFor="import-excel-header-row"
                    className="block text-[11px] font-semibold text-[#64748B] mb-1"
                  >
                    Header Row
                  </label>
                  <select
                    id="import-excel-header-row"
                    value={headerRowNumber === null ? "none" : String(headerRowNumber)}
                    disabled={importing || activeSheet.rows.length === 0}
                    onChange={(e) => {
                      const val = e.target.value;
                      setHeaderRowNumber(val === "none" ? null : Number(val));
                      setVisiblePreviewCount(PREVIEW_PAGE_SIZE);
                      setImportError(null);
                    }}
                    className="w-full h-9 px-2 text-[16px] md:text-[12.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                  >
                    <option value="none">No header row (import all rows)</option>
                    {headerRowOptions.map((row) => (
                      <option key={row.excelRowNumber} value={String(row.excelRowNumber)}>
                        Row {row.excelRowNumber} — {formatRowPreview(row.cells)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="import-excel-roll-col"
                    className="block text-[11px] font-semibold text-[#64748B] mb-1"
                  >
                    Roll No Column
                  </label>
                  <select
                    id="import-excel-roll-col"
                    value={rollColIndex}
                    disabled={importing || columnIndices.length === 0}
                    onChange={(e) => {
                      setRollColIndex(Number(e.target.value));
                      setVisiblePreviewCount(PREVIEW_PAGE_SIZE);
                      setImportError(null);
                    }}
                    className="w-full h-9 px-2 text-[16px] md:text-[12.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                  >
                    <option value={-1}>Select column…</option>
                    {columnIndices.map((idx) => (
                      <option key={idx} value={idx}>
                        {formatColumnSample(activeSheet, idx, headerRowNumber)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="import-excel-name-col"
                    className="block text-[11px] font-semibold text-[#64748B] mb-1"
                  >
                    Student Name Column
                  </label>
                  <select
                    id="import-excel-name-col"
                    value={nameColIndex}
                    disabled={importing || columnIndices.length === 0}
                    onChange={(e) => {
                      setNameColIndex(Number(e.target.value));
                      setVisiblePreviewCount(PREVIEW_PAGE_SIZE);
                      setImportError(null);
                    }}
                    className="w-full h-9 px-2 text-[16px] md:text-[12.5px] font-medium border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                  >
                    <option value={-1}>Select column…</option>
                    {columnIndices.map((idx) => (
                      <option key={idx} value={idx}>
                        {formatColumnSample(activeSheet, idx, headerRowNumber)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {activeSheet.rows.length === 0 ? (
                <div className="rounded-[4px] border border-[#F5D9A8] bg-[#FEF5E7] px-2.5 py-2 text-[12px] text-[#B45309] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>This worksheet is empty. Pick another worksheet or upload a different file.</span>
                </div>
              ) : activeSheet.columnCount < 2 ? (
                <div className="rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] px-2.5 py-2 text-[12px] text-[#C93636] flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    This worksheet only has {activeSheet.columnCount} populated column. Both a Roll
                    No column and a Student Name column are required.
                  </span>
                </div>
              ) : rollColIndex >= 0 && rollColIndex === nameColIndex ? (
                <div className="rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] px-2.5 py-2 text-[12px] text-[#C93636] flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>Roll No and Student Name must be mapped to different columns.</span>
                </div>
              ) : rollColIndex < 0 || nameColIndex < 0 ? (
                <div className="rounded-[4px] border border-[#F5D9A8] bg-[#FEF5E7] px-2.5 py-2 text-[12px] text-[#B45309] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>Select both a Roll No column and a Student Name column to preview rows.</span>
                </div>
              ) : null}
            </div>
          )}

          {/* Validation Preview Table */}
          {workbook && activeSheet && !hasMappingError && activeSheet.rows.length > 0 && (
            <div className="border border-[#E5E9F0] rounded-[4px] overflow-hidden">
              <div className="px-3 py-2 bg-[#F6F8FB] hairline-b flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-semibold tabular-mono">
                  <span className="text-[#475569]">
                    {validation.summary.total} {validation.summary.total === 1 ? "row" : "rows"}
                  </span>
                  <span className="text-[#CBD5E1]">•</span>
                  <span className="text-[#1E7E57]">{validation.summary.valid} ready</span>
                  {validation.summary.duplicateExisting > 0 && (
                    <>
                      <span className="text-[#CBD5E1]">•</span>
                      <span className="text-[#C93636]">
                        {validation.summary.duplicateExisting} exists
                      </span>
                    </>
                  )}
                  {validation.summary.duplicateBatch > 0 && (
                    <>
                      <span className="text-[#CBD5E1]">•</span>
                      <span className="text-[#B45309]">
                        {validation.summary.duplicateBatch} duplicate
                      </span>
                    </>
                  )}
                  {validation.summary.invalid > 0 && (
                    <>
                      <span className="text-[#CBD5E1]">•</span>
                      <span className="text-[#C93636]">
                        {validation.summary.invalid} invalid
                      </span>
                    </>
                  )}
                </div>

                {issueCount > 0 && (
                  <div
                    role="group"
                    aria-label="Filter preview rows"
                    className="inline-flex items-center border border-[#CBD5E1] rounded-[4px] overflow-hidden bg-white text-[11px] font-semibold"
                  >
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "valid", label: `Ready (${validation.summary.valid})` },
                        { id: "issues", label: `Issues (${issueCount})` },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={previewFilter === opt.id}
                        onClick={() => {
                          setPreviewFilter(opt.id);
                          setVisiblePreviewCount(PREVIEW_PAGE_SIZE);
                        }}
                        className={`min-h-[36px] px-2.5 py-0.5 cursor-pointer transition-colors duration-100 ${
                          previewFilter === opt.id
                            ? "bg-[#103778] text-white"
                            : "text-[#475569] hover:bg-[#F8FAFC]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {validation.summary.total === 0 ? (
                <div className="px-3 py-6 text-center text-[12.5px] text-[#64748B]">
                  No student rows found below the selected header row. Try changing{" "}
                  <span className="font-semibold text-[#1A2233]">Header Row</span> or checking the
                  column mapping.
                </div>
              ) : filteredPreviewRows.length === 0 ? (
                <div className="px-3 py-5 text-center text-[12.5px] text-[#64748B]">
                  No rows match this filter.
                </div>
              ) : (
                <>
                  <div className="max-h-[210px] overflow-y-auto divide-y divide-[#E5E9F0] bg-white">
                    {renderedPreviewRows.map((row) => {
                      const isIssue = row.status !== "valid";
                      const badgeColor =
                        row.status === "valid"
                          ? "#1E7E57"
                          : row.status === "duplicate_batch"
                            ? "#B45309"
                            : "#C93636";
                      const badgeLabel =
                        row.status === "valid"
                          ? "Ready"
                          : row.status === "duplicate_existing"
                            ? "Exists"
                            : row.status === "duplicate_batch"
                              ? "Duplicate"
                              : "Invalid";
                      return (
                        <div
                          key={`${row.lineNumber}-${row.roll_no}-${row.name}`}
                          className={`px-3 py-2 flex items-start justify-between gap-2 text-[12px] ${
                            row.status === "invalid" || row.status === "duplicate_existing"
                              ? "bg-[#FDECEC]/60"
                              : row.status === "duplicate_batch"
                                ? "bg-[#FEF5E7]/70"
                                : "bg-white"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-1.5 min-w-0">
                              <span className="tabular-mono text-[11px] text-[#64748B] shrink-0">
                                R{row.lineNumber}
                              </span>
                              <span className="tabular-mono font-semibold text-[#1A2233] max-w-[45%] truncate shrink-0">
                                {row.roll_no || "—"}
                              </span>
                              <span className="text-[#475569] min-w-0 truncate">
                                {row.name || "—"}
                              </span>
                            </div>
                            {isIssue && row.error && (
                              <div
                                className="text-[11px] mt-0.5 leading-[1.35] break-words"
                                style={{ color: badgeColor }}
                              >
                                {row.error}
                              </div>
                            )}
                          </div>
                          <span
                            className="text-[11px] font-semibold shrink-0"
                            style={{ color: badgeColor }}
                          >
                            {badgeLabel}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {filteredPreviewRows.length > renderedPreviewRows.length && (
                    <div className="px-3 py-1.5 bg-[#F6F8FB] hairline-t flex items-center justify-between gap-2 text-[11.5px] text-[#475569]">
                      <span className="tabular-mono">
                        Showing {renderedPreviewRows.length} of {filteredPreviewRows.length}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setVisiblePreviewCount((prev) => prev + PREVIEW_PAGE_SIZE)
                        }
                        className="font-semibold text-[#103778] hover:underline cursor-pointer"
                      >
                        Show {Math.min(PREVIEW_PAGE_SIZE, filteredPreviewRows.length - renderedPreviewRows.length)} more
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Save / Import Error Banner */}
          {importError && (
            <div
              role="alert"
              className="rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] px-3 py-2.5 flex items-start gap-2 text-[12.5px] text-[#C93636]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 leading-[1.4]">{importError}</div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4 hairline-t flex gap-2 shrink-0">
          <button
            type="button"
            disabled={importing}
            onClick={handleClose}
            className="h-[46px] px-4 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#475569] cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={
              parsing ||
              importing ||
              !workbook ||
              hasMappingError ||
              validRows.length === 0 ||
              !effectiveClassId
            }
            onClick={handleImport}
            className="btn-navy-cta flex-1"
          >
            {importing
              ? "IMPORTING..."
              : `IMPORT ${validRows.length} ${validRows.length === 1 ? "STUDENT" : "STUDENTS"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
