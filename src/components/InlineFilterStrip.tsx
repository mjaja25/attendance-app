"use client";

import { useId } from "react";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export interface FilterOption {
  value: string;
  label: string;
}

export interface InlineSelectSlotProps {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  displayValue?: string;
  minWidthClass?: string;
  slotClassName?: string;
  name?: string;
}

export function InlineSelectSlot({
  label,
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  displayValue,
  minWidthClass = "flex-1",
  slotClassName = "",
  name,
}: InlineSelectSlotProps) {
  const autoId = useId();
  const fieldName = name ?? label.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const selectedOption = options.find((o) => o.value === value);
  const shownLabel = displayValue ?? selectedOption?.label ?? "—";

  return (
    <div className={`inline-filter-slot ${minWidthClass} ${slotClassName}`}>
      <label htmlFor={autoId} className="inline-filter-label">
        {label}
      </label>
      <div className="relative flex items-center min-w-0">
        <span className="text-[13px] sm:text-[13.5px] font-bold text-[#1A2233] leading-[1.3] truncate pr-3.5 pointer-events-none">
          {shownLabel}
        </span>
        <ChevronDown
          className="w-3 h-3 text-[#64748B] shrink-0 absolute right-0 pointer-events-none"
          strokeWidth={2.5}
        />
        <select
          id={autoId}
          name={fieldName}
          aria-label={ariaLabel ?? label}
          value={value}
          disabled={disabled || options.length === 0}
          onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 w-full h-full opacity-0 text-[16px] cursor-pointer disabled:cursor-not-allowed"
        >
          {options.length === 0 ? (
            <option value="">None</option>
          ) : (
            options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))
          )}
        </select>
      </div>
    </div>
  );
}

export function InlineFilterStrip({
  children,
  className = "inline-filter-strip",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={className}>{children}</div>;
}
