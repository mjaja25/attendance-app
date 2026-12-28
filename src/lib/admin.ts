import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_DEPARTMENT_OPTIONS,
  type DepartmentOption,
} from "./departments";
import { getSupabaseClient, type CloudAuthUser } from "./sync";
import type { AccountStatus, FacultyRole } from "./types";

export type { AccountStatus, FacultyRole };

export interface AdminFacultyProfile {
  id: string;
  email: string;
  display_name: string;
  phone: string;
  department_name: string;
  role: FacultyRole;
  is_active: boolean;
  account_status: AccountStatus;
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
        phone: string;
        departmentName: string;
        role: FacultyRole;
        isActive: boolean;
        accountStatus: AccountStatus;
      };
    }
  | {
      status: "ok";
      currentUser: CloudAuthUser;
      profiles: AdminFacultyProfile[];
      departments: SharedDepartment[];
    };

export function normalizeApprovedEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmailAddress(raw: string): boolean {
  const email = normalizeApprovedEmail(raw);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function resolveProfileAccountStatus(
  profile: Pick<AdminFacultyProfile, "is_active" | "account_status">
): AccountStatus {
  if (
    profile.account_status === "pending" ||
    profile.account_status === "approved" ||
    profile.account_status === "deactivated"
  ) {
    return profile.account_status;
  }
  return profile.is_active ? "approved" : "pending";
}

function isApprovedActiveAdmin(profile: AdminFacultyProfile): boolean {
  return (
    profile.role === "admin" &&
    profile.is_active &&
    resolveProfileAccountStatus(profile) === "approved"
  );
}

/**
 * Prevents demoting or deactivating the last remaining active approved administrator.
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
  if (!isApprovedActiveAdmin(target)) return true;
  if (nextRole === "admin" && nextIsActive) return true;

  const otherActiveAdmins = profiles.filter(
    (p) => p.id !== targetId && isApprovedActiveAdmin(p)
  );
  return otherActiveAdmins.length > 0;
}

/**
 * Prevents self-removal and deleting the last remaining active approved administrator.
 * The `admin-delete-faculty` Edge Function and `guard_faculty_profile_delete` trigger enforce this server-side.
 */
export function canDeleteFaculty(
  profiles: readonly AdminFacultyProfile[],
  currentUserId: string,
  targetId: string
): boolean {
  if (currentUserId && currentUserId === targetId) return false;
  const target = profiles.find((p) => p.id === targetId);
  if (!target) return true;
  if (!isApprovedActiveAdmin(target)) return true;

  const otherActiveAdmins = profiles.filter(
    (p) => p.id !== targetId && isApprovedActiveAdmin(p)
  );
  return otherActiveAdmins.length > 0;
}

function normalizeAdminProfileRow(
  row: Partial<AdminFacultyProfile> & { id: string }
): AdminFacultyProfile {
  const role: FacultyRole =
    row.role === "admin" || row.role === "hod" ? row.role : "faculty";
  const isActive = Boolean(row.is_active);
  const accountStatus: AccountStatus =
    row.account_status === "pending" ||
    row.account_status === "approved" ||
    row.account_status === "deactivated"
      ? row.account_status
      : isActive
        ? "approved"
        : "pending";
  return {
    id: row.id,
    email: row.email ?? "",
    display_name: row.display_name ?? "Faculty",
    phone: typeof row.phone === "string" ? row.phone : "",
    department_name: row.department_name ?? "",
    role,
    is_active: isActive,
    account_status: accountStatus,
    created_at: row.created_at ?? "",
    updated_at: row.updated_at ?? "",
  };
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
    .select(
      "id, email, display_name, phone, department_name, role, is_active, account_status"
    )
    .eq("id", sessionUser.id)
    .maybeSingle();

  if (ownErr) {
    const msg = ownErr.message.toLowerCase();
    if (msg.includes("account_status") || msg.includes("phone")) {
      throw new Error(
        "Database migration required: run supabase/migrations/20261214100000_auth_wall_and_departments.sql in Supabase SQL Editor."
      );
    }
    throw new Error(`Could not verify admin profile: ${ownErr.message}`);
  }

  const ownRole: FacultyRole =
    ownProfile?.role === "admin" || ownProfile?.role === "hod"
      ? ownProfile.role
      : "faculty";
  const ownActive = Boolean(ownProfile?.is_active);
  const ownStatus: AccountStatus =
    ownProfile?.account_status === "pending" ||
    ownProfile?.account_status === "approved" ||
    ownProfile?.account_status === "deactivated"
      ? ownProfile.account_status
      : ownActive
        ? "approved"
        : "pending";
  const ownEmail = ownProfile?.email || sessionUser.email || "";
  const ownPhone = typeof ownProfile?.phone === "string" ? ownProfile.phone : "";
  const ownDept =
    typeof ownProfile?.department_name === "string"
      ? ownProfile.department_name
      : "";
  const ownDisplayName =
    ownProfile?.display_name ||
    (sessionUser.user_metadata?.display_name as string | undefined)?.trim() ||
    ownEmail.split("@")[0] ||
    "Faculty";

  if (
    !ownProfile ||
    !ownActive ||
    ownStatus !== "approved" ||
    ownRole !== "admin"
  ) {
    return {
      status: "forbidden",
      user: {
        id: sessionUser.id,
        email: ownEmail,
        displayName: ownDisplayName,
        phone: ownPhone,
        departmentName: ownDept,
        role: ownRole,
        isActive: ownActive,
        accountStatus: ownStatus,
      },
    };
  }

  const [profilesRes, departmentsRes] = await Promise.all([
    client
      .from("faculty_profiles")
      .select(
        "id, email, display_name, phone, department_name, role, is_active, account_status, created_at, updated_at"
      )
      .order("created_at", { ascending: false })
      .order("display_name", { ascending: true }),
    client
      .from("departments")
      .select("id, name, sort_order, created_at, updated_at, created_by")
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
  ]);

  if (profilesRes.error) {
    throw new Error(
      `Could not load faculty accounts: ${profilesRes.error.message}`
    );
  }
  if (departmentsRes.error) {
    throw new Error(
      `Could not load shared departments: ${departmentsRes.error.message}. Re-run supabase/schema.sql if you haven't yet.`
    );
  }

  const normalizedProfiles = ((profilesRes.data ?? []) as Array<
    Partial<AdminFacultyProfile> & { id: string }
  >).map(normalizeAdminProfileRow);

  return {
    status: "ok",
    currentUser: {
      id: sessionUser.id,
      email: ownEmail,
      displayName: ownDisplayName,
      phone: ownPhone,
      departmentName: ownDept,
      role: "admin",
      accountStatus: "approved",
    },
    profiles: normalizedProfiles,
    departments: (departmentsRes.data ?? []) as SharedDepartment[],
  };
}

export async function updateFacultyAccount(
  params: {
    id: string;
    display_name?: string;
    role: FacultyRole;
    is_active: boolean;
    account_status?: AccountStatus;
    department_name: string;
  },
  existingProfiles: readonly AdminFacultyProfile[],
  clientOverride?: SupabaseClient
): Promise<void> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    throw new Error("Supabase is not configured.");
  }

  const trimmedDisplayName =
    params.display_name !== undefined ? params.display_name.trim() : undefined;
  if (trimmedDisplayName !== undefined && !trimmedDisplayName) {
    throw new Error("Faculty name cannot be empty.");
  }

  const nextStatus: AccountStatus =
    params.account_status ?? (params.is_active ? "approved" : "deactivated");
  const nextIsActive = nextStatus === "approved";

  if (
    !canMutateAdminStatus(
      existingProfiles,
      params.id,
      params.role,
      nextIsActive
    )
  ) {
    throw new Error("Cannot deactivate or demote the last active administrator.");
  }

  const updatePayload: {
    display_name?: string;
    role: FacultyRole;
    is_active: boolean;
    account_status: AccountStatus;
    department_name: string;
    updated_at: string;
  } = {
    role: params.role,
    is_active: nextIsActive,
    account_status: nextStatus,
    department_name: params.department_name.trim(),
    updated_at: new Date().toISOString(),
  };
  if (trimmedDisplayName !== undefined) {
    updatePayload.display_name = trimmedDisplayName;
  }

  const filter = client
    .from("faculty_profiles")
    .update(updatePayload)
    .eq("id", params.id) as unknown as {
    select?: (cols: string) => Promise<{
      data?: unknown[] | null;
      count?: number | null;
      error: { message: string } | null;
    }>;
  } & Promise<{
    data?: unknown[] | null;
    count?: number | null;
    error: { message: string } | null;
  }>;

  const hasSelect = typeof filter.select === "function";
  const res = hasSelect ? await filter.select!("id") : await filter;
  if (res.error) {
    throw new Error(res.error.message);
  }
  if (hasSelect) {
    const affected = Array.isArray(res.data)
      ? res.data.length
      : typeof res.count === "number"
        ? res.count
        : 0;
    if (affected === 0) {
      throw new Error(
        "Faculty account update was denied or the profile no longer exists."
      );
    }
  }
}

