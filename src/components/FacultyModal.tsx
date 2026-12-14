"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Check, LogOut, RefreshCw, ShieldCheck, UserCheck, X } from "lucide-react";
import {
  getInstitutionSettings,
  subscribeSettings,
  updateInstitutionSettings,
} from "@/lib/settings";
import {
  getCloudAuthState,
  refreshLiveCloudProfile,
  signInFaculty,
  signOutFaculty,
  signUpFaculty,
  syncBidirectional,
  type CloudAuthState,
} from "@/lib/sync";
import type { InstitutionSettings } from "@/lib/types";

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
}

export function FacultyModal({ open, onClose, onAuthChanged }: FacultyModalProps) {
  const settings = useInstitutionSettings();
  const [customFaculty, setCustomFaculty] = useState("");
  const [authState, setAuthState] = useState<CloudAuthState>({
    configured: false,
    user: null,
  });
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAuthError(null);
    setAuthInfo(null);
    void getCloudAuthState().then((st) => {
      setAuthState(st);
      if (st.user && (typeof navigator === "undefined" || navigator.onLine)) {
        void refreshLiveCloudProfile()
          .then(setAuthState)
          .catch(() => {
            void getCloudAuthState().then(setAuthState);
          });
      }
    });
  }, [open]);

  if (!open) return null;

  const handleSelectProfile = (name: string) => {
    updateInstitutionSettings({ faculty_name: name });
    onClose();
  };

  const handleAddCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customFaculty.trim();
    if (!trimmed) return;
    updateInstitutionSettings({ faculty_name: trimmed });
    setCustomFaculty("");
    onClose();
  };

  const handleCloudAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthInfo(null);
    setAuthBusy(true);
    try {
      if (authMode === "signin") {
        await signInFaculty(email, password);
        setPassword("");
        const next = await getCloudAuthState();
        setAuthState(next);
        onAuthChanged?.();
        onClose();
      } else {
        const res = await signUpFaculty(email, password, displayName);
        setPassword("");
        if (res.needsEmailConfirmation) {
          setAuthInfo(
            "Verification email sent. Pre-approved emails activate right after confirming; others appear in the Admin Portal for approval."
          );
          setAuthMode("signin");
        } else if (res.pendingApproval) {
          setAuthInfo(
            "Account request submitted. Waiting for approval by the college administrator before you can sync."
          );
          setAuthMode("signin");
        } else {
          const next = await getCloudAuthState();
          setAuthState(next);
          onAuthChanged?.();
          onClose();
        }
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setAuthBusy(true);
    try {
      await signOutFaculty();
      const next = await getCloudAuthState();
      setAuthState(next);
      onAuthChanged?.();
      setAuthInfo("Signed out. Local offline register data remains available on this device.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleManualSync = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await syncBidirectional();
      setAuthInfo(res.message);
      onAuthChanged?.();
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
      onClick={onClose}
    >
      <div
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
                {authState.configured
                  ? "Faculty Account & Sync"
                  : "Active Faculty Profile"}
              </h2>
              <p className="text-[12px] text-[#64748B] mt-0.5 truncate">
                {settings.college_name} • {settings.department_name}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close faculty modal"
            className="w-9 h-9 inline-flex items-center justify-center text-[#475569] hover:text-[#1A2233] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Cloud Auth Section when Supabase is configured */}
        {authState.configured && (
          <div className="py-3 hairline-b">
            {authState.user ? (
              <div className="space-y-2.5">
                <div className="p-2.5 rounded-[4px] bg-[#ECF8F2] border border-[#CBEAD9] flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[13px] font-bold text-[#1A2233]">
                      <ShieldCheck className="w-4 h-4 text-[#3CB381] shrink-0" />
                      <span className="truncate">{authState.user.displayName}</span>
                    </div>
                    <div className="text-[11.5px] text-[#475569] truncate mt-0.5">
                      {authState.user.email} •{" "}
                      <span className="uppercase font-semibold">
                        {authState.user.role}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleManualSync}
                    className="flex-1 h-9 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${authBusy ? "animate-spin" : ""}`}
                    />
                    <span>Sync Now</span>
                  </button>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleSignOut}
                    className="h-9 px-3 rounded-[4px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#475569] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>

                {authState.user.role === "admin" && (
                  <Link
                    href="/admin"
                    onClick={onClose}
                    className="w-full h-9 rounded-[4px] border border-[#CBD5E1] bg-[#F6F8FB] hover:bg-[#EDF2F9] text-[#103778] text-[12.5px] font-bold inline-flex items-center justify-center"
                  >
                    Open Admin Portal →
                  </Link>
                )}
              </div>
            ) : (
              <form onSubmit={handleCloudAuthSubmit} className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#103778]">
                    {authMode === "signin"
                      ? "Faculty Cloud Sign In"
                      : "Register Faculty Account"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode((m) => (m === "signin" ? "signup" : "signin"));
                      setAuthError(null);
                    }}
                    className="text-[11.5px] font-semibold text-[#103778] hover:underline cursor-pointer"
                  >
                    {authMode === "signin" ? "Create Account" : "Back to Sign In"}
                  </button>
                </div>

                {authMode === "signup" && (
                  <input
                    id="faculty-signup-name"
                    name="display_name"
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Full Name (e.g. Ms. A. Lotha)"
                    className="w-full h-10 px-2.5 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] focus:outline-none focus:border-[#103778]"
                  />
                )}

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

                <button
                  type="submit"
                  disabled={authBusy}
                  className="w-full h-9 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12.5px] font-bold cursor-pointer disabled:opacity-60"
                >
                  {authBusy
                    ? "Authenticating..."
                    : authMode === "signin"
                      ? "Sign In & Sync College Data"
                      : "Create Faculty Account"}
                </button>
              </form>
            )}

            {authError && (
              <p className="text-[12px] font-medium text-[#E14C4C] mt-2">
                {authError}
              </p>
            )}
            {authInfo && (
              <p className="text-[12px] font-medium text-[#103778] mt-2">
                {authInfo}
              </p>
            )}
          </div>
        )}

        {/* Local Faculty Audit Stamp Switcher */}
        <div className="pt-3">
          <div className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#64748B] mb-1">
            Audit Stamp Profile
          </div>
          {settings.faculty_profiles.length === 0 ? (
            <p className="text-[12px] text-[#64748B] py-2 leading-[1.45]">
              No faculty names saved on this device yet. Enter your name below to stamp registers &amp; A4 PDFs.
            </p>
          ) : (
            <div className="divide-y divide-[#E5E9F0] max-h-[180px] overflow-y-auto">
              {settings.faculty_profiles.map((profile) => {
                const isActive = profile === settings.faculty_name;
                return (
                  <button
                    key={profile}
                    type="button"
                    onClick={() => handleSelectProfile(profile)}
                    className="w-full py-2 px-1 flex items-center justify-between text-left cursor-pointer hover:bg-[#F8FAFC] transition-colors duration-100"
                  >
                    <span className="flex items-center gap-2.5">
                      <UserCheck
                        className={`w-4 h-4 ${
                          isActive ? "text-[#103778]" : "text-[#94A3B8]"
                        }`}
                      />
                      <span
                        className={`text-[13.5px] ${
                          isActive
                            ? "font-bold text-[#103778]"
                            : "font-medium text-[#1A2233]"
                        }`}
                      >
                        {profile}
                      </span>
                    </span>
                    {isActive && <Check className="w-4 h-4 text-[#3CB381]" />}
                  </button>
                );
              })}
            </div>
          )}

          <form onSubmit={handleAddCustom} className="pt-2.5 hairline-t flex gap-2">
            <input
              id="faculty-custom-stamp"
              name="custom_faculty"
              type="text"
              value={customFaculty}
              onChange={(e) => setCustomFaculty(e.target.value)}
              placeholder="Enter your name (e.g. Ms. A. Lotha)"
              className="flex-1 h-10 px-2.5 text-[16px] md:text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
            />
            <button
              type="submit"
              className="h-10 px-3 rounded-[4px] border border-[#CBD5E1] bg-[#F6F8FB] hover:bg-[#F8FAFC] text-[#1A2233] text-[12px] font-semibold cursor-pointer"
            >
              Save
            </button>
          </form>
        </div>

        <div className="pt-3 mt-3 hairline-t flex items-center justify-between text-[12px]">
          <span className="text-[#64748B]">Used on audit stamps & A4 PDFs</span>
          <Link
            href="/manage?tab=college"
            onClick={onClose}
            className="font-semibold text-[#103778] hover:underline"
          >
            College Settings →
          </Link>
        </div>
      </div>
    </div>
  );
}
