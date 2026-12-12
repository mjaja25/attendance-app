"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ensureSeeded, subscribeLocalMutations } from "@/lib/db";
import {
  getCloudAuthState,
  getSupabaseClient,
  syncBidirectional,
  type CloudAuthState,
} from "@/lib/sync";

export function useAppBootstrap(): {
  ready: boolean;
  isOnline: boolean;
  authState: CloudAuthState;
  swUpdateReady: boolean;
  applySwUpdate: () => void;
  refreshAuthState: () => Promise<void>;
} {
  const [ready, setReady] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [authState, setAuthState] = useState<CloudAuthState>({
    configured: false,
    user: null,
  });
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const lastSyncAttemptRef = useRef<number>(0);

  const refreshAuthState = useCallback(async () => {
    const state = await getCloudAuthState();
    setAuthState(state);
  }, []);

  const triggerBackgroundSync = useCallback(async (force = false) => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const now = Date.now();
    if (!force && now - lastSyncAttemptRef.current < 15_000) return;
    lastSyncAttemptRef.current = now;
    await syncBidirectional().catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;
    let mutationTimer: ReturnType<typeof setTimeout> | null = null;

    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);

    const handleOnline = () => {
      setIsOnline(true);
      void triggerBackgroundSync(true);
    };
    const handleOffline = () => setIsOnline(false);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void triggerBackgroundSync(false);
      }
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    document.addEventListener("visibilitychange", handleVisibility);

    // Register SW & listen for updated worker waiting to activate
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => {
          if (reg.waiting && navigator.serviceWorker.controller) {
            waitingWorkerRef.current = reg.waiting;
            if (active) setSwUpdateReady(true);
          }
          reg.addEventListener("updatefound", () => {
            const nextWorker = reg.installing;
            if (!nextWorker) return;
            nextWorker.addEventListener("statechange", () => {
              if (
                nextWorker.state === "installed" &&
                navigator.serviceWorker.controller
              ) {
                waitingWorkerRef.current = nextWorker;
                if (active) setSwUpdateReady(true);
              }
            });
          });
        })
        .catch(() => undefined);

      let refreshing = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!refreshing) {
          refreshing = true;
          window.location.reload();
        }
      });
    }

    const client = getSupabaseClient();
    const authSub = client?.auth.onAuthStateChange(() => {
      void getCloudAuthState().then((st) => {
        if (active) setAuthState(st);
        if (st.user) {
          void triggerBackgroundSync(true);
        }
      });
    });

    const unsubMutations = subscribeLocalMutations(() => {
      if (mutationTimer) clearTimeout(mutationTimer);
      mutationTimer = setTimeout(() => {
        void triggerBackgroundSync(true);
      }, 900);
    });

    Promise.all([ensureSeeded(), getCloudAuthState()])
      .then(([, auth]) => {
        if (!active) return;
        setAuthState(auth);
        setReady(true);
        if (auth.user) {
          void triggerBackgroundSync(true);
        }
      })
      .catch(() => {
        if (active) setReady(true);
      });

    return () => {
      active = false;
      if (mutationTimer) clearTimeout(mutationTimer);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      document.removeEventListener("visibilitychange", handleVisibility);
      authSub?.data.subscription.unsubscribe();
      unsubMutations();
    };
  }, [triggerBackgroundSync]);

  const applySwUpdate = useCallback(() => {
    const worker = waitingWorkerRef.current;
    if (worker) {
      worker.postMessage({ type: "SKIP_WAITING" });
    } else {
      window.location.reload();
    }
  }, []);

  return {
    ready,
    isOnline,
    authState,
    swUpdateReady,
    applySwUpdate,
    refreshAuthState,
  };
}
