"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, UserCheck, X } from "lucide-react";
import {
  getInstitutionSettings,
  subscribeSettings,
  updateInstitutionSettings,
} from "@/lib/settings";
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
}

export function FacultyModal({ open, onClose }: FacultyModalProps) {
  const settings = useInstitutionSettings();
  const [customFaculty, setCustomFaculty] = useState("");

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

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A2233]/35 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="faculty-switcher-title"
      onClick={onClose}
    >
      <div
        className="modal-panel w-full sm:max-w-[400px] p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 hairline-b">
          <div>
            <h2
              id="faculty-switcher-title"
              className="text-[15px] font-bold text-[#1A2233]"
            >
              Active Faculty Profile
            </h2>
            <p className="text-[12px] text-[#64748B] mt-0.5">
              {settings.college_name} • {settings.department_name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close faculty switcher"
            className="w-9 h-9 inline-flex items-center justify-center text-[#475569] hover:text-[#1A2233] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="py-2 divide-y divide-[#E5E9F0] max-h-[240px] overflow-y-auto">
          {settings.faculty_profiles.map((profile) => {
            const isActive = profile === settings.faculty_name;
            return (
              <button
                key={profile}
                type="button"
                onClick={() => handleSelectProfile(profile)}
                className="w-full py-2.5 px-1 flex items-center justify-between text-left cursor-pointer hover:bg-[#F8FAFC] transition-colors duration-100"
              >
                <span className="flex items-center gap-2.5">
                  <UserCheck
                    className={`w-4 h-4 ${
                      isActive ? "text-[#103778]" : "text-[#94A3B8]"
                    }`}
                  />
                  <span
                    className={`text-[14px] ${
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

        <form onSubmit={handleAddCustom} className="pt-3 hairline-t flex gap-2">
          <input
            type="text"
            value={customFaculty}
            onChange={(e) => setCustomFaculty(e.target.value)}
            placeholder="Switch to another faculty name..."
            className="flex-1 h-9 px-2.5 text-[13px] border border-[#CBD5E1] rounded-[4px] bg-white text-[#1A2233] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#103778]"
          />
          <button
            type="submit"
            className="h-9 px-3 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[12px] font-semibold cursor-pointer"
          >
            Set
          </button>
        </form>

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
