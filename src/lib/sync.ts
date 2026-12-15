import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  applyRemoteSyncSnapshot,
  clearAllDatabaseData,
  CollegeAttendanceDB,
  db,
  permanentlyDeleteArchivedStudentLocal,
  permanentlyDeleteArchivedSubjectLocal,
} from "./db";
import { isValidPhoneNumber, normalizePhoneNumber } from "./departments";
import { getInstitutionSettings, updateInstitutionSettings } from "./settings";
import type {
  AccountStatus,
  AttendanceRecord,
  AttendanceSessionRecord,
  ClassRecord,
  DeletionTombstoneRecord,
  FacultyRole,
  LockedMonthRecord,
  PeriodRecord,
  RemoteSyncSnapshot,
  SemesterRecord,
  StudentRecord,
  SubjectEnrollmentRecord,
  SubjectRecord,
  SyncQueueItem,
  SyncableTableName,
  TimetableSlotRecord,
} from "./types";

const TABLE_DEPENDENCY_ORDER: Record<SyncableTableName, number> = {
  semesters: 1,
  classes: 2,
  subjects: 3,
  periods: 4,
  timetable_slots: 5,
  students: 6,
  subject_enrollments: 7,
  attendance_sessions: 8,
  attendance_records: 9,
  locked_months: 10,
};

const SYNC_TABLES: SyncableTableName[] = [
  "semesters",
  "classes",
  "subjects",
  "periods",
  "timetable_slots",
  "students",
  "subject_enrollments",
  "attendance_sessions",
  "attendance_records",
  "locked_months",
];

// Tables introduced after v1 that may be absent until the forward migration is applied.
const OPTIONAL_MIGRATION_TABLES = new Set<SyncableTableName>([
  "subject_enrollments",
  "timetable_slots",
]);

let cachedClientKey = "";
let cachedClient: SupabaseClient | null = null;
let activeSyncPromise: Promise<SyncRunResult> | null = null;
const syncStatusListeners = new Set<(syncing: boolean) => void>();

export function getIsSyncing(): boolean {
  return Boolean(activeSyncPromise);
}

export function subscribeSyncStatus(
  listener: (syncing: boolean) => void
): () => void {
  syncStatusListeners.add(listener);
  listener(Boolean(activeSyncPromise));
  return () => {
    syncStatusListeners.delete(listener);
  };
}

function notifySyncStatus(syncing: boolean): void {
  syncStatusListeners.forEach((fn) => fn(syncing));
}

export type CloudAuthGateStatus =
  | "unconfigured"
  | "unauthenticated"
  | "pending"
  | "deactivated"
  | "approved";

export interface CloudAuthUser {
  id: string;
  email: string;
  displayName: string;
  phone: string;
  departmentName: string;
  role: FacultyRole;
  accountStatus: AccountStatus;
}

export interface CloudAuthState {
  configured: boolean;
  status: CloudAuthGateStatus;
  /** Strictly non-null only when status === "approved". */
  user: CloudAuthUser | null;
  /** Submitted account details when status is "pending" or "deactivated". */
  profile?: CloudAuthUser | null;
  needsEmailVerification?: boolean;
  pendingRequestCount?: number;
}

export interface SyncRunResult {
  configured: boolean;
  authenticated: boolean;
  online: boolean;
  pushedCount: number;
  pulledCount: number;
  failedCount: number;
  remainingPending: number;
  message: string;
}

function resolveSupabaseCredentials(): { url: string; anonKey: string } {
  const settings = getInstitutionSettings();
  const url =
    settings.supabase_url ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    "";
  const anonKey =
    settings.supabase_anon_key ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    "";
  return { url: url.trim(), anonKey: anonKey.trim() };
}

export function isSupabaseConfigured(): boolean {
  const { url, anonKey } = resolveSupabaseCredentials();
  return Boolean(url && anonKey);
}

export function getSupabaseClient(): SupabaseClient | null {
  const { url, anonKey } = resolveSupabaseCredentials();
  if (!url || !anonKey) return null;
  const key = `${url}::${anonKey}`;
  if (cachedClient && cachedClientKey === key) {
    return cachedClient;
  }
  cachedClientKey = key;
  cachedClient = createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return cachedClient;
}

function parseFacultyRole(raw: unknown): FacultyRole {
  return raw === "admin" || raw === "hod" ? raw : "faculty";
}

function parseAccountStatus(
  rawStatus: unknown,
  rawIsActive: unknown
): AccountStatus {
  if (rawStatus === "approved" || rawStatus === "pending" || rawStatus === "deactivated") {
    return rawStatus;
  }
  return rawIsActive === true ? "approved" : "pending";
}

