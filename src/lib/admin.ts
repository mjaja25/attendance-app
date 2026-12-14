import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseClient, type CloudAuthUser } from "./sync";

export type FacultyRole = "faculty" | "hod" | "admin";

export interface AdminFacultyProfile {
  id: string;
  email: string;
  display_name: string;
  department_name: string;
  role: FacultyRole;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApprovedFacultyEmail {
  email: string;
  department_name: string;
  role: FacultyRole;
  notes: string;
  added_by: string;
  created_at: string;
}

export interface SharedDepartment {
  id: string;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  created_by: string;
}

export type AdminPortalLoadResult =
  | { status: "unconfigured" }
  | { status: "unauthenticated" }
  | {
      status: "forbidden";
      user: {
        id: string;
        email: string;
        displayName: string;
        role: FacultyRole;
        isActive: boolean;
      };
    }
  | {
      status: "ok";
      currentUser: CloudAuthUser;
      profiles: AdminFacultyProfile[];
      allowlist: ApprovedFacultyEmail[];
      departments: SharedDepartment[];
    };

export function normalizeApprovedEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmailAddress(raw: string): boolean {
  const email = normalizeApprovedEmail(raw);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/**
 * Prevents demoting or deactivating the last remaining active administrator.
 * The Postgres trigger `private.guard_faculty_profile_privileges` also enforces this server-side.
 */
export function canMutateAdminStatus(
  profiles: readonly AdminFacultyProfile[],
  targetId: string,
  nextRole: FacultyRole,
  nextIsActive: boolean
): boolean {
  const target = profiles.find((p) => p.id === targetId);
  if (!target) return true;
  if (target.role !== "admin" || !target.is_active) return true;
  if (nextRole === "admin" && nextIsActive) return true;

  const otherActiveAdmins = profiles.filter(
    (p) => p.id !== targetId && p.role === "admin" && p.is_active
  );
  return otherActiveAdmins.length > 0;
}

export async function fetchAdminPortalData(
  clientOverride?: SupabaseClient
): Promise<AdminPortalLoadResult> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    return { status: "unconfigured" };
  }

  const { data: sessionData, error: sessionErr } = await client.auth.getSession();
  if (sessionErr) {
    throw new Error(sessionErr.message);
  }
  const sessionUser = sessionData.session?.user;
  if (!sessionUser) {
    return { status: "unauthenticated" };
  }

  const { data: ownProfile, error: ownErr } = await client
    .from("faculty_profiles")
    .select("id, email, display_name, department_name, role, is_active")
    .eq("id", sessionUser.id)
    .maybeSingle();

  if (ownErr) {
    throw new Error(`Could not verify admin profile: ${ownErr.message}`);
  }

  const ownRole: FacultyRole =
    ownProfile?.role === "admin" || ownProfile?.role === "hod"
      ? ownProfile.role
      : "faculty";
  const ownActive = Boolean(ownProfile?.is_active);
  const ownEmail = ownProfile?.email || sessionUser.email || "";
  const ownDisplayName =
    ownProfile?.display_name ||
    (sessionUser.user_metadata?.display_name as string | undefined)?.trim() ||
    ownEmail.split("@")[0] ||
    "Faculty";

  if (!ownProfile || !ownActive || ownRole !== "admin") {
    return {
      status: "forbidden",
      user: {
        id: sessionUser.id,
        email: ownEmail,
        displayName: ownDisplayName,
        role: ownRole,
        isActive: ownActive,
      },
    };
  }

  const [profilesRes, allowlistRes, departmentsRes] = await Promise.all([
    client
      .from("faculty_profiles")
      .select("id, email, display_name, department_name, role, is_active, created_at, updated_at")
      .order("is_active", { ascending: true })
      .order("display_name", { ascending: true }),
    client
      .from("approved_faculty_emails")
      .select("email, department_name, role, notes, added_by, created_at")
      .order("created_at", { ascending: false }),
    client
      .from("departments")
      .select("id, name, sort_order, created_at, updated_at, created_by")
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
  ]);

  if (profilesRes.error) {
    throw new Error(`Could not load faculty accounts: ${profilesRes.error.message}`);
  }
  if (allowlistRes.error) {
    throw new Error(
      `Could not load pre-approved email list: ${allowlistRes.error.message}. Re-run supabase/schema.sql if you haven't yet.`
    );
  }
  if (departmentsRes.error) {
    throw new Error(
      `Could not load shared departments: ${departmentsRes.error.message}. Re-run supabase/schema.sql if you haven't yet.`
    );
  }

