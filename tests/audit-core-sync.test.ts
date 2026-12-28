import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAcademicDayOfWeek,
  resolveEnrolledStudentIdsForSubject,
} from "@/lib/academic";
import {
  removeApprovedFacultyEmail,
  removeSharedDepartment,
  updateFacultyAccount,
  type AdminFacultyProfile,
} from "@/lib/admin";
import {
  buildDailyAbsenteesReport,
  buildMonthlyConsolidation,
  compareRollNumbers,
  detectDayScheduleConflicts,
  detectPeriodSessionConflicts,
} from "@/lib/attendance-math";
import { parseLocalDateParts } from "@/lib/date-utils";
import {
  CollegeAttendanceDB,
  addStudent,
  applyRemoteSyncSnapshot,
  db,
  ensureSeeded,
  exportFullBackupJson,
  importFullBackupJson,
  makeDeterministicSessionId,
  permanentlyDeleteArchivedStudentLocal,
  permanentlyDeleteArchivedSubjectLocal,
  reorderMasterItems,
  saveAttendanceRegister,
  setAttendanceSessionArchived,
  setMasterItemArchived,
  setStudentArchived,
  toggleMonthLock,
  upsertSemester,
  upsertSubject,
  upsertTimetableSlot,
} from "@/lib/db";
import {
  DEFAULT_INSTITUTION_SETTINGS,
  getInstitutionSettings,
  setSeedPreference,
  updateInstitutionSettings,
} from "@/lib/settings";
import {
  getCloudAuthState,
  getIsSyncing,
  pushPendingQueue,
  signInFaculty,
  signOutFaculty,
  syncBidirectional,
} from "@/lib/sync";
import type {
  AttendanceRecord,
  AttendanceSessionRecord,
  ClassRecord,
  PeriodRecord,
  SemesterRecord,
  StudentRecord,
  SubjectRecord,
} from "@/lib/types";

interface MockAuthState {
  sessionUser: {
    id: string;
    email?: string;
    user_metadata?: Record<string, unknown>;
  } | null;
  verifiedUser?: { id: string; email?: string } | null;
  signInUser?: {
    id: string;
    email?: string;
    user_metadata?: Record<string, unknown>;
  } | null;
  signInError?: { message: string } | null;
  signOutError?: Error | null;
  facultyProfileRow?: Record<string, unknown> | null;
  facultyProfileError?: { message: string } | null;
  pendingCount?: number;
}

type MockTableQueryRes = {
  data: unknown;
  error: { code?: string; message: string } | null;
  count?: number | null;
};

interface MockSupabaseHandler {
  auth: MockAuthState;
  onFromSelect?: (
    table: string,
    ctx: { range?: [number, number]; gteVal?: string; eqFilters: Record<string, unknown> }
  ) => Promise<MockTableQueryRes> | MockTableQueryRes;
  onFromUpsert?: (
    table: string,
    payload: unknown
  ) => Promise<{ error: { code?: string; message: string } | null }> | { error: { code?: string; message: string } | null };
  onFromDelete?: (
    table: string,
    ctx: { eqCol?: string; eqVal?: unknown; inIds?: unknown[] }
  ) => Promise<{ error: { code?: string; message: string } | null }> | { error: { code?: string; message: string } | null };
  onRpc?: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { code?: string; message: string } | null }> | { data: unknown; error: { code?: string; message: string } | null };
}

let activeHandler: MockSupabaseHandler = {
  auth: { sessionUser: null },
};

function makeProxyClient(): SupabaseClient {
  const client = {
    auth: {
      getSession: async () => ({
        data: {
          session: activeHandler.auth.sessionUser
            ? { user: activeHandler.auth.sessionUser }
            : null,
        },
        error: null,
      }),
      getUser: async () => {
        const user =
          activeHandler.auth.verifiedUser !== undefined
            ? activeHandler.auth.verifiedUser
            : activeHandler.auth.sessionUser;
        return {
          data: { user: user ?? null },
          error: user ? null : { message: "User not found" },
        };
      },
      signInWithPassword: async () => {
        if (activeHandler.auth.signInError) {
          return {
            data: { user: null, session: null },
            error: activeHandler.auth.signInError,
          };
        }
        const user = activeHandler.auth.signInUser ?? activeHandler.auth.sessionUser;
        if (!user) {
          return {
            data: { user: null, session: null },
            error: { message: "Invalid login credentials" },
          };
        }
        activeHandler.auth.sessionUser = user;
        return {
          data: { user, session: { user } },
          error: null,
        };
      },
      signOut: async () => {
        if (activeHandler.auth.signOutError) {
          throw activeHandler.auth.signOutError;
        }
        activeHandler.auth.sessionUser = null;
        return { error: null };
      },
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => undefined } },
      }),
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (activeHandler.onRpc) {
        return activeHandler.onRpc(fn, args);
      }
      return { data: [], error: null };
    },
    from: (table: string) => {
      const eqFilters: Record<string, unknown> = {};
      let rangeVal: [number, number] | undefined;
      let gteVal: string | undefined;
      let isHeadCount = false;

      const selectChain = {
        eq: (col: string, val: unknown) => {
          eqFilters[col] = val;
          return selectChain;
        },
        order: () => selectChain,
        gte: (_col: string, val: string) => {
          gteVal = val;
          return selectChain;
        },
        range: (from: number, to: number) => {
          rangeVal = [from, to];
          return selectChain;
        },
        maybeSingle: async () => {
          if (table === "faculty_profiles") {
            if (activeHandler.auth.facultyProfileError) {
              return { data: null, error: activeHandler.auth.facultyProfileError };
            }
            return {
              data: activeHandler.auth.facultyProfileRow ?? null,
              error: null,
            };
          }
          return { data: null, error: null };
        },
        then: async (
          resolve: (val: MockTableQueryRes) => void,
          reject?: (err: unknown) => void
        ) => {
          try {
            if (table === "faculty_profiles" && isHeadCount) {
              resolve({
                data: null,
                count: activeHandler.auth.pendingCount ?? 0,
                error: null,
              });
              return;
            }
            if (activeHandler.onFromSelect) {
              const res = await activeHandler.onFromSelect(table, {
                range: rangeVal,
                gteVal,
                eqFilters,
              });
              resolve(res);
              return;
            }
            resolve({ data: [], error: null });
          } catch (err) {
            if (reject) reject(err);
            else throw err;
          }
        },
      };

      return {
        select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
          isHeadCount = Boolean(opts?.head);
          return selectChain;
        },
        upsert: async (payload: unknown) => {
          if (activeHandler.onFromUpsert) {
            return activeHandler.onFromUpsert(table, payload);
          }
          return { error: null };
        },
        delete: () => ({
          eq: async (col: string, val: unknown) => {
            if (activeHandler.onFromDelete) {
              return activeHandler.onFromDelete(table, { eqCol: col, eqVal: val });
            }
            return { error: null };
          },
          in: async (_col: string, ids: unknown[]) => {
            if (activeHandler.onFromDelete) {
              return activeHandler.onFromDelete(table, { inIds: ids });
            }
            return { error: null };
          },
        }),
      };
    },
  };
  return client as unknown as SupabaseClient;
}

const mockClientSingleton = makeProxyClient();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => mockClientSingleton),
}));

const tempDbs: CollegeAttendanceDB[] = [];
const storageStore = new Map<string, string>();
let mockOnline = true;

function createTempDb(label: string): CollegeAttendanceDB {
  const name = `audit_core_${label}_${Math.random().toString(36).slice(2)}`;
  const instance = new CollegeAttendanceDB(name);
  tempDbs.push(instance);
  return instance;
}

function resetLocalStorageAndGlobals(): void {
  storageStore.clear();
  mockOnline = true;
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storageStore.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageStore.set(key, value);
      },
      removeItem: (key: string) => {
        storageStore.delete(key);
      },
      clear: () => {
        storageStore.clear();
      },
    },
  });
  vi.stubGlobal("navigator", {
    get onLine() {
      return mockOnline;
    },
  });
  getInstitutionSettings();
}

function configureApprovedCloudSettings(overrides?: Partial<{
  auth_user_id: string;
  auth_email: string;
  auth_role: "faculty" | "hod" | "admin";
  auth_status: "pending" | "approved" | "deactivated";
  faculty_name: string;
  last_pulled_at: string;
}>): void {
  updateInstitutionSettings({
    supabase_url: "https://mtc-test.supabase.co",
    supabase_anon_key: "test-anon-key-123",
    faculty_name: overrides?.faculty_name ?? "Dr. Test Faculty",
    department_name: "Department of English",
    auth_user_id: overrides?.auth_user_id ?? "user-approved-1",
    auth_email: overrides?.auth_email ?? "faculty@mtc.edu",
    auth_role: overrides?.auth_role ?? "faculty",
    auth_status: overrides?.auth_status ?? "approved",
    last_pulled_at: overrides?.last_pulled_at,
  });
}

async function clearSingletonDbTables(): Promise<void> {
  await db.open();
  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) {
      await table.clear();
    }
  });
}

