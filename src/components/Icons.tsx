import type { SVGProps } from "react";

export interface AcademicIconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  duotone?: boolean;
}

export type SyncCloudState = "offline" | "pending" | "syncing" | "synced";

export interface SyncCloudIconProps extends AcademicIconProps {
  state: SyncCloudState;
}

const BASE_PROPS = {
  viewBox: "0 0 24 24",
  width: 24,
  height: 24,
  fill: "none",
  strokeWidth: 1.75,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

/** 1. Clipboard / Register Roll Call */
export function RollCallIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <rect
        x="5"
        y="4.5"
        width="14"
        height="16.5"
        rx="2"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path d="M9 4.5h6v2a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-2Z" fill={duotone ? "#FFFFFF" : "none"} />
      <path d="M8.5 11.5h7" />
      <path d="M8.5 15h4" />
      <path d="m14.2 15.2 1.2 1.2 2.4-2.4" />
    </svg>
  );
}

/** 2. Daily Absentees Roster */
export function AbsenteesIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <circle cx="9.5" cy="8.5" r="3.25" fill={duotone ? "#DCE6F7" : "none"} />
      <path
        d="M3.75 19.25c0-3 2.55-5.25 5.75-5.25s5.75 2.25 5.75 5.25"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path d="m16.25 9.25 4 4" />
      <path d="m20.25 9.25-4 4" />
    </svg>
  );
}

/** 3. Monthly Consolidation Chart / Ledger */
export function MonthlyIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <rect
        x="3.75"
        y="4"
        width="16.5"
        height="16"
        rx="2"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path d="M3.75 8.5h16.5" />
      <path d="M8 16.5v-3" />
      <path d="M12 16.5v-5" />
      <path d="M16 16.5v-2" />
    </svg>
  );
}

/** 4. Manage Lists & Master Data */
export function ManageIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <rect
        x="3.75"
        y="4.5"
        width="16.5"
        height="15"
        rx="2"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path d="M7.5 9.25h9" />
      <path d="M7.5 14.75h9" />
      <circle cx="10.25" cy="9.25" r="1.6" fill={duotone ? "#FFFFFF" : "none"} />
      <circle cx="14" cy="14.75" r="1.6" fill={duotone ? "#FFFFFF" : "none"} />
    </svg>
  );
}

/** 5. Sync Cloud (offline | pending | syncing | synced) */
export function SyncCloudIcon({
  state,
  duotone = false,
  className,
  ...props
}: SyncCloudIconProps) {
  const fill = !duotone
    ? "none"
    : state === "synced"
      ? "#ECF8F2"
      : state === "pending"
        ? "#FEF5E7"
        : state === "syncing"
          ? "#DCE6F7"
          : "#F1F5F9";

  const stroke =
    state === "synced"
      ? "#1E7E57"
      : state === "pending"
        ? "#B45309"
        : state === "syncing"
          ? "#103778"
          : "currentColor";

  return (
    <svg {...BASE_PROPS} stroke={stroke} className={className} {...props}>
      <path
        d="M6.8 18.25h10.2a3.75 3.75 0 0 0 .5-7.47 5.25 5.25 0 0 0-10.1-1.3 3.75 3.75 0 0 0-.6 8.77Z"
        fill={fill}
      />
      {state === "synced" && <path d="m9.6 13.7 1.7 1.7 3.3-3.4" />}
      {state === "pending" && (
        <>
          <path d="M12 10.6v3.1" />
          <path d="M12 15.9h.01" />
        </>
      )}
      {state === "offline" && <path d="m9.2 11.2 5.6 5.6" />}
      {state === "syncing" && (
        <g className="sync-cloud-spinner">
          <path d="M14.3 12.1a2.6 2.6 0 0 0-4.4-.5" />
          <path d="M9.7 14.3a2.6 2.6 0 0 0 4.4.5" />
        </g>
      )}
    </svg>
  );
}

