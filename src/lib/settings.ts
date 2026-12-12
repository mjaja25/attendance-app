import type { InstitutionSettings } from "./types";

const SETTINGS_KEY = "mtc_attendance_settings_v1";
const SEED_STATE_KEY = "mtc_attendance_seed_state_v1";

export const DEFAULT_INSTITUTION_SETTINGS: InstitutionSettings = {
  college_name: "Mount Tiyi College",
  department_name: "Department of Computer Science",
  faculty_name: "Prof. R. Das",
  faculty_profiles: [
    "Prof. R. Das",
    "Dr. M. Lotha",
    "Prof. K. Patton",
    "Dr. S. Jamir",
  ],
  supabase_url: "",
  supabase_anon_key: "",
};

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
    const facultyProfiles = Array.isArray(parsed.faculty_profiles) && parsed.faculty_profiles.length > 0
      ? parsed.faculty_profiles.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : DEFAULT_INSTITUTION_SETTINGS.faculty_profiles;

    cachedParsedSettings = {
      college_name: parsed.college_name?.trim() || DEFAULT_INSTITUTION_SETTINGS.college_name,
      department_name: parsed.department_name?.trim() || DEFAULT_INSTITUTION_SETTINGS.department_name,
      faculty_name: parsed.faculty_name?.trim() || DEFAULT_INSTITUTION_SETTINGS.faculty_name,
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
  const nextFacultyName = (patch.faculty_name ?? current.faculty_name).trim();
  if (nextFacultyName) {
    nextProfiles.add(nextFacultyName);
  }

  const next: InstitutionSettings = {
    ...current,
    ...patch,
    faculty_name: nextFacultyName || current.faculty_name,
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