async function waitForSyncToSettle(): Promise<void> {
  for (let i = 0; i < 100 && getIsSyncing(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetLocalStorageAndGlobals();
  activeHandler = {
    auth: {
      sessionUser: null,
      facultyProfileRow: {
        display_name: "Dr. Test Faculty",
        phone: "9876543210",
        department_name: "Department of English",
        role: "faculty",
        is_active: true,
        account_status: "approved",
      },
    },
  };
  await clearSingletonDbTables();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await waitForSyncToSettle();
  await clearSingletonDbTables();
  while (tempDbs.length > 0) {
    const dbInst = tempDbs.pop()!;
    try {
      await dbInst.delete();
    } catch {
      // Ignore cleanup errors for closed DBs
    }
  }
  vi.unstubAllGlobals();
});

describe("H7: Backup Security & Integrity", () => {
  it("strips supabase_url, supabase_anon_key, auth_*, and sync watermarks from exported JSON backup", async () => {
    const testDb = createTempDb("h7_export");
    await ensureSeeded(testDb);
    updateInstitutionSettings({
      college_name: "Mount Tiyi College",
      department_name: "Department of History",
      faculty_name: "Dr. Alice",
      faculty_profiles: ["Dr. Alice"],
      supabase_url: "https://secret-college.supabase.co",
      supabase_anon_key: "super-secret-anon-key",
      auth_user_id: "uid-secret-1",
      auth_email: "alice@mtc.edu",
      auth_phone: "9876543210",
      auth_department: "Department of History",
      auth_role: "admin",
      auth_status: "approved",
      last_pulled_at: "2026-12-15T10:00:00.000Z",
      last_synced_at: "2026-12-15T10:01:00.000Z",
    });

    const exported = await exportFullBackupJson(testDb);
    expect(exported.settings.college_name).toBe("Mount Tiyi College");
    expect(exported.settings.department_name).toBe("Department of History");
    expect(exported.settings.faculty_name).toBe("Dr. Alice");

    expect(exported.settings.supabase_url ?? "").toBe("");
    expect(exported.settings.supabase_anon_key ?? "").toBe("");
    expect(exported.settings.auth_user_id).toBeUndefined();
    expect(exported.settings.auth_email).toBeUndefined();
    expect(exported.settings.auth_phone).toBeUndefined();
    expect(exported.settings.auth_department).toBeUndefined();
    expect(exported.settings.auth_role).toBeUndefined();
    expect(exported.settings.auth_status).toBeUndefined();
    expect(exported.settings.last_pulled_at).toBeUndefined();
    expect(exported.settings.last_synced_at).toBeUndefined();

    const raw = JSON.stringify(exported);
    expect(raw).not.toContain("secret-college.supabase.co");
    expect(raw).not.toContain("super-secret-anon-key");
    expect(raw).not.toContain("alice@mtc.edu");
    expect(raw).not.toContain("uid-secret-1");
  });

  it("does not overwrite Supabase URL/key, auth role/status, or last_pulled_at when importing a malicious or sanitized backup", async () => {
    const testDb = createTempDb("h7_import_guard");
    await ensureSeeded(testDb);

    updateInstitutionSettings({
      college_name: "Mount Tiyi College",
      department_name: "Department of English",
      faculty_name: "Prof. Bob",
      supabase_url: "https://real-college.supabase.co",
      supabase_anon_key: "real-anon-key",
      auth_user_id: "uid-bob",
      auth_email: "bob@mtc.edu",
      auth_phone: "9876500000",
      auth_department: "Department of English",
      auth_role: "faculty",
      auth_status: "pending",
      last_pulled_at: "2026-12-10T08:00:00.000Z",
      last_synced_at: "2026-12-10T08:05:00.000Z",
    });

    const baseExport = await exportFullBackupJson(testDb);
    const maliciousBackup = {
      ...baseExport,
      settings: {
        ...baseExport.settings,
        college_name: "Mount Tiyi College",
        department_name: "Department of Economics",
        supabase_url: "https://evil-attacker.supabase.co",
        supabase_anon_key: "evil-key",
        auth_user_id: "uid-bob",
        auth_email: "bob@mtc.edu",
        auth_role: "admin",
        auth_status: "approved",
        last_pulled_at: "2099-12-31T23:59:59.000Z",
        last_synced_at: "2099-12-31T23:59:59.000Z",
      },
    };

    await importFullBackupJson(JSON.stringify(maliciousBackup), testDb, {
      enqueueForSync: false,
    });

    const afterMalicious = getInstitutionSettings();
    expect(afterMalicious.supabase_url).toBe("https://real-college.supabase.co");
    expect(afterMalicious.supabase_anon_key).toBe("real-anon-key");
    expect(afterMalicious.auth_user_id).toBe("uid-bob");
    expect(afterMalicious.auth_email).toBe("bob@mtc.edu");
    expect(afterMalicious.auth_role).toBe("faculty");
    expect(afterMalicious.auth_status).toBe("pending");
    expect(afterMalicious.last_pulled_at).not.toBe("2099-12-31T23:59:59.000Z");
    expect(["2026-12-10T08:00:00.000Z", undefined]).toContain(
      afterMalicious.last_pulled_at
    );

    // Importing a sanitized backup (empty supabase_url / no auth_*) must also preserve live device auth/endpoint
    const sanitizedBackup = {
      ...baseExport,
      settings: {
        college_name: "Mount Tiyi College",
        department_name: "Department of Sociology",
        faculty_name: "Prof. Bob",
        faculty_profiles: ["Prof. Bob"],
        supabase_url: "",
        supabase_anon_key: "",
      },
    };
    await importFullBackupJson(JSON.stringify(sanitizedBackup), testDb, {
      enqueueForSync: false,
    });
    const afterClean = getInstitutionSettings();
    expect(afterClean.supabase_url).toBe("https://real-college.supabase.co");
    expect(afterClean.supabase_anon_key).toBe("real-anon-key");
    expect(afterClean.auth_role).toBe("faculty");
    expect(afterClean.auth_status).toBe("pending");
  });

  it("rejects backup validation or settings errors BEFORE committing any Dexie database writes", async () => {
    const testDb = createTempDb("h7_atomic_validation");
    await ensureSeeded(testDb);
    const existingStu = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "101",
        name: "Protected Student",
        faculty_name: "Prof. Safe",
      },
      testDb
    );
    const baseline = await exportFullBackupJson(testDb);

    // Non-string settings.faculty_name currently crashes updateInstitutionSettings AFTER Dexie commits!
    const badSettingsPayload = {
      ...baseline,
      data: {
        ...baseline.data,
        students: [],
      },
      settings: {
        ...baseline.settings,
        faculty_name: 12345 as unknown as string,
      },
    };

    await expect(
      importFullBackupJson(JSON.stringify(badSettingsPayload), testDb, {
        enqueueForSync: false,
      })
    ).rejects.toThrow();

    expect(await testDb.students.get(existingStu.id)).toMatchObject({
      id: existingStu.id,
      name: "Protected Student",
    });

    // Malformed row inside data.students must also reject before wiping existing rows
    const badRowPayload = {
      ...baseline,
      data: {
        ...baseline.data,
        students: [{ roll_no: "999", name: "Missing ID" }],
      },
    };
    await expect(
      importFullBackupJson(JSON.stringify(badRowPayload), testDb, {
        enqueueForSync: false,
      })
    ).rejects.toThrow();
    expect(await testDb.students.get(existingStu.id)).toMatchObject({
      id: existingStu.id,
      name: "Protected Student",
    });
  });
});

