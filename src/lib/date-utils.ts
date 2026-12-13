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
} {
  const [yStr, mStr, dStr] = dateStr.split("-");
  return {
    year: parseInt(yStr ?? "2026", 10) || 2026,
    month: parseInt(mStr ?? "1", 10) || 1,
    day: parseInt(dStr ?? "1", 10) || 1,
  };
}

export function formatShortDate(dateStr: string): string {
  const { month, day } = parseLocalDateParts(dateStr);
  const monLabel = SHORT_MONTHS[month - 1] ?? "Jan";
  return `${day} ${monLabel}`;
}

export function formatLongDate(dateStr: string): string {
  const { year, month, day } = parseLocalDateParts(dateStr);
  const monLabel = SHORT_MONTHS[month - 1] ?? "Jan";
  return `${String(day).padStart(2, "0")} ${monLabel} ${year}`;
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
  const { month } = parseLocalDateParts(dateStr);
  return SHORT_MONTHS[month - 1] ?? "Jan";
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