  return {
    status: "ok",
    currentUser: {
      id: sessionUser.id,
      email: ownEmail,
      displayName: ownDisplayName,
      role: "admin",
    },
    profiles: (profilesRes.data ?? []) as AdminFacultyProfile[],
    allowlist: (allowlistRes.data ?? []) as ApprovedFacultyEmail[],
    departments: (departmentsRes.data ?? []) as SharedDepartment[],
  };
}

export async function updateFacultyAccount(
  params: {
    id: string;
    role: FacultyRole;
    is_active: boolean;
    department_name: string;
  },
  existingProfiles: readonly AdminFacultyProfile[],
  clientOverride?: SupabaseClient
): Promise<void> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    throw new Error("Supabase is not configured.");
  }

  if (
    !canMutateAdminStatus(
      existingProfiles,
      params.id,
      params.role,
      params.is_active
    )
  ) {
    throw new Error("Cannot deactivate or demote the last active administrator.");
  }

  const { error } = await client
    .from("faculty_profiles")
    .update({
      role: params.role,
      is_active: params.is_active,
      department_name: params.department_name.trim(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.id);

  if (error) {
    throw new Error(error.message);
  }
}

export async function addApprovedFacultyEmail(
  params: {
    email: string;
    department_name: string;
    role: FacultyRole;
    notes?: string;
    added_by: string;
  },
  clientOverride?: SupabaseClient
): Promise<ApprovedFacultyEmail> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    throw new Error("Supabase is not configured.");
  }

  const normalized = normalizeApprovedEmail(params.email);
  if (!isValidEmailAddress(normalized)) {
    throw new Error("Enter a valid faculty email address.");
  }

  const row = {
    email: normalized,
    department_name: params.department_name.trim(),
    role: params.role,
    notes: (params.notes ?? "").trim(),
    added_by: params.added_by.trim() || "Admin",
  };

  const { data, error } = await client
    .from("approved_faculty_emails")
    .upsert(row, { onConflict: "email" })
    .select("email, department_name, role, notes, added_by, created_at")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data as ApprovedFacultyEmail;
}

export async function removeApprovedFacultyEmail(
  email: string,
  clientOverride?: SupabaseClient
): Promise<void> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    throw new Error("Supabase is not configured.");
  }

  const normalized = normalizeApprovedEmail(email);
  const { error } = await client
    .from("approved_faculty_emails")
    .delete()
    .eq("email", normalized);

  if (error) {
    throw new Error(error.message);
  }
}

export async function fetchSharedDepartments(
  clientOverride?: SupabaseClient
): Promise<SharedDepartment[]> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) return [];

  const { data: sessionData } = await client.auth.getSession();
  if (!sessionData.session?.user) return [];

  const { data, error } = await client
    .from("departments")
    .select("id, name, sort_order, created_at, updated_at, created_by")
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });

  if (error) {
    return [];
  }
  return (data ?? []) as SharedDepartment[];
}

function makeDepartmentId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `dept-${slug || "item"}-${Date.now().toString(36).slice(-4)}`;
}

export async function addSharedDepartment(
  params: {
    name: string;
    created_by: string;
    existing: readonly SharedDepartment[];
  },
  clientOverride?: SupabaseClient
): Promise<SharedDepartment> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    throw new Error("Supabase is not configured.");
  }

  const trimmed = params.name.trim();
  if (!trimmed) {
    throw new Error("Enter a department name.");
  }
  const duplicate = params.existing.some(
    (d) => d.name.trim().toLowerCase() === trimmed.toLowerCase()
  );
  if (duplicate) {
    throw new Error(`"${trimmed}" is already in the shared departments list.`);
  }

  const maxSort = params.existing.reduce(
    (max, d) => (d.sort_order > max ? d.sort_order : max),
    0
  );
  const nowIso = new Date().toISOString();
  const payload = {
    id: makeDepartmentId(trimmed),
    name: trimmed,
    sort_order: maxSort + 1,
    created_at: nowIso,
    updated_at: nowIso,
    created_by: params.created_by.trim() || "Admin",
  };

  const { data, error } = await client
    .from("departments")
    .insert(payload)
    .select("id, name, sort_order, created_at, updated_at, created_by")
    .single();

  if (error) {
    if (error.message.toLowerCase().includes("duplicate")) {
      throw new Error(`"${trimmed}" is already in the shared departments list.`);
    }
    throw new Error(error.message);
  }
  return data as SharedDepartment;
}

export async function removeSharedDepartment(
  id: string,
  clientOverride?: SupabaseClient
): Promise<void> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    throw new Error("Supabase is not configured.");
  }

  const { error } = await client.from("departments").delete().eq("id", id);
  if (error) {
    throw new Error(error.message);
  }
}