function persistCachedAuthProfile(profile: CloudAuthUser): void {
  const current = getInstitutionSettings();
  updateInstitutionSettings({
    faculty_name: profile.displayName,
    department_name: profile.departmentName || current.department_name,
    auth_user_id: profile.id,
    auth_email: profile.email,
    auth_phone: profile.phone,
    auth_department: profile.departmentName,
    auth_role: profile.role,
    auth_status: profile.accountStatus,
  });
}

function clearCachedAuthProfile(options?: { clearFacultyName?: boolean }): void {
  const current = getInstitutionSettings();
  updateInstitutionSettings({
    auth_user_id: undefined,
    auth_email: undefined,
    auth_phone: undefined,
    auth_department: undefined,
    auth_role: undefined,
    auth_status: undefined,
    faculty_name: options?.clearFacultyName ? "" : current.faculty_name,
  });
}

function buildFallbackProfileFromSession(sessionUser: {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
}): CloudAuthUser {
  const current = getInstitutionSettings();
  const email = sessionUser.email ?? current.auth_email ?? "";
  const matchesCached =
    (current.auth_user_id && current.auth_user_id === sessionUser.id) ||
    (Boolean(email) && current.auth_email === email);

  const metaName =
    typeof sessionUser.user_metadata?.display_name === "string"
      ? sessionUser.user_metadata.display_name.trim()
      : "";
  const metaPhone =
    typeof sessionUser.user_metadata?.phone === "string"
      ? sessionUser.user_metadata.phone.trim()
      : "";
  const metaDept =
    typeof sessionUser.user_metadata?.department_name === "string"
      ? sessionUser.user_metadata.department_name.trim()
      : "";

  const displayName =
    metaName ||
    (matchesCached ? current.faculty_name : "") ||
    email.split("@")[0] ||
    "Faculty";
  const phone = (matchesCached ? current.auth_phone : "") || metaPhone;
  const departmentName =
    (matchesCached ? current.auth_department || current.department_name : "") ||
    metaDept;
  const role: FacultyRole = matchesCached
    ? parseFacultyRole(current.auth_role)
    : "faculty";
  const accountStatus: AccountStatus = matchesCached
    ? current.auth_status ?? (current.auth_email === email ? "approved" : "pending")
    : "pending";

  return {
    id: sessionUser.id,
    email,
    displayName,
    phone,
    departmentName,
    role,
    accountStatus,
  };
}

function toCloudAuthStateFromProfile(
  profile: CloudAuthUser,
  pendingRequestCount?: number
): CloudAuthState {
  if (profile.accountStatus === "approved") {
    return {
      configured: true,
      status: "approved",
      user: profile,
      profile,
      pendingRequestCount,
    };
  }
  return {
    configured: true,
    status: profile.accountStatus === "deactivated" ? "deactivated" : "pending",
    user: null,
    profile,
  };
}

export async function getUnsyncedQueueCount(
  database: CollegeAttendanceDB = db
): Promise<number> {
  return database.sync_queue.where("status").anyOf(["pending", "error"]).count();
}

export async function getCloudAuthState(options?: {
  forceRefresh?: boolean;
}): Promise<CloudAuthState> {
  const client = getSupabaseClient();
  if (!client) {
    return { configured: false, status: "unconfigured", user: null };
  }

  const { data } = await client.auth.getSession();
  const sessionUser = data.session?.user;
  if (!sessionUser) {
    return { configured: true, status: "unauthenticated", user: null };
  }

  const fallback = buildFallbackProfileFromSession(sessionUser);
  const currentSettings = getInstitutionSettings();
  const isOnline = typeof navigator === "undefined" || navigator.onLine;
  const needsProfileSync =
    Boolean(options?.forceRefresh) ||
    !currentSettings.auth_status ||
    currentSettings.auth_user_id !== sessionUser.id ||
    currentSettings.auth_email !== fallback.email;

  if (needsProfileSync && isOnline) {
    try {
      return await refreshLiveCloudProfile(client);
    } catch {
      return toCloudAuthStateFromProfile(fallback);
    }
  }

  if (fallback.accountStatus === "approved" && fallback.role === "admin" && isOnline) {
    const pendingRequestCount = await fetchPendingRequestCountQuiet(client);
    return toCloudAuthStateFromProfile(fallback, pendingRequestCount);
  }

  return toCloudAuthStateFromProfile(fallback);
}

async function fetchPendingRequestCountQuiet(
  client: SupabaseClient
): Promise<number | undefined> {
  const { count, error } = await client
    .from("faculty_profiles")
    .select("id", { count: "exact", head: true })
    .eq("account_status", "pending");
  if (error) return undefined;
  return count ?? 0;
}

