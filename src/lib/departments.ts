export const DEFAULT_DEPARTMENTS = [
  "Department of English",
  "Department of Economics",
  "Department of History",
  "Department of Political Science",
  "Department of Education",
  "Department of Sociology",
] as const;

export interface DepartmentOption {
  id: string;
  name: string;
  sort_order: number;
}

export const DEFAULT_DEPARTMENT_OPTIONS: DepartmentOption[] =
  DEFAULT_DEPARTMENTS.map((name, idx) => ({
    id: `dept-${name
      .replace(/^Department of\s+/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")}`,
    name,
    sort_order: idx + 1,
  }));

export function buildDepartmentOptions(
  sharedNames: readonly string[],
  currentValue: string
): string[] {
  const base = sharedNames.length > 0 ? [...sharedNames] : [...DEFAULT_DEPARTMENTS];
  const trimmed = currentValue.trim();
  if (trimmed && !base.includes(trimmed)) {
    return [trimmed, ...base];
  }
  return base;
}

export function normalizePhoneNumber(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function isValidPhoneNumber(raw: string): boolean {
  const cleaned = normalizePhoneNumber(raw);
  if (!cleaned) return false;
  if (!/^\+?[\d\s().-]+$/.test(cleaned)) return false;
  const digits = cleaned.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}
