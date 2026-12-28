"use client";

import { useEffect, useState, type ReactNode } from "react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Clock, LogOut, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { fetchSignupDepartments } from "@/lib/admin";
import {
  buildDepartmentOptions,
  DEFAULT_DEPARTMENT_OPTIONS,
  type DepartmentOption,
} from "@/lib/departments";
import { updateInstitutionSettings } from "@/lib/settings";
import {
  signInFaculty,
  signOutFaculty,
  signUpFacultyRequest,
  type CloudAuthState,
  type CloudAuthUser,
} from "@/lib/sync";
import { useInstitutionSettings } from "./FacultyModal";
import { useAppBootstrap } from "./useAppBootstrap";

type WallTab = "signin" | "signup";

const PENDING_SIGNUP_STORAGE_KEY = "mtc_pending_signup_request_v1";

interface PendingSignupState {
  profile: CloudAuthUser;
  needsEmailVerification: boolean;
}

function readPersistedPendingSignup(): PendingSignupState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_SIGNUP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingSignupState;
    if (!parsed?.profile?.email || !parsed?.profile?.displayName) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedPendingSignup(next: PendingSignupState | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!next) {
      window.sessionStorage.removeItem(PENDING_SIGNUP_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(
        PENDING_SIGNUP_STORAGE_KEY,
        JSON.stringify(next)
      );
    }
  } catch {
    // Ignore storage quota / privacy mode failures
  }
}

