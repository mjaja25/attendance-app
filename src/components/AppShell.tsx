"use client";

import type { ReactNode } from "react";
import { useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  ClipboardCheck,
  Settings,
  SlidersHorizontal,
  UserX,
} from "lucide-react";
import { FacultyModal, useInstitutionSettings } from "./FacultyModal";

export type PrimaryRoute = "roll-call" | "absentees" | "monthly" | "manage";

interface AppShellProps {
  activeRoute: PrimaryRoute;
  rightUtilityChip?: ReactNode;
  subTabsOverride?: ReactNode;
  children: ReactNode;
}

const DESKTOP_TABS: Array<{
  id: PrimaryRoute;
  label: string;
  href: string;
}> = [
  { id: "roll-call", label: "Roll Call", href: "/" },
  { id: "absentees", label: "Absentees", href: "/absentees" },
  { id: "monthly", label: "Monthly", href: "/monthly" },
];

const MOBILE_BOTTOM_TABS: Array<{
  id: PrimaryRoute;
  label: string;
  href: string;
  icon: typeof ClipboardCheck;
}> = [
  { id: "roll-call", label: "Roll Call", href: "/", icon: ClipboardCheck },
  { id: "absentees", label: "Absentees", href: "/absentees", icon: UserX },
  { id: "monthly", label: "Monthly", href: "/monthly", icon: BarChart3 },
  { id: "manage", label: "Manage", href: "/manage", icon: SlidersHorizontal },
];

export function AppShell({
  activeRoute,
  rightUtilityChip,
  subTabsOverride,
  children,
}: AppShellProps) {
  const settings = useInstitutionSettings();
  const [facultyModalOpen, setFacultyModalOpen] = useState(false);

  return (
    <div className="register-shell">
      {/* Global Top Utility Bar — 52px pure white */}
      <header className="h-[52px] px-4 bg-white hairline-b flex items-center justify-between gap-3 sticky top-0 z-30">
        <button
          type="button"
          onClick={() => setFacultyModalOpen(true)}
          className="inline-flex items-center gap-2 min-w-0 py-1.5 pr-2 text-left text-[#475569] hover:text-[#1A2233] cursor-pointer"
          aria-label="Open faculty profile and institution settings"
          title="Switch faculty profile for audit stamps"
        >
          <Settings className="w-[20px] h-[20px] shrink-0 text-[#475569]" strokeWidth={1.75} />
          <span className="text-[12.5px] font-semibold text-[#1A2233] truncate">
            {settings.faculty_name}
          </span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          {rightUtilityChip}
        </div>
      </header>

      {/* Top Context Tabs */}
      {subTabsOverride ? (
        <nav
          aria-label="Manage sections"
          className="bg-white hairline-b px-4 flex items-center justify-between"
        >
          <div className="flex items-center gap-5 overflow-x-auto scrollbar-none flex-1">
            {subTabsOverride}
          </div>
          {/* Desktop quick return to primary views */}
          <div className="hidden md:flex items-center gap-4 pl-4 border-l border-[#E5E9F0] shrink-0">
            {DESKTOP_TABS.map((tab) => (
              <Link
                key={tab.id}
                href={tab.href}
                className="py-2.5 text-[13px] font-semibold text-[#64748B] hover:text-[#103778] whitespace-nowrap"
              >
                {tab.label}
              </Link>
            ))}
          </div>
        </nav>
      ) : (
        <nav
          aria-label="Primary register views"
          className="bg-white hairline-b px-4 flex items-center justify-between"
        >
          <div className="flex items-center gap-6">
            {DESKTOP_TABS.map((tab) => {
              const isActive = tab.id === activeRoute;
              return (
                <Link
                  key={tab.id}
                  href={tab.href}
                  className={`relative py-2.5 text-[14px] font-semibold whitespace-nowrap transition-colors duration-100 ${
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
                </Link>
              );
            })}
          </div>

          <Link
            href="/manage"
            className="hidden md:inline-flex items-center gap-1.5 py-2.5 text-[13.5px] font-semibold text-[#64748B] hover:text-[#103778]"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Manage
          </Link>
        </nav>
      )}

      {/* Main Page Content */}
      <main className="flex-1 flex flex-col min-w-0 pb-[60px] md:pb-0">
        {children}
      </main>

      {/* Fixed Mobile Bottom 4-Tab Navigation (< 768px) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-[#E5E9F0] grid grid-cols-4 h-[60px]"
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      >
        {MOBILE_BOTTOM_TABS.map((tab) => {
          const isActive = tab.id === activeRoute;
          const Icon = tab.icon;
          return (
            <Link
              key={tab.id}
              href={tab.href}
              className={`relative flex flex-col items-center justify-center gap-1 text-[11px] transition-colors duration-100 ${
                isActive
                  ? "text-[#103778] font-bold"
                  : "text-[#94A3B8] font-medium"
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-1/2 -translate-x-1/2 w-10 h-[2px] bg-[#103778]"
                />
              )}
              <Icon className="w-[18px] h-[18px]" strokeWidth={isActive ? 2.2 : 1.75} />
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </nav>

      <FacultyModal
        open={facultyModalOpen}
        onClose={() => setFacultyModalOpen(false)}
      />
    </div>
  );
}
