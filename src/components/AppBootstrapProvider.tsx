"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ensureSeeded, subscribeLocalMutations } from "@/lib/db";
import { invalidateDataViewCaches } from "@/lib/view-cache";
import {
  getCloudAuthState,
  getIsSyncing,
  getSupabaseClient,
  subscribeSyncStatus,
  syncBidirectional,
  type CloudAuthState,
  type SyncRunResult,
} from "@/lib/sync";

const FOCUS_SYNC_COOLDOWN_MS = 15_000;
const MUTATION_SYNC_DEBOUNCE_MS = 2_000;

export interface AppBootstrapContextValue {
  ready: boolean;
  isOnline: boolean;
  authState: CloudAuthState;
  isSyncing: boolean;
  swUpdateReady: boolean;
  applySwUpdate: () => void;
  refreshAuthState: () => Promise<void>;
  triggerSyncNow: () => Promise<SyncRunResult>;
}

const AppBootstrapContext = createContext<AppBootstrapContextValue | null>(null);

export function AppBootstrapProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [authState, setAuthState] = useState<CloudAuthState>({
    configured: false,
    user: null,
  });
  const [isSyncing, setIsSyncing] = useState<boolean>(() => getIsSyncing());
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
    if (!force && now - lastSyncAttemptRef.current < FOCUS_SYNC_COOLDOWN_MS) {
      return;
    }
    lastSyncAttemptRef.current = now;
    await syncBidirectional().catch(() => undefined);
  }, []);

  const triggerSyncNow = useCallback(async (): Promise<SyncRunResult> => {
    lastSyncAttemptRef.current = Date.now();
    return syncBidirectional();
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
    const handleFocus = () => {
      void triggerBackgroundSync(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    // Register Service Worker once per app session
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

    const unsubSync = subscribeSyncStatus((syncing) => {
      if (active) setIsSyncing(syncing);
    });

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
      invalidateDataViewCaches();
      if (mutationTimer) clearTimeout(mutationTimer);
      mutationTimer = setTimeout(() => {
        void triggerBackgroundSync(true);
      }, MUTATION_SYNC_DEBOUNCE_MS);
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
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
      unsubSync();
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

  const value = useMemo<AppBootstrapContextValue>(
    () => ({
      ready,
      isOnline,
      authState,
      isSyncing,
      swUpdateReady,
      applySwUpdate,
      refreshAuthState,
      triggerSyncNow,
    }),
    [
      ready,
      isOnline,
      authState,
      isSyncing,
      swUpdateReady,
      applySwUpdate,
      refreshAuthState,
      triggerSyncNow,
    ]
  );

  return (
    <AppBootstrapContext.Provider value={value}>
      {children}
    </AppBootstrapContext.Provider>
  );
}

export function useAppBootstrapContext(): AppBootstrapContextValue {
  const ctx = useContext(AppBootstrapContext);
  if (!ctx) {
    throw new Error(
      "useAppBootstrap must be used within an AppBootstrapProvider."
    );
  }
  return ctx;
}