describe("H8: Sign-Out Resilience & Shared-Device User Isolation", () => {
  it("clears local Dexie, sync_queue, auth cache, and watermarks on signOutFaculty({ clearLocalCache: true }) even when offline or remote signOut rejects", async () => {
    configureApprovedCloudSettings({
      auth_user_id: "user-a",
      auth_email: "usera@mtc.edu",
      last_pulled_at: "2026-12-15T10:00:00.000Z",
    });
    updateInstitutionSettings({ last_synced_at: "2026-12-15T10:00:00.000Z" });
    await ensureSeeded(db);
    await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "A-1",
        name: "User A Student",
        faculty_name: "Dr. A",
      },
      db
    );

    // Subcase 1: Remote supabase.auth.signOut() rejects with network error
    activeHandler.auth.sessionUser = { id: "user-a", email: "usera@mtc.edu" };
    activeHandler.auth.signOutError = new Error("Network failure");

    try {
      await signOutFaculty({ clearLocalCache: true });
    } catch {
      // Allow either best-effort local cleanup or try/finally cleanup,
      // but local database, queue, auth cache, and watermarks MUST be cleared.
    }

    expect(await db.students.count()).toBe(0);
    expect(await db.sync_queue.count()).toBe(0);
    const afterReject = getInstitutionSettings();
    expect(afterReject.auth_user_id).toBeUndefined();
    expect(afterReject.auth_status).toBeUndefined();
    expect(afterReject.last_pulled_at).toBeUndefined();
    expect(afterReject.last_synced_at).toBeUndefined();

    // Subcase 2: Device is offline (navigator.onLine === false)
    setSeedPreference("auto");
    configureApprovedCloudSettings({
      auth_user_id: "user-a",
      auth_email: "usera@mtc.edu",
      last_pulled_at: "2026-12-15T10:00:00.000Z",
    });
    await ensureSeeded(db);
    await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "A-2",
        name: "User A Offline Student",
        faculty_name: "Dr. A",
      },
      db
    );
    mockOnline = false;
    activeHandler.auth.signOutError = new TypeError("Failed to fetch");

    try {
      await signOutFaculty({ clearLocalCache: true });
    } catch {
      // Verify local cleanup executed regardless
    }

    expect(await db.students.count()).toBe(0);
    expect(await db.sync_queue.count()).toBe(0);
    expect(getInstitutionSettings().auth_user_id).toBeUndefined();
    expect(getInstitutionSettings().last_pulled_at).toBeUndefined();
  });

  it("isolates and clears previous user's local cache, watermarks, and pending sync_queue when a different user signs in or binds", async () => {
    const pushedStudentIds: string[] = [];
    const pullWatermarks: Array<string | undefined> = [];

    activeHandler.onFromUpsert = (table, payload) => {
      if (table === "students" && Array.isArray(payload)) {
        for (const row of payload as Array<{ id?: string }>) {
          if (row.id) pushedStudentIds.push(row.id);
        }
      }
      return { error: null };
    };
    activeHandler.onFromSelect = (_table, ctx) => {
      pullWatermarks.push(ctx.gteVal);
      return { data: [], error: null };
    };

    // User A signs in and creates offline data + pending sync_queue
    configureApprovedCloudSettings({
      auth_user_id: "user-a",
      auth_email: "a@mtc.edu",
      faculty_name: "Prof. User A",
      last_pulled_at: "2026-12-15T12:00:00.000Z",
    });
    activeHandler.auth.signInUser = { id: "user-a", email: "a@mtc.edu" };
    activeHandler.auth.sessionUser = { id: "user-a", email: "a@mtc.edu" };
    activeHandler.auth.facultyProfileRow = {
      display_name: "Prof. User A",
      phone: "9876543210",
      department_name: "Department of English",
      role: "faculty",
      is_active: true,
      account_status: "approved",
    };

    await ensureSeeded(db);
    const userAStudent = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "A-99",
        name: "User A Secret Student",
        faculty_name: "Prof. User A",
      },
      db
    );
    updateInstitutionSettings({
      last_pulled_at: "2026-12-15T12:00:00.000Z",
      last_synced_at: "2026-12-15T12:00:00.000Z",
    });

    // User A signs out keeping local cache (or gets auto-signed-out with clearLocalCache: false)
    await signOutFaculty({ clearLocalCache: false });
    expect(await db.students.get(userAStudent.id)).toBeDefined();
    expect(await db.sync_queue.count()).toBeGreaterThan(0);

    // User B signs in on the same shared device
    pushedStudentIds.length = 0;
    pullWatermarks.length = 0;
    activeHandler.auth.signInUser = { id: "user-b", email: "b@mtc.edu" };
    activeHandler.auth.facultyProfileRow = {
      display_name: "Prof. User B",
      phone: "9876500002",
      department_name: "Department of History",
      role: "faculty",
      is_active: true,
      account_status: "approved",
    };

    await signInFaculty("b@mtc.edu", "password123");
    await waitForSyncToSettle();

    // User A's data & queue MUST NOT remain or be pushed under User B's credentials
    expect(pushedStudentIds).not.toContain(userAStudent.id);
    expect(await db.students.get(userAStudent.id)).toBeUndefined();
    expect(await db.sync_queue.count()).toBe(0);
    expect(getInstitutionSettings().faculty_profiles).not.toContain("Prof. User A");
    // User B must pull without User A's stale watermark
    expect(pullWatermarks.some((val) => val === undefined)).toBe(true);

    // Direct session binding switch via getCloudAuthState({ forceRefresh: true }) also isolates previous user
    const userBStudent = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "B-10",
        name: "User B Student",
        faculty_name: "Prof. User B",
      },
      db
    );
    updateInstitutionSettings({
      last_pulled_at: "2026-12-16T08:00:00.000Z",
    });

    activeHandler.auth.sessionUser = { id: "user-c", email: "c@mtc.edu" };
    activeHandler.auth.facultyProfileRow = {
      display_name: "Prof. User C",
      phone: "9876500003",
      department_name: "Department of Sociology",
      role: "faculty",
      is_active: true,
      account_status: "approved",
    };
    await getCloudAuthState({ forceRefresh: true });

    expect(await db.students.get(userBStudent.id)).toBeUndefined();
    expect(await db.sync_queue.count()).toBe(0);
    expect(getInstitutionSettings().last_pulled_at).toBeUndefined();
  });
});

describe("H9: Fail-Closed Auth State & Online Live Refresh", () => {
  it("fails closed to 'pending' (never 'approved') when cached auth_status is missing on matching email", async () => {
    mockOnline = false;
    updateInstitutionSettings({
      supabase_url: "https://mtc-test.supabase.co",
      supabase_anon_key: "test-anon-key-123",
      auth_user_id: "user-1",
      auth_email: "teacher@mtc.edu",
      auth_role: "admin",
      auth_status: undefined,
    });
    activeHandler.auth.sessionUser = { id: "user-1", email: "teacher@mtc.edu" };

    const auth = await getCloudAuthState();
    expect(auth.status).toBe("pending");
    expect(auth.user).toBeNull();
  });

  it("refreshes live profile when online instead of blindly trusting stale approved/admin cache", async () => {
    mockOnline = true;
    configureApprovedCloudSettings({
      auth_user_id: "user-1",
      auth_email: "teacher@mtc.edu",
      auth_role: "admin",
      auth_status: "approved",
      faculty_name: "Dr. Former Admin",
    });
    activeHandler.auth.sessionUser = { id: "user-1", email: "teacher@mtc.edu" };

    // Live profile on server was deactivated & demoted to faculty
    activeHandler.auth.facultyProfileRow = {
      display_name: "Dr. Former Admin",
      phone: "9876543210",
      department_name: "Department of English",
      role: "faculty",
      is_active: false,
      account_status: "deactivated",
    };

    const state = await getCloudAuthState();
    expect(state.status).toBe("deactivated");
    expect(state.user).toBeNull();
    expect(getInstitutionSettings().auth_status).toBe("deactivated");
    expect(getInstitutionSettings().auth_role).toBe("faculty");
  });

  it("blocks syncBidirectional when auth_status is missing or live profile is not approved", async () => {
    mockOnline = true;
    updateInstitutionSettings({
      supabase_url: "https://mtc-test.supabase.co",
      supabase_anon_key: "test-anon-key-123",
      auth_user_id: "user-pending",
      auth_email: "pending@mtc.edu",
      auth_role: "faculty",
      auth_status: undefined,
    });
    activeHandler.auth.sessionUser = { id: "user-pending", email: "pending@mtc.edu" };
    activeHandler.auth.facultyProfileRow = {
      display_name: "Pending Teacher",
      phone: "9876543210",
      department_name: "Department of English",
      role: "faculty",
      is_active: false,
      account_status: "pending",
    };

    await db.sync_queue.put({
      id: "sync-pending-auth",
      table_name: "students",
      record_id: "stu-blocked",
      operation: "upsert",
      payload: { id: "stu-blocked", name: "Should Not Push" },
      status: "pending",
      created_at: "2026-12-15T10:00:00.000Z",
    });

    let pushed = 0;
    activeHandler.onFromUpsert = () => {
      pushed++;
      return { error: null };
    };

    const res = await syncBidirectional();
    expect(res.authenticated).toBe(false);
    expect(res.pushedCount).toBe(0);
    expect(pushed).toBe(0);
  });
});

