"use client";

import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { FacultyModal, useInstitutionSettings } from "./FacultyModal";
import {
  AbsenteesIcon,
  ManageIcon,
  MonthlyIcon,
  RollCallIcon,
  SettingsIcon,
  type AcademicIconProps,
} from "./Icons";
import { useAppBootstrap } from "./useAppBootstrap";

export type PrimaryRoute = "roll-call" | "absentees" | "monthly" | "manage" | "admin";

interface AppShellProps {
  activeRoute: PrimaryRoute;
  rightUtilityChip?: ReactNode;
  subTabsOverride?: ReactNode;
  isBusy?: boolean;
  swUpdateReady?: boolean;
  onApplySwUpdate?: () => void;
  facultyModalOpen?: boolean;
  onFacultyModalOpenChange?: (open: boolean) => void;
  onAuthChanged?: () => void;
  onNavigate?: (
    e: ReactMouseEvent<HTMLAnchorElement>,
    href: string,
    label: string
  ) => void;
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
  icon: (props: AcademicIconProps) => ReactNode;
}> = [
  { id: "roll-call", label: "Roll Call", href: "/", icon: RollCallIcon },
  { id: "absentees", label: "Absentees", href: "/absentees", icon: AbsenteesIcon },
  { id: "monthly", label: "Monthly", href: "/monthly", icon: MonthlyIcon },
  { id: "manage", label: "Manage", href: "/manage", icon: ManageIcon },
];

// Tracks previous tab index across instant route changes so the 2px hairline slides smoothly.
let lastMobileTabIdx: number | null = null;

