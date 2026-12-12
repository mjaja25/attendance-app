"use client";

import { useEffect, useState } from "react";
import { ensureSeeded } from "@/lib/db";

export function useAppBootstrap(): { ready: boolean; isOnline: boolean } {
  const [ready, setReady] = useState(false);
  const [isOnline, setIsOnline] = useState(true);

  useEffect(() => {
    let active = true;

    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Ignore SW registration failures in unsupported contexts
      });
    }

    ensureSeeded()
      .catch(() => {
        // Ignore seed error; UI will still render empty states safely
      })
      .finally(() => {
        if (active) setReady(true);
      });

    return () => {
      active = false;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return { ready, isOnline };
}
