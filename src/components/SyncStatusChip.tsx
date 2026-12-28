"use client";

import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { syncBidirectional, type CloudAuthState } from "@/lib/sync";
import { SyncCloudIcon, type SyncCloudState } from "./Icons";
import { useAppBootstrap } from "./useAppBootstrap";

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
  const { isSyncing: backgroundSyncing, triggerSyncNow } = useAppBootstrap();
  const [manualSyncing, setManualSyncing] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const noteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncing = manualSyncing || backgroundSyncing;

  useEffect(() => {
    return () => {
      if (noteTimerRef.current) {
        clearTimeout(noteTimerRef.current);
      }
    };
  }, []);

  const pendingCount =
    useLiveQuery(
      () => db.sync_queue.where("status").anyOf(["pending", "error"]).count(),
      []
    ) ?? 0;

  const isCloudConfigured = authState.configured;
  const isSignedIn = Boolean(authState.user);
  const needsSignIn = isCloudConfigured && !isSignedIn;

  const cloudState: SyncCloudState = syncing
    ? "syncing"
    : !isOnline
      ? "offline"
      : needsSignIn || (isCloudConfigured && pendingCount > 0)
        ? "pending"
        : "synced";

  const label = syncing
    ? "Syncing..."
    : !isOnline
      ? isCloudConfigured && pendingCount > 0
        ? `Offline (${pendingCount})`
        : "Offline"
      : needsSignIn
        ? "Sign In to Sync"
        : isCloudConfigured
          ? pendingCount > 0
            ? `Pending (${pendingCount})`
            : "Synced ✓"
          : "Offline Ready";

  const chipStyle =
    cloudState === "synced"
      ? {
          backgroundColor: "#ECF8F2",
          borderColor: "#CBEAD9",
          color: "#1E7E57",
        }
      : cloudState === "pending"
        ? {
            backgroundColor: "#FEF5E7",
            borderColor: "#F5D0A9",
            color: "#B45309",
          }
        : cloudState === "syncing"
          ? {
              backgroundColor: "#F6F8FB",
              borderColor: "#CBD5E1",
              color: "#103778",
            }
          : undefined;

  const handleTap = async () => {
    if (needsSignIn && onOpenAuthModal) {
      onOpenAuthModal();
      return;
    }
    setManualSyncing(true);
    try {
      const result = await (triggerSyncNow ? triggerSyncNow() : syncBidirectional());
      setStatusNote(result.message);
      if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
      noteTimerRef.current = setTimeout(() => setStatusNote(null), 3200);
    } catch (err) {
      setStatusNote(
        err instanceof Error ? err.message : "Could not run cloud sync."
      );
      if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
      noteTimerRef.current = setTimeout(() => setStatusNote(null), 3200);
    } finally {
      setManualSyncing(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={handleTap}
        disabled={syncing}
        className="utility-chip"
        data-sync-state={cloudState}
        style={chipStyle}
        title={
          isCloudConfigured
            ? isSignedIn
              ? `${pendingCount} pending sync items`
              : "Tap to sign in to college Supabase sync"
            : "Saved locally in offline IndexedDB"
        }
      >
        <SyncCloudIcon
          state={cloudState}
          duotone
          className="w-[15px] h-[15px] shrink-0"
        />
        <span>{label}</span>
      </button>

      {statusNote && (
        <div
          role="status"
          className="modal-panel absolute right-0 top-[36px] z-40 w-[260px] p-2.5 text-[12px] text-[#1A2233]"
        >
          {statusNote}
        </div>
      )}
    </div>
  );
}