export function AppShell({
  activeRoute,
  rightUtilityChip,
  subTabsOverride,
  isBusy = false,
  swUpdateReady = false,
  onApplySwUpdate,
  facultyModalOpen: controlledOpen,
  onFacultyModalOpenChange,
  onAuthChanged,
  onNavigate,
  children,
}: AppShellProps) {
  const settings = useInstitutionSettings();
  const { isSyncing, authState } = useAppBootstrap();
  const [internalOpen, setInternalOpen] = useState(false);
  const pendingAdminCount =
    authState.user?.role === "admin" ? authState.pendingRequestCount ?? 0 : 0;

  const activeTabIdx = MOBILE_BOTTOM_TABS.findIndex(
    (tab) => tab.id === activeRoute
  );
  const hasActiveMobileTab = activeTabIdx >= 0;
  const [indicatorIdx, setIndicatorIdx] = useState<number>(() =>
    hasActiveMobileTab
      ? lastMobileTabIdx !== null
        ? lastMobileTabIdx
        : activeTabIdx
      : 0
  );

  useEffect(() => {
    if (!hasActiveMobileTab) {
      lastMobileTabIdx = null;
      return;
    }
    lastMobileTabIdx = activeTabIdx;
    if (indicatorIdx === activeTabIdx) return;
    const raf = requestAnimationFrame(() => {
      setIndicatorIdx(activeTabIdx);
    });
    return () => cancelAnimationFrame(raf);
  }, [activeTabIdx, hasActiveMobileTab, indicatorIdx]);

  const showActivityBar = isBusy || isSyncing;
  const isModalOpen = controlledOpen ?? internalOpen;
  const setModalOpen = (next: boolean) => {
    setInternalOpen(next);
    onFacultyModalOpenChange?.(next);
  };

  return (
    <div className="register-shell">
      {/* Service Worker Update Strip */}
      {swUpdateReady && (
        <div className="px-4 py-2 bg-[#103778] text-white flex items-center justify-between gap-2 text-[12px]">
          <span className="font-medium">
            A newer version of College Attendance Register is ready.
          </span>
          <button
            type="button"
            onClick={onApplySwUpdate}
            className="min-h-[40px] px-3 rounded-[4px] bg-white text-[#103778] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Reload</span>
          </button>
        </div>
      )}

      {/* Global Top Utility Bar — 52px pure white */}
      <header className="relative h-[52px] px-3 sm:px-4 bg-white hairline-b flex items-center justify-between gap-2.5 sticky top-0 z-30">
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-2.5 min-w-0 py-1 pr-1.5 text-left group cursor-pointer"
          aria-label="Open faculty profile and cloud sign-in"
          title="Faculty account, cloud sync & audit stamps"
        >
          <Image
            src="/icons/mtc-logo.png"
            alt=""
            width={28}
            height={27}
            priority
            className="w-[28px] h-[27px] shrink-0 object-contain"
          />
          <span className="min-w-0 flex flex-col">
            <span className="text-[12.5px] sm:text-[13px] font-bold text-[#103778] leading-[1.15] truncate">
              {settings.college_name}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#64748B] group-hover:text-[#1A2233] leading-[1.2] mt-0.5 truncate">
              <span className="truncate">
                {authState.user?.displayName ||
                  settings.faculty_name ||
                  "Faculty Account"}
              </span>
              {pendingAdminCount > 0 && (
                <span
                  aria-label={`${pendingAdminCount} pending faculty approval request${pendingAdminCount === 1 ? "" : "s"}`}
                  className="px-1.5 py-[1px] rounded-[4px] bg-[#FEF5E7] border border-[#F5D0A9] text-[#B45309] text-[9.5px] font-bold tabular-mono leading-[1.2] shrink-0"
                >
                  {pendingAdminCount}
                </span>
              )}
              <SettingsIcon
                duotone
                className="w-[12px] h-[12px] shrink-0 text-[#475569]"
              />
            </span>
          </span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          {rightUtilityChip}
        </div>

        {/* 2px Global Activity Bar (flush to bottom header border, zero layout shift) */}
        <div
          aria-hidden="true"
          className="header-activity-bar"
          data-active={showActivityBar ? "true" : "false"}
        />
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
          <div className="hidden md:flex items-center gap-4 pl-4 border-l border-[#E5E9F0] shrink-0">
            {DESKTOP_TABS.map((tab) => (
              <Link
                key={tab.id}
                href={tab.href}
                prefetch
                onClick={(e) => onNavigate?.(e, tab.href, tab.label)}
                className="py-2.5 text-[13px] font-semibold text-[#64748B] hover:text-[#103778] whitespace-nowrap"
              >
                {tab.label}
              </Link>
            ))}
            {activeRoute === "admin" && (
              <Link
                href="/manage"
                prefetch
                onClick={(e) => onNavigate?.(e, "/manage", "Manage")}
                className="py-2.5 text-[13px] font-semibold text-[#64748B] hover:text-[#103778] whitespace-nowrap"
              >
                Manage
              </Link>
            )}
          </div>
        </nav>
      ) : (
        <nav
          aria-label="Primary register views"
          className="hidden md:flex bg-white hairline-b px-4 items-center justify-between"
        >
          <div className="flex items-center gap-6">
            {DESKTOP_TABS.map((tab) => {
              const isActive = tab.id === activeRoute;
              return (
                <Link
                  key={tab.id}
                  href={tab.href}
                  prefetch
                  aria-current={isActive ? "page" : undefined}
                  onClick={(e) => onNavigate?.(e, tab.href, tab.label)}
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
            prefetch
            onClick={(e) => onNavigate?.(e, "/manage", "Manage")}
            className="hidden md:inline-flex items-center gap-1.5 py-2.5 text-[13.5px] font-semibold text-[#64748B] hover:text-[#103778]"
          >
            <ManageIcon duotone={false} className="w-[16px] h-[16px]" />
            Manage
          </Link>
        </nav>
      )}

      {/* Main Page Content */}
      <main className="flex-1 flex flex-col min-w-0 pb-[calc(60px+env(safe-area-inset-bottom,0px))] md:pb-0">
        {children}
      </main>

      {/* Fixed Mobile Bottom 4-Tab Navigation (< 768px) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-[#E5E9F0] grid grid-cols-4 min-h-[60px]"
        style={
          {
            height: "calc(60px + env(safe-area-inset-bottom, 0px))",
            paddingBottom: "env(safe-area-inset-bottom, 0px)",
            ...(hasActiveMobileTab
              ? { "--active-tab-idx": String(indicatorIdx) }
              : {}),
          } as CSSProperties
        }
      >
        {hasActiveMobileTab && (
          <span aria-hidden="true" className="mobile-tab-indicator" />
        )}
        {MOBILE_BOTTOM_TABS.map((tab) => {
          const isActive = tab.id === activeRoute;
          const Icon = tab.icon;
          return (
            <Link
              key={tab.id}
              href={tab.href}
              prefetch
              aria-current={isActive ? "page" : undefined}
              onClick={(e) => onNavigate?.(e, tab.href, tab.label)}
              className={`relative flex flex-col items-center justify-center gap-1 text-[11px] transition-colors duration-100 ${
                isActive
                  ? "text-[#103778] font-bold"
                  : "text-[#64748B] font-medium"
              }`}
            >
              <Icon
                duotone={isActive}
                className="w-[20px] h-[20px]"
              />
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </nav>

      <FacultyModal
        open={isModalOpen}
        onClose={() => setModalOpen(false)}
        onAuthChanged={onAuthChanged}
        onNavigate={onNavigate}
      />
    </div>
  );
}