describe("H10: Tombstones, Sync Ordering & Local Student Permanent Delete Guard", () => {
  it("resolves student tombstone vs offline pending attendance without 23503 FK wedge and purges orphaned local attendance_records", async () => {
    configureApprovedCloudSettings({ auth_status: "approved" });
    activeHandler.auth.sessionUser = { id: "user-approved-1", email: "faculty@mtc.edu" };
    await ensureSeeded(db);

    const subj = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        name: "History Core",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Dr. Test Faculty",
      },
      db
    );
    const victimStu = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "101",
        name: "Remotely Deleted Student",
        faculty_name: "Dr. Test Faculty",
      },
      db
    );
    const keepStu = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "102",
        name: "Active Student",
        faculty_name: "Dr. Test Faculty",
      },
      db
    );

    await saveAttendanceRegister(
      {
        date: "2026-12-15",
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        subject_id: subj.id,
        period_id: "per-1",
        faculty_name: "Dr. Test Faculty",
        entries: [
          { student_id: victimStu.id, status: "A" },
          { student_id: keepStu.id, status: "P" },
        ],
      },
      db
    );

    const pushedRecordStudentIds: string[] = [];
    let tombstoneSent = false;

    activeHandler.onFromUpsert = (table, payload) => {
      const rows = (Array.isArray(payload) ? payload : [payload]) as Array<
        Record<string, unknown>
      >;
      if (table === "attendance_records") {
        if (rows.some((r) => r.student_id === victimStu.id)) {
          return {
            error: {
              code: "23503",
              message:
                'insert or update on table "attendance_records" violates foreign key constraint "attendance_records_student_id_fkey"',
            },
          };
        }
        for (const r of rows) {
          if (typeof r.student_id === "string") pushedRecordStudentIds.push(r.student_id);
        }
      }
      return { error: null };
    };

    activeHandler.onFromSelect = (table) => {
      if (table === "deletion_tombstones" && !tombstoneSent) {
        tombstoneSent = true;
        return {
          data: [
            {
              id: `students__${victimStu.id}`,
              table_name: "students",
              record_id: victimStu.id,
              deleted_by: "Admin",
              deleted_at: "2026-12-15T11:00:00.000Z",
              server_updated_at: "2026-12-15T11:00:00.000Z",
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    };

    const res1 = await syncBidirectional();
    expect(await db.students.get(victimStu.id)).toBeUndefined();
    expect(
      await db.attendance_records.where("student_id").equals(victimStu.id).count()
    ).toBe(0);
    expect(pushedRecordStudentIds).toContain(keepStu.id);
    expect(res1.remainingPending).toBe(0);
    expect(
      await db.sync_queue.where("status").anyOf(["pending", "error"]).count()
    ).toBe(0);

    const res2 = await syncBidirectional();
    expect(res2.failedCount).toBe(0);
    expect(res2.remainingPending).toBe(0);
  });

  it("resolves subject tombstone vs offline pending session/records without 23503 FK wedge and purges orphaned local attendance", async () => {
    configureApprovedCloudSettings({ auth_status: "approved" });
    activeHandler.auth.sessionUser = { id: "user-approved-1", email: "faculty@mtc.edu" };
    await ensureSeeded(db);

    const victimSubj = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        name: "Remotely Deleted Subject",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Dr. Test Faculty",
      },
      db
    );
    const stu = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "105",
        name: "Keep Student",
        faculty_name: "Dr. Test Faculty",
      },
      db
    );
    const saved = await saveAttendanceRegister(
      {
        date: "2026-12-15",
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        subject_id: victimSubj.id,
        period_id: "per-2",
        faculty_name: "Dr. Test Faculty",
        entries: [{ student_id: stu.id, status: "P" }],
      },
      db
    );

    let tombstoneSent = false;
    activeHandler.onFromUpsert = (table, payload) => {
      const rows = (Array.isArray(payload) ? payload : [payload]) as Array<
        Record<string, unknown>
      >;
      if (
        table === "attendance_sessions" &&
        rows.some((r) => r.subject_id === victimSubj.id)
      ) {
        return {
          error: {
            code: "23503",
            message:
              'insert or update on table "attendance_sessions" violates foreign key constraint "attendance_sessions_subject_id_fkey"',
          },
        };
      }
      if (
        table === "attendance_records" &&
        rows.some((r) => r.session_id === saved.session.id)
      ) {
        return {
          error: {
            code: "23503",
            message:
              'insert or update on table "attendance_records" violates foreign key constraint "attendance_records_session_id_fkey"',
          },
        };
      }
      return { error: null };
    };
    activeHandler.onFromSelect = (table) => {
      if (table === "deletion_tombstones" && !tombstoneSent) {
        tombstoneSent = true;
        return {
          data: [
            {
              id: `subjects__${victimSubj.id}`,
              table_name: "subjects",
              record_id: victimSubj.id,
              deleted_by: "Admin",
              deleted_at: "2026-12-15T11:05:00.000Z",
              server_updated_at: "2026-12-15T11:05:00.000Z",
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    };

    const res1 = await syncBidirectional();
    expect(await db.subjects.get(victimSubj.id)).toBeUndefined();
    expect(await db.attendance_sessions.get(saved.session.id)).toBeUndefined();
    expect(
      await db.attendance_records.where("session_id").equals(saved.session.id).count()
    ).toBe(0);
    expect(res1.remainingPending).toBe(0);

    const res2 = await syncBidirectional();
    expect(res2.failedCount).toBe(0);
    expect(res2.remainingPending).toBe(0);
  });

  it("does not wedge sync_queue when offline-created student/subject delete RPC reports 'not found' on server, while preserving real server refusals", async () => {
    const testDb = createTempDb("h10_offline_delete_not_found");
    await ensureSeeded(testDb);

    // Offline subject create -> archive -> permanent delete (never pushed to server)
    const subj = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        name: "Offline Only Subject",
        is_elective: false,
        elective_student_ids: [],
        created_by_user_id: "u-admin",
        faculty_name: "Admin",
      },
      testDb
    );
    await setMasterItemArchived("subjects", subj.id, true, "Admin", testDb);
    await permanentlyDeleteArchivedSubjectLocal(
      {
        subjectId: subj.id,
        confirmName: "Offline Only Subject",
        deletedBy: "Admin",
        currentUserId: "u-admin",
        isAdmin: true,
        enqueueForSync: true,
      },
      testDb
    );

    // Simulated offline-only student delete queued for sync
    await testDb.sync_queue.put({
      id: "sync-offline-stu-del",
      table_name: "students",
      record_id: "stu-never-synced",
      operation: "delete",
      payload: {
        confirm_name: "Offline Only Student",
        deleted_by: "Admin",
        deleted_at: "2026-12-15T10:00:00.000Z",
      },
      status: "pending",
      created_at: "2026-12-15T10:00:00.000Z",
    });

    // Real history refusal that MUST still fail and stay queued
    await testDb.sync_queue.put({
      id: "sync-real-refusal",
      table_name: "students",
      record_id: "stu-has-server-history",
      operation: "delete",
      payload: {
        confirm_name: "Has Server History",
        deleted_by: "Admin",
        deleted_at: "2026-12-15T10:00:01.000Z",
      },
      status: "pending",
      created_at: "2026-12-15T10:00:01.000Z",
    });

    const mockClient = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === "delete_archived_subject_permanently") {
          return { data: null, error: { message: "Subject not found." } };
        }
        if (
          fn === "delete_archived_student_permanently" &&
          args.p_student_id === "stu-never-synced"
        ) {
          return { data: null, error: { message: "Student not found." } };
        }
        return {
          data: null,
          error: {
            message:
              "Cannot permanently delete: student has 2 attendance record(s). Keep them archived to preserve history.",
          },
        };
      },
      from: () => ({
        upsert: async () => ({ error: null }),
      }),
    } as unknown as SupabaseClient;

    const pushRes = await pushPendingQueue(mockClient, testDb);
    expect(pushRes.failedCount).toBe(1);
    const remaining = await testDb.sync_queue.toArray();
    expect(remaining.map((r) => r.record_id)).toEqual(["stu-has-server-history"]);
  });

  it("rejects permanentlyDeleteArchivedStudentLocal for non-HOD/non-admin callers by default", async () => {
    const testDb = createTempDb("h10_perm_del_student_guard");
    await ensureSeeded(testDb);
    updateInstitutionSettings({
      auth_role: "faculty",
      auth_user_id: "user-plain-faculty",
      auth_status: "approved",
    });

    const stu = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "199",
        name: "Protected Archived Student",
        faculty_name: "Plain Faculty",
      },
      testDb
    );
    await setStudentArchived(stu.id, true, "Plain Faculty", testDb);

    await expect(
      permanentlyDeleteArchivedStudentLocal(
        {
          studentId: stu.id,
          confirmName: stu.name,
          deletedBy: "Plain Faculty",
        },
        testDb
      )
    ).rejects.toThrow();

    expect(await testDb.students.get(stu.id)).toBeDefined();
    expect(await testDb.deletion_tombstones.get(`students__${stu.id}`)).toBeUndefined();
  });
});

