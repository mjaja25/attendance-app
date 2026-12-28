"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Check,
  LogOut,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
  X,
} from "lucide-react";
import {
  addSharedDepartment,
  canDeleteFaculty,
  canMutateAdminStatus,
  deleteFacultyAccount,
  fetchAdminPortalData,
  removeSharedDepartment,
  resolveProfileAccountStatus,
  updateFacultyAccount,
  type AdminFacultyProfile,
  type AdminPortalLoadResult,
  type FacultyRole,
} from "@/lib/admin";
import { buildDepartmentOptions } from "@/lib/departments";
import { signInFaculty, signOutFaculty } from "@/lib/sync";
import { AppShell } from "./AppShell";
import { useAppBootstrap } from "./useAppBootstrap";

type AdminTab = "requests" | "faculty" | "deactivated" | "departments";

type ConfirmAction =
  | { kind: "promote"; profileId: string }
  | { kind: "demote"; profileId: string; nextRole: FacultyRole }
  | { kind: "deactivate"; profileId: string }
  | { kind: "delete"; profileId: string; isPendingReject?: boolean };

function sanitizeTelHref(rawPhone: string): string | null {
  const cleaned = rawPhone.replace(/[^\d+\-() ]/g, "").replace(/\s+/g, "");
  const digits = cleaned.replace(/\D/g, "");
  if (digits.length < 3) return null;
  return `tel:${cleaned}`;
}

const ROLE_OPTIONS: Array<{ value: FacultyRole; label: string }> = [
  { value: "faculty", label: "Faculty" },
  { value: "hod", label: "HOD" },
  { value: "admin", label: "Admin" },
];

