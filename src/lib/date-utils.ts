const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export function parseLocalDateParts(dateStr: string): {
  year: number;
  month: number;
  day: number;
} | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(year, month - 1, day);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function formatShortDate(dateStr: string): string {
  const parts = parseLocalDateParts(dateStr);
  if (!parts) return dateStr;
  const monLabel = SHORT_MONTHS[parts.month - 1] ?? "Jan";
  return `${parts.day} ${monLabel}`;
}

export function formatLongDate(dateStr: string): string {
  const parts = parseLocalDateParts(dateStr);
  if (!parts) return dateStr;
  const monLabel = SHORT_MONTHS[parts.month - 1] ?? "Jan";
  return `${String(parts.day).padStart(2, "0")} ${monLabel} ${parts.year}`;
}

export function formatMonthLabel(yearMonth: string): string {
  const [yStr, mStr] = yearMonth.split("-");
  const y = parseInt(yStr ?? "2026", 10) || 2026;
  const m = parseInt(mStr ?? "1", 10) || 1;
  const shortMon = SHORT_MONTHS[m - 1] ?? "Jan";
  return `${shortMon} ${y}`;
}

export function formatFullMonthLabel(yearMonth: string): string {
  const [yStr, mStr] = yearMonth.split("-");
  const y = parseInt(yStr ?? "2026", 10) || 2026;
  const m = parseInt(mStr ?? "1", 10) || 1;
  const fullMon = FULL_MONTHS[m - 1] ?? "January";
  return `${fullMon} ${y}`;
}

export function getShortMonthName(dateStr: string): string {
  const parts = parseLocalDateParts(dateStr);
  if (!parts) return "";
  return SHORT_MONTHS[parts.month - 1] ?? "Jan";
}

export function formatShortDateFromIso(isoString: string): string {
  try {
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return "";
    return `${dt.getDate()} ${SHORT_MONTHS[dt.getMonth()] ?? "Jan"}`;
  } catch {
    return "";
  }
}

export function formatAuditStampCompact(
  facultyName: string,
  isoString: string
): string {
  const cleanName = facultyName
    .trim()
    .replace(/^(Prof\.|Dr\.|Mr\.|Mrs\.|Ms\.)\s+/i, "")
    .trim();
  const shortDate = formatShortDateFromIso(isoString);
  if (cleanName && shortDate) return `${cleanName}, ${shortDate}`;
  return cleanName || shortDate || "Faculty";
}

export function formatTimeStampShort(isoString: string): string {
  try {
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function buildRecentMonthOptions(
  currentYearMonth: string,
  extraMonths: string[] = []
): Array<{ value: string; label: string }> {
  const set = new Set<string>(extraMonths);
  set.add(currentYearMonth);

  const [yStr, mStr] = currentYearMonth.split("-");
  const baseYear = parseInt(yStr ?? "2026", 10) || 2026;
  const baseMonth = parseInt(mStr ?? "1", 10) || 1;

  for (let offset = 0; offset < 12; offset++) {
    const d = new Date(baseYear, baseMonth - 1 - offset, 1);
    const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    set.add(val);
  }

  return Array.from(set)
    .sort((a, b) => b.localeCompare(a))
    .map((value) => ({ value, label: formatMonthLabel(value) }));
}