export async function deleteFacultyAccount(
  params: {
    targetUserId: string;
    currentUserId: string;
  },
  existingProfiles: readonly AdminFacultyProfile[],
  clientOverride?: SupabaseClient
): Promise<void> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    throw new Error("Supabase is not configured.");
  }

  if (params.currentUserId && params.currentUserId === params.targetUserId) {
    throw new Error(
      "You cannot remove your own active admin account. Ask another administrator to remove it."
    );
  }

  if (!canDeleteFaculty(existingProfiles, params.currentUserId, params.targetUserId)) {
    throw new Error("Cannot remove the last active administrator.");
  }

  const { data, error } = await client.functions.invoke("admin-delete-faculty", {
    body: { userId: params.targetUserId },
  });

  if (error) {
    let message = error.message || "Could not remove faculty account.";
    const maybeContext = (error as { context?: Response }).context;
    if (maybeContext && typeof maybeContext.json === "function") {
      try {
        const body = (await maybeContext.json()) as { error?: string };
        if (typeof body?.error === "string" && body.error.trim()) {
          message = body.error.trim();
        }
      } catch {
        // Use fallback message
      }
    }
    throw new Error(message);
  }

  if (
    data &&
    typeof data === "object" &&
    "error" in data &&
    typeof (data as { error?: unknown }).error === "string"
  ) {
    throw new Error((data as { error: string }).error);
  }
}