export async function refreshLiveCloudProfile(
  clientOverride?: SupabaseClient
): Promise<CloudAuthState> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    return { configured: false, status: "unconfigured", user: null };
  }

  const { data } = await client.auth.getSession();
  const sessionUser = data.session?.user;
  if (!sessionUser) {
    return { configured: true, status: "unauthenticated", user: null };
  }

  const fallback = buildFallbackProfileFromSession(sessionUser);
  const loaded = await loadLiveFacultyProfile(client, sessionUser, fallback);
  if (!loaded) {
    await signOutFaculty({ clearLocalCache: false });
    return { configured: true, status: "unauthenticated", user: null };
  }

  persistCachedAuthProfile(loaded);

  const pendingRequestCount =
    loaded.accountStatus === "approved" && loaded.role === "admin"
      ? await fetchPendingRequestCountQuiet(client)
      : undefined;

  return toCloudAuthStateFromProfile(loaded, pendingRequestCount);
}

async function loadLiveFacultyProfile(
  client: SupabaseClient,
  sessionUser: { id: string; email?: string; user_metadata?: Record<string, unknown> },
  fallback: CloudAuthUser
): Promise<CloudAuthUser | null> {
  const { data: profile, error } = await client
    .from("faculty_profiles")
    .select("display_name, phone, department_name, role, is_active, account_status")
    .eq("id", sessionUser.id)
    .maybeSingle();

  if (error) {
    // Graceful error hint if the latest migration hasn't been applied yet
    const msg = error.message.toLowerCase();
    if (msg.includes("account_status") || msg.includes("phone")) {
      const legacy = await client
        .from("faculty_profiles")
        .select("display_name, department_name, role, is_active")
        .eq("id", sessionUser.id)
        .maybeSingle();
      if (legacy.error) throw new Error(legacy.error.message);
      if (!legacy.data) {
        return handleMissingProfileRow(client, sessionUser, fallback);
      }
      const role = parseFacultyRole(legacy.data.role);
      const accountStatus: AccountStatus =
        legacy.data.is_active === true ? "approved" : "pending";
      return {
        id: sessionUser.id,
        email: sessionUser.email ?? fallback.email,
        displayName: legacy.data.display_name || fallback.displayName,
        phone: fallback.phone,
        departmentName: legacy.data.department_name || fallback.departmentName,
        role,
        accountStatus,
      };
    }
    throw new Error(error.message);
  }

  if (!profile) {
    return handleMissingProfileRow(client, sessionUser, fallback);
  }

  const role = parseFacultyRole(profile.role);
  const accountStatus = parseAccountStatus(
    profile.account_status,
    profile.is_active
  );
  return {
    id: sessionUser.id,
    email: sessionUser.email ?? fallback.email,
    displayName: profile.display_name || fallback.displayName,
    phone: typeof profile.phone === "string" ? profile.phone : fallback.phone,
    departmentName:
      typeof profile.department_name === "string"
        ? profile.department_name
        : fallback.departmentName,
    role,
    accountStatus,
  };
}

async function handleMissingProfileRow(
  client: SupabaseClient,
  sessionUser: { id: string; email?: string; user_metadata?: Record<string, unknown> },
  fallback: CloudAuthUser
): Promise<CloudAuthUser | null> {
  // Confirm the Auth user still exists; if deleted by an admin, sign out cleanly.
  const { data: verifiedUser, error: userErr } = await client.auth.getUser();
  if (userErr || !verifiedUser.user) {
    return null;
  }

  const { error: insertErr } = await client.from("faculty_profiles").insert({
    id: sessionUser.id,
    email: (sessionUser.email ?? fallback.email).trim().toLowerCase(),
    display_name: fallback.displayName,
    phone: fallback.phone,
    department_name: fallback.departmentName,
    role: "faculty",
    is_active: false,
    account_status: "pending",
  });
  if (insertErr) {
    throw new Error(insertErr.message);
  }

  return {
    ...fallback,
    role: "faculty",
    accountStatus: "pending",
  };
}

export async function signInFaculty(
  email: string,
  password: string
): Promise<CloudAuthState> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error("Supabase URL and Anon Key are not configured.");
  }

  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error || !data.user) {
    throw new Error(error?.message ?? "Sign in failed.");
  }

  const fallback = buildFallbackProfileFromSession(data.user);
  const loaded = await loadLiveFacultyProfile(client, data.user, fallback);
  if (!loaded) {
    await signOutFaculty({ clearLocalCache: false });
    throw new Error("This account has been removed by the college administrator.");
  }

  persistCachedAuthProfile(loaded);

  if (loaded.accountStatus === "approved") {
    void syncBidirectional().catch(() => undefined);
    const pendingRequestCount =
      loaded.role === "admin"
        ? await fetchPendingRequestCountQuiet(client)
        : undefined;
    return toCloudAuthStateFromProfile(loaded, pendingRequestCount);
  }

  return toCloudAuthStateFromProfile(loaded);
}