describe("M1: Cross-Class Custom Subject Month Locks & Student Schedule Conflicts", () => {
  it("blocks saving or archiving a cross-class custom-subject session when an enrolled student's home class month is locked", async () => {
    const testDb = createTempDb("m1_cross_class_lock");
    await ensureSeeded(testDb);

    const hostClsId = "cls-sem-1-ba-general";
    const homeClsId = "cls-sem-1-english-hons";

    const stuA = await addStudent(
      { class_id: hostClsId, roll_no: "A1", name: "Host Student", faculty_name: "Prof" },
      testDb
    );
    const stuB = await addStudent(
      { class_id: homeClsId, roll_no: "B1", name: "Locked Home Student", faculty_name: "Prof" },
      testDb
    );

    const crossSubj = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: hostClsId,
        name: "Shared MDC",
        paper_type: "mdc",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: [stuA.id, stuB.id],
        faculty_name: "Prof",
      },
      testDb
    );

    // Save an initial session in unlocked November, then lock homeClsId for December
    await toggleMonthLock("2026-12", homeClsId, "Dr. HOD", testDb, {
      actorRole: "hod",
      enforceUnlockPermission: true,
    });

    await expect(
      saveAttendanceRegister(
        {
          date: "2026-12-10",
          semester_id: "sem-1",
          class_id: hostClsId,
          subject_id: crossSubj.id,
          period_id: "per-1",
          faculty_name: "Prof",
          entries: [
            { student_id: stuA.id, status: "P" },
            { student_id: stuB.id, status: "A" },
          ],
        },
        testDb
      )
    ).rejects.toThrow(/locked/i);

    // Session with ONLY unlocked hostClsId student remains allowed
    const okHostOnly = await saveAttendanceRegister(
      {
        date: "2026-12-10",
        semester_id: "sem-1",
        class_id: hostClsId,
        subject_id: crossSubj.id,
        period_id: "per-1",
        faculty_name: "Prof",
        entries: [{ student_id: stuA.id, status: "P" }],
      },
      testDb
    );
    expect(okHostOnly.session.id).toBeTruthy();

    // If session in Dec already contained stuB before lock, archiving it after homeClsId lock must also reject
    await toggleMonthLock("2026-12", homeClsId, "Dr. HOD", testDb, {
      actorRole: "hod",
      enforceUnlockPermission: true,
    });
    const savedBeforeLock = await saveAttendanceRegister(
      {
        date: "2026-12-11",
        semester_id: "sem-1",
        class_id: hostClsId,
        subject_id: crossSubj.id,
        period_id: "per-2",
        faculty_name: "Prof",
        entries: [
          { student_id: stuA.id, status: "P" },
          { student_id: stuB.id, status: "A" },
        ],
      },
      testDb
    );
    await toggleMonthLock("2026-12", homeClsId, "Dr. HOD", testDb, {
      actorRole: "hod",
      enforceUnlockPermission: true,
    });

    await expect(
      setAttendanceSessionArchived(savedBeforeLock.session.id, true, "Prof", testDb)
    ).rejects.toThrow(/locked/i);
  });

  it("detects cross-class student double-booking across saveAttendanceRegister, conflict detectors, and timetable slots while allowing disjoint classes", async () => {
    const testDb = createTempDb("m1_cross_class_conflicts");
    await ensureSeeded(testDb);

    const clsA = "cls-sem-1-ba-general";
    const clsB = "cls-sem-1-english-hons";
    const clsC = "cls-sem-1-history-hons";

    const stuA = await addStudent(
      { class_id: clsA, roll_no: "A1", name: "Alice", faculty_name: "Prof" },
      testDb
    );
    const stuB = await addStudent(
      { class_id: clsB, roll_no: "B1", name: "Bob", faculty_name: "Prof" },
      testDb
    );
    const stuC = await addStudent(
      { class_id: clsC, roll_no: "C1", name: "Cara", faculty_name: "Prof" },
      testDb
    );

    const subjCoreB = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: clsB,
        name: "English Core",
        paper_type: "core",
        enrollment_mode: "class",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Prof B",
      },
      testDb
    );
    const subjCoreC = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: clsC,
        name: "History Core",
        paper_type: "core",
        enrollment_mode: "class",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Prof C",
      },
      testDb
    );
    const subjCrossMdc = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: clsA,
        name: "Cross MDC",
        paper_type: "mdc",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: [stuA.id, stuB.id],
        faculty_name: "Prof A",
      },
      testDb
    );

    const date = "2026-12-14"; // Monday

    // 1. saveAttendanceRegister: Bob is marked in clsB P1 -> Cross MDC in clsA P1 containing Bob MUST reject!
    const sessB = await saveAttendanceRegister(
      {
        date,
        semester_id: "sem-1",
        class_id: clsB,
        subject_id: subjCoreB.id,
        period_id: "per-1",
        faculty_name: "Prof B",
        entries: [{ student_id: stuB.id, status: "P" }],
      },
      testDb
    );

    await expect(
      saveAttendanceRegister(
        {
          date,
          semester_id: "sem-1",
          class_id: clsA,
          subject_id: subjCrossMdc.id,
          period_id: "per-1",
          faculty_name: "Prof A",
          entries: [
            { student_id: stuA.id, status: "P" },
            { student_id: stuB.id, status: "P" },
          ],
        },
        testDb
      )
    ).rejects.toThrow(/already marked|overlap|conflict/i);

    // Disjoint clsC P1 with Cara MUST still succeed alongside clsB P1
    const sessC = await saveAttendanceRegister(
      {
        date,
        semester_id: "sem-1",
        class_id: clsC,
        subject_id: subjCoreC.id,
        period_id: "per-1",
        faculty_name: "Prof C",
        entries: [{ student_id: stuC.id, status: "P" }],
      },
      testDb
    );
    expect(sessC.session.id).toBeTruthy();

    // 2. detectPeriodSessionConflicts: detects cross-class overlap with stuB
    const allSubjects = await testDb.subjects.toArray();
    const allEnrollments = await testDb.subject_enrollments.toArray();
    const bRecords = await testDb.attendance_records
      .where("session_id")
      .equals(sessB.session.id)
      .toArray();
    const cRecords = await testDb.attendance_records
      .where("session_id")
      .equals(sessC.session.id)
      .toArray();
    const recMap = new Map<string, AttendanceRecord[]>([
      [sessB.session.id, bRecords],
      [sessC.session.id, cRecords],
    ]);

    const periodConflicts = detectPeriodSessionConflicts({
      date,
      classId: clsA,
      subjectId: subjCrossMdc.id,
      periodId: "per-1",
      targetStudentIds: [stuA.id, stuB.id],
      sameDaySessions: [sessB.session, sessC.session],
      subjects: allSubjects,
      recordsBySessionId: recMap,
      enrollments: allEnrollments,
    });
    expect(
      periodConflicts.some(
        (c) =>
          c.kind !== "parallel_allowed" &&
          c.overlappingStudentIds.includes(stuB.id)
      )
    ).toBe(true);

    // 3. detectDayScheduleConflicts: detects cross-class student overlap across sessions in clsA & clsB
    const simulatedSessA: AttendanceSessionRecord = {
      id: makeDeterministicSessionId(date, clsA, subjCrossMdc.id, "per-1"),
      date,
      semester_id: "sem-1",
      class_id: clsA,
      subject_id: subjCrossMdc.id,
      period_id: "per-1",
      faculty_name: "Prof A",
      is_archived: false,
      created_at: date,
      updated_at: date,
      updated_by: "Prof A",
    };
    const simulatedARecords: AttendanceRecord[] = [
      {
        id: `${simulatedSessA.id}__${stuA.id}`,
        session_id: simulatedSessA.id,
        student_id: stuA.id,
        status: "P",
        updated_at: date,
        updated_by: "Prof A",
      },
      {
        id: `${simulatedSessA.id}__${stuB.id}`,
        session_id: simulatedSessA.id,
        student_id: stuB.id,
        status: "P",
        updated_at: date,
        updated_by: "Prof A",
      },
    ];
    const dayConflicts = detectDayScheduleConflicts({
      sessions: [sessB.session, simulatedSessA],
      subjects: allSubjects,
      records: [...bRecords, ...simulatedARecords],
      enrollments: allEnrollments,
    });
    expect(dayConflicts).toHaveLength(1);

    // Disjoint sessions (clsB + clsC) MUST report 0 conflicts
    expect(
      detectDayScheduleConflicts({
        sessions: [sessB.session, sessC.session],
        subjects: allSubjects,
        records: [...bRecords, ...cRecords],
        enrollments: allEnrollments,
      })
    ).toEqual([]);

    // 4. upsertTimetableSlot: clsB Core scheduled Mon P2 -> Cross MDC in clsA Mon P2 containing stuB MUST reject!
    await upsertTimetableSlot(
      {
        day_of_week: 1,
        semester_id: "sem-1",
        class_id: clsB,
        subject_id: subjCoreB.id,
        period_id: "per-2",
        actor_name: "Admin",
      },
      testDb
    );
    await expect(
      upsertTimetableSlot(
        {
          day_of_week: 1,
          semester_id: "sem-1",
          class_id: clsA,
          subject_id: subjCrossMdc.id,
          period_id: "per-2",
          actor_name: "Admin",
        },
        testDb
      )
    ).rejects.toThrow(/conflict|already scheduled/i);

    // Disjoint clsC Core Mon P2 MUST still succeed
    await expect(
      upsertTimetableSlot(
        {
          day_of_week: 1,
          semester_id: "sem-1",
          class_id: clsC,
          subject_id: subjCoreC.id,
          period_id: "per-2",
          actor_name: "Admin",
        },
        testDb
      )
    ).resolves.toBeTruthy();
  });
});