/**
 * Fetches departments publicly via `list_signup_departments()` RPC for the Sign Up dropdown.
 * Falls back cleanly to the 6 canonical Mount Tiyi College departments if offline or not yet migrated.
 */
export async function fetchSignupDepartments(
  clientOverride?: SupabaseClient
): Promise<DepartmentOption[]> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    return DEFAULT_DEPARTMENT_OPTIONS;
  }

  try {
    const { data, error } = await client.rpc("list_signup_departments");
    if (error || !Array.isArray(data) || data.length === 0) {
      return DEFAULT_DEPARTMENT_OPTIONS;
    }
    return (data as DepartmentOption[]).filter(
      (item) => typeof item?.name === "string" && item.name.trim().length > 0
    );
  } catch {
    return DEFAULT_DEPARTMENT_OPTIONS;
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

  if (error || !Array.isArray(data) || data.length === 0) {
    const fallback = await fetchSignupDepartments(client);
    return fallback.map((d) => ({
      ...d,
      created_at: "",
      updated_at: "",
      created_by: "System",
    }));
  }
  return data as SharedDepartment[];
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

  const filter = client.from("departments").delete().eq("id", id) as unknown as {
    select?: (cols: string) => Promise<{
      data?: unknown[] | null;
      count?: number | null;
      error: { message: string } | null;
    }>;
  } & Promise<{
    data?: unknown[] | null;
    count?: number | null;
    error: { message: string } | null;
  }>;

  const hasSelect = typeof filter.select === "function";
  const res = hasSelect ? await filter.select!("id") : await filter;
  if (res.error) {
    throw new Error(res.error.message);
  }
  if (hasSelect) {
    const affected = Array.isArray(res.data)
      ? res.data.length
      : typeof res.count === "number"
        ? res.count
        : 0;
    if (affected === 0) {
      throw new Error(
        "Department removal was denied or the department no longer exists."
      );
    }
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
  const filter = client
    .from("approved_faculty_emails")
    .delete()
    .eq("email", normalized) as unknown as {
    select?: (cols: string) => Promise<{
      data?: unknown[] | null;
      count?: number | null;
      error: { message: string } | null;
    }>;
  } & Promise<{
    data?: unknown[] | null;
    count?: number | null;
    error: { message: string } | null;
  }>;

  const hasSelect = typeof filter.select === "function";
  const res = hasSelect ? await filter.select!("email") : await filter;
  if (res.error) {
    throw new Error(res.error.message);
  }
  if (hasSelect) {
    const affected = Array.isArray(res.data)
      ? res.data.length
      : typeof res.count === "number"
        ? res.count
        : 0;
    if (affected === 0) {
      throw new Error(
        "Approved email removal was denied or the entry no longer exists."
      );
    }
  }
}