export async function signUpFacultyRequest(params: {
  displayName: string;
  phone: string;
  email: string;
  departmentName: string;
  password: string;
}): Promise<CloudAuthState> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error("Supabase URL and Anon Key are not configured.");
  }

  const trimmedName = params.displayName.trim();
  if (!trimmedName) {
    throw new Error("Enter your full name.");
  }
  const normalizedPhone = normalizePhoneNumber(params.phone);
  if (!isValidPhoneNumber(normalizedPhone)) {
    throw new Error("Enter a valid phone number (7–15 digits).");
  }
  const normalizedEmail = params.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error("Enter a valid email address.");
  }
  const trimmedDept = params.departmentName.trim();
  if (!trimmedDept) {
    throw new Error("Select your department from the list.");
  }
  if (params.password.length < 6) {
    throw new Error("Password must be at least 6 characters long.");
  }

  const { data, error } = await client.auth.signUp({
    email: normalizedEmail,
    password: params.password,
    options: {
      data: {
        display_name: trimmedName,
        phone: normalizedPhone,
        department_name: trimmedDept,
      },
    },
  });

  if (error) {
    throw new Error(error.message);
  }
  if (!data.user) {
    throw new Error("Could not submit approval request. Please try again.");
  }
  if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error(
      "An account with this email already exists. Please switch to Sign In."
    );
  }

  const pendingProfile: CloudAuthUser = {
    id: data.user.id,
    email: normalizedEmail,
    displayName: trimmedName,
    phone: normalizedPhone,
    departmentName: trimmedDept,
    role: "faculty",
    accountStatus: "pending",
  };

  if (data.session) {
    persistCachedAuthProfile(pendingProfile);
    return {
      configured: true,
      status: "pending",
      user: null,
      profile: pendingProfile,
      needsEmailVerification: false,
    };
  }

  return {
    configured: true,
    status: "pending",
    user: null,
    profile: pendingProfile,
    needsEmailVerification: true,
  };
}

export async function signOutFaculty(options?: {
  clearLocalCache?: boolean;
}): Promise<void> {
  const client = getSupabaseClient();
  if (client) {
    await client.auth.signOut();
  }
  clearCachedAuthProfile({ clearFacultyName: true });
  if (options?.clearLocalCache) {
    await clearAllDatabaseData(db);
  }
}

export function sortAndDedupeSyncQueue(items: SyncQueueItem[]): {
  toPush: SyncQueueItem[];
  supersededIds: string[];
} {
  const sorted = [...items].sort((a, b) => {
    const depDiff =
      TABLE_DEPENDENCY_ORDER[a.table_name] - TABLE_DEPENDENCY_ORDER[b.table_name];
    if (depDiff !== 0) return depDiff;
    return a.created_at.localeCompare(b.created_at);
  });

  const latestByKey = new Map<string, SyncQueueItem>();
  const supersededIds: string[] = [];

  for (const item of sorted) {
    const key = `${item.table_name}__${item.record_id}`;
    const prev = latestByKey.get(key);
    if (prev) {
      supersededIds.push(prev.id);
    }
    latestByKey.set(key, item);
  }

  return {
    toPush: Array.from(latestByKey.values()),
    supersededIds,
  };
}

const PUSH_BATCH_SIZE = 200;
const PULL_PAGE_SIZE = 1000;

function sanitizeSyncPayload(payload: Record<string, unknown>): Record<string, unknown> {
  if (!("server_updated_at" in payload)) return payload;
  const copy = { ...payload };
  delete copy.server_updated_at;
  return copy;
}

function isMissingRemoteTableError(err: { code?: string; message?: string }): boolean {
  const code = (err.code ?? "").toUpperCase();
  const msg = (err.message ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find the table")
  );
}

const isMissingTombstoneTableError = isMissingRemoteTableError;

function parseReturnedTombstone(
  rpcData: unknown,
  fallbackRecordId: string,
  fallbackDeletedBy: string,
  tableName: "students" | "subjects" = "students"
): DeletionTombstoneRecord {
  const raw =
    rpcData && typeof rpcData === "object" && "tombstone" in rpcData
      ? (rpcData as { tombstone?: Record<string, unknown> }).tombstone
      : undefined;
  const recordId =
    typeof raw?.record_id === "string" && raw.record_id
      ? raw.record_id
      : fallbackRecordId;
  return {
    id:
      typeof raw?.id === "string" && raw.id
        ? raw.id
        : `${tableName}__${recordId}`,
    table_name:
      raw?.table_name === "subjects" || raw?.table_name === "students"
        ? raw.table_name
        : tableName,
    record_id: recordId,
    deleted_by:
      typeof raw?.deleted_by === "string" && raw.deleted_by
        ? raw.deleted_by
        : fallbackDeletedBy,
    deleted_at:
      typeof raw?.deleted_at === "string" && raw.deleted_at
        ? raw.deleted_at
        : new Date().toISOString(),
  };
}

/**
 * Permanently deletes an archived student with zero attendance records.
 * When cloud sync is configured, requires an online atomic Postgres RPC check
 * (`delete_archived_student_permanently`) so concurrent records from other devices
 * can never be silently wiped, and records a tombstone for offline devices.
 */