describe("M2: Remote Student Tombstone Scrubs Local elective_student_ids", () => {
  it("scrubs tombstoned student IDs from existing local subjects.elective_student_ids without needing remote subject rows", async () => {
    const testDb = createTempDb("m2_tombstone_scrub");
    await ensureSeeded(testDb);

    const victim = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "101",
        name: "Victim",
        faculty_name: "Prof",
      },
      testDb
    );
    const keep = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "102",
        name: "Keeper",
        faculty_name: "Prof",
      },
      testDb
    );

    const singleSubj = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        name: "Single Member Elective",
        paper_type: "elective",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: [victim.id],
        faculty_name: "Prof",
      },
      testDb
    );
    const multiSubj = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        name: "Multi Member Elective",
        paper_type: "mdc",
        enrollment_mode: "custom",
        is_elective: true,
        elective_student_ids: [victim.id, keep.id],
        faculty_name: "Prof",
      },
      testDb
    );

    await testDb.sync_queue.clear();

    await applyRemoteSyncSnapshot(
      {
        deletion_tombstones: [
          {
            id: `students__${victim.id}`,
            table_name: "students",
            record_id: victim.id,
            deleted_by: "Admin",
            deleted_at: "2026-12-15T10:00:00.000Z",
          },
        ],
      },
      testDb
    );

    const updatedSingle = (await testDb.subjects.get(singleSubj.id))!;
    const updatedMulti = (await testDb.subjects.get(multiSubj.id))!;
    const remainingEnrollments = await testDb.subject_enrollments.toArray();

    expect(updatedSingle.elective_student_ids).toEqual([]);
    expect(
      resolveEnrolledStudentIdsForSubject(updatedSingle, remainingEnrollments)
    ).toEqual([]);
    expect(updatedMulti.elective_student_ids).toEqual([keep.id]);
    expect(await testDb.sync_queue.count()).toBe(0);
  });
});

describe("M3 & M4: Sync Queue Ordering, Error Resilience, Optional Tables, Mid-Sync Follow-up & Pull Error Counts", () => {
  it("breaks same-millisecond sync_queue ties monotonically so newer mutations always win", async () => {
    const testDb = createTempDb("m3_same_ms_tie");
    const seedNow = "2026-12-15T09:00:00.000Z";
    await testDb.semesters.put({
      id: "sem-tie",
      name: "Initial Sem",
      sort_order: 1,
      is_archived: false,
      created_at: seedNow,
      updated_at: seedNow,
      updated_by: "Prof",
    });

    // Freeze only Date so fake-indexeddb timers still run while both mutations share identical ms
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T10:00:00.123Z"));
    let uuidSeq = 0;
    const uuids = [
      "ffffffff-0000-4000-8000-000000000001",
      "00000000-0000-4000-8000-000000000002",
    ];
    vi.spyOn(globalThis.crypto, "randomUUID").mockImplementation(
      () =>
        (uuids[uuidSeq++] ??
          "99999999-0000-4000-8000-000000000009") as `${string}-${string}-${string}-${string}-${string}`
    );

    await upsertSemester({ id: "sem-tie", name: "First Version", faculty_name: "Prof" }, testDb);
    await upsertSemester({ id: "sem-tie", name: "Second Version", faculty_name: "Prof" }, testDb);

    vi.useRealTimers();

    const pushedPayloads: Array<{ id: string; name: string }> = [];
    const mockClient = {
      from: () => ({
        upsert: async (payload: unknown) => {
          const rows = (Array.isArray(payload) ? payload : [payload]) as Array<{
            id: string;
            name: string;
          }>;
          pushedPayloads.push(...rows);
          return { error: null };
        },
      }),
    } as unknown as SupabaseClient;

    const res = await pushPendingQueue(mockClient, testDb);
    expect(res.failedCount).toBe(0);
    expect(pushedPayloads).toHaveLength(1);
    expect(pushedPayloads[0]?.name).toBe("Second Version");
  });

  it("catches rejected batch .upsert() and .delete() calls in pushPendingQueue without crashing subsequent tables", async () => {
    const testDb = createTempDb("m3_batch_throw");
    await testDb.sync_queue.bulkPut([
      {
        id: "q-sem-ok",
        table_name: "semesters",
        record_id: "sem-ok",
        operation: "upsert",
        payload: { id: "sem-ok", name: "Sem OK" },
        status: "pending",
        created_at: "2026-12-15T10:00:01.000Z",
      },
      {
        id: "q-stu-throw",
        table_name: "students",
        record_id: "stu-throw",
        operation: "upsert",
        payload: { id: "stu-throw", name: "Stu Throw" },
        status: "pending",
        created_at: "2026-12-15T10:00:02.000Z",
      },
      {
        id: "q-lock-del-throw",
        table_name: "locked_months",
        record_id: "2026-12__cls-1",
        operation: "delete",
        payload: { id: "2026-12__cls-1" },
        status: "pending",
        created_at: "2026-12-15T10:00:03.000Z",
      },
    ]);

    const mockClient = {
      from: (table: string) => ({
        upsert: async () => {
          if (table === "students") {
            throw new TypeError("Failed to fetch");
          }
          return { error: null };
        },
        delete: () => ({
          eq: async () => {
            if (table === "locked_months") {
              throw new TypeError("Failed to fetch");
            }
            return { error: null };
          },
          in: async () => {
            if (table === "locked_months") {
              throw new TypeError("Failed to fetch");
            }
            return { error: null };
          },
        }),
      }),
    } as unknown as SupabaseClient;

    const res = await pushPendingQueue(mockClient, testDb);
    expect(res.pushedCount).toBe(1);
    expect(res.failedCount).toBe(2);
    expect(
      (await testDb.sync_queue.where("status").equals("error").toArray())
        .map((i) => i.table_name)
        .sort()
    ).toEqual(["locked_months", "students"]);
  });

  it("handles missing OPTIONAL_MIGRATION_TABLES (subject_enrollments / timetable_slots) on push gracefully without firing N fallback retries or marking errors", async () => {
    const testDb = createTempDb("m3_optional_push");
    await testDb.sync_queue.bulkPut([
      {
        id: "q-stu-1",
        table_name: "students",
        record_id: "stu-1",
        operation: "upsert",
        payload: { id: "stu-1", name: "Student 1" },
        status: "pending",
        created_at: "2026-12-15T10:00:01.000Z",
      },
      {
        id: "q-enr-1",
        table_name: "subject_enrollments",
        record_id: "enr-1",
        operation: "upsert",
        payload: { id: "enr-1", subject_id: "s1", student_id: "stu-1" },
        status: "pending",
        created_at: "2026-12-15T10:00:02.000Z",
      },
      {
        id: "q-enr-2",
        table_name: "subject_enrollments",
        record_id: "enr-2",
        operation: "upsert",
        payload: { id: "enr-2", subject_id: "s1", student_id: "stu-2" },
        status: "pending",
        created_at: "2026-12-15T10:00:03.000Z",
      },
      {
        id: "q-tt-1",
        table_name: "timetable_slots",
        record_id: "tt-1",
        operation: "upsert",
        payload: { id: "tt-1", subject_id: "s1" },
        status: "pending",
        created_at: "2026-12-15T10:00:04.000Z",
      },
    ]);

    let enrollmentCalls = 0;
    let timetableCalls = 0;
    const mockClient = {
      from: (table: string) => ({
        upsert: async () => {
          if (table === "subject_enrollments") {
            enrollmentCalls++;
            return {
              error: {
                code: "PGRST205",
                message: "Could not find the table 'public.subject_enrollments' in the schema cache",
              },
            };
          }
          if (table === "timetable_slots") {
            timetableCalls++;
            return {
              error: {
                code: "42P01",
                message: 'relation "public.timetable_slots" does not exist',
              },
            };
          }
          return { error: null };
        },
      }),
    } as unknown as SupabaseClient;

    const res = await pushPendingQueue(mockClient, testDb);
    expect(res.failedCount).toBe(0);
    expect(res.pushedCount).toBe(1);
    expect(enrollmentCalls).toBe(1);
    expect(timetableCalls).toBe(1);
    expect(await testDb.sync_queue.where("status").equals("error").count()).toBe(0);
  });

  it("triggers a follow-up sync for mutations queued mid-sync", async () => {
    configureApprovedCloudSettings({ auth_status: "approved" });
    activeHandler.auth.sessionUser = { id: "user-approved-1", email: "faculty@mtc.edu" };
    await ensureSeeded(db);

    await db.sync_queue.put({
      id: "sync-initial-sem",
      table_name: "semesters",
      record_id: "sem-initial",
      operation: "upsert",
      payload: { id: "sem-initial", name: "Sem Initial" },
      status: "pending",
      created_at: "2026-12-15T10:00:00.000Z",
    });

    const pushedRecordIds: string[] = [];
    let midSyncTriggered = false;
    let secondSyncPromise: Promise<Awaited<ReturnType<typeof syncBidirectional>>> | null = null;

    activeHandler.onFromUpsert = (_table, payload) => {
      const rows = (Array.isArray(payload) ? payload : [payload]) as Array<{
        id?: string;
      }>;
      for (const r of rows) {
        if (r.id) pushedRecordIds.push(r.id);
      }
      return { error: null };
    };

    activeHandler.onFromSelect = async (table) => {
      if (table === "students" && !midSyncTriggered) {
        midSyncTriggered = true;
        await db.sync_queue.put({
          id: "sync-mid-flight-stu",
          table_name: "students",
          record_id: "stu-mid-sync",
          operation: "upsert",
          payload: { id: "stu-mid-sync", name: "Mid Sync Student" },
          status: "pending",
          created_at: "2026-12-15T10:05:00.000Z",
        });
        secondSyncPromise = syncBidirectional();
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      return { data: [], error: null };
    };

    const firstRes = await syncBidirectional();
    const secondRes = secondSyncPromise ? await secondSyncPromise : firstRes;

    expect(pushedRecordIds).toContain("sem-initial");
    expect(pushedRecordIds).toContain("stu-mid-sync");
    expect(secondRes.remainingPending).toBe(0);
    expect(
      await db.sync_queue.where("status").anyOf(["pending", "error"]).count()
    ).toBe(0);
  });

  it("does not inflate failedCount when pullFromSupabase fails with an empty sync_queue", async () => {
    configureApprovedCloudSettings({ auth_status: "approved" });
    activeHandler.auth.sessionUser = { id: "user-approved-1", email: "faculty@mtc.edu" };

    activeHandler.onFromSelect = (table) => {
      if (table === "students") {
        return { data: null, error: { message: "Upstream gateway timeout" } };
      }
      return { data: [], error: null };
    };

    const res = await syncBidirectional();
    expect(res.remainingPending).toBe(0);
    expect(res.failedCount).toBe(0);
    expect(res.message).toMatch(/timeout|students/i);
  });
});

describe("M6: saveAttendanceRegister Audit Attribution", () => {
  it("preserves original session.faculty_name when another faculty edits an existing session, updating updated_by only", async () => {
    const testDb = createTempDb("m6_faculty_attribution");
    await ensureSeeded(testDb);
    const subj = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        name: "Economics",
        is_elective: false,
        elective_student_ids: [],
        faculty_name: "Dr. M. Lotha",
      },
      testDb
    );
    const stu = await addStudent(
      {
        class_id: "cls-sem-1-ba-general",
        roll_no: "101",
        name: "Student One",
        faculty_name: "Dr. M. Lotha",
      },
      testDb
    );

    const first = await saveAttendanceRegister(
      {
        date: "2026-12-15",
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        subject_id: subj.id,
        period_id: "per-1",
        faculty_name: "Dr. M. Lotha",
        entries: [{ student_id: stu.id, status: "P" }],
      },
      testDb
    );
    expect(first.session.faculty_name).toBe("Dr. M. Lotha");
    expect(first.session.updated_by).toBe("Dr. M. Lotha");

    const second = await saveAttendanceRegister(
      {
        date: "2026-12-15",
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        subject_id: subj.id,
        period_id: "per-1",
        faculty_name: "Prof. R. Das",
        entries: [{ student_id: stu.id, status: "A" }],
      },
      testDb
    );

    expect(second.isUpdate).toBe(true);
    expect(second.session.faculty_name).toBe("Dr. M. Lotha");
    expect(second.session.updated_by).toBe("Prof. R. Das");
    const recs = await testDb.attendance_records
      .where("session_id")
      .equals(second.session.id)
      .toArray();
    expect(recs[0]?.updated_by).toBe("Prof. R. Das");
  });
});

