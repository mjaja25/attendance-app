import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { db } from "./db";
import { getInstitutionSettings, updateInstitutionSettings } from "./settings";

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

function getSupabaseClient(): SupabaseClient | null {
  const { url, anonKey } = resolveSupabaseCredentials();
  if (!url || !anonKey) return null;
  return createClient(url, anonKey, {
    auth: { persistSession: false },
  });
}

export interface SyncRunResult {
  configured: boolean;
  online: boolean;
  syncedCount: number;
  failedCount: number;
  remainingPending: number;
  message: string;
}

export async function syncPendingQueue(): Promise<SyncRunResult> {
  const online = typeof navigator !== "undefined" ? navigator.onLine : true;
  const pendingItems = await db.sync_queue
    .where("status")
    .anyOf(["pending", "error"])
    .sortBy("created_at");

  const client = getSupabaseClient();
  if (!client) {
    return {
      configured: false,
      online,
      syncedCount: 0,
      failedCount: 0,
      remainingPending: pendingItems.length,
      message: "Local-only offline mode (optional Supabase credentials not set).",
    };
  }

  if (!online) {
    return {
      configured: true,
      online: false,
      syncedCount: 0,
      failedCount: 0,
      remainingPending: pendingItems.length,
      message: "Device is offline. Changes remain safely queued in IndexedDB.",
    };
  }

  let syncedCount = 0;
  let failedCount = 0;

  for (const item of pendingItems) {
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
          .upsert(item.payload, { onConflict: "id" });
        if (error) throw error;
      }

      await db.sync_queue.update(item.id, {
        status: "synced",
        synced_at: new Date().toISOString(),
        error_message: undefined,
      });
      syncedCount++;
    } catch (err) {
      failedCount++;
      await db.sync_queue.update(item.id, {
        status: "error",
        error_message: err instanceof Error ? err.message : "Sync failed",
      });
    }
  }

  const remainingPending = await db.sync_queue
    .where("status")
    .anyOf(["pending", "error"])
    .count();

  if (syncedCount > 0 || remainingPending === 0) {
    updateInstitutionSettings({ last_synced_at: new Date().toISOString() });
  }

  return {
    configured: true,
    online: true,
    syncedCount,
    failedCount,
    remainingPending,
    message:
      failedCount > 0
        ? `Synced ${syncedCount} items; ${failedCount} failed and remain queued.`
        : syncedCount > 0
          ? `Synced ${syncedCount} changes to Supabase.`
          : "All records synced.",
  };
}
