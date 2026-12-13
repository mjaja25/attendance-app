"use client";

import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Download,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import {
  clearAllDatabaseData,
  db,
  exportFullBackupJson,
  getTodayLocalDate,
  importFullBackupJson,
  seedDatabaseWithSample,
} from "@/lib/db";
import { updateInstitutionSettings } from "@/lib/settings";
import {
  getCloudAuthState,
  isSupabaseConfigured,
  syncBidirectional,
  type CloudAuthState,
} from "@/lib/sync";
import { useInstitutionSettings } from "../FacultyModal";

interface ManageCollegeTabProps {
  onFeedback: (msg: string, isError?: boolean) => void;
  onOpenAuthModal?: () => void;
}

export function ManageCollegeTab({
  onFeedback,
  onOpenAuthModal,
}: ManageCollegeTabProps) {
  const settings = useInstitutionSettings();

  const [collegeName, setCollegeName] = useState(settings.college_name);
  const [departmentName, setDepartmentName] = useState(settings.department_name);
  const [facultyName, setFacultyName] = useState(settings.faculty_name);
  const [supabaseUrl, setSupabaseUrl] = useState(settings.supabase_url);
  const [supabaseAnonKey, setSupabaseAnonKey] = useState(
    settings.supabase_anon_key
  );
  const [syncing, setSyncing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [authState, setAuthState] = useState<CloudAuthState>({
    configured: false,
    user: null,
  });

  useEffect(() => {
    void getCloudAuthState().then(setAuthState);
  }, [settings.auth_email, settings.supabase_url, settings.supabase_anon_key]);

  const pendingCount =
    useLiveQuery(
      () => db.sync_queue.where("status").anyOf(["pending", "error"]).count(),
      []
    ) ?? 0;

  const handleSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    updateInstitutionSettings({
      college_name: collegeName.trim() || "Mount Tiyi College",
      department_name: departmentName.trim() || "Department of Computer Science",
      faculty_name: facultyName.trim() || "Prof. R. Das",
      supabase_url: supabaseUrl.trim(),
      supabase_anon_key: supabaseAnonKey.trim(),
    });
    onFeedback("Institution & faculty settings saved.");
  };

  const handleRunSync = async () => {
    setSyncing(true);
    try {
      const res = await syncBidirectional();
      const nextAuth = await getCloudAuthState();
      setAuthState(nextAuth);
      onFeedback(res.message, res.failedCount > 0);
    } finally {
      setSyncing(false);
    }
  };

  const handleExportJson = async () => {
    const payload = await exportFullBackupJson();
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `attendance-backup-${getTodayLocalDate()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onFeedback("Full JSON backup downloaded.");
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = await file.text();
      await importFullBackupJson(raw);
      onFeedback("JSON backup restored cleanly.");
    } catch (err) {
      onFeedback(
        err instanceof Error ? err.message : "Invalid backup JSON file.",
        true
      );
    } finally {
      e.target.value = "";
    }
  };

  const handleResetSample = async () => {
    await seedDatabaseWithSample(db);
    onFeedback("Sample dataset restored (2 Semesters, 2 Classes, 15 Students, 5 Days).");
  };

  const handleClearAll = async () => {
    await clearAllDatabaseData(db);
    setConfirmClear(false);
    onFeedback("All sample & attendance data cleared. Ready for fresh roster setup.");
  };

  const cloudConfigured = isSupabaseConfigured();

  return (
    <div className="flex-1 bg-white divide-y divide-[#E5E9F0]">
      {/* Institution & Faculty Stamp Configuration */}
      <form onSubmit={handleSaveSettings} className="p-4 space-y-3">
        <div className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#103778]">
          Institution & PDF Signatures
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[12px] font-semibold text-[#475569] mb-1">
              College Name
            </label>
            <input
              type="text"
              value={collegeName}
              onChange={(e) => setCollegeName(e.target.value)}
              className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#475569] mb-1">
              Department Name
            </label>
            <input
              type="text"
              value={departmentName}
              onChange={(e) => setDepartmentName(e.target.value)}
              className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
            />
          </div>
        </div>

        <div>
          <label className="block text-[12px] font-semibold text-[#475569] mb-1">
            Active Faculty Display Name (Audit Stamps & PDF Signature)
          </label>
          <input
            type="text"
            value={facultyName}
            onChange={(e) => setFacultyName(e.target.value)}
            className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
          />
        </div>

        {/* Optional Supabase Sync */}
        <div className="pt-2 hairline-t">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#475569]">
              Multi-Teacher Cloud Sync & Auth (Supabase)
            </span>
            <span className="text-[11.5px] tabular-mono text-[#64748B]">
              {cloudConfigured ? `${pendingCount} queued` : "Local Offline Only"}
            </span>
          </div>

          {cloudConfigured && (
            <div className="mb-2.5 px-3 py-2 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] flex items-center justify-between gap-2 text-[12px]">
              {authState.user ? (
                <span className="inline-flex items-center gap-1.5 text-[#1A2233] font-medium truncate">
                  <ShieldCheck className="w-4 h-4 text-[#3CB381] shrink-0" />
                  <span className="truncate">
                    Signed in as <strong>{authState.user.email}</strong> (
                    {authState.user.role})
                  </span>
                </span>
              ) : (
                <span className="text-[#B45309] font-semibold">
                  Not signed in — sign in to enable cloud sync
                </span>
              )}
              {onOpenAuthModal && (
                <button
                  type="button"
                  onClick={onOpenAuthModal}
                  className="font-bold text-[#103778] hover:underline shrink-0 cursor-pointer"
                >
                  {authState.user ? "Account" : "Sign In"}
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              id="supabase-url-input"
              name="supabase_url"
              type="url"
              value={supabaseUrl}
              onChange={(e) => setSupabaseUrl(e.target.value)}
              placeholder="Supabase Project URL (optional)"
              className="w-full h-10 px-2.5 text-[16px] md:text-[12.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
            />
            <input
              id="supabase-anon-key-input"
              name="supabase_anon_key"
              type="password"
              value={supabaseAnonKey}
              onChange={(e) => setSupabaseAnonKey(e.target.value)}
              placeholder="Supabase Anon Key (optional)"
              className="w-full h-10 px-2.5 text-[16px] md:text-[12.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="submit"
            className="h-10 px-4 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[13px] font-bold cursor-pointer"
          >
            Save Settings
          </button>
          <button
            type="button"
            disabled={syncing}
            onClick={handleRunSync}
            className="h-10 px-3 rounded-[4px] border border-[#CBD5E1] bg-[#F6F8FB] text-[12.5px] font-semibold text-[#1A2233] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            <span>Sync Cloud Now</span>
          </button>
        </div>
      </form>

      {/* Local JSON Backup & Restore */}
      <div className="p-4 space-y-2.5">
        <div className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#475569]">
          Local JSON Backup & Restore
        </div>
        <p className="text-[12.5px] text-[#64748B]">
          Export all semesters, classes, subjects, students, and attendance records as a portable JSON file, or restore a previous backup offline.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={handleExportJson}
            className="h-9 px-3 rounded-[4px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[12.5px] font-semibold text-[#1A2233] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#103778]" />
            <span>Export JSON Backup</span>
          </button>

          <label className="h-9 px-3 rounded-[4px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[12.5px] font-semibold text-[#1A2233] inline-flex items-center gap-1.5 cursor-pointer">
            <Upload className="w-3.5 h-3.5 text-[#103778]" />
            <span>Import JSON Backup</span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={handleImportJson}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {/* Sample Dataset Controls */}
      <div className="p-4 space-y-2.5">
        <div className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#475569]">
          Demo Data & Device Reset
        </div>
        <p className="text-[12.5px] text-[#64748B]">
          Load the pre-seeded Indian college demo dataset (15 students, 5 days) to test reports, or clear local tables to start with a blank register.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={handleResetSample}
            className="h-9 px-3 rounded-[4px] border border-[#CBD5E1] bg-[#F6F8FB] hover:bg-[#F8FAFC] text-[12.5px] font-semibold text-[#103778] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Load Demo Data</span>
          </button>

          {!confirmClear ? (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="h-9 px-3 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] text-[12.5px] font-semibold text-[#E14C4C] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear All Local Data</span>
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleClearAll}
                className="h-9 px-3 rounded-[4px] bg-[#E14C4C] text-white text-[12.5px] font-bold cursor-pointer"
              >
                Confirm Clear All
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="h-9 px-3 rounded-[4px] border border-[#CBD5E1] bg-white text-[12.5px] font-semibold text-[#475569] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
