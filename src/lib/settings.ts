import type { AccountStatus, FacultyRole, InstitutionSettings } from "./types";

const SETTINGS_KEY = "mtc_attendance_settings_v1";
const SEED_STATE_KEY = "mtc_attendance_seed_state_v1";
const LAST_CLOUD_USER_KEY = "mtc_attendance_last_cloud_user_v1";

const LEGACY_PLACEHOLDER_DEPARTMENTS = new Set([
  "Department of Computer Science",
  "Wokha, Nagaland • Estd. 1974",
]);
const LEGACY_PLACEHOLDER_PROFILES = [
  "Prof. R. Das",
  "Dr. M. Lotha",
  "Prof. K. Patton",
  "Dr. S. Jamir",
];
const LEGACY_PLACEHOLDER_PROFILE_SET = new Set(
  LEGACY_PLACEHOLDER_PROFILES.map((name) => name.toLowerCase())
);

export const DEFAULT_INSTITUTION_SETTINGS: InstitutionSettings = {
  college_name: "Mount Tiyi College",
  department_name: "",
  faculty_name: "",
  faculty_profiles: [],
  supabase_url: "",
  supabase_anon_key: "",
};

function isLegacyPlaceholderProfile(name: string): boolean {
  return LEGACY_PLACEHOLDER_PROFILE_SET.has(name.trim().toLowerCase());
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
    const isAuthenticatedSettings = Boolean(
      (typeof parsed.auth_user_id === "string" && parsed.auth_user_id.trim()) ||
        (typeof parsed.auth_email === "string" && parsed.auth_email.trim())
    );
    const rawProfiles = Array.isArray(parsed.faculty_profiles)
      ? parsed.faculty_profiles
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .map((x) => x.trim())
      : [];
    const facultyProfiles = isAuthenticatedSettings
      ? rawProfiles
      : rawProfiles.filter((name) => !isLegacyPlaceholderProfile(name));

    const rawFacultyName =
      typeof parsed.faculty_name === "string" ? parsed.faculty_name.trim() : "";
    const resolvedFacultyName =
      !isAuthenticatedSettings && isLegacyPlaceholderProfile(rawFacultyName)
        ? ""
        : rawFacultyName;

    const rawDept = parsed.department_name?.trim() ?? "";
    const resolvedDept = LEGACY_PLACEHOLDER_DEPARTMENTS.has(rawDept)
      ? ""
      : rawDept;

    const parsedRole: FacultyRole | undefined =
      parsed.auth_role === "admin" ||
      parsed.auth_role === "hod" ||
      parsed.auth_role === "faculty"
        ? parsed.auth_role
        : undefined;
    const parsedStatus: AccountStatus | undefined =
      parsed.auth_status === "approved" ||
      parsed.auth_status === "pending" ||
      parsed.auth_status === "deactivated"
        ? parsed.auth_status
        : undefined;

    cachedParsedSettings = {
      college_name: parsed.college_name?.trim() || DEFAULT_INSTITUTION_SETTINGS.college_name,
      department_name: resolvedDept,
      faculty_name: resolvedFacultyName,
      faculty_profiles: facultyProfiles,
      supabase_url: typeof parsed.supabase_url === "string" ? parsed.supabase_url.trim() : "",
      supabase_anon_key: typeof parsed.supabase_anon_key === "string" ? parsed.supabase_anon_key.trim() : "",
      last_synced_at: typeof parsed.last_synced_at === "string" ? parsed.last_synced_at : undefined,
      last_pulled_at: typeof parsed.last_pulled_at === "string" ? parsed.last_pulled_at : undefined,
      auth_user_id: typeof parsed.auth_user_id === "string" ? parsed.auth_user_id : undefined,
      auth_email: typeof parsed.auth_email === "string" ? parsed.auth_email : undefined,
      auth_phone: typeof parsed.auth_phone === "string" ? parsed.auth_phone : undefined,
      auth_department: typeof parsed.auth_department === "string" ? parsed.auth_department : undefined,
      auth_role: parsedRole,
      auth_status: parsedStatus,
    };
    return cachedParsedSettings;
  } catch {
    cachedRawSettings = null;
    cachedParsedSettings = DEFAULT_INSTITUTION_SETTINGS;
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
    if (typeof patch.auth_user_id === "string" && patch.auth_user_id.trim()) {
      setLastCloudUserId(patch.auth_user_id);
    }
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

export function getLastCloudUserId(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const val = window.localStorage.getItem(LAST_CLOUD_USER_KEY);
    return val && val.trim().length > 0 ? val.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function setLastCloudUserId(userId: string | undefined): void {
  if (typeof window === "undefined") return;
  try {
    if (userId && userId.trim().length > 0) {
      window.localStorage.setItem(LAST_CLOUD_USER_KEY, userId.trim());
    } else {
      window.localStorage.removeItem(LAST_CLOUD_USER_KEY);
    }
  } catch {
    // Ignore storage failures
  }
}
