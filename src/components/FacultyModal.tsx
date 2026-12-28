"use client";

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { LogOut, RefreshCw, ShieldCheck, X } from "lucide-react";
import {
  getInstitutionSettings,
  subscribeSettings,
} from "@/lib/settings";
import {
  getCloudAuthState,
  getUnsyncedQueueCount,
  refreshLiveCloudProfile,
  signInFaculty,
  signOutFaculty,
  syncBidirectional,
  type CloudAuthState,
} from "@/lib/sync";
import type { InstitutionSettings } from "@/lib/types";
import { useAppBootstrap } from "./useAppBootstrap";
import { useModalA11y } from "./useModalA11y";

export function useInstitutionSettings(): InstitutionSettings {
  const [settings, setSettings] = useState<InstitutionSettings>(() =>
    getInstitutionSettings()
  );

  useEffect(() => {
    setSettings(getInstitutionSettings());
    return subscribeSettings(() => {
      setSettings(getInstitutionSettings());
    });
  }, []);

  return settings;
}

interface FacultyModalProps {
  open: boolean;
  onClose: () => void;
  onAuthChanged?: () => void;
  onNavigate?: (
    e: ReactMouseEvent<HTMLAnchorElement>,
    href: string,
    label: string
  ) => void;
}

export function FacultyModal({
  open,
  onClose,
  onAuthChanged,
  onNavigate,
}: FacultyModalProps) {
  const settings = useInstitutionSettings();
  const { applyAuthState, refreshAuthState } = useAppBootstrap();
  const [authState, setAuthState] = useState<CloudAuthState>({
    configured: false,
    status: "unconfigured",
    user: null,
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);
  const [confirmSignOutCount, setConfirmSignOutCount] = useState<number | null>(
    null
  );
  const [confirmDiscardStep, setConfirmDiscardStep] = useState(false);
  const modalPanelRef = useRef<HTMLDivElement>(null);

  useModalA11y({
    open,
    onClose,
    containerRef: modalPanelRef,
    disabled: authBusy,
  });

  useEffect(() => {
    if (!open) return;
    let active = true;
    setAuthError(null);
    setAuthInfo(null);
    setConfirmSignOutCount(null);
    setConfirmDiscardStep(false);
    void getCloudAuthState()
      .then((st) => {
        if (!active) return;
        setAuthState(st);
        if (st.user && (typeof navigator === "undefined" || navigator.onLine)) {
          void refreshLiveCloudProfile()
            .then((live) => {
              if (!active) return;
              setAuthState(live);
              applyAuthState(live);
            })
            .catch(() => {
              void getCloudAuthState()
                .then((fallbackState) => {
                  if (active) setAuthState(fallbackState);
                })
                .catch(() => undefined);
            });
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open, applyAuthState]);

  if (!open) return null;

  const pendingAdminCount =
    authState.user?.role === "admin" ? authState.pendingRequestCount ?? 0 : 0;

  const handleCloudSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthInfo(null);
    setAuthBusy(true);
    try {
      const next = await signInFaculty(email, password);
      setPassword("");
      setAuthState(next);
      applyAuthState(next);
      onAuthChanged?.();
      if (next.status === "approved") {
        onClose();
      } else {
        setAuthInfo(
          next.status === "pending"
            ? "Your account is pending Vice Principal approval."
            : "Your account has been deactivated."
        );
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setAuthBusy(false);
    }
  };

  const executeSignOut = async (clearLocalCache: boolean) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signOutFaculty({ clearLocalCache });
      setConfirmSignOutCount(null);
      setConfirmDiscardStep(false);
      const next = await refreshAuthState({ force: true });
      setAuthState(next);
      onAuthChanged?.();
      onClose();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Could not sign out.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleRequestSignOut = async () => {
    setAuthError(null);
    setConfirmDiscardStep(false);
    const unsynced = await getUnsyncedQueueCount().catch(() => 0);
    if (unsynced > 0) {
      setConfirmSignOutCount(unsynced);
      return;
    }
    await executeSignOut(true);
  };

  const handleManualSync = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await syncBidirectional();
      setAuthInfo(res.message);
      onAuthChanged?.();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : "Could not complete cloud sync."
      );
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="faculty-switcher-title"
      onClick={() => {
        if (!authBusy) onClose();
      }}
    >
      <div
        ref={modalPanelRef}
        className="modal-panel w-full sm:max-w-[420px] max-h-[90dvh] overflow-y-auto p-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))] sm:pb-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 hairline-b">
          <div className="flex items-center gap-2.5 min-w-0">
            <Image
              src="/icons/mtc-logo.png"
              alt=""
              width={32}
              height={31}
              className="w-[32px] h-[31px] shrink-0 object-contain"
            />
            <div className="min-w-0">
              <h2
                id="faculty-switcher-title"
                className="text-[15px] font-bold text-[#1A2233]"
              >
                Faculty Account &amp; Sync
              </h2>
              <p className="text-[12px] text-[#64748B] mt-0.5 truncate">
                {settings.department_name
                  ? `${settings.college_name} • ${settings.department_name}`
                  : settings.college_name}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={authBusy}
            onClick={onClose}
            aria-label="Close faculty modal"
            className="w-10 h-10 inline-flex items-center justify-center text-[#475569] hover:text-[#1A2233] cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="py-3">
          {authState.user ? (
            <div className="space-y-3">
              <div className="p-3 rounded-[4px] bg-[#ECF8F2] border border-[#CBEAD9] space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[13.5px] font-bold text-[#1A2233] min-w-0">
                    <ShieldCheck className="w-4 h-4 text-[#1E7E57] shrink-0" />
                    <span className="truncate">{authState.user.displayName}</span>
                  </div>
                  <span className="px-1.5 py-0.5 rounded-[4px] bg-white border border-[#CBEAD9] text-[#1E7E57] text-[10px] font-bold uppercase tracking-[0.04em] shrink-0">
                    {authState.user.role}
                  </span>
                </div>
                <div className="text-[12px] text-[#475569] tabular-mono truncate">
                  {authState.user.email}
                </div>
                {(authState.user.phone || authState.user.departmentName) && (
                  <div className="text-[12px] text-[#475569] truncate">
                    {[authState.user.departmentName, authState.user.phone]
                      .filter(Boolean)
                      .join(" • ")}
                  </div>
                )}
              </div>

              <p className="text-[11.5px] text-[#64748B] leading-[1.4]">
                Registers and A4 PDFs are automatically stamped with your approved faculty account name and department.
              </p>

              {confirmSignOutCount !== null ? (
                <div className="p-3 rounded-[4px] bg-[#FEF5E7] border border-[#F5D0A9] space-y-2.5">
                  <p className="text-[12px] font-medium text-[#1A2233] leading-[1.45]">
                    You have <strong className="tabular-mono">{confirmSignOutCount}</strong> unsynced local change
                    {confirmSignOutCount === 1 ? "" : "s"} waiting on this device.
                  </p>
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={() => void executeSignOut(false)}
                      className="h-10 px-3 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12px] font-bold cursor-pointer disabled:opacity-60"
                    >
                      Sign Out &amp; Keep Changes Queued
                    </button>
                    <div className="flex gap-2">
                      {!confirmDiscardStep ? (
                        <button
                          type="button"
                          disabled={authBusy}
                          onClick={() => setConfirmDiscardStep(true)}
                          className="flex-1 h-10 px-3 rounded-[4px] border border-[#F5C2C2] bg-[#FDECEC] text-[#C93636] text-[12px] font-semibold cursor-pointer disabled:opacity-60"
                        >
                          Discard &amp; Sign Out
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={authBusy}
                          onClick={() => void executeSignOut(true)}
                          className="flex-1 h-10 px-3 rounded-[4px] bg-[#C93636] text-white text-[12px] font-bold cursor-pointer disabled:opacity-60"
                        >
                          Confirm Discard ({confirmSignOutCount})
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={authBusy}
                        onClick={() => {
                          setConfirmSignOutCount(null);
                          setConfirmDiscardStep(false);
                        }}
                        className="h-10 px-3 rounded-[4px] border border-[#CBD5E1] bg-white text-[#475569] text-[12px] font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void handleManualSync()}
                    className="flex-1 h-10 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${authBusy ? "animate-spin" : ""}`}
                    />
                    <span>Sync Now</span>
                  </button>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void handleRequestSignOut()}
                    className="h-10 px-3 rounded-[4px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#475569] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}

              {authState.user.role === "admin" && (
                <Link
                  href="/admin"
                  onClick={(e) => {
                    onClose();
                    onNavigate?.(e, "/admin", "Admin Portal");
                  }}
                  className="w-full h-10 rounded-[4px] border border-[#CBD5E1] bg-[#F6F8FB] hover:bg-[#EDF2F9] text-[#103778] text-[12.5px] font-bold inline-flex items-center justify-center gap-2"
                >
                  <span>Open Admin Portal</span>
                  {pendingAdminCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-[4px] bg-[#FEF5E7] border border-[#F5D0A9] text-[#B45309] text-[10.5px] font-bold tabular-mono leading-none">
                      {pendingAdminCount} Pending
                    </span>
                  )}
                  <span aria-hidden="true">→</span>
                </Link>
              )}
            </div>
          ) : authState.configured ? (
            <form onSubmit={handleCloudSignIn} className="space-y-2.5">
              <div className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#103778]">
                Faculty Cloud Sign In
              </div>
              <div>
                <label
                  htmlFor="faculty-auth-email"
                  className="block text-[12px] font-semibold text-[#475569] mb-1"
                >
                  Faculty Email
                </label>
                <input
                  id="faculty-auth-email"
                  name="email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Faculty email address"
                  className="w-full h-10 px-2.5 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>
              <div>
                <label
                  htmlFor="faculty-auth-password"
                  className="block text-[12px] font-semibold text-[#475569] mb-1"
                >
                  Password
                </label>
                <input
                  id="faculty-auth-password"
                  name="password"
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password (6+ chars)"
                  className="w-full h-10 px-2.5 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                />
              </div>
              <button
                type="submit"
                disabled={authBusy}
                className="w-full h-10 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold cursor-pointer disabled:opacity-60"
              >
                {authBusy ? "Authenticating..." : "Sign In"}
              </button>
            </form>
          ) : (
            <p className="text-[12.5px] text-[#64748B]">
              Supabase cloud auth is not configured on this device.
            </p>
          )}

          {authError && (
            <p className="text-[12px] font-medium text-[#C93636] mt-2">
              {authError}
            </p>
          )}
          {authInfo && (
            <p className="text-[12px] font-medium text-[#103778] mt-2">
              {authInfo}
            </p>
          )}
        </div>

        <div className="pt-3 hairline-t flex items-center justify-between text-[12px]">
          <span className="text-[#64748B]">College settings &amp; backups</span>
          <Link
            href="/manage?tab=college"
            onClick={(e) => {
              onClose();
              onNavigate?.(e, "/manage?tab=college", "College Settings");
            }}
            className="min-h-[40px] inline-flex items-center font-semibold text-[#103778] hover:underline"
          >
            College Settings →
          </Link>
        </div>
      </div>
    </div>
  );
}
