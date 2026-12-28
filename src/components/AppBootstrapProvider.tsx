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
  refreshLiveCloudProfile,
  subscribeSyncStatus,
  syncBidirectional,
  type CloudAuthState,
  type SyncRunResult,
} from "@/lib/sync";
import { AuthGate } from "./AuthGate";

const FOCUS_SYNC_COOLDOWN_MS = 15_000;
const MUTATION_SYNC_DEBOUNCE_MS = 2_000;

export interface AppBootstrapContextValue {
  ready: boolean;
  isOnline: boolean;
  authState: CloudAuthState;
  isSyncing: boolean;
  swUpdateReady: boolean;
  applySwUpdate: () => void;
  refreshAuthState: (options?: { force?: boolean }) => Promise<CloudAuthState>;
  applyAuthState: (next: CloudAuthState) => void;
  triggerSyncNow: () => Promise<SyncRunResult>;
}

const AppBootstrapContext = createContext<AppBootstrapContextValue | null>(null);

export function AppBootstrapProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [authState, setAuthState] = useState<CloudAuthState>({
    configured: false,
    status: "unconfigured",
    user: null,
  });
  const [isSyncing, setIsSyncing] = useState<boolean>(() => getIsSyncing());
  const [swUpdateReady, setSwUpdateReady] = useState(false);

  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const swRegistrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const lastSyncAttemptRef = useRef<number>(0);
  const authStatusRef = useRef<CloudAuthState["status"]>("unconfigured");

  useEffect(() => {
    authStatusRef.current = authState.status;
  }, [authState.status]);

  const applyAuthState = useCallback((next: CloudAuthState) => {
    authStatusRef.current = next.status;
    setAuthState(next);
    if (next.status === "approved" && next.user) {
      void ensureSeeded().catch(() => undefined);
    }
  }, []);

  const refreshAuthState = useCallback(
    async (options?: { force?: boolean }): Promise<CloudAuthState> => {
      const state = await getCloudAuthState({ forceRefresh: options?.force });
      applyAuthState(state);
      return state;
    },
    [applyAuthState]
  );

  const triggerBackgroundSync = useCallback(async (force = false) => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    if (authStatusRef.current !== "approved") return;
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
    let lastAuthCheck = 0;

    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);

    const checkAuthOnFocus = (force = false) => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      void swRegistrationRef.current?.update().catch(() => undefined);
      const now = Date.now();
      if (!force && now - lastAuthCheck < FOCUS_SYNC_COOLDOWN_MS) return;
      lastAuthCheck = now;
      void refreshLiveCloudProfile()
        .then((st) => {
          if (!active) return;
          applyAuthState(st);
          if (st.status === "approved" && st.user) {
            void triggerBackgroundSync(force);
          }
        })
        .catch(() => undefined);
    };

    const handleOnline = () => {
      setIsOnline(true);
      checkAuthOnFocus(true);
    };
    const handleOffline = () => setIsOnline(false);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        checkAuthOnFocus(false);
      }
    };
    const handleFocus = () => {
      checkAuthOnFocus(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    // Register Service Worker once per app session
    let controllerChangeHandler: (() => void) | null = null;
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      let hadController = Boolean(navigator.serviceWorker.controller);
      let refreshing = false;

      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => {
          swRegistrationRef.current = reg;
          void reg.update().catch(() => undefined);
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

      navigator.serviceWorker.addEventListener(
        "controllerchange",
        (controllerChangeHandler = () => {
          if (!hadController) {
            hadController = true;
            return;
          }
          if (!refreshing) {
            refreshing = true;
            window.location.reload();
          }
        })
      );
    }

    const unsubSync = subscribeSyncStatus((syncing) => {
      if (active) setIsSyncing(syncing);
    });

    const client = getSupabaseClient();
    const authSub = client?.auth.onAuthStateChange((event) => {
      if (event === "INITIAL_SESSION") return;
      void getCloudAuthState({ forceRefresh: event === "SIGNED_IN" || event === "USER_UPDATED" })
        .then((st) => {
          if (!active) return;
          applyAuthState(st);
          if (st.status === "approved" && st.user) {
            void triggerBackgroundSync(true);
          }
        })
        .catch(() => undefined);
    });

    const unsubMutations = subscribeLocalMutations(() => {
      invalidateDataViewCaches();
      if (mutationTimer) clearTimeout(mutationTimer);
      mutationTimer = setTimeout(() => {
        void triggerBackgroundSync(true);
      }, MUTATION_SYNC_DEBOUNCE_MS);
    });

    getCloudAuthState({ forceRefresh: true })
      .then(async (auth) => {
        if (!active) return;
        applyAuthState(auth);
        if (auth.status === "approved" && auth.user) {
          await ensureSeeded().catch(() => undefined);
          void triggerBackgroundSync(true);
        }
        if (active) setReady(true);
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
      if (controllerChangeHandler && "serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener(
          "controllerchange",
          controllerChangeHandler
        );
      }
      unsubSync();
      authSub?.data.subscription.unsubscribe();
      unsubMutations();
    };
  }, [applyAuthState, triggerBackgroundSync]);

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
      applyAuthState,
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
      applyAuthState,
      triggerSyncNow,
    ]
  );

  return (
    <AppBootstrapContext.Provider value={value}>
      <AuthGate>{children}</AuthGate>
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