export function AuthGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { ready, authState, refreshAuthState, applyAuthState } = useAppBootstrap();
  const settings = useInstitutionSettings();

  const [tab, setTab] = useState<WallTab>("signin");
  const [departments, setDepartments] = useState<DepartmentOption[]>(
    DEFAULT_DEPARTMENT_OPTIONS
  );

  // Sign In form state
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  // Request Access (Sign Up) form state
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [signupEmail, setSignupEmail] = useState("");
  const [departmentName, setDepartmentName] = useState("");
  const [signupPassword, setSignupPassword] = useState("");

  // Unconfigured Supabase inline setup
  const [setupUrl, setSetupUrl] = useState(settings.supabase_url);
  const [setupKey, setSetupKey] = useState(settings.supabase_anon_key);

  // Shared UI status
  const [busy, setBusy] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [submittedPending, setSubmittedPending] =
    useState<PendingSignupState | null>(() => readPersistedPendingSignup());

  const isAdminRoute = pathname === "/admin" || pathname?.startsWith("/admin/");

  useEffect(() => {
    setSetupUrl((prev) => prev || settings.supabase_url);
    setSetupKey((prev) => prev || settings.supabase_anon_key);
  }, [settings.supabase_url, settings.supabase_anon_key]);

  useEffect(() => {
    if (authState.status === "approved") {
      writePersistedPendingSignup(null);
    }
  }, [authState.status]);

  useEffect(() => {
    if (isAdminRoute || authState.status === "approved" || !authState.configured) {
      return;
    }
    let active = true;
    void fetchSignupDepartments().then((list) => {
      if (active && list.length > 0) {
        setDepartments(list);
      }
    });
    return () => {
      active = false;
    };
  }, [isAdminRoute, authState.configured, authState.status]);

  // /admin handles its own administrator sign-in & access check directly.
  if (isAdminRoute) {
    return <>{children}</>;
  }

  if (!ready) {
    return (
      <div className="register-shell">
        <div className="flex-1 flex flex-col items-center justify-center px-6 py-16 text-center">
          <Image
            src="/icons/mtc-logo.png"
            alt=""
            width={44}
            height={42}
            priority
            className="w-[44px] h-[42px] object-contain mb-3"
          />
          <div className="text-[13px] font-bold text-[#103778]">
            {settings.college_name}
          </div>
          <p className="text-[12.5px] text-[#64748B] mt-1.5">
            Verifying faculty access...
          </p>
        </div>
      </div>
    );
  }

  if (authState.status === "approved" && authState.user) {
    return <>{children}</>;
  }

  const departmentOptions = buildDepartmentOptions(
    departments.map((d) => d.name),
    departmentName
  );

  const handleSaveCloudConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const trimmedUrl = setupUrl.trim();
    const trimmedKey = setupKey.trim();
    if (!trimmedUrl || !trimmedKey) {
      setErrorMsg("Enter both Supabase Project URL and Anon Key.");
      return;
    }
    setBusy(true);
    try {
      updateInstitutionSettings({
        supabase_url: trimmedUrl,
        supabase_anon_key: trimmedKey,
      });
      await refreshAuthState({ force: true });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not connect to Supabase."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      const next = await signInFaculty(loginEmail, loginPassword);
      setLoginPassword("");
      setSubmittedPending(null);
      writePersistedPendingSignup(null);
      applyAuthState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Sign in failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleSignUpRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      const next = await signUpFacultyRequest({
        displayName: fullName,
        phone,
        email: signupEmail,
        departmentName,
        password: signupPassword,
      });
      setSignupPassword("");
      if (next.profile) {
        const pendingVal: PendingSignupState = {
          profile: next.profile,
          needsEmailVerification: Boolean(next.needsEmailVerification),
        };
        setSubmittedPending(pendingVal);
        writePersistedPendingSignup(
          pendingVal.needsEmailVerification ? pendingVal : null
        );
      }
      if (!next.needsEmailVerification) {
        applyAuthState(next);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not submit approval request."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCheckStatus = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setCheckingStatus(true);
    try {
      const next: CloudAuthState = await refreshAuthState({ force: true });
      if (next.status === "pending") {
        setInfoMsg(
          "Still pending Vice Principal approval. Please check back again soon."
        );
      } else if (next.status === "deactivated") {
        setInfoMsg("Your account is currently deactivated.");
      } else if (next.status === "unauthenticated") {
        setSubmittedPending(null);
        writePersistedPendingSignup(null);
        setInfoMsg("Your session expired or was removed. Please sign in again.");
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not check approval status."
      );
    } finally {
      setCheckingStatus(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      await signOutFaculty({ clearLocalCache: false });
      setSubmittedPending(null);
      writePersistedPendingSignup(null);
      await refreshAuthState({ force: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not sign out.");
    } finally {
      setBusy(false);
    }
  };

  const pendingProfile =
    authState.status === "pending"
      ? authState.profile ?? submittedPending?.profile ?? null
      : submittedPending?.profile ?? null;

  const isPendingScreen =
    authState.status === "pending" || Boolean(submittedPending);
  const isDeactivatedScreen = authState.status === "deactivated";

  return (
    <div className="register-shell">
      <header className="h-[52px] px-4 bg-white hairline-b flex items-center justify-between gap-2.5">
        <div className="inline-flex items-center gap-2.5 min-w-0">
          <Image
            src="/icons/mtc-logo.png"
            alt=""
            width={28}
            height={27}
            priority
            className="w-[28px] h-[27px] shrink-0 object-contain"
          />
          <div className="min-w-0">
            <div className="text-[13px] font-bold text-[#103778] leading-[1.15] truncate">
              {settings.college_name}
            </div>
            <div className="text-[11px] font-medium text-[#64748B] leading-[1.2] mt-0.5 truncate">
              Attendance Register — Faculty Access
            </div>
          </div>
        </div>
        <span className="px-2 py-0.5 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] text-[10.5px] font-bold uppercase tracking-[0.04em] text-[#475569] shrink-0">
          Restricted
        </span>
      </header>

      <main className="flex-1 flex flex-col justify-center px-4 py-8">
        <div className="w-full max-w-[420px] mx-auto bg-white border border-[#E5E9F0] rounded-[4px] overflow-hidden">
          {authState.status === "unconfigured" ? (
            <form onSubmit={handleSaveCloudConfig} className="p-5 space-y-3.5">
              <div className="flex items-start gap-2.5 pb-3 hairline-b">
                <ShieldAlert className="w-5 h-5 text-[#103778] shrink-0 mt-0.5" />
                <div>
                  <h1 className="text-[15px] font-bold text-[#1A2233]">
                    Cloud Auth Not Configured
                  </h1>
                  <p className="text-[12.5px] text-[#64748B] mt-1 leading-[1.45]">
                    Connect your Supabase project to enable the faculty sign-in wall and Vice Principal approval workflow.
                  </p>
                </div>
              </div>

              <div>
                <label
                  htmlFor="wall-supabase-url"
                  className="block text-[12px] font-semibold text-[#475569] mb-1"
                >
                  Supabase Project URL
                </label>
                <input
                  id="wall-supabase-url"
                  type="url"
                  required
                  value={setupUrl}
                  onChange={(e) => setSetupUrl(e.target.value)}
                  placeholder="https://your-project.supabase.co"
                  className="w-full h-10 px-3 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              <div>
                <label
                  htmlFor="wall-supabase-key"
                  className="block text-[12px] font-semibold text-[#475569] mb-1"
                >
                  Supabase Anon / Publishable Key
                </label>
                <input
                  id="wall-supabase-key"
                  type="password"
                  required
                  value={setupKey}
                  onChange={(e) => setSetupKey(e.target.value)}
                  placeholder="eyJ... or sb_publishable_..."
                  className="w-full h-10 px-3 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>

              {errorMsg && (
                <p className="text-[12px] font-medium text-[#C93636]">
                  {errorMsg}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="btn-navy-cta disabled:opacity-60"
              >
                {busy ? "Connecting..." : "Connect Supabase"}
              </button>
            </form>
          ) : isPendingScreen ? (
            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-2 pb-3 hairline-b">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Clock className="w-5 h-5 text-[#B45309] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <h1 className="text-[15.5px] font-bold text-[#1A2233]">
                      Waiting for Vice Principal Approval
                    </h1>
                    <p className="text-[12.5px] text-[#64748B] mt-1 leading-[1.45]">
                      {submittedPending?.needsEmailVerification
                        ? "Your request was submitted. Please also confirm your email inbox link, then wait for the Vice Principal to approve your account."
                        : "Your access request has been sent to the college administrator (Vice Principal). You will be able to open the attendance register once approved."}
                    </p>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-[4px] bg-[#FEF5E7] text-[#B45309] text-[10.5px] font-bold uppercase tracking-[0.04em] shrink-0">
                  Pending
                </span>
              </div>

              {pendingProfile && (
                <dl className="divide-y divide-[#E5E9F0] border border-[#E5E9F0] rounded-[4px] text-[12.5px]">
                  <div className="px-3 py-2 flex items-center justify-between gap-3">
                    <dt className="text-[#64748B] font-medium">Name</dt>
                    <dd className="text-[#1A2233] font-semibold text-right truncate">
                      {pendingProfile.displayName}
                    </dd>
                  </div>
                  {pendingProfile.phone && (
                    <div className="px-3 py-2 flex items-center justify-between gap-3">
                      <dt className="text-[#64748B] font-medium">Phone</dt>
                      <dd className="text-[#1A2233] tabular-mono text-right truncate">
                        {pendingProfile.phone}
                      </dd>
                    </div>
                  )}
                  <div className="px-3 py-2 flex items-center justify-between gap-3">
                    <dt className="text-[#64748B] font-medium">Email</dt>
                    <dd className="text-[#1A2233] tabular-mono text-right truncate">
                      {pendingProfile.email}
                    </dd>
                  </div>
                  {pendingProfile.departmentName && (
                    <div className="px-3 py-2 flex items-center justify-between gap-3">
                      <dt className="text-[#64748B] font-medium">Department</dt>
                      <dd className="text-[#1A2233] font-medium text-right truncate">
                        {pendingProfile.departmentName}
                      </dd>
                    </div>
                  )}
                </dl>
              )}

              {errorMsg && (
                <p className="text-[12px] font-medium text-[#C93636]">
                  {errorMsg}
                </p>
              )}
              {infoMsg && (
                <p className="text-[12px] font-medium text-[#103778] bg-[#F6F8FB] border border-[#E5E9F0] rounded-[4px] px-3 py-2">
                  {infoMsg}
                </p>
              )}

              <div className="flex flex-col gap-2">
                {authState.status === "pending" ? (
                  <button
                    type="button"
                    disabled={checkingStatus}
                    onClick={() => void handleCheckStatus()}
                    className="btn-navy-cta disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${checkingStatus ? "animate-spin" : ""}`}
                    />
                    <span>
                      {checkingStatus ? "Checking Status..." : "Check Approval Status"}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setSubmittedPending(null);
                      writePersistedPendingSignup(null);
                      setTab("signin");
                      setErrorMsg(null);
                      setInfoMsg(null);
                    }}
                    className="btn-navy-cta"
                  >
                    Back to Sign In
                  </button>
                )}

                {authState.status === "pending" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSignOut()}
                    className="h-10 px-3 rounded-[4px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#475569] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                )}
              </div>
            </div>
          ) : isDeactivatedScreen ? (
            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-2 pb-3 hairline-b">
                <div className="flex items-start gap-2.5 min-w-0">
                  <ShieldAlert className="w-5 h-5 text-[#C93636] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <h1 className="text-[15.5px] font-bold text-[#1A2233]">
                      Account Deactivated
                    </h1>
                    <p className="text-[12.5px] text-[#64748B] mt-1 leading-[1.45]">
                      Your access to the attendance register has been deactivated by the college administrator. Please contact the Vice Principal if you need access restored.
                    </p>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-[4px] bg-[#FDECEC] text-[#C93636] text-[10.5px] font-bold uppercase tracking-[0.04em] shrink-0">
                  Suspended
                </span>
              </div>

              {authState.profile && (
                <dl className="divide-y divide-[#E5E9F0] border border-[#E5E9F0] rounded-[4px] text-[12.5px]">
                  <div className="px-3 py-2 flex items-center justify-between gap-3">
                    <dt className="text-[#64748B] font-medium">Name</dt>
                    <dd className="text-[#1A2233] font-semibold text-right truncate">
                      {authState.profile.displayName}
                    </dd>
                  </div>
                  <div className="px-3 py-2 flex items-center justify-between gap-3">
                    <dt className="text-[#64748B] font-medium">Email</dt>
                    <dd className="text-[#1A2233] tabular-mono text-right truncate">
                      {authState.profile.email}
                    </dd>
                  </div>
                  {authState.profile.departmentName && (
                    <div className="px-3 py-2 flex items-center justify-between gap-3">
                      <dt className="text-[#64748B] font-medium">Department</dt>
                      <dd className="text-[#1A2233] font-medium text-right truncate">
                        {authState.profile.departmentName}
                      </dd>
                    </div>
                  )}
                </dl>
              )}

              {errorMsg && (
                <p className="text-[12px] font-medium text-[#C93636]">
                  {errorMsg}
                </p>
              )}
              {infoMsg && (
                <p className="text-[12px] font-medium text-[#103778] bg-[#F6F8FB] border border-[#E5E9F0] rounded-[4px] px-3 py-2">
                  {infoMsg}
                </p>
              )}

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  disabled={checkingStatus}
                  onClick={() => void handleCheckStatus()}
                  className="btn-navy-cta disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${checkingStatus ? "animate-spin" : ""}`}
                  />
                  <span>{checkingStatus ? "Checking..." : "Check Status"}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSignOut()}
                  className="h-10 px-3 rounded-[4px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#475569] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          ) : (
            <div>
              {/* Crisp Tab Switcher: Sign In | Request Access */}
              <div
                role="tablist"
                aria-label="Faculty authentication mode"
                className="grid grid-cols-2 hairline-b bg-[#F6F8FB]"
              >
                {(
                  [
                    { id: "signin", label: "Sign In" },
                    { id: "signup", label: "Request Access" },
                  ] as const
                ).map((item) => {
                  const isActive = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      id={`auth-tab-${item.id}`}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-controls={`auth-panel-${item.id}`}
                      tabIndex={isActive ? 0 : -1}
                      onClick={() => {
                        setTab(item.id);
                        setErrorMsg(null);
                        setInfoMsg(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                          e.preventDefault();
                          const nextTab = tab === "signin" ? "signup" : "signin";
                          setTab(nextTab);
                          setErrorMsg(null);
                          setInfoMsg(null);
                          document.getElementById(`auth-tab-${nextTab}`)?.focus();
                        }
                      }}
                      className={`relative py-3 text-[13px] font-bold cursor-pointer transition-colors duration-100 ${
                        isActive
                          ? "bg-white text-[#103778]"
                          : "text-[#64748B] hover:text-[#1A2233]"
                      }`}
                    >
                      {item.label}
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

              {tab === "signin" ? (
                <form
                  id="auth-panel-signin"
                  role="tabpanel"
                  aria-labelledby="auth-tab-signin"
                  onSubmit={handleSignIn}
                  className="p-5 space-y-3.5"
                >
                  <div>
                    <h1 className="text-[15.5px] font-bold text-[#1A2233]">
                      Faculty Sign In
                    </h1>
                    <p className="text-[12.5px] text-[#64748B] mt-0.5 leading-[1.45]">
                      Sign in with your approved college account to take attendance and view registers.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="wall-signin-email"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Email Address
                    </label>
                    <input
                      id="wall-signin-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      placeholder="faculty@example.com"
                      className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="wall-signin-password"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Password
                    </label>
                    <input
                      id="wall-signin-password"
                      name="password"
                      type="password"
                      autoComplete="current-password"
                      required
                      minLength={6}
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                    />
                  </div>

                  {errorMsg && (
                    <p className="text-[12px] font-medium text-[#C93636]">
                      {errorMsg}
                    </p>
                  )}
                  {infoMsg && (
                    <p className="text-[12px] font-medium text-[#103778]">
                      {infoMsg}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={busy}
                    className="btn-navy-cta disabled:opacity-60"
                  >
                    {busy ? "Signing In..." : "Sign In"}
                  </button>

                  <p className="text-[12px] text-[#64748B] text-center pt-1">
                    New faculty member?{" "}
                    <button
                      type="button"
                      onClick={() => {
                        setTab("signup");
                        setErrorMsg(null);
                        setInfoMsg(null);
                      }}
                      className="font-semibold text-[#103778] hover:underline cursor-pointer"
                    >
                      Request Access
                    </button>
                  </p>
                </form>
              ) : (
                <form
                  id="auth-panel-signup"
                  role="tabpanel"
                  aria-labelledby="auth-tab-signup"
                  onSubmit={handleSignUpRequest}
                  className="p-5 space-y-3"
                >
                  <div>
                    <h1 className="text-[15.5px] font-bold text-[#1A2233]">
                      Request Faculty Access
                    </h1>
                    <p className="text-[12.5px] text-[#64748B] mt-0.5 leading-[1.45]">
                      Submit your details for approval by the Vice Principal. Access opens once approved.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="wall-signup-name"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Full Name
                    </label>
                    <input
                      id="wall-signup-name"
                      name="display_name"
                      type="text"
                      autoComplete="name"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g. Ms. A. Lotha"
                      className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="wall-signup-phone"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Phone Number
                    </label>
                    <input
                      id="wall-signup-phone"
                      name="phone"
                      type="tel"
                      autoComplete="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="e.g. 9876543210"
                      className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="wall-signup-email"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Email Address
                    </label>
                    <input
                      id="wall-signup-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                      value={signupEmail}
                      onChange={(e) => setSignupEmail(e.target.value)}
                      placeholder="faculty@example.com"
                      className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="wall-signup-department"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Department
                    </label>
                    <select
                      id="wall-signup-department"
                      name="department_name"
                      required
                      value={departmentName}
                      onChange={(e) => setDepartmentName(e.target.value)}
                      className="w-full h-10 px-2.5 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                    >
                      <option value="">Select department</option>
                      {departmentOptions.map((dept) => (
                        <option key={dept} value={dept}>
                          {dept}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="wall-signup-password"
                      className="block text-[12px] font-semibold text-[#475569] mb-1"
                    >
                      Password
                    </label>
                    <input
                      id="wall-signup-password"
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={6}
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      placeholder="Create a password (min 6 chars)"
                      className="w-full h-10 px-3 text-[16px] md:text-[13.5px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
                    />
                  </div>

                  <div className="px-3 py-2 rounded-[4px] bg-[#F6F8FB] border border-[#E5E9F0] flex items-start gap-2 text-[11.5px] text-[#475569] leading-[1.4]">
                    <ShieldCheck className="w-4 h-4 text-[#103778] shrink-0 mt-0.5" />
                    <span>
                      Approval is managed by the Vice Principal. Your department and phone number will be shown on the request.
                    </span>
                  </div>

                  {errorMsg && (
                    <p className="text-[12px] font-medium text-[#C93636]">
                      {errorMsg}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={busy}
                    className="btn-navy-cta disabled:opacity-60"
                  >
                    {busy ? "Submitting Request..." : "Request Approval"}
                  </button>

                  <p className="text-[12px] text-[#64748B] text-center pt-1">
                    Already approved?{" "}
                    <button
                      type="button"
                      onClick={() => {
                        setTab("signin");
                        setErrorMsg(null);
                        setInfoMsg(null);
                      }}
                      className="font-semibold text-[#103778] hover:underline cursor-pointer"
                    >
                      Sign In
                    </button>
                  </p>
                </form>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
