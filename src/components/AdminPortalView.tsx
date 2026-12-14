"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Check,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
  X,
} from "lucide-react";
import {
  addApprovedFacultyEmail,
  addSharedDepartment,
  canMutateAdminStatus,
  fetchAdminPortalData,
  normalizeApprovedEmail,
  removeApprovedFacultyEmail,
  removeSharedDepartment,
  updateFacultyAccount,
  type AdminFacultyProfile,
  type AdminPortalLoadResult,
  type FacultyRole,
} from "@/lib/admin";
import { signInFaculty, signOutFaculty } from "@/lib/sync";
import { AppShell } from "./AppShell";
import { useAppBootstrap } from "./useAppBootstrap";

type AdminTab = "requests" | "faculty" | "allowlist" | "departments";

const ROLE_OPTIONS: Array<{ value: FacultyRole; label: string }> = [
  { value: "faculty", label: "Faculty" },
  { value: "hod", label: "HOD" },
  { value: "admin", label: "Admin" },
];

function buildDepartmentOptions(
  sharedNames: readonly string[],
  currentValue: string
): string[] {
  const trimmed = currentValue.trim();
  if (trimmed && !sharedNames.includes(trimmed)) {
    return [trimmed, ...sharedNames];
  }
  return [...sharedNames];
}