describe("M8 & M9: Admin 0-Row RLS Denials, Month Unlock Guard & Subject Delete Guard", () => {
  it("throws from admin mutations when Supabase .update() or .delete() affects 0 rows (silent RLS denial)", async () => {
    const profiles: AdminFacultyProfile[] = [
      {
        id: "u-admin",
        email: "admin@mtc.edu",
        display_name: "Admin",
        phone: "9876543210",
        department_name: "Department of English",
        role: "admin",
        is_active: true,
        account_status: "approved",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "u-fac-1",
        email: "fac@mtc.edu",
        display_name: "Faculty One",
        phone: "9876543211",
        department_name: "Department of English",
        role: "faculty",
        is_active: true,
        account_status: "approved",
        created_at: "2026-01-02T00:00:00.000Z",
        updated_at: "2026-01-02T00:00:00.000Z",
      },
    ];

    const makeRlsMockClient = (affectedCount: number) =>
      ({
        from: () => ({
          update: () => {
            const res = {
              data: affectedCount > 0 ? [{ id: "u-fac-1" }] : [],
              count: affectedCount,
              error: null,
            };
            const chain = {
              eq: () => chain,
              select: () => chain,
              maybeSingle: async () => ({
                data: affectedCount > 0 ? { id: "u-fac-1" } : null,
                error: null,
              }),
              then: (resolve: (val: typeof res) => void) => resolve(res),
            };
            return chain;
          },
          delete: () => {
            const res = {
              data: affectedCount > 0 ? [{ id: "row-1" }] : [],
              count: affectedCount,
              error: null,
            };
            const chain = {
              eq: () => chain,
              select: () => chain,
              then: (resolve: (val: typeof res) => void) => resolve(res),
            };
            return chain;
          },
        }),
      }) as unknown as SupabaseClient;

    const zeroRowClient = makeRlsMockClient(0);

    await expect(
      updateFacultyAccount(
        {
          id: "u-fac-1",
          role: "hod",
          is_active: true,
          account_status: "approved",
          department_name: "Department of English",
        },
        profiles,
        zeroRowClient
      )
    ).rejects.toThrow();

    await expect(
      removeSharedDepartment("dept-1", zeroRowClient)
    ).rejects.toThrow();

    await expect(
      removeApprovedFacultyEmail("fac@mtc.edu", zeroRowClient)
    ).rejects.toThrow();

    // Positive case with 1 affected row still resolves cleanly
    const oneRowClient = makeRlsMockClient(1);
    await expect(
      updateFacultyAccount(
        {
          id: "u-fac-1",
          role: "hod",
          is_active: true,
          account_status: "approved",
          department_name: "Department of English",
        },
        profiles,
        oneRowClient
      )
    ).resolves.toBeUndefined();
    await expect(
      removeSharedDepartment("dept-1", oneRowClient)
    ).resolves.toBeUndefined();
    await expect(
      removeApprovedFacultyEmail("fac@mtc.edu", oneRowClient)
    ).resolves.toBeUndefined();
  });

  it("toggleMonthLock rejects unlock when actor params are missing or when actor UUID does not match locker", async () => {
    const testDb = createTempDb("m9_month_unlock_guard");

    updateInstitutionSettings({
      auth_user_id: "uuid-locker-1",
      auth_role: "faculty",
      auth_status: "approved",
      faculty_name: "Dr. Locker",
    });

    await toggleMonthLock("2026-12", "cls-1", "Dr. Locker", testDb, {
      actorRole: "faculty",
      enforceUnlockPermission: true,
    });

    // Missing options / actorRole when another user unlocks must reject
    updateInstitutionSettings({
      auth_user_id: "uuid-other-2",
      auth_role: "faculty",
      faculty_name: "Prof. Intruder",
    });
    await expect(
      toggleMonthLock("2026-12", "cls-1", "Prof. Intruder", testDb)
    ).rejects.toThrow();

    // Spoofing exact identical display name ("Dr. Locker") with a different user UUID must also reject
    updateInstitutionSettings({
      auth_user_id: "uuid-other-2",
      auth_role: "faculty",
      faculty_name: "Dr. Locker",
    });
    await expect(
      toggleMonthLock("2026-12", "cls-1", "Dr. Locker", testDb, {
        actorRole: "faculty",
        enforceUnlockPermission: true,
      })
    ).rejects.toThrow();

    // Missing actor params entirely (no auth_user_id, no options) must reject
    updateInstitutionSettings({
      auth_user_id: undefined,
      auth_role: undefined,
      faculty_name: "Dr. Locker",
    });
    await expect(
      toggleMonthLock("2026-12", "cls-1", "Dr. Locker", testDb)
    ).rejects.toThrow();
  });

  it("permanentlyDeleteArchivedSubjectLocal enforces permission guard by default when isAdmin and currentUserId are omitted", async () => {
    const testDb = createTempDb("m9_subject_perm_guard");
    await ensureSeeded(testDb);
    updateInstitutionSettings({
      auth_user_id: "user-other-faculty",
      auth_role: "faculty",
      auth_status: "approved",
    });

    const subj = await upsertSubject(
      {
        semester_id: "sem-1",
        class_id: "cls-sem-1-ba-general",
        name: "Creator Owned Paper",
        is_elective: false,
        elective_student_ids: [],
        created_by_user_id: "user-creator-1",
        faculty_name: "Prof. Creator",
      },
      testDb
    );
    await setMasterItemArchived("subjects", subj.id, true, "Prof. Creator", testDb);

    await expect(
      permanentlyDeleteArchivedSubjectLocal(
        {
          subjectId: subj.id,
          confirmName: subj.name,
          deletedBy: "Prof. Intruder",
        },
        testDb
      )
    ).rejects.toThrow();

    expect(await testDb.subjects.get(subj.id)).toBeDefined();
  });
});