function formatShortDate(iso: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

export function AdminPortalView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParamsKey = searchParams?.toString() ?? "";
  const { swUpdateReady, applySwUpdate, refreshAuthState, applyAuthState } =
    useAppBootstrap();

  const [activeTab, setActiveTab] = useState<AdminTab>("requests");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmDeleteDeptId, setConfirmDeleteDeptId] = useState<string | null>(
    null
  );
  const [portalState, setPortalState] = useState<AdminPortalLoadResult | null>(
    null
  );
  const [feedback, setFeedback] = useState<{
    text: string;
    isError?: boolean;
  } | null>(null);
  const loadReqIdRef = useRef(0);
  const lastServerProfileByIdRef = useRef<Map<string, AdminFacultyProfile>>(
    new Map()
  );

  // Inline Admin Sign-in form (when unauthenticated)
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Pending request inline overrides (role/department before clicking Approve)
  const [draftRoleById, setDraftRoleById] = useState<Record<string, FacultyRole>>(
    {}
  );
  const [draftDeptById, setDraftDeptById] = useState<Record<string, string>>({});

  // Shared Departments form
  const [newDeptName, setNewDeptName] = useState("");
  const [deptBusy, setDeptBusy] = useState(false);

  // Inline faculty display name editor
  const [editingNameId, setEditingNameId] = useState<string | null>(null);
  const [editingNameValue, setEditingNameValue] = useState("");

  useEffect(() => {
    const query =
      searchParamsKey ||
      (typeof window !== "undefined" ? window.location.search : "");
    const tab = new URLSearchParams(query).get("tab");
    if (
      tab === "requests" ||
      tab === "faculty" ||
      tab === "deactivated" ||
      tab === "departments"
    ) {
      setActiveTab(tab);
      setConfirmAction(null);
      setConfirmDeleteDeptId(null);
    }
  }, [searchParamsKey]);

  const loadData = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    try {
      const res = await fetchAdminPortalData();
      if (reqId !== loadReqIdRef.current) return;
      setPortalState(res);
      if (res.status === "ok") {
        const prevServerMap = lastServerProfileByIdRef.current;
        setDraftRoleById((prev) => {
          const next: Record<string, FacultyRole> = {};
          for (const p of res.profiles) {
            const prevServer = prevServerMap.get(p.id);
            const existingDraft = prev[p.id];
            const userEdited =
              existingDraft !== undefined &&
              prevServer !== undefined &&
              existingDraft !== prevServer.role;
            next[p.id] = userEdited ? existingDraft : p.role;
          }
          return next;
        });
        setDraftDeptById((prev) => {
          const next: Record<string, string> = {};
          for (const p of res.profiles) {
            const prevServer = prevServerMap.get(p.id);
            const existingDraft = prev[p.id];
            const userEdited =
              existingDraft !== undefined &&
              prevServer !== undefined &&
              existingDraft !== prevServer.department_name;
            next[p.id] = userEdited ? existingDraft : p.department_name;
          }
          return next;
        });
        lastServerProfileByIdRef.current = new Map(
          res.profiles.map((p) => [p.id, p])
        );
      }
    } catch (err) {
      if (reqId !== loadReqIdRef.current) return;
      setFeedback({
        text: err instanceof Error ? err.message : "Could not load Admin Portal.",
        isError: true,
      });
    } finally {
      if (reqId === loadReqIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const profiles = useMemo(
    () => (portalState?.status === "ok" ? portalState.profiles : []),
    [portalState]
  );
  const departments = useMemo(
    () => (portalState?.status === "ok" ? portalState.departments : []),
    [portalState]
  );
  const departmentNames = useMemo(
    () => departments.map((d) => d.name),
    [departments]
  );

  const pendingProfiles = useMemo(
    () =>
      profiles.filter((p) => resolveProfileAccountStatus(p) === "pending"),
    [profiles]
  );
  const activeProfiles = useMemo(
    () =>
      profiles.filter(
        (p) => resolveProfileAccountStatus(p) === "approved" && p.is_active
      ),
    [profiles]
  );
  const deactivatedProfiles = useMemo(
    () =>
      profiles.filter((p) => resolveProfileAccountStatus(p) === "deactivated"),
    [profiles]
  );

  const handleAdminSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginBusy(true);
    try {
      const nextAuth = await signInFaculty(loginEmail, loginPassword);
      setLoginPassword("");
      applyAuthState(nextAuth);
      await loadData();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Sign in failed.");
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusyId("signout");
    setFeedback(null);
    try {
      await signOutFaculty({ clearLocalCache: false });
      await refreshAuthState({ force: true });
      await loadData();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not sign out.",
        isError: true,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleApprovePending = async (profile: AdminFacultyProfile) => {
    const nextRole = draftRoleById[profile.id] ?? profile.role;
    const nextDept = draftDeptById[profile.id] ?? profile.department_name;
    setBusyId(profile.id);
    setFeedback(null);
    setConfirmAction(null);
    try {
      await updateFacultyAccount(
        {
          id: profile.id,
          role: nextRole,
          is_active: true,
          account_status: "approved",
          department_name: nextDept,
        },
        profiles
      );
      setFeedback({
        text: `Approved ${profile.display_name} (${nextRole.toUpperCase()}). They now have full access.`,
      });
      await refreshAuthState({ force: true });
      await loadData();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not approve account.",
        isError: true,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleUpdateAccount = async (
    profile: AdminFacultyProfile,
    patch: Partial<{
      display_name: string;
      role: FacultyRole;
      is_active: boolean;
      account_status: "pending" | "approved" | "deactivated";
      department_name: string;
    }>,
    customSuccess?: string
  ): Promise<boolean> => {
    const nextRole = patch.role ?? profile.role;
    const nextStatus =
      patch.account_status ??
      (patch.is_active !== undefined
        ? patch.is_active
          ? "approved"
          : "deactivated"
        : resolveProfileAccountStatus(profile));
    const nextActive = nextStatus === "approved";
    const nextDept = patch.department_name ?? profile.department_name;
    const nextName =
      patch.display_name !== undefined ? patch.display_name.trim() : undefined;

    setBusyId(profile.id);
    setFeedback(null);
    setConfirmAction(null);
    try {
      await updateFacultyAccount(
        {
          id: profile.id,
          display_name: nextName,
          role: nextRole,
          is_active: nextActive,
          account_status: nextStatus,
          department_name: nextDept,
        },
        profiles
      );
      setFeedback({
        text:
          customSuccess ??
          (nextStatus === "deactivated"
            ? `Deactivated ${nextName || profile.display_name}. Their access is now blocked.`
            : `Updated ${nextName || profile.display_name} (${nextRole.toUpperCase()}).`),
      });
      await refreshAuthState({ force: true });
      await loadData();
      return true;
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not update account.",
        isError: true,
      });
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const handleStartEditName = (profile: AdminFacultyProfile) => {
    setEditingNameId(profile.id);
    setEditingNameValue(profile.display_name);
    setFeedback(null);
  };

  const handleSaveName = async (
    e: React.FormEvent,
    profile: AdminFacultyProfile
  ) => {
    e.preventDefault();
    const trimmed = editingNameValue.trim();
    if (!trimmed) {
      setFeedback({ text: "Faculty name cannot be empty.", isError: true });
      return;
    }
    if (trimmed === profile.display_name) {
      setEditingNameId(null);
      return;
    }
    const ok = await handleUpdateAccount(
      profile,
      { display_name: trimmed },
      `Renamed ${profile.display_name} to ${trimmed}.`
    );
    if (ok) {
      setEditingNameId(null);
    }
  };

  const renderNameEditor = (
    profile: AdminFacultyProfile,
    isBusyRow: boolean,
    isSelf = false
  ) => {
    if (editingNameId === profile.id) {
      return (
        <form
          onSubmit={(e) => void handleSaveName(e, profile)}
          className="flex flex-wrap items-center gap-1.5 w-full"
        >
          <input
            type="text"
            autoFocus
            required
            maxLength={80}
            aria-label={`New name for ${profile.display_name}`}
            value={editingNameValue}
            onChange={(e) => setEditingNameValue(e.target.value)}
            disabled={isBusyRow}
            className="flex-1 min-w-[150px] h-9 px-2.5 text-[16px] md:text-[13.5px] font-medium border border-[#103778] rounded-[4px] bg-white text-[#1A2233] focus:outline-none"
          />
          <button
            type="submit"
            disabled={isBusyRow}
            className="h-9 px-3 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12px] font-bold cursor-pointer disabled:opacity-50"
          >
            Save
          </button>
          <button
            type="button"
            disabled={isBusyRow}
            onClick={() => setEditingNameId(null)}
            className="h-9 px-2.5 rounded-[4px] border border-[#CBD5E1] bg-white text-[#475569] text-[12px] font-semibold cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
        </form>
      );
    }
    return (
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="text-[14.5px] font-semibold text-[#1A2233] truncate">
          {profile.display_name}
        </span>
        {isSelf && (
          <span className="px-1.5 py-0.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] text-[10px] font-semibold text-[#475569] shrink-0">
            You
          </span>
        )}
        <button
          type="button"
          disabled={isBusyRow}
          onClick={() => handleStartEditName(profile)}
          aria-label={`Edit name for ${profile.display_name}`}
          title="Edit faculty name"
          className="w-10 h-10 -my-1.5 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#103778] hover:bg-[#F6F8FB] shrink-0 cursor-pointer disabled:opacity-45"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  };

  const handleDeleteUser = async (
    profile: AdminFacultyProfile,
    isPendingReject = false
  ) => {
    if (portalState?.status !== "ok") return;
    setBusyId(profile.id);
    setFeedback(null);
    setConfirmAction(null);
    try {
      await deleteFacultyAccount(
        {
          targetUserId: profile.id,
          currentUserId: portalState.currentUser.id,
        },
        profiles
      );
      setFeedback({
        text: isPendingReject
          ? `Rejected and removed ${profile.display_name}'s signup request.`
          : `Permanently removed ${profile.display_name}. Attendance history remains intact.`,
      });
      await refreshAuthState({ force: true });
      await loadData();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not remove user.",
        isError: true,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleAddDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (portalState?.status !== "ok") return;
    setDeptBusy(true);
    setFeedback(null);
    try {
      const created = await addSharedDepartment({
        name: newDeptName,
        created_by: portalState.currentUser.displayName,
        existing: departments,
      });
      setNewDeptName("");
      setFeedback({
        text: `Added "${created.name}". It now appears in Sign Up, Admin Portal, and Manage dropdowns.`,
      });
      await loadData();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not add department.",
        isError: true,
      });
    } finally {
      setDeptBusy(false);
    }
  };

  const handleRemoveDepartment = async (id: string, name: string) => {
    setBusyId(`dept:${id}`);
    setFeedback(null);
    setConfirmDeleteDeptId(null);
    try {
      await removeSharedDepartment(id);
      setFeedback({ text: `Removed "${name}" from shared departments.` });
      await loadData();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not remove department.",
        isError: true,
      });
    } finally {
      setBusyId(null);
    }
  };

  const subTabs: Array<{ id: AdminTab; label: string }> = [
    { id: "requests", label: `Requests (${pendingProfiles.length})` },
    { id: "faculty", label: `Faculty (${activeProfiles.length})` },
    { id: "deactivated", label: `Deactivated (${deactivatedProfiles.length})` },
    { id: "departments", label: `Depts (${departments.length})` },
  ];

  const isAuthorizedAdmin = portalState?.status === "ok";

  return (
    <AppShell
      activeRoute="admin"
      swUpdateReady={swUpdateReady}
      onApplySwUpdate={applySwUpdate}
      onAuthChanged={() => {
        void refreshAuthState({ force: true });
        void loadData();
      }}
      rightUtilityChip={
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="utility-chip disabled:opacity-60"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 text-[#475569] ${loading ? "animate-spin" : ""}`}
          />
          <span>Refresh</span>
        </button>
      }
      subTabsOverride={
        isAuthorizedAdmin ? (
          <div role="tablist" aria-label="Admin portal sections" className="flex items-center gap-5">
            {subTabs.map((tab, tabIdx) => {
              const isActive = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  id={`admin-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => {
                    setActiveTab(tab.id);
                    setConfirmAction(null);
                    setConfirmDeleteDeptId(null);
                    router.replace(`/admin?tab=${tab.id}`, { scroll: false });
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                    e.preventDefault();
                    const nextIdx =
                      e.key === "ArrowRight"
                        ? (tabIdx + 1) % subTabs.length
                        : (tabIdx - 1 + subTabs.length) % subTabs.length;
                    const nextTab = subTabs[nextIdx]!;
                    setActiveTab(nextTab.id);
                    setConfirmAction(null);
                    setConfirmDeleteDeptId(null);
                    router.replace(`/admin?tab=${nextTab.id}`, { scroll: false });
                    document.getElementById(`admin-tab-${nextTab.id}`)?.focus();
                  }}
                  className={`relative py-2.5 text-[13.5px] font-semibold whitespace-nowrap cursor-pointer transition-colors duration-100 ${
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
        ) : undefined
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
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="w-10 h-10 -my-2 -mr-2 inline-flex items-center justify-center text-[#475569] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {loading && !portalState ? (
        <div className="px-4 py-12 text-center text-[13px] text-[#64748B]">
          Verifying administrator access...
        </div>
      ) : portalState?.status === "unconfigured" ? (
        <div className="px-4 py-12 max-w-[440px] mx-auto text-center">
          <ShieldCheck
            className="w-7 h-7 text-[#103778] mx-auto mb-2"
            strokeWidth={1.75}
          />
          <h1 className="text-[15px] font-bold text-[#1A2233]">
            Cloud Auth Not Configured
          </h1>
          <p className="text-[12.5px] text-[#64748B] mt-1.5 leading-[1.5]">
            Add your Supabase Project URL and Anon Key on the sign-in screen to enable the faculty Admin Portal.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Link
              href="/"
              className="h-9 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center"
            >
              Open Setup Screen
            </Link>
          </div>
        </div>
      ) : portalState?.status === "unauthenticated" ? (
        <div className="px-4 py-10 max-w-[400px] mx-auto w-full">
          <div className="pb-3 hairline-b">
            <div className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#103778]">
              College Admin Portal
            </div>
            <h1 className="text-[16px] font-bold text-[#1A2233] mt-0.5">
              Administrator Sign In
            </h1>
            <p className="text-[12.5px] text-[#64748B] mt-1 leading-[1.45]">
              Approve or reject pending faculty requests, promote or demote administrators, suspend or remove accounts, and manage college departments.
            </p>
          </div>

          <form onSubmit={handleAdminSignIn} className="pt-4 space-y-3">
            <div>
              <label
                htmlFor="admin-login-email"
                className="block text-[12px] font-semibold text-[#475569] mb-1"
              >
                Admin Email
              </label>
              <input
                id="admin-login-email"
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="viceprincipal@example.com"
                className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
              />
            </div>
            <div>
              <label
                htmlFor="admin-login-password"
                className="block text-[12px] font-semibold text-[#475569] mb-1"
              >
                Password
              </label>
              <input
                id="admin-login-password"
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Password"
                className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
              />
            </div>
            {loginError && (
              <p className="text-[12px] font-medium text-[#C93636]">
                {loginError}
              </p>
            )}
            <button
              type="submit"
              disabled={loginBusy}
              className="btn-navy-cta disabled:opacity-60"
            >
              {loginBusy ? "Signing In..." : "Sign In to Admin Portal"}
            </button>
          </form>

          <p className="text-[12px] text-[#64748B] text-center mt-4">
            Faculty member?{" "}
            <Link href="/" className="font-semibold text-[#103778] hover:underline">
              Sign in or Request Access →
            </Link>
          </p>
        </div>
      ) : portalState?.status === "forbidden" ? (
        <div className="px-4 py-12 max-w-[440px] mx-auto text-center">
          <UserX
            className="w-7 h-7 text-[#C93636] mx-auto mb-2"
            strokeWidth={1.75}
          />
          <h1 className="text-[15px] font-bold text-[#1A2233]">
            Administrator Access Required
          </h1>
          <p className="text-[12.5px] text-[#64748B] mt-1.5 leading-[1.5]">
            Signed in as{" "}
            <strong className="text-[#1A2233]">{portalState.user.email}</strong> (
            <span className="uppercase font-semibold">{portalState.user.role}</span>
            {portalState.user.accountStatus === "pending"
              ? ", Pending Approval"
              : portalState.user.accountStatus === "deactivated"
                ? ", Deactivated"
                : ""}
            ). Only active <strong className="text-[#1A2233]">admin</strong>{" "}
            accounts can manage faculty access.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <button
              type="button"
              disabled={busyId === "signout"}
              onClick={() => void handleSignOut()}
              className="utility-chip h-10 px-3"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
            <Link
              href="/"
              className="h-9 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center"
            >
              Back to App
            </Link>
          </div>
        </div>
      ) : (
        <div className="flex-1 bg-white flex flex-col">
          {/* Compact Admin Tally Bar */}
          <div className="px-4 py-2.5 bg-[#F6F8FB] hairline-b flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 tabular-mono text-[#1A2233]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#1E7E57]" />
                <strong>{activeProfiles.length}</strong> Active
              </span>
              <span className="text-[#CBD5E1]">•</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#E89830]" />
                <strong>{pendingProfiles.length}</strong> Pending
              </span>
              <span className="text-[#CBD5E1]">•</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#C93636]" />
                <strong>{deactivatedProfiles.length}</strong> Deactivated
              </span>
              <span className="text-[#CBD5E1]">•</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#103778]" />
                <strong>{departments.length}</strong> Depts
              </span>
            </div>
            <Link
              href="/manage?tab=lists"
              className="text-[12px] font-semibold text-[#103778] hover:underline"
            >
              Shared Periods →
            </Link>
          </div>

          {activeTab === "requests" ? (
            pendingProfiles.length === 0 ? (
              <div className="px-4 py-12 text-center max-w-[420px] mx-auto">
                <UserCheck
                  className="w-6 h-6 text-[#1E7E57] mx-auto mb-2"
                  strokeWidth={1.75}
                />
                <p className="text-[14px] font-semibold text-[#1A2233]">
                  No pending faculty requests.
                </p>
                <p className="text-[12.5px] text-[#64748B] mt-1 leading-[1.45]">
                  New faculty signups submitted via Request Access appear here until approved or rejected by an administrator.
                </p>
              </div>
            ) : (
              <div>
                {pendingProfiles.map((profile) => {
                  const selectedRole = draftRoleById[profile.id] ?? profile.role;
                  const selectedDept =
                    draftDeptById[profile.id] ?? profile.department_name;
                  const deptOptions = buildDepartmentOptions(
                    departmentNames,
                    selectedDept
                  );
                  const isBusyRow = busyId === profile.id;
                  const isConfirmingReject =
                    confirmAction?.kind === "delete" &&
                    confirmAction.profileId === profile.id;
                  const reqDate = formatShortDate(profile.created_at);

                  return (
                    <div
                      key={profile.id}
                      className="px-4 py-3 hairline-b space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0 space-y-0.5">
                          {renderNameEditor(profile, isBusyRow)}
                          <div className="text-[12px] text-[#64748B] tabular-mono truncate">
                            {profile.email}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-[#475569]">
                            {profile.phone ? (
                              (() => {
                                const telHref = sanitizeTelHref(profile.phone);
                                return telHref ? (
                                  <a
                                    href={telHref}
                                    className="inline-flex items-center gap-1 tabular-mono text-[#103778] hover:underline"
                                  >
                                    <Phone className="w-3 h-3 shrink-0" />
                                    <span>{profile.phone}</span>
                                  </a>
                                ) : (
                                  <span className="inline-flex items-center gap-1 tabular-mono text-[#475569]">
                                    <Phone className="w-3 h-3 shrink-0" />
                                    <span>{profile.phone}</span>
                                  </span>
                                );
                              })()
                            ) : (
                              <span className="text-[#64748B]">No phone</span>
                            )}
                            {reqDate && (
                              <span className="text-[#64748B] tabular-mono">
                                Requested {reqDate}
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-[4px] bg-[#FEF5E7] text-[#B45309] text-[10.5px] font-bold uppercase tracking-[0.04em] shrink-0">
                          Pending
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Department for ${profile.display_name}`}
                          disabled={isBusyRow}
                          value={selectedDept}
                          onChange={(e) =>
                            setDraftDeptById((prev) => ({
                              ...prev,
                              [profile.id]: e.target.value,
                            }))
                          }
                          className="flex-1 min-w-[160px] h-9 px-2 text-[16px] md:text-[12.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                        >
                          <option value="">No department</option>
                          {deptOptions.map((dept) => (
                            <option key={dept} value={dept}>
                              {dept}
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label={`Role for ${profile.display_name}`}
                          disabled={isBusyRow}
                          value={selectedRole}
                          onChange={(e) =>
                            setDraftRoleById((prev) => ({
                              ...prev,
                              [profile.id]: e.target.value as FacultyRole,
                            }))
                          }
                          className="h-9 px-2 text-[16px] md:text-[12.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          disabled={isBusyRow}
                          onClick={() => void handleApprovePending(profile)}
                          className="h-10 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusyRow}
                          onClick={() =>
                            setConfirmAction({
                              kind: "delete",
                              profileId: profile.id,
                              isPendingReject: true,
                            })
                          }
                          className="h-10 px-3 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] text-[#C93636] text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          Reject &amp; Remove
                        </button>
                      </div>

                      {isConfirmingReject && (
                        <div className="p-2.5 rounded-[4px] bg-[#FDECEC] border border-[#F5C2C2] flex flex-wrap items-center justify-between gap-2 text-[12px]">
                          <span className="text-[#1A2233] font-medium">
                            Reject and permanently delete {profile.display_name}&apos;s request? They can re-apply later if needed.
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={isBusyRow}
                              onClick={() => void handleDeleteUser(profile, true)}
                              className="h-10 px-3 rounded-[4px] bg-[#C93636] text-white text-[11.5px] font-bold cursor-pointer disabled:opacity-60"
                            >
                              Confirm Remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmAction(null)}
                              className="h-10 px-2.5 rounded-[4px] border border-[#CBD5E1] bg-white text-[#475569] text-[11.5px] font-semibold cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : activeTab === "faculty" ? (
            activeProfiles.length === 0 ? (
              <div className="px-4 py-12 text-center text-[12.5px] text-[#64748B]">
                No approved faculty accounts found.
              </div>
            ) : (
              <div>
                {activeProfiles.map((profile) => {
                  const currentUserId =
                    portalState?.status === "ok"
                      ? portalState.currentUser.id
                      : "";
                  const isSelf = currentUserId === profile.id;
                  const canDemoteOrDeactivate = canMutateAdminStatus(
                    profiles,
                    profile.id,
                    "faculty",
                    false
                  );
                  const canChangeRoleTo = (nextRole: FacultyRole) =>
                    canMutateAdminStatus(profiles, profile.id, nextRole, true);
                  const canRemove = canDeleteFaculty(
                    profiles,
                    currentUserId,
                    profile.id
                  );
                  const deptOptions = buildDepartmentOptions(
                    departmentNames,
                    profile.department_name
                  );
                  const isBusyRow = busyId === profile.id;
                  const activeConfirm =
                    confirmAction?.profileId === profile.id
                      ? confirmAction
                      : null;

                  return (
                    <div
                      key={profile.id}
                      className="px-4 py-3 hairline-b space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0 space-y-0.5">
                          {renderNameEditor(profile, isBusyRow, isSelf)}
                          <div className="text-[12px] text-[#64748B] tabular-mono truncate">
                            {profile.email}
                          </div>
                          {profile.phone &&
                            (() => {
                              const telHref = sanitizeTelHref(profile.phone);
                              return telHref ? (
                                <a
                                  href={telHref}
                                  className="inline-flex items-center gap-1 text-[12px] tabular-mono text-[#103778] hover:underline"
                                >
                                  <Phone className="w-3 h-3 shrink-0" />
                                  <span>{profile.phone}</span>
                                </a>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[12px] tabular-mono text-[#475569]">
                                  <Phone className="w-3 h-3 shrink-0" />
                                  <span>{profile.phone}</span>
                                </span>
                              );
                            })()}
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-[4px] text-[10.5px] font-bold uppercase tracking-[0.04em] shrink-0 ${
                            profile.role === "admin"
                              ? "bg-[#EDF2F9] text-[#103778]"
                              : "bg-[#ECF8F2] text-[#1E7E57]"
                          }`}
                        >
                          {profile.role}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Department for ${profile.display_name}`}
                          disabled={isBusyRow}
                          value={profile.department_name}
                          onChange={(e) =>
                            void handleUpdateAccount(profile, {
                              department_name: e.target.value,
                            })
                          }
                          className="flex-1 min-w-[160px] h-9 px-2 text-[16px] md:text-[12.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                        >
                          <option value="">No department</option>
                          {deptOptions.map((dept) => (
                            <option key={dept} value={dept}>
                              {dept}
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label={`Role for ${profile.display_name}`}
                          disabled={isBusyRow || !canChangeRoleTo("faculty")}
                          title={
                            !canChangeRoleTo("faculty")
                              ? "Cannot demote the last active administrator"
                              : undefined
                          }
                          value={profile.role}
                          onChange={(e) => {
                            const nextRole = e.target.value as FacultyRole;
                            if (nextRole === "admin" && profile.role !== "admin") {
                              setConfirmAction({
                                kind: "promote",
                                profileId: profile.id,
                              });
                              return;
                            }
                            if (profile.role === "admin" && nextRole !== "admin") {
                              setConfirmAction({
                                kind: "demote",
                                profileId: profile.id,
                                nextRole,
                              });
                              return;
                            }
                            void handleUpdateAccount(profile, { role: nextRole });
                          }}
                          className="h-10 px-2 text-[16px] md:text-[12.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] disabled:opacity-55"
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {profile.role !== "admin" ? (
                          <button
                            type="button"
                            disabled={isBusyRow}
                            onClick={() =>
                              setConfirmAction({
                                kind: "promote",
                                profileId: profile.id,
                              })
                            }
                            className="h-10 px-2.5 rounded-[4px] border border-[#CBD5E1] bg-[#F6F8FB] hover:bg-[#EDF2F9] text-[#103778] text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                            <span>Promote to Admin</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusyRow || !canChangeRoleTo("faculty")}
                            title={
                              !canChangeRoleTo("faculty")
                                ? "Cannot demote the last active administrator"
                                : undefined
                            }
                            onClick={() =>
                              setConfirmAction({
                                kind: "demote",
                                profileId: profile.id,
                                nextRole: "faculty",
                              })
                            }
                            className="h-10 px-2.5 rounded-[4px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#475569] text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                            <span>Demote to Faculty</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusyRow || !canDemoteOrDeactivate}
                          title={
                            !canDemoteOrDeactivate
                              ? "Cannot deactivate the last active administrator"
                              : undefined
                          }
                          onClick={() =>
                            setConfirmAction({
                              kind: "deactivate",
                              profileId: profile.id,
                            })
                          }
                          className="h-10 px-2.5 rounded-[4px] border border-[#F5D0A9] bg-[#FEF5E7] text-[#B45309] text-[11.5px] font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          Deactivate
                        </button>

                        <button
                          type="button"
                          disabled={isBusyRow || !canRemove}
                          title={
                            isSelf
                              ? "You cannot remove your own admin account"
                              : !canRemove
                                ? "Cannot remove the last active administrator"
                                : undefined
                          }
                          onClick={() =>
                            setConfirmAction({
                              kind: "delete",
                              profileId: profile.id,
                            })
                          }
                          className="h-10 px-2.5 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] text-[#C93636] text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Remove</span>
                        </button>
                      </div>

                      {activeConfirm && (
                        <div
                          className={`p-2.5 rounded-[4px] border flex flex-wrap items-center justify-between gap-2 text-[12px] ${
                            activeConfirm.kind === "promote"
                              ? "bg-[#EDF2F9] border-[#C5D4EC]"
                              : activeConfirm.kind === "delete"
                                ? "bg-[#FDECEC] border-[#F5C2C2]"
                                : "bg-[#FEF5E7] border-[#F5D0A9]"
                          }`}
                        >
                          <span className="text-[#1A2233] font-medium">
                            {activeConfirm.kind === "promote"
                              ? `Promote ${profile.display_name} to Admin? They will be able to approve requests, promote/demote, deactivate, and remove users.`
                              : activeConfirm.kind === "demote"
                                ? `Demote ${profile.display_name} from Admin to ${
                                    ROLE_OPTIONS.find((r) => r.value === activeConfirm.nextRole)?.label ??
                                    activeConfirm.nextRole.toUpperCase()
                                  }?`
                                : activeConfirm.kind === "deactivate"
                                  ? `Deactivate ${profile.display_name}? Their access will be suspended until reactivated.`
                                  : `Permanently remove ${profile.display_name}? Attendance history stays intact (names are stored as text), and they can re-apply later.`}
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={isBusyRow}
                              onClick={() => {
                                if (activeConfirm.kind === "promote") {
                                  void handleUpdateAccount(
                                    profile,
                                    { role: "admin" },
                                    `Promoted ${profile.display_name} to Admin.`
                                  );
                                } else if (activeConfirm.kind === "demote") {
                                  const roleLabel =
                                    ROLE_OPTIONS.find(
                                      (r) => r.value === activeConfirm.nextRole
                                    )?.label ??
                                    activeConfirm.nextRole.toUpperCase();
                                  void handleUpdateAccount(
                                    profile,
                                    { role: activeConfirm.nextRole },
                                    `Demoted ${profile.display_name} to ${roleLabel}.`
                                  );
                                } else if (activeConfirm.kind === "deactivate") {
                                  void handleUpdateAccount(profile, {
                                    is_active: false,
                                    account_status: "deactivated",
                                  });
                                } else {
                                  void handleDeleteUser(profile, false);
                                }
                              }}
                              className={`h-10 px-3 rounded-[4px] text-white text-[11.5px] font-bold cursor-pointer disabled:opacity-60 ${
                                activeConfirm.kind === "promote"
                                  ? "bg-[#103778]"
                                  : activeConfirm.kind === "delete"
                                    ? "bg-[#C93636]"
                                    : "bg-[#B45309]"
                              }`}
                            >
                              {activeConfirm.kind === "promote"
                                ? "Confirm Promote"
                                : activeConfirm.kind === "demote"
                                  ? "Confirm Demote"
                                  : activeConfirm.kind === "deactivate"
                                    ? "Confirm Deactivate"
                                    : "Confirm Remove"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmAction(null)}
                              className="h-10 px-2.5 rounded-[4px] border border-[#CBD5E1] bg-white text-[#475569] text-[11.5px] font-semibold cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : activeTab === "deactivated" ? (
            deactivatedProfiles.length === 0 ? (
              <div className="px-4 py-12 text-center text-[12.5px] text-[#64748B]">
                No deactivated faculty accounts.
              </div>
            ) : (
              <div>
                {deactivatedProfiles.map((profile) => {
                  const isBusyRow = busyId === profile.id;
                  const isConfirmingDelete =
                    confirmAction?.kind === "delete" &&
                    confirmAction.profileId === profile.id;

                  return (
                    <div
                      key={profile.id}
                      className="px-4 py-3 hairline-b space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0 space-y-0.5">
                          {renderNameEditor(profile, isBusyRow)}
                          <div className="text-[12px] text-[#64748B] tabular-mono truncate">
                            {profile.email}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-[#475569]">
                            {profile.phone &&
                              (() => {
                                const telHref = sanitizeTelHref(profile.phone);
                                return telHref ? (
                                  <a
                                    href={telHref}
                                    className="inline-flex items-center gap-1 tabular-mono text-[#103778] hover:underline"
                                  >
                                    <Phone className="w-3 h-3 shrink-0" />
                                    <span>{profile.phone}</span>
                                  </a>
                                ) : (
                                  <span className="inline-flex items-center gap-1 tabular-mono text-[#475569]">
                                    <Phone className="w-3 h-3 shrink-0" />
                                    <span>{profile.phone}</span>
                                  </span>
                                );
                              })()}
                            {profile.department_name && (
                              <span>{profile.department_name}</span>
                            )}
                            <span className="uppercase font-semibold text-[#64748B]">
                              {profile.role}
                            </span>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-[4px] bg-[#FDECEC] text-[#C93636] text-[10.5px] font-bold uppercase tracking-[0.04em] shrink-0">
                          Deactivated
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusyRow}
                          onClick={() =>
                            void handleUpdateAccount(
                              profile,
                              { is_active: true, account_status: "approved" },
                              `Reactivated ${profile.display_name}. They can access the register again.`
                            )
                          }
                          className="h-10 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Reactivate</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusyRow}
                          onClick={() =>
                            setConfirmAction({
                              kind: "delete",
                              profileId: profile.id,
                            })
                          }
                          className="h-10 px-3 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] text-[#C93636] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove Permanently</span>
                        </button>
                      </div>

                      {isConfirmingDelete && (
                        <div className="p-2.5 rounded-[4px] bg-[#FDECEC] border border-[#F5C2C2] flex flex-wrap items-center justify-between gap-2 text-[12px]">
                          <span className="text-[#1A2233] font-medium">
                            Permanently remove {profile.display_name}? Attendance history stays intact, and they can re-apply later.
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={isBusyRow}
                              onClick={() => void handleDeleteUser(profile, false)}
                              className="h-10 px-3 rounded-[4px] bg-[#C93636] text-white text-[11.5px] font-bold cursor-pointer disabled:opacity-60"
                            >
                              Confirm Remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmAction(null)}
                              className="h-10 px-2.5 rounded-[4px] border border-[#CBD5E1] bg-white text-[#475569] text-[11.5px] font-semibold cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="flex-1 flex flex-col">
              <form
                onSubmit={handleAddDepartment}
                className="p-4 hairline-b space-y-2.5 bg-white"
              >
                <div className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#103778]">
                  Shared College Departments
                </div>
                <p className="text-[12px] text-[#64748B] leading-[1.45]">
                  Changes here immediately update the department dropdown on the <strong className="text-[#1A2233]">Sign Up / Request Access</strong> screen, <strong className="text-[#1A2233]">Admin Portal</strong>, and <strong className="text-[#1A2233]">Manage → College</strong>. Removing a department does not alter existing faculty records.
                </p>

                <div className="flex gap-2">
                  <label
                    htmlFor="shared-department-input"
                    className="sr-only"
                  >
                    New shared department name
                  </label>
                  <input
                    id="shared-department-input"
                    type="text"
                    required
                    value={newDeptName}
                    onChange={(e) => setNewDeptName(e.target.value)}
                    placeholder="e.g. Department of Commerce"
                    className="flex-1 min-w-0 h-10 px-3 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                  />
                  <button
                    type="submit"
                    disabled={deptBusy}
                    className="h-10 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add</span>
                  </button>
                </div>
              </form>

              {departments.length === 0 ? (
                <div className="px-4 py-10 text-center text-[12.5px] text-[#64748B]">
                  No departments found in Supabase. Run the latest migration to seed the 6 college departments, or add them above.
                </div>
              ) : (
                <div>
                  {departments.map((dept) => {
                    const isBusyRow = busyId === `dept:${dept.id}`;
                    const isConfirmingDeptDelete = confirmDeleteDeptId === dept.id;
                    return (
                      <div
                        key={dept.id}
                        className="px-4 py-3 hairline-b space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="text-[13.5px] font-semibold text-[#1A2233] truncate">
                              {dept.name}
                            </div>
                            <div className="text-[12px] text-[#64748B] mt-0.5 truncate">
                              Added by {dept.created_by}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={isBusyRow}
                            onClick={() =>
                              setConfirmDeleteDeptId((curr) =>
                                curr === dept.id ? null : dept.id
                              )
                            }
                            aria-expanded={isConfirmingDeptDelete}
                            aria-label={`Remove ${dept.name} from shared departments`}
                            className="w-10 h-10 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#C93636] cursor-pointer disabled:opacity-40 shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        {isConfirmingDeptDelete && (
                          <div className="p-2.5 rounded-[4px] bg-[#FDECEC] border border-[#F5C2C2] flex flex-wrap items-center justify-between gap-2 text-[12px]">
                            <span className="text-[#1A2233] font-medium">
                              Remove <strong>{dept.name}</strong> from shared departments? Existing faculty profiles are kept intact.
                            </span>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={isBusyRow}
                                onClick={() =>
                                  void handleRemoveDepartment(dept.id, dept.name)
                                }
                                className="h-10 px-3 rounded-[4px] bg-[#C93636] text-white text-[11.5px] font-bold cursor-pointer disabled:opacity-60"
                              >
                                Confirm Remove
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteDeptId(null)}
                                className="h-10 px-2.5 rounded-[4px] border border-[#CBD5E1] bg-white text-[#475569] text-[11.5px] font-semibold cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </AppShell>
  );
}
