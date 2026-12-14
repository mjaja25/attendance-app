import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { applyRemoteSyncSnapshot, CollegeAttendanceDB, db } from "./db";
import { getInstitutionSettings, updateInstitutionSettings } from "./settings";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  ClassRecord,
  LockedMonthRecord,
  PeriodRecord,
  RemoteSyncSnapshot,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
  SyncQueueItem,
  SyncableTableName,
} from "./types";

const TABLE_DEPENDENCY_ORDER: Record<SyncableTableName, number> = {
  semesters: 1,
  classes: 2,
  subjects: 3,
  periods: 4,
  students: 5,
  attendance_sessions: 6,
  attendance_records: 7,
  locked_months: 8,
};

const SYNC_TABLES: SyncableTableName[] = [
  "semesters",
  "classes",
  "subjects",
  "periods",
  "students",
  "attendance_sessions",
  "attendance_records",
  "locked_months",
];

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

export interface CloudAuthUser {
  id: string;
  email: string;
  displayName: string;
  role: "faculty" | "hod" | "admin";
}

export interface CloudAuthState {
  configured: boolean;
  user: CloudAuthUser | null;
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

export function resolveEmailRedirectTo(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const origin = window.location?.origin?.trim();
  if (!origin || origin === "null") return undefined;
  return `${origin}/`;
}

export async function getCloudAuthState(): Promise<CloudAuthState> {
  const client = getSupabaseClient();
  if (!client) {
    return { configured: false, user: null };
  }

  const { data } = await client.auth.getSession();
  const sessionUser = data.session?.user;
  if (!sessionUser) {
    return { configured: true, user: null };
  }

  const currentSettings = getInstitutionSettings();
  const sessionEmail = sessionUser.email ?? currentSettings.auth_email ?? "";
  let fallbackName =
    (sessionUser.user_metadata?.display_name as string | undefined)?.trim() ||
    currentSettings.faculty_name ||
    sessionUser.email?.split("@")[0] ||
    "Faculty";
  let role: "faculty" | "hod" | "admin" =
    currentSettings.auth_role === "hod" || currentSettings.auth_role === "admin"
      ? currentSettings.auth_role
      : "faculty";

  const needsProfileSync =
    Boolean(sessionEmail) && currentSettings.auth_email !== sessionEmail;
  const isOnline = typeof navigator === "undefined" || navigator.onLine;
  if (needsProfileSync && isOnline) {
    try {
      const profile = await ensureAndLoadFacultyProfile(
        client,
        sessionUser.id,
        sessionEmail,
        fallbackName
      );
      fallbackName = profile.displayName;
      role = profile.role;
      updateInstitutionSettings({
        faculty_name: profile.displayName,
        department_name:
          profile.departmentName ?? currentSettings.department_name,
        auth_email: sessionEmail,
        auth_role: profile.role,
      });
    } catch (err) {
      if (
        err instanceof Error &&
        err.message.toLowerCase().includes("deactivated")
      ) {
        return { configured: true, user: null };
      }
    }
  }

  return {
    configured: true,
    user: {
      id: sessionUser.id,
      email: sessionEmail,
      displayName: fallbackName,
      role,
    },
  };
}

export async function refreshLiveCloudProfile(
  clientOverride?: SupabaseClient
): Promise<CloudAuthState> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    return { configured: false, user: null };
  }

  const { data } = await client.auth.getSession();
  const sessionUser = data.session?.user;
  if (!sessionUser) {
    return { configured: true, user: null };
  }

  const currentSettings = getInstitutionSettings();
  const sessionEmail = sessionUser.email ?? currentSettings.auth_email ?? "";
  const fallbackName =
    (sessionUser.user_metadata?.display_name as string | undefined)?.trim() ||
    currentSettings.faculty_name ||
    sessionEmail.split("@")[0] ||
    "Faculty";

  const profile = await ensureAndLoadFacultyProfile(
    client,
    sessionUser.id,
    sessionEmail,
    fallbackName
  );
  updateInstitutionSettings({
    faculty_name: profile.displayName,
    department_name: profile.departmentName ?? currentSettings.department_name,
    auth_email: sessionEmail,
    auth_role: profile.role,
  });

  return {
    configured: true,
    user: {
      id: sessionUser.id,
      email: sessionEmail,
      displayName: profile.displayName,
      role: profile.role,
    },
  };
}