describe("Low Severity Math, Date, Settings, Roll Sort & Reorder Bugs", () => {
  it("buildDailyAbsenteesReport ignores archived sessions (is_archived === true)", () => {
    const now = "2026-12-15T08:00:00.000Z";
    const semesters: SemesterRecord[] = [
      { id: "sem-1", name: "Sem I", sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
    ];
    const classes: ClassRecord[] = [
      { id: "cls-1", semester_id: "sem-1", name: "B.A General", sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
    ];
    const subjects: SubjectRecord[] = [
      { id: "subj-1", semester_id: "sem-1", class_id: "cls-1", name: "English", code: "ENG-1", is_elective: false, elective_student_ids: [], sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
    ];
    const periods: PeriodRecord[] = [
      { id: "per-1", name: "P1", time_label: "09:00", sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
      { id: "per-2", name: "P2", time_label: "10:00", sort_order: 2, is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
    ];
    const students: StudentRecord[] = [
      { id: "stu-1", class_id: "cls-1", roll_no: "1", name: "Active Absent", is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
      { id: "stu-2", class_id: "cls-1", roll_no: "2", name: "Archived Absent", is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
      { id: "stu-3", class_id: "cls-1", roll_no: "3", name: "Archived Leave", is_archived: false, created_at: now, updated_at: now, updated_by: "Sys" },
    ];
    const sessions: AttendanceSessionRecord[] = [
      { id: "sess-active", date: "2026-12-15", semester_id: "sem-1", class_id: "cls-1", subject_id: "subj-1", period_id: "per-1", faculty_name: "Prof", is_archived: false, created_at: now, updated_at: now, updated_by: "Prof" },
      { id: "sess-archived", date: "2026-12-15", semester_id: "sem-1", class_id: "cls-1", subject_id: "subj-1", period_id: "per-2", faculty_name: "Prof", is_archived: true, created_at: now, updated_at: now, updated_by: "Prof" },
    ];
    const records: AttendanceRecord[] = [
      { id: "r1", session_id: "sess-active", student_id: "stu-1", status: "A", updated_at: now, updated_by: "Prof" },
      { id: "r2", session_id: "sess-archived", student_id: "stu-2", status: "A", updated_at: now, updated_by: "Prof" },
      { id: "r3", session_id: "sess-archived", student_id: "stu-3", status: "L", note: "Medical", updated_at: now, updated_by: "Prof" },
    ];

    for (const mode of ["class", "period"] as const) {
      const report = buildDailyAbsenteesReport({
        mode,
        sessions,
        records,
        students,
        classes,
        subjects,
        periods,
        semesters,
      });
      expect(report.absentItems.map((i) => i.student.id)).toEqual(["stu-1"]);
      expect(report.leaveItems).toEqual([]);
    }
  });

  it("buildMonthlyConsolidation deduplicates duplicate (session_id, student_id) records so bySubject and summaries stay consistent", () => {
    const now = "2026-12-01T09:00:00.000Z";
    const students: StudentRecord[] = [
      { id: "stu-1", class_id: "cls-1", roll_no: "1", name: "Aarav", is_archived: false, created_at: now, updated_at: now, updated_by: "Prof" },
    ];
    const subjects: SubjectRecord[] = [
      { id: "subj-1", semester_id: "sem-1", class_id: "cls-1", name: "Core", code: "C-1", paper_type: "core", enrollment_mode: "class", is_elective: false, elective_student_ids: [], sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Prof" },
    ];
    const sessions: AttendanceSessionRecord[] = [
      { id: "sess-1", date: "2026-12-01", semester_id: "sem-1", class_id: "cls-1", subject_id: "subj-1", period_id: "per-1", faculty_name: "Prof", is_archived: false, created_at: now, updated_at: now, updated_by: "Prof" },
    ];
    const duplicateRecords: AttendanceRecord[] = [
      { id: "rec-old", session_id: "sess-1", student_id: "stu-1", status: "A", updated_at: "2026-12-01T09:00:00.000Z", updated_by: "Prof" },
      { id: "rec-new", session_id: "sess-1", student_id: "stu-1", status: "P", updated_at: "2026-12-01T10:00:00.000Z", updated_by: "Prof" },
    ];

    const rows = buildMonthlyConsolidation({
      students,
      classId: "cls-1",
      sessions,
      records: duplicateRecords,
      subjects,
    });

    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.held).toBe(1);
    expect(row.present).toBe(1);
    expect(row.absent).toBe(0);
    expect(row.bySubject?.[0]?.held).toBe(1);
    expect(row.bySubject?.[0]?.present).toBe(1);
    expect(row.bySubject?.[0]?.absent).toBe(0);
    expect(row.coreSummary?.held).toBe(1);
    expect(row.coreSummary?.present).toBe(1);
  });

  it("getAcademicDayOfWeek and parseLocalDateParts reject invalid calendar dates without rollover or silent 2026-01-01 fallback", () => {
    expect(getAcademicDayOfWeek("2026-02-31")).toBeNull();
    expect(getAcademicDayOfWeek("2026-04-31")).toBeNull();
    expect(getAcademicDayOfWeek("2026-13-01")).toBeNull();
    expect(getAcademicDayOfWeek("2026-02-29")).toBeNull(); // 2026 is not a leap year
    expect(getAcademicDayOfWeek("2024-02-29")).toBe(4); // 2024 leap day = Thursday

    expect(parseLocalDateParts("2026-12-14")).toEqual({
      year: 2026,
      month: 12,
      day: 14,
    });
    expect(parseLocalDateParts("2024-02-29")).toEqual({
      year: 2024,
      month: 2,
      day: 29,
    });

    for (const badDate of ["2026-02-31", "2026-04-31", "2026-13-01", "2026-02-29", "invalid", ""]) {
      let parsed: ReturnType<typeof parseLocalDateParts> | null = null;
      let threw = false;
      try {
        parsed = parseLocalDateParts(badDate);
      } catch {
        threw = true;
      }
      expect(threw || parsed === null, `Expected rejection/null for "${badDate}"`).toBe(
        true
      );
    }
  });

  it("settings.ts preserves authenticated faculty names/profiles matching placeholder tokens and resets corrupted JSON cache cleanly", () => {
    // Subcase A: Authenticated faculty with real Nagaland surname matching legacy placeholder token
    storageStore.set(
      "mtc_attendance_settings_v1",
      JSON.stringify({
        college_name: "Mount Tiyi College",
        auth_user_id: "u-lotha",
        auth_email: "mlotha@mtc.edu",
        auth_status: "approved",
        faculty_name: "Dr. M. Lotha",
        faculty_profiles: ["Dr. M. Lotha", "Dr. S. Jamir"],
      })
    );
    const authSettings = getInstitutionSettings();
    expect(authSettings.faculty_name).toBe("Dr. M. Lotha");
    expect(authSettings.faculty_profiles).toContain("Dr. M. Lotha");
    expect(authSettings.faculty_profiles).toContain("Dr. S. Jamir");

    // Subcase B: Corrupted JSON after valid settings must not return previous user's cache on 2nd read
    storageStore.set(
      "mtc_attendance_settings_v1",
      JSON.stringify({
        college_name: "Previous User College",
        faculty_name: "Prof. Previous",
        faculty_profiles: ["Prof. Previous"],
      })
    );
    expect(getInstitutionSettings().faculty_name).toBe("Prof. Previous");

    storageStore.set("mtc_attendance_settings_v1", "{corrupted-json");
    expect(getInstitutionSettings()).toEqual(DEFAULT_INSTITUTION_SETTINGS);
    expect(getInstitutionSettings()).toEqual(DEFAULT_INSTITUTION_SETTINGS);
  });

  it("compareRollNumbers preserves numeric ordering beyond 15 digits", () => {
    expect(
      compareRollNumbers("REG-9007199254740993-A", "REG-9007199254740992-B")
    ).toBeGreaterThan(0);
    expect(
      compareRollNumbers("00202600000000000001", "202600000000000002")
    ).toBeLessThan(0);
    expect(
      [
        "20260000000000000010",
        "20260000000000000002",
        "20260000000000000001",
      ].sort(compareRollNumbers)
    ).toEqual([
      "20260000000000000001",
      "20260000000000000002",
      "20260000000000000010",
    ]);
  });

  it("reorderMasterItems handles duplicate pre-existing sort_order without colliding with unselected items or duplicating IDs", async () => {
    const testDb = createTempDb("low_reorder_dup");
    await upsertSemester({ id: "sem-1", name: "Sem I", faculty_name: "Admin" }, testDb);
    await upsertSemester({ id: "sem-2", name: "Sem II", faculty_name: "Admin" }, testDb);

    const now = "2026-12-15T08:00:00.000Z";
    await testDb.classes.bulkPut([
      { id: "cls-a", semester_id: "sem-2", name: "Class A", sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Admin" },
      { id: "cls-b", semester_id: "sem-2", name: "Class B", sort_order: 1, is_archived: false, created_at: now, updated_at: now, updated_by: "Admin" },
      { id: "cls-other", semester_id: "sem-1", name: "Other Sem Class", sort_order: 2, is_archived: false, created_at: now, updated_at: now, updated_by: "Admin" },
      { id: "cls-c", semester_id: "sem-2", name: "Class C", sort_order: 3, is_archived: false, created_at: now, updated_at: now, updated_by: "Admin" },
    ]);

    await reorderMasterItems("classes", ["cls-b", "cls-a", "cls-c", "cls-b"], "Admin", testDb);

    const all = await testDb.classes.toArray();
    const byId = new Map(all.map((c) => [c.id, c]));
    expect(byId.get("cls-other")?.sort_order).toBe(2);
    expect(byId.get("cls-b")!.sort_order).toBeLessThan(byId.get("cls-a")!.sort_order);
    expect(byId.get("cls-a")!.sort_order).toBeLessThan(byId.get("cls-c")!.sort_order);
    expect(new Set(all.map((c) => c.sort_order)).size).toBe(4);
  });
});
