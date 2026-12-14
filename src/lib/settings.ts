import type { InstitutionSettings } from "./types";

const SETTINGS_KEY = "mtc_attendance_settings_v1";
const SEED_STATE_KEY = "mtc_attendance_seed_state_v1";

const LEGACY_PLACEHOLDER_DEPARTMENT = "Department of Computer Science";
const LEGACY_PLACEHOLDER_PROFILES = [
  "Prof. R. Das",
  "Dr. M. Lotha",
  "Prof. K. Patton",
  "Dr. S. Jamir",
];

export const COLLEGE_DEPARTMENT_PRESETS = [
  "Wokha, Nagaland • Estd. 1974",
  "Department of English",
  "Department of Economics",
  "Department of History",
  "Department of Political Science",
  "Department of Education",
  "Department of Sociology",
] as const;

export const DEFAULT_INSTITUTION_SETTINGS: InstitutionSettings = {
  college_name: "Mount Tiyi College",
  department_name: "Wokha, Nagaland • Estd. 1974",
  faculty_name: "",
  faculty_profiles: [],
  supabase_url: "",
  supabase_anon_key: "",
};

function isLegacyDefaultProfiles(list: string[]): boolean {
  return (
    list.length === LEGACY_PLACEHOLDER_PROFILES.length &&
    list.every((name, idx) => name === LEGACY_PLACEHOLDER_PROFILES[idx])
  );
}

const listeners = new Set<() => void>();
let cachedRawSettings: string | null = null;
let cachedParsedSettings: InstitutionSettings = DEFAULT_INSTITUTION_SETTINGS;

function emitSettingsChange(): void {
  listeners.forEach((fn) => fn());
}

export function getInstitutionSettings(): InstitutionSettings {
  if (typeof window === "undefined") {
    return DEFAULT_INSTITUTION_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (raw === cachedRawSettings) {
      return cachedParsedSettings;
    }
    cachedRawSettings = raw;
    if (!raw) {
      cachedParsedSettings = DEFAULT_INSTITUTION_SETTINGS;
      return cachedParsedSettings;
    }
    const parsed = JSON.parse(raw) as Partial<InstitutionSettings>;
    const rawProfiles = Array.isArray(parsed.faculty_profiles)
      ? parsed.faculty_profiles
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .map((x) => x.trim())
      : [];
    const hadOnlyLegacyProfiles = isLegacyDefaultProfiles(rawProfiles);
    const facultyProfiles = hadOnlyLegacyProfiles ? [] : rawProfiles;

    const rawFacultyName =
      typeof parsed.faculty_name === "string" ? parsed.faculty_name.trim() : "";
    const resolvedFacultyName =
      hadOnlyLegacyProfiles &&
      LEGACY_PLACEHOLDER_PROFILES.includes(rawFacultyName) &&
      !parsed.auth_email
        ? ""
        : rawFacultyName;

    const rawDept = parsed.department_name?.trim();
    const resolvedDept =
      !rawDept || rawDept === LEGACY_PLACEHOLDER_DEPARTMENT
        ? DEFAULT_INSTITUTION_SETTINGS.department_name
        : rawDept;

    cachedParsedSettings = {
      college_name: parsed.college_name?.trim() || DEFAULT_INSTITUTION_SETTINGS.college_name,
      department_name: resolvedDept,
      faculty_name: resolvedFacultyName,
      faculty_profiles: facultyProfiles,
      supabase_url: typeof parsed.supabase_url === "string" ? parsed.supabase_url.trim() : "",
      supabase_anon_key: typeof parsed.supabase_anon_key === "string" ? parsed.supabase_anon_key.trim() : "",
      last_synced_at: typeof parsed.last_synced_at === "string" ? parsed.last_synced_at : undefined,
      last_pulled_at: typeof parsed.last_pulled_at === "string" ? parsed.last_pulled_at : undefined,
      auth_email: typeof parsed.auth_email === "string" ? parsed.auth_email : undefined,
      auth_role: typeof parsed.auth_role === "string" ? parsed.auth_role : undefined,
    };
    return cachedParsedSettings;
  } catch {
    return DEFAULT_INSTITUTION_SETTINGS;
  }
}

export function updateInstitutionSettings(
  patch: Partial<InstitutionSettings>
): InstitutionSettings {
  const current = getInstitutionSettings();
  const nextProfiles = new Set(
    patch.faculty_profiles ?? current.faculty_profiles
  );
  const nextFacultyName =
    patch.faculty_name !== undefined
      ? patch.faculty_name.trim()
      : current.faculty_name;
  if (nextFacultyName) {
    nextProfiles.add(nextFacultyName);
  }

  const next: InstitutionSettings = {
    ...current,
    ...patch,
    faculty_name: nextFacultyName,
    faculty_profiles: Array.from(nextProfiles),
  };

  if (typeof window !== "undefined") {
    const serialized = JSON.stringify(next);
    window.localStorage.setItem(SETTINGS_KEY, serialized);
    cachedRawSettings = serialized;
    cachedParsedSettings = next;
    emitSettingsChange();
  }
  return next;
}

export function subscribeSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSeedPreference(): "auto" | "seeded" | "cleared" {
  if (typeof window === "undefined") return "auto";
  const val = window.localStorage.getItem(SEED_STATE_KEY);
  if (val === "seeded" || val === "cleared") return val;
  return "auto";
}

export function setSeedPreference(state: "auto" | "seeded" | "cleared"): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(SEED_STATE_KEY, state);
}