export function AdminPortalView() {
  const { swUpdateReady, applySwUpdate, refreshAuthState } = useAppBootstrap();

  const [activeTab, setActiveTab] = useState<AdminTab>("requests");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [portalState, setPortalState] = useState<AdminPortalLoadResult | null>(
    null
  );
  const [feedback, setFeedback] = useState<{
    text: string;
    isError?: boolean;
  } | null>(null);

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

  // Allowlist form
  const [allowEmail, setAllowEmail] = useState("");
  const [allowDept, setAllowDept] = useState("");
  const [allowRole, setAllowRole] = useState<FacultyRole>("faculty");
  const [allowNote, setAllowNote] = useState("");
  const [allowBusy, setAllowBusy] = useState(false);

  // Shared Departments form
  const [newDeptName, setNewDeptName] = useState("");
  const [deptBusy, setDeptBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminPortalData();
      setPortalState(res);
      if (res.status === "ok") {
        setDraftRoleById((prev) => {
          const next = { ...prev };
          for (const p of res.profiles) {
            if (!next[p.id]) next[p.id] = p.role;
          }
          return next;
        });
        setDraftDeptById((prev) => {
          const next = { ...prev };
          for (const p of res.profiles) {
            if (next[p.id] === undefined) next[p.id] = p.department_name;
          }
          return next;
        });
      }
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not load Admin Portal.",
        isError: true,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const profiles = useMemo(
    () => (portalState?.status === "ok" ? portalState.profiles : []),
    [portalState]
  );
  const allowlist = useMemo(
    () => (portalState?.status === "ok" ? portalState.allowlist : []),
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
    () => profiles.filter((p) => !p.is_active),
    [profiles]
  );
  const activeProfiles = useMemo(
    () => profiles.filter((p) => p.is_active),
    [profiles]
  );
  const profileByEmail = useMemo(() => {
    const map = new Map<string, AdminFacultyProfile>();
    for (const p of profiles) {
      const key = normalizeApprovedEmail(p.email);
      if (key) map.set(key, p);
    }
    return map;
  }, [profiles]);

  const handleAdminSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginBusy(true);
    try {
      await signInFaculty(loginEmail, loginPassword);
      setLoginPassword("");
      await refreshAuthState();
      await loadData();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Sign in failed.");
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOutFaculty();
    await refreshAuthState();
    await loadData();
  };

  const handleApprovePending = async (profile: AdminFacultyProfile) => {
    const nextRole = draftRoleById[profile.id] ?? profile.role;
    const nextDept = draftDeptById[profile.id] ?? profile.department_name;
    setBusyId(profile.id);
    setFeedback(null);
    try {
      await updateFacultyAccount(
        {
          id: profile.id,
          role: nextRole,
          is_active: true,
          department_name: nextDept,
        },
        profiles
      );
      setFeedback({
        text: `Approved ${profile.display_name} (${nextRole.toUpperCase()}). They can now sign in and sync.`,
      });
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

  const handleUpdateActive = async (
    profile: AdminFacultyProfile,
    patch: Partial<{ role: FacultyRole; is_active: boolean; department_name: string }>
  ) => {
    const nextRole = patch.role ?? profile.role;
    const nextActive = patch.is_active ?? profile.is_active;
    const nextDept = patch.department_name ?? profile.department_name;
    setBusyId(profile.id);
    setFeedback(null);
    try {
      await updateFacultyAccount(
        {
          id: profile.id,
          role: nextRole,
          is_active: nextActive,
          department_name: nextDept,
        },
        profiles
      );
      setFeedback({
        text: !nextActive
          ? `Deactivated ${profile.display_name}. Their cloud access is now blocked.`
          : `Updated ${profile.display_name} (${nextRole.toUpperCase()}).`,
      });
      await refreshAuthState();
      await loadData();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not update account.",
        isError: true,
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleAddAllowlist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (portalState?.status !== "ok") return;
    setAllowBusy(true);
    setFeedback(null);
    try {
      const added = await addApprovedFacultyEmail({
        email: allowEmail,
        department_name: allowDept,
        role: allowRole,
        notes: allowNote,
        added_by: portalState.currentUser.displayName,
      });
      setAllowEmail("");
      setAllowNote("");
      setFeedback({
        text: `Pre-approved ${added.email} (${added.role.toUpperCase()}).`,
      });
      await loadData();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not pre-approve email.",
        isError: true,
      });
    } finally {
      setAllowBusy(false);
    }
  };

  const handleRemoveAllowlist = async (email: string) => {
    setBusyId(`allow:${email}`);
    setFeedback(null);
    try {
      await removeApprovedFacultyEmail(email);
      setFeedback({ text: `Removed ${email} from pre-approved list.` });
      await loadData();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : "Could not remove email.",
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
        text: `Added "${created.name}" to shared departments.`,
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
    try {
      await removeSharedDepartment(id);
      if (allowDept === name) {
        setAllowDept("");
      }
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
    { id: "allowlist", label: `Allowlist (${allowlist.length})` },
    { id: "departments", label: `Depts (${departments.length})` },
  ];

  const isAuthorizedAdmin = portalState?.status === "ok";

  return (
    <AppShell
      activeRoute="admin"
      swUpdateReady={swUpdateReady}
      onApplySwUpdate={applySwUpdate}
      onAuthChanged={() => {
        void refreshAuthState();
        void loadData();
      }}
      rightUtilityChip={
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="utility-chip disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-[#475569] ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      }
      subTabsOverride={
        isAuthorizedAdmin
          ? subTabs.map((tab) => {
              const isActive = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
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
            })
          : undefined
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
            className="text-[#64748B] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loading && !portalState ? (
        <div className="px-4 py-12 text-center text-[13px] text-[#64748B]">
          Verifying administrator access...
        </div>
      ) : portalState?.status === "unconfigured" ? (
        <div className="px-4 py-12 max-w-[440px] mx-auto text-center">
          <ShieldCheck className="w-7 h-7 text-[#103778] mx-auto mb-2" strokeWidth={1.75} />
          <h1 className="text-[15px] font-bold text-[#1A2233]">
            Cloud Auth Not Configured
          </h1>
          <p className="text-[12.5px] text-[#64748B] mt-1.5 leading-[1.5]">
            Add your Supabase Project URL and Anon Key in College Settings to enable the faculty Admin Portal.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Link
              href="/manage?tab=college"
              className="h-9 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center"
            >
              Open College Settings
            </Link>
            <Link href="/" className="utility-chip h-9 px-3">
              Roll Call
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
              Approve pending faculty signups, manage roles, deactivate accounts, and pre-approve faculty email addresses.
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
                placeholder="principal@example.com"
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
        </div>
      ) : portalState?.status === "forbidden" ? (
        <div className="px-4 py-12 max-w-[440px] mx-auto text-center">
          <UserX className="w-7 h-7 text-[#C93636] mx-auto mb-2" strokeWidth={1.75} />
          <h1 className="text-[15px] font-bold text-[#1A2233]">
            Administrator Access Required
          </h1>
          <p className="text-[12.5px] text-[#64748B] mt-1.5 leading-[1.5]">
            Signed in as <strong className="text-[#1A2233]">{portalState.user.email}</strong> (
            <span className="uppercase font-semibold">{portalState.user.role}</span>
            {!portalState.user.isActive ? ", Pending Approval" : ""}). Only active{" "}
            <strong className="text-[#1A2233]">admin</strong> accounts can manage faculty access.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="utility-chip h-9 px-3"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
            <Link
              href="/"
              className="h-9 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center"
            >
              Back to Roll Call
            </Link>
          </div>
        </div>
      ) : (
        <div className="flex-1 bg-white flex flex-col">
          {/* Compact Admin Tally Bar */}
          <div className="px-4 py-2.5 bg-[#F6F8FB] hairline-b flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="inline-flex items-center gap-2 tabular-mono text-[#1A2233]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#3CB381]" />
                <strong>{activeProfiles.length}</strong> Active
              </span>
              <span className="text-[#CBD5E1]">•</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#E89830]" />
                <strong>{pendingProfiles.length}</strong> Pending
              </span>
              <span className="text-[#CBD5E1]">•</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#103778]" />
                <strong>{allowlist.length}</strong> Allowlisted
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
                <UserCheck className="w-6 h-6 text-[#3CB381] mx-auto mb-2" strokeWidth={1.75} />
                <p className="text-[14px] font-semibold text-[#1A2233]">
                  No pending faculty requests.
                </p>
                <p className="text-[12.5px] text-[#64748B] mt-1 leading-[1.45]">
                  New signups appear here automatically until approved. You can also pre-approve teacher emails under the{" "}
                  <button
                    type="button"
                    onClick={() => setActiveTab("allowlist")}
                    className="font-semibold text-[#103778] hover:underline cursor-pointer"
                  >
                    Allowlist
                  </button>{" "}
                  tab.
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

                  return (
                    <div
                      key={profile.id}
                      className="px-4 py-3 hairline-b space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[14.5px] font-semibold text-[#1A2233] truncate">
                            {profile.display_name}
                          </div>
                          <div className="text-[12px] text-[#64748B] tabular-mono truncate">
                            {profile.email}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-[4px] bg-[#FEF5E7] text-[#B45309] text-[10.5px] font-bold uppercase tracking-[0.04em] shrink-0">
                          Pending
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Department for ${profile.display_name}`}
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
                          className="h-9 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : activeTab === "faculty" ? (
            <div>
              {activeProfiles.map((profile) => {
                const isSelf =
                  portalState?.status === "ok" &&
                  portalState.currentUser.id === profile.id;
                const canDemoteOrDeactivate = canMutateAdminStatus(
                  profiles,
                  profile.id,
                  "faculty",
                  false
                );
                const canChangeRoleTo = (nextRole: FacultyRole) =>
                  canMutateAdminStatus(profiles, profile.id, nextRole, true);
                const deptOptions = buildDepartmentOptions(
                  departmentNames,
                  profile.department_name
                );
                const isBusyRow = busyId === profile.id;

                return (
                  <div
                    key={profile.id}
                    className="px-4 py-3 hairline-b space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[14.5px] font-semibold text-[#1A2233] truncate">
                            {profile.display_name}
                          </span>
                          {isSelf && (
                            <span className="px-1.5 py-0.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] text-[10px] font-semibold text-[#64748B] shrink-0">
                              You
                            </span>
                          )}
                        </div>
                        <div className="text-[12px] text-[#64748B] tabular-mono truncate">
                          {profile.email}
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded-[4px] bg-[#ECF8F2] text-[#1E7E57] text-[10.5px] font-bold uppercase tracking-[0.04em] shrink-0">
                        {profile.role}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={`Department for ${profile.display_name}`}
                        disabled={isBusyRow}
                        value={profile.department_name}
                        onChange={(e) =>
                          void handleUpdateActive(profile, {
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
                        onChange={(e) =>
                          void handleUpdateActive(profile, {
                            role: e.target.value as FacultyRole,
                          })
                        }
                        className="h-9 px-2 text-[16px] md:text-[12.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] disabled:opacity-55"
                      >
                        {ROLE_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        disabled={isBusyRow || !canDemoteOrDeactivate}
                        title={
                          !canDemoteOrDeactivate
                            ? "Cannot deactivate the last active administrator"
                            : undefined
                        }
                        onClick={() =>
                          void handleUpdateActive(profile, { is_active: false })
                        }
                        className="h-9 px-3 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] text-[#C93636] text-[12px] font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Deactivate
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : activeTab === "allowlist" ? (
            <div className="flex-1 flex flex-col">
              <form
                onSubmit={handleAddAllowlist}
                className="p-4 hairline-b space-y-2.5 bg-white"
              >
                <div className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#103778]">
                  Pre-Approve Faculty Email
                </div>
                <p className="text-[12px] text-[#64748B] leading-[1.45]">
                  Emails added here activate automatically as soon as the teacher verifies their inbox. Keep{" "}
                  <strong className="text-[#1A2233]">Confirm email</strong> enabled in Supabase Auth.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    id="allowlist-email-input"
                    type="email"
                    required
                    value={allowEmail}
                    onChange={(e) => setAllowEmail(e.target.value)}
                    placeholder="teacher@gmail.com"
                    className="w-full h-10 px-3 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                  />
                  <select
                    aria-label="Pre-approved department"
                    value={allowDept}
                    onChange={(e) => setAllowDept(e.target.value)}
                    className="w-full h-10 px-2.5 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                  >
                    <option value="">No department (optional)</option>
                    {departmentNames.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>

                {departments.length === 0 && (
                  <p className="text-[11.5px] text-[#64748B]">
                    No shared departments yet.{" "}
                    <button
                      type="button"
                      onClick={() => setActiveTab("departments")}
                      className="font-semibold text-[#103778] hover:underline cursor-pointer"
                    >
                      Add departments in Depts →
                    </button>
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  <select
                    aria-label="Pre-approved role"
                    value={allowRole}
                    onChange={(e) => setAllowRole(e.target.value as FacultyRole)}
                    className="h-10 px-2.5 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233]"
                  >
                    {ROLE_OPTIONS.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    value={allowNote}
                    onChange={(e) => setAllowNote(e.target.value)}
                    placeholder="Optional note (e.g. HOD, New Joining)"
                    className="flex-1 min-w-[160px] h-10 px-3 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                  />

                  <button
                    type="submit"
                    disabled={allowBusy}
                    className="h-10 px-3.5 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Pre-Approve</span>
                  </button>
                </div>
              </form>

              {allowlist.length === 0 ? (
                <div className="px-4 py-10 text-center text-[12.5px] text-[#64748B]">
                  No emails pre-approved yet.
                </div>
              ) : (
                <div>
                  {allowlist.map((item) => {
                    const matchedProfile = profileByEmail.get(
                      normalizeApprovedEmail(item.email)
                    );
                    const statusLabel = matchedProfile
                      ? matchedProfile.is_active
                        ? "Joined"
                        : "Pending"
                      : "Awaiting Signup";
                    const statusClasses = matchedProfile?.is_active
                      ? "bg-[#ECF8F2] text-[#1E7E57]"
                      : matchedProfile
                        ? "bg-[#FEF5E7] text-[#B45309]"
                        : "bg-[#F6F8FB] text-[#64748B] border border-[#E5E9F0]";
                    const isBusyRow = busyId === `allow:${item.email}`;

                    return (
                      <div
                        key={item.email}
                        className="register-row px-4 py-3 hairline-b flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13.5px] font-semibold text-[#1A2233] tabular-mono truncate">
                              {item.email}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold uppercase ${statusClasses}`}
                            >
                              {statusLabel}
                            </span>
                          </div>
                          <div className="text-[12px] text-[#64748B] mt-0.5 truncate">
                            {[
                              item.role.toUpperCase(),
                              item.department_name || null,
                              item.notes || null,
                            ]
                              .filter(Boolean)
                              .join(" • ")}
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isBusyRow}
                          onClick={() => void handleRemoveAllowlist(item.email)}
                          aria-label={`Remove ${item.email} from allowlist`}
                          className="w-9 h-9 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#C93636] cursor-pointer disabled:opacity-40 shrink-0"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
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
                  This list starts empty and is shared globally across all active faculty dropdowns. Removing a department removes it from dropdowns without altering existing faculty records.
                </p>

                <div className="flex gap-2">
                  <input
                    id="shared-department-input"
                    type="text"
                    required
                    value={newDeptName}
                    onChange={(e) => setNewDeptName(e.target.value)}
                    placeholder="e.g. Department of English"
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
                  No departments added yet. Add a department above to share it across the college.
                </div>
              ) : (
                <div>
                  {departments.map((dept) => {
                    const isBusyRow = busyId === `dept:${dept.id}`;
                    return (
                      <div
                        key={dept.id}
                        className="register-row px-4 py-3 hairline-b flex items-center justify-between gap-2"
                      >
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
                            void handleRemoveDepartment(dept.id, dept.name)
                          }
                          aria-label={`Remove ${dept.name} from shared departments`}
                          className="w-9 h-9 inline-flex items-center justify-center rounded-[4px] text-[#475569] hover:text-[#C93636] cursor-pointer disabled:opacity-40 shrink-0"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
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