/** 6. Official A4 PDF Export */
export function PdfExportIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <path
        d="M6.5 3.5h7.2L18 7.8v11.4a1.3 1.3 0 0 1-1.3 1.3H6.5a1.3 1.3 0 0 1-1.3-1.3V4.8A1.3 1.3 0 0 1 6.5 3.5Z"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path d="M13.5 3.5V8H18" fill={duotone ? "#FFFFFF" : "none"} />
      <path d="M11.6 11v5.2" />
      <path d="m9.3 14.2 2.3 2.3 2.3-2.3" />
    </svg>
  );
}

/** 7. Lock Month Register (Crimson Duotone) */
export function LockMonthIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <path d="M8.25 10.5V7.75a3.75 3.75 0 0 1 7.5 0v2.75" />
      <rect
        x="5"
        y="10.5"
        width="14"
        height="10"
        rx="2"
        fill={duotone ? "#FDECEC" : "none"}
      />
      <circle cx="12" cy="15.25" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 8. Unlock Month Register (Navy Duotone) */
export function UnlockMonthIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <path d="M8.25 10.5V7.75a3.75 3.75 0 0 1 6.85-2.1" />
      <rect
        x="5"
        y="10.5"
        width="14"
        height="10"
        rx="2"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <circle cx="12" cy="15.25" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 9. Import Excel (.xlsx / .xls) */
export function ImportExcelIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <rect
        x="4"
        y="4.5"
        width="16"
        height="15"
        rx="2"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path d="M4 9.5h16" />
      <path d="M9.5 9.5v10" />
      <path d="M14.75 16.5v-4.2" />
      <path d="m12.85 14 1.9-1.9 1.9 1.9" />
    </svg>
  );
}

/** 10. Archive Box */
export function ArchiveIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <rect
        x="3.5"
        y="4.5"
        width="17"
        height="4"
        rx="1"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path
        d="M5 8.5v9.25a1.75 1.75 0 0 0 1.75 1.75h10.5A1.75 1.75 0 0 0 19 17.75V8.5"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path d="M9.75 12.75h4.5" />
    </svg>
  );
}

/** 11. Copy for WhatsApp */
export function CopyWhatsAppIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <path
        d="M5 19.25 6.2 15.8A7.5 7.5 0 1 1 8.9 18.2L5 19.25Z"
        fill={duotone ? "#ECF8F2" : "none"}
      />
      <path d="M9.5 11.5h5" />
      <path d="M9.5 14h3" />
    </svg>
  );
}

/** 12. Institution / Faculty Settings */
export function SettingsIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <circle cx="12" cy="12" r="7.2" fill={duotone ? "#DCE6F7" : "none"} />
      <circle cx="12" cy="12" r="2.75" fill={duotone ? "#FFFFFF" : "none"} />
      <path d="M12 2.75v2" />
      <path d="M12 19.25v2" />
      <path d="M2.75 12h2" />
      <path d="M19.25 12h2" />
      <path d="m5.46 5.46 1.42 1.42" />
      <path d="m17.12 17.12 1.42 1.42" />
      <path d="m18.54 5.46-1.42 1.42" />
      <path d="m6.88 17.12-1.42 1.42" />
    </svg>
  );
}

/** 13. Calendar Date Trigger */
export function CalendarIcon({ duotone = false, className, ...props }: AcademicIconProps) {
  return (
    <svg {...BASE_PROPS} stroke="currentColor" className={className} {...props}>
      <rect
        x="3.75"
        y="5.5"
        width="16.5"
        height="14.5"
        rx="2"
        fill={duotone ? "#DCE6F7" : "none"}
      />
      <path d="M3.75 10h16.5" />
      <path d="M8.25 3.5v3.25" />
      <path d="M15.75 3.5v3.25" />
      <path d="M8.5 14h2" />
      <path d="M13.5 14h2" />
    </svg>
  );
}
