"use client";

import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { RefreshCw } from "lucide-react";
import { db } from "@/lib/db";
import { isSupabaseConfigured, syncPendingQueue } from "@/lib/sync";

interface SyncStatusChipProps {
  isOnline: boolean;
}

export function SyncStatusChip({ isOnline }: SyncStatusChipProps) {
  const [syncing, setSyncing] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const pendingCount =
    useLiveQuery(
      () => db.sync_queue.where("status").anyOf(["pending", "error"]).count(),
      []
    ) ?? 0;

  const supabaseEnabled = isSupabaseConfigured();
  const isPendingCloud = supabaseEnabled && (pendingCount > 0 || !isOnline);

  const handleSyncTap = async () => {
    setSyncing(true);
    try {
      const result = await syncPendingQueue();
      setStatusNote(result.message);
      setTimeout(() => setStatusNote(null), 2800);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={handleSyncTap}
        disabled={syncing}
        className="utility-chip"
        title={
          supabaseEnabled
            ? `${pendingCount} pending sync items`
            : "Saved locally in offline IndexedDB"
        }
      >
        <span
          className="w-[7px] h-[7px] rounded-full shrink-0"
          style={{
            backgroundColor: isPendingCloud ? "#E89830" : "#3CB381",
          }}
        />
        <span>
          {syncing
            ? "Syncing..."
            : isPendingCloud
              ? `Pending Sync${pendingCount > 0 ? ` (${pendingCount})` : ""}`
              : isOnline
                ? "Offline Synced"
                : "Offline Ready"}
        </span>
        {syncing && <RefreshCw className="w-3 h-3 animate-spin text-[#64748B]" />}
      </button>

      {statusNote && (
        <div
          role="status"
          className="absolute right-0 top-[36px] z-40 w-[250px] p-2.5 bg-white border border-[#E5E9F0] rounded-[4px] text-[12px] text-[#1A2233] shadow-[0_8px_24px_rgba(16,55,120,0.12)]"
        >
          {statusNote}
        </div>
      )}
    </div>
  );
}