export async function deleteArchivedStudentWithSync(
  params: {
    studentId: string;
    confirmName: string;
    deletedBy: string;
  },
  options?: {
    clientOverride?: SupabaseClient;
    database?: CollegeAttendanceDB;
  }
): Promise<DeletionTombstoneRecord> {
  const targetDb = options?.database ?? db;
  const existing = await targetDb.students.get(params.studentId);
  if (!existing) {
    throw new Error("Student not found.");
  }
  if (!existing.is_archived) {
    throw new Error("Archive the student before permanently deleting them.");
  }
  if (
    params.confirmName.trim().toLowerCase() !==
    existing.name.trim().toLowerCase()
  ) {
    throw new Error(`Type "${existing.name}" exactly to confirm deletion.`);
  }
  const localRecordCount = await targetDb.attendance_records
    .where("student_id")
    .equals(existing.id)
    .count();
  if (localRecordCount > 0) {
    throw new Error(
      `Cannot permanently delete: student has ${localRecordCount} attendance record(s). Keep them archived to preserve history.`
    );
  }

  const client = options?.clientOverride ?? getSupabaseClient();
  if (!client) {
    return permanentlyDeleteArchivedStudentLocal(
      {
        studentId: params.studentId,
        confirmName: params.confirmName,
        deletedBy: params.deletedBy,
        enqueueForSync: true,
      },
      targetDb
    );
  }

  const isOnline =
    typeof navigator === "undefined" || navigator.onLine !== false;
  if (!isOnline) {
    throw new Error(
      "Connect to the internet to verify zero cloud attendance records before permanently deleting this student."
    );
  }

  const { data, error } = await client.rpc(
    "delete_archived_student_permanently",
    {
      p_student_id: params.studentId,
      p_confirm_name: params.confirmName.trim(),
    }
  );
  if (error) {
    throw new Error(error.message);
  }

  const tombstone = parseReturnedTombstone(
    data,
    params.studentId,
    params.deletedBy
  );
  return permanentlyDeleteArchivedStudentLocal(
    {
      studentId: params.studentId,
      confirmName: params.confirmName,
      deletedBy: params.deletedBy,
      enqueueForSync: false,
      serverTombstone: tombstone,
    },
    targetDb
  );
}

/**
 * Permanently deletes an archived subject with zero saved attendance registers.
 * Allowed for active Admins and the faculty member who created the subject.
 * When cloud sync is configured, requires an online atomic Postgres RPC check
 * (`delete_archived_subject_permanently`) so concurrent registers from other devices
 * can never be silently wiped, and records a tombstone for offline devices.
 */
export async function deleteArchivedSubjectWithSync(
  params: {
    subjectId: string;
    confirmName: string;
    deletedBy: string;
    currentUserId?: string;
    isAdmin?: boolean;
  },
  options?: {
    clientOverride?: SupabaseClient;
    database?: CollegeAttendanceDB;
  }
): Promise<DeletionTombstoneRecord> {
  const targetDb = options?.database ?? db;
  const existing = await targetDb.subjects.get(params.subjectId);
  if (!existing) {
    throw new Error("Subject not found.");
  }
  if (params.isAdmin !== undefined || params.currentUserId !== undefined) {
    const isAllowed =
      Boolean(params.isAdmin) ||
      (Boolean(params.currentUserId) &&
        existing.created_by_user_id === params.currentUserId);
    if (!isAllowed) {
      throw new Error(
        "Only an administrator or the faculty member who created this subject can permanently delete it."
      );
    }
  }
  if (!existing.is_archived) {
    throw new Error("Archive the subject before permanently deleting it.");
  }
  if (
    params.confirmName.trim().toLowerCase() !==
    existing.name.trim().toLowerCase()
  ) {
    throw new Error(`Type "${existing.name}" exactly to confirm deletion.`);
  }
  const localSessionCount = await targetDb.attendance_sessions
    .where("subject_id")
    .equals(existing.id)
    .count();
  if (localSessionCount > 0) {
    throw new Error(
      `Cannot permanently delete: subject has ${localSessionCount} saved attendance register(s). Keep it archived to preserve history.`
    );
  }

  const client = options?.clientOverride ?? getSupabaseClient();
  if (!client) {
    return permanentlyDeleteArchivedSubjectLocal(
      {
        subjectId: params.subjectId,
        confirmName: params.confirmName,
        deletedBy: params.deletedBy,
        currentUserId: params.currentUserId,
        isAdmin: params.isAdmin,
        enqueueForSync: true,
      },
      targetDb
    );
  }

  const isOnline =
    typeof navigator === "undefined" || navigator.onLine !== false;
  if (!isOnline) {
    throw new Error(
      "Connect to the internet to verify zero cloud attendance registers before permanently deleting this subject."
    );
  }

  const { data, error } = await client.rpc(
    "delete_archived_subject_permanently",
    {
      p_subject_id: params.subjectId,
      p_confirm_name: params.confirmName.trim(),
    }
  );
  if (error) {
    throw new Error(error.message);
  }

  const tombstone = parseReturnedTombstone(
    data,
    params.subjectId,
    params.deletedBy,
    "subjects"
  );
  return permanentlyDeleteArchivedSubjectLocal(
    {
      subjectId: params.subjectId,
      confirmName: params.confirmName,
      deletedBy: params.deletedBy,
      currentUserId: params.currentUserId,
      isAdmin: params.isAdmin,
      enqueueForSync: false,
      serverTombstone: tombstone,
    },
    targetDb
  );
}

