"use client";

import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { RefreshCw } from "lucide-react";
import { db } from "@/lib/db";
import { syncBidirectional, type CloudAuthState } from "@/lib/sync";

interface SyncStatusChipProps {
  isOnline: boolean;
  authState: CloudAuthState;
  onOpenAuthModal?: () => void;
}

export function SyncStatusChip({
  isOnline,
  authState,
  onOpenAuthModal,
}: SyncStatusChipProps) {
  const [syncing, setSyncing] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const pendingCount =
    useLiveQuery(
      () => db.sync_queue.where("status").anyOf(["pending", "error"]).count(),
      []
    ) ?? 0;

  const isCloudConfigured = authState.configured;
  const isSignedIn = Boolean(authState.user);
  const needsSignIn = isCloudConfigured && !isSignedIn;
  const isPendingCloud =
    isCloudConfigured && (needsSignIn || pendingCount > 0 || !isOnline);

  const dotColor = needsSignIn
    ? "#E89830"
    : isPendingCloud
      ? "#E89830"
      : "#3CB381";

  const label = syncing
    ? "Syncing..."
    : needsSignIn
      ? "Sign In to Sync"
      : isCloudConfigured
        ? isPendingCloud
          ? `Pending Sync${pendingCount > 0 ? ` (${pendingCount})` : ""}`
          : "Cloud Synced"
        : isOnline
          ? "Offline Synced"
          : "Offline Ready";

  const handleTap = async () => {
    if (needsSignIn && onOpenAuthModal) {
      onOpenAuthModal();
      return;
    }
    setSyncing(true);
    try {
      const result = await syncBidirectional();
      setStatusNote(result.message);
      setTimeout(() => setStatusNote(null), 3200);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={handleTap}
        disabled={syncing}
        className="utility-chip"
        title={
          isCloudConfigured
            ? isSignedIn
              ? `${pendingCount} pending sync items`
              : "Tap to sign in to college Supabase sync"
            : "Saved locally in offline IndexedDB"
        }
      >
        <span
          className="w-[7px] h-[7px] rounded-full shrink-0"
          style={{ backgroundColor: dotColor }}
        />
        <span>{label}</span>
        {syncing && <RefreshCw className="w-3 h-3 animate-spin text-[#64748B]" />}
      </button>

      {statusNote && (
        <div
          role="status"
          className="absolute right-0 top-[36px] z-40 w-[260px] p-2.5 bg-white border border-[#E5E9F0] rounded-[4px] text-[12px] text-[#1A2233] shadow-[0_8px_24px_rgba(16,55,120,0.12)]"
        >
          {statusNote}
        </div>
      )}
    </div>
  );
}