async function ensureAndLoadFacultyProfile(
  client: SupabaseClient,
  userId: string,
  email: string,
  fallbackDisplayName: string
): Promise<{ displayName: string; role: "faculty" | "hod" | "admin"; departmentName?: string }> {
  const { data: profile } = await client
    .from("faculty_profiles")
    .select("display_name, role, department_name, is_active")
    .eq("id", userId)
    .maybeSingle();

  if (profile) {
    if (profile.is_active === false) {
      await client.auth.signOut();
      throw new Error(
        "Your account is pending approval by the college administrator (or has been deactivated)."
      );
    }
    const role =
      profile.role === "hod" || profile.role === "admin"
        ? profile.role
        : "faculty";
    return {
      displayName: profile.display_name || fallbackDisplayName,
      role,
      departmentName: profile.department_name || undefined,
    };
  }

  // Fallback insert for accounts without a profile row always starts pending (is_active: false)
  await client.from("faculty_profiles").insert({
    id: userId,
    email: email.trim().toLowerCase(),
    display_name: fallbackDisplayName,
    role: "faculty",
    is_active: false,
  });
  await client.auth.signOut();
  throw new Error(
    "Your account has been created and is pending approval by the college administrator."
  );
}

export async function signInFaculty(
  email: string,
  password: string
): Promise<CloudAuthUser> {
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

  const settings = getInstitutionSettings();
  const fallbackName =
    (data.user.user_metadata?.display_name as string | undefined)?.trim() ||
    data.user.email?.split("@")[0] ||
    settings.faculty_name;

  const profile = await ensureAndLoadFacultyProfile(
    client,
    data.user.id,
    data.user.email ?? email.trim(),
    fallbackName
  );

  updateInstitutionSettings({
    faculty_name: profile.displayName,
    department_name: profile.departmentName ?? settings.department_name,
    auth_email: data.user.email ?? email.trim(),
    auth_role: profile.role,
  });

  // Trigger non-blocking bidirectional sync right after signing in
  void syncBidirectional().catch(() => undefined);

  return {
    id: data.user.id,
    email: data.user.email ?? email.trim(),
    displayName: profile.displayName,
    role: profile.role,
  };
}

export async function signUpFaculty(
  email: string,
  password: string,
  displayName: string,
  clientOverride?: SupabaseClient
): Promise<{
  needsEmailConfirmation: boolean;
  pendingApproval: boolean;
  user: CloudAuthUser | null;
}> {
  const client = clientOverride ?? getSupabaseClient();
  if (!client) {
    throw new Error("Supabase URL and Anon Key are not configured.");
  }

  const cleanName = displayName.trim();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanName || !cleanEmail || password.length < 6) {
    throw new Error("Provide Display Name, Email, and a password (6+ characters).");
  }

  const emailRedirectTo = resolveEmailRedirectTo();
  const { data, error } = await client.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: { display_name: cleanName },
      ...(emailRedirectTo ? { emailRedirectTo } : {}),
    },
  });
  if (error) {
    throw new Error(error.message);
  }

  if (!data.session || !data.user) {
    return { needsEmailConfirmation: true, pendingApproval: true, user: null };
  }

  try {
    const profile = await ensureAndLoadFacultyProfile(
      client,
      data.user.id,
      cleanEmail,
      cleanName
    );
    updateInstitutionSettings({
      faculty_name: profile.displayName,
      department_name: profile.departmentName ?? getInstitutionSettings().department_name,
      auth_email: cleanEmail,
      auth_role: profile.role,
    });
    void syncBidirectional().catch(() => undefined);

    return {
      needsEmailConfirmation: false,
      pendingApproval: false,
      user: {
        id: data.user.id,
        email: cleanEmail,
        displayName: profile.displayName,
        role: profile.role,
      },
    };
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.toLowerCase().includes("pending approval")
    ) {
      return {
        needsEmailConfirmation: false,
        pendingApproval: true,
        user: null,
      };
    }
    throw err;
  }
}

export async function signOutFaculty(): Promise<void> {
  const client = getSupabaseClient();
  if (client) {
    await client.auth.signOut();
  }
  updateInstitutionSettings({
    auth_email: undefined,
    auth_role: undefined,
  });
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
        const { error } = await client
          .from(item.table_name)
          .delete()
          .eq("id", item.record_id);
        if (error) throw error;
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

  const tableResults = await Promise.all(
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
  );

  const snapshot: RemoteSyncSnapshot = {};
  let maxServerUpdatedAt: string | null = null;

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
    else if (tableName === "periods")
      snapshot.periods = rows as unknown as PeriodRecord[];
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