export async function pushPendingQueue(
  client: SupabaseClient,
  database: CollegeAttendanceDB = db
): Promise<{
  pushedCount: number;
  failedCount: number;
}> {
  // Always clean up any legacy "synced" items so sync_queue never bloats
  await database.sync_queue.where("status").equals("synced").delete();

  const pendingItems = await database.sync_queue
    .where("status")
    .anyOf(["pending", "error"])
    .toArray();

  if (pendingItems.length === 0) {
    return { pushedCount: 0, failedCount: 0 };
  }

  const { toPush, supersededIds } = sortAndDedupeSyncQueue(pendingItems);

  if (supersededIds.length > 0) {
    await database.sync_queue.bulkDelete(supersededIds);
  }

  let pushedCount = 0;
  let failedCount = 0;

  const pushSingleItem = async (item: SyncQueueItem) => {
    try {
      if (item.operation === "delete") {
        if (item.table_name === "students") {
          const confirmName =
            typeof item.payload?.confirm_name === "string"
              ? item.payload.confirm_name
              : "";
          const { error } = await client.rpc(
            "delete_archived_student_permanently",
            {
              p_student_id: item.record_id,
              p_confirm_name: confirmName,
            }
          );
          if (error) throw error;
        } else if (item.table_name === "subjects") {
          const confirmName =
            typeof item.payload?.confirm_name === "string"
              ? item.payload.confirm_name
              : "";
          const { error } = await client.rpc(
            "delete_archived_subject_permanently",
            {
              p_subject_id: item.record_id,
              p_confirm_name: confirmName,
            }
          );
          if (error) throw error;
        } else {
          const { error } = await client
            .from(item.table_name)
            .delete()
            .eq("id", item.record_id);
          if (error) throw error;
        }
      } else {
        const { error } = await client
          .from(item.table_name)
          .upsert(sanitizeSyncPayload(item.payload), { onConflict: "id" });
        if (error) throw error;
      }

      await database.sync_queue.delete(item.id);
      pushedCount++;
    } catch (err) {
      failedCount++;
      const message =
        err instanceof Error
          ? err.message
          : typeof err === "object" && err !== null && "message" in err
            ? String((err as { message: unknown }).message)
            : "Sync failed";
      await database.sync_queue.update(item.id, {
        status: "error",
        error_message: message,
      });
    }
  };

  for (const tableName of SYNC_TABLES) {
    const tableItems = toPush.filter((item) => item.table_name === tableName);
    if (tableItems.length === 0) continue;

    const upserts = tableItems.filter((item) => item.operation === "upsert");
    const deletes = tableItems.filter((item) => item.operation === "delete");

    for (let i = 0; i < upserts.length; i += PUSH_BATCH_SIZE) {
      const chunk = upserts.slice(i, i + PUSH_BATCH_SIZE);
      const { error } = await client
        .from(tableName)
        .upsert(
          chunk.map((item) => sanitizeSyncPayload(item.payload)),
          { onConflict: "id" }
        );

      if (!error) {
        await database.sync_queue.bulkDelete(chunk.map((item) => item.id));
        pushedCount += chunk.length;
      } else {
        for (const item of chunk) {
          await pushSingleItem(item);
        }
      }
    }

    for (let i = 0; i < deletes.length; i += PUSH_BATCH_SIZE) {
      const chunk = deletes.slice(i, i + PUSH_BATCH_SIZE);
      if (tableName === "students" || tableName === "subjects") {
        for (const item of chunk) {
          await pushSingleItem(item);
        }
        continue;
      }
      const { error } = await client
        .from(tableName)
        .delete()
        .in(
          "id",
          chunk.map((item) => item.record_id)
        );

      if (!error) {
        await database.sync_queue.bulkDelete(chunk.map((item) => item.id));
        pushedCount += chunk.length;
      } else {
        for (const item of chunk) {
          await pushSingleItem(item);
        }
      }
    }
  }

  return { pushedCount, failedCount };
}

function parseValidIsoWatermark(lastPulledAt: string | undefined): string | null {
  if (!lastPulledAt) return null;
  const trimmed = lastPulledAt.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return null;
  return trimmed;
}

function isNewerIsoTimestamp(candidate: string, currentMax: string | null): boolean {
  if (!currentMax) return true;
  const candMs = Date.parse(candidate);
  const currMs = Date.parse(currentMax);
  if (!Number.isNaN(candMs) && !Number.isNaN(currMs)) {
    if (candMs !== currMs) return candMs > currMs;
  }
  return candidate > currentMax;
}

export async function pullFromSupabase(
  client: SupabaseClient,
  options?: {
    database?: CollegeAttendanceDB;
    lastPulledAt?: string;
    onAdvanceWatermark?: (maxServerUpdatedAt: string) => void;
  }
): Promise<{ appliedCount: number; maxServerUpdatedAt: string | null }> {
  const targetDb = options?.database ?? db;
  const sinceIso = parseValidIsoWatermark(options?.lastPulledAt);
  // Apply a 10-second overlap window so rows inserted into earlier tables
  // mid-pull across multi-table pagination are not missed on the next pull.
  const sinceMs = sinceIso ? Date.parse(sinceIso) : Number.NaN;
  const overlapIso =
    sinceIso && Number.isFinite(sinceMs)
      ? new Date(Math.max(0, sinceMs - 10_000)).toISOString()
      : sinceIso;

  const [tableResults, tombstoneResult] = await Promise.all([
    Promise.all(
      SYNC_TABLES.map(async (tableName) => {
        const allRows: Record<string, unknown>[] = [];
        let tableMaxTs: string | null = null;
        let from = 0;

        while (true) {
          let query = client
            .from(tableName)
            .select("*")
            .order("server_updated_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, from + PULL_PAGE_SIZE - 1);

          if (overlapIso) {
            query = query.gte("server_updated_at", overlapIso);
          }

          const { data, error } = await query;
          if (error) {
            if (
              OPTIONAL_MIGRATION_TABLES.has(tableName) &&
              isMissingRemoteTableError(error)
            ) {
              return { tableName, rows: [] as Record<string, unknown>[], maxTs: null };
            }
            throw new Error(`Failed pulling ${tableName}: ${error.message}`);
          }
          if (!data || data.length === 0) break;

          for (const row of data) {
            const srvTs = (row as { server_updated_at?: unknown }).server_updated_at;
            if (
              typeof srvTs === "string" &&
              srvTs.length > 0 &&
              isNewerIsoTimestamp(srvTs, tableMaxTs)
            ) {
              tableMaxTs = srvTs;
            }
            allRows.push(row as Record<string, unknown>);
          }

          if (data.length < PULL_PAGE_SIZE) break;
          from += PULL_PAGE_SIZE;
        }

        return { tableName, rows: allRows, maxTs: tableMaxTs };
      })
    ),
    (async () => {
      const allTombstones: DeletionTombstoneRecord[] = [];
      let tombstoneMaxTs: string | null = null;
      let from = 0;

      while (true) {
        let query = client
          .from("deletion_tombstones")
          .select("id, table_name, record_id, deleted_by, deleted_at, server_updated_at")
          .order("server_updated_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PULL_PAGE_SIZE - 1);

        if (overlapIso) {
          query = query.gte("server_updated_at", overlapIso);
        }

        const { data, error } = await query;
        if (error) {
          if (isMissingTombstoneTableError(error)) {
            return { rows: [] as DeletionTombstoneRecord[], maxTs: null };
          }
          throw new Error(`Failed pulling deletion_tombstones: ${error.message}`);
        }
        if (!data || data.length === 0) break;

        for (const row of data) {
          const srvTs = (row as { server_updated_at?: unknown }).server_updated_at;
          if (
            typeof srvTs === "string" &&
            srvTs.length > 0 &&
            isNewerIsoTimestamp(srvTs, tombstoneMaxTs)
          ) {
            tombstoneMaxTs = srvTs;
          }
          allTombstones.push(row as DeletionTombstoneRecord);
        }

        if (data.length < PULL_PAGE_SIZE) break;
        from += PULL_PAGE_SIZE;
      }

      return { rows: allTombstones, maxTs: tombstoneMaxTs };
    })(),
  ]);

  const snapshot: RemoteSyncSnapshot = {};
  let maxServerUpdatedAt: string | null = null;

  if (tombstoneResult.maxTs && isNewerIsoTimestamp(tombstoneResult.maxTs, maxServerUpdatedAt)) {
    maxServerUpdatedAt = tombstoneResult.maxTs;
  }
  if (tombstoneResult.rows.length > 0) {
    snapshot.deletion_tombstones = tombstoneResult.rows;
  }

  for (const { tableName, rows, maxTs } of tableResults) {
    if (maxTs && isNewerIsoTimestamp(maxTs, maxServerUpdatedAt)) {
      maxServerUpdatedAt = maxTs;
    }
    if (rows.length === 0) continue;

    if (tableName === "semesters")
      snapshot.semesters = rows as unknown as SemesterRecord[];
    else if (tableName === "classes")
      snapshot.classes = rows as unknown as ClassRecord[];
    else if (tableName === "subjects")
      snapshot.subjects = rows as unknown as SubjectRecord[];
    else if (tableName === "subject_enrollments")
      snapshot.subject_enrollments = rows as unknown as SubjectEnrollmentRecord[];
    else if (tableName === "periods")
      snapshot.periods = rows as unknown as PeriodRecord[];
    else if (tableName === "timetable_slots")
      snapshot.timetable_slots = rows as unknown as TimetableSlotRecord[];
    else if (tableName === "students")
      snapshot.students = rows as unknown as StudentRecord[];
    else if (tableName === "attendance_sessions")
      snapshot.attendance_sessions = rows as unknown as AttendanceSessionRecord[];
    else if (tableName === "attendance_records")
      snapshot.attendance_records = rows as unknown as AttendanceRecord[];
    else if (tableName === "locked_months")
      snapshot.locked_months = rows as unknown as LockedMonthRecord[];
  }

  const appliedCount = await applyRemoteSyncSnapshot(snapshot, targetDb);
  if (maxServerUpdatedAt) {
    options?.onAdvanceWatermark?.(maxServerUpdatedAt);
  }
  return { appliedCount, maxServerUpdatedAt };
}

export async function syncBidirectional(): Promise<SyncRunResult> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  const run = async (): Promise<SyncRunResult> => {
    const online = typeof navigator !== "undefined" ? navigator.onLine : true;
    const pendingCount = await db.sync_queue
      .where("status")
      .anyOf(["pending", "error"])
      .count();

    const client = getSupabaseClient();
    if (!client) {
      return {
        configured: false,
        authenticated: false,
        online,
        pushedCount: 0,
        pulledCount: 0,
        failedCount: 0,
        remainingPending: pendingCount,
        message: "Local offline mode (Supabase cloud sync not configured).",
      };
    }

    if (!online) {
      return {
        configured: true,
        authenticated: false,
        online: false,
        pushedCount: 0,
        pulledCount: 0,
        failedCount: 0,
        remainingPending: pendingCount,
        message: "Offline — changes saved to IndexedDB and queued for cloud sync.",
      };
    }

    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData.session?.user) {
      return {
        configured: true,
        authenticated: false,
        online: true,
        pushedCount: 0,
        pulledCount: 0,
        failedCount: 0,
        remainingPending: pendingCount,
        message: "Sign in with your faculty account to sync with college cloud.",
      };
    }

    const currentSettings = getInstitutionSettings();
    if (
      currentSettings.auth_status &&
      currentSettings.auth_status !== "approved"
    ) {
      return {
        configured: true,
        authenticated: false,
        online: true,
        pushedCount: 0,
        pulledCount: 0,
        failedCount: 0,
        remainingPending: pendingCount,
        message: "Account approval is required before syncing with college cloud.",
      };
    }

    const { pushedCount, failedCount } = await pushPendingQueue(client, db);
    let pulledCount = 0;
    let pullError: string | null = null;

    try {
      const pullRes = await pullFromSupabase(client, {
        database: db,
        lastPulledAt: getInstitutionSettings().last_pulled_at,
        onAdvanceWatermark: (maxServerUpdatedAt) => {
          updateInstitutionSettings({
            last_pulled_at: maxServerUpdatedAt,
            last_synced_at: new Date().toISOString(),
          });
        },
      });
      pulledCount = pullRes.appliedCount;
      if (!pullRes.maxServerUpdatedAt) {
        updateInstitutionSettings({
          last_synced_at: new Date().toISOString(),
        });
      }
    } catch (err) {
      pullError = err instanceof Error ? err.message : "Cloud pull failed.";
    }

    const remainingPending = await db.sync_queue
      .where("status")
      .anyOf(["pending", "error"])
      .count();

    if (pullError) {
      return {
        configured: true,
        authenticated: true,
        online: true,
        pushedCount,
        pulledCount: 0,
        failedCount: failedCount + 1,
        remainingPending,
        message: pullError,
      };
    }

    const summaryParts: string[] = [];
    if (pushedCount > 0) summaryParts.push(`pushed ${pushedCount}`);
    if (pulledCount > 0) summaryParts.push(`pulled ${pulledCount}`);

    return {
      configured: true,
      authenticated: true,
      online: true,
      pushedCount,
      pulledCount,
      failedCount,
      remainingPending,
      message:
        failedCount > 0
          ? `Synced with ${failedCount} failed item(s) still queued.`
          : summaryParts.length > 0
            ? `Cloud sync complete (${summaryParts.join(", ")}).`
            : "Cloud and device are up to date.",
    };
  };

  notifySyncStatus(true);
  activeSyncPromise = run().finally(() => {
    activeSyncPromise = null;
    notifySyncStatus(false);
  });
  return activeSyncPromise;
}

export const syncPendingQueue = syncBidirectional;
