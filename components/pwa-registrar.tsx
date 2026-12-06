"use client";

import { useEffect } from "react";

export function PWARegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;

    let cancelled = false;
    let lastUpdateCheck = 0;
    let registration: ServiceWorkerRegistration | null = null;
    // 首次安装 SW 时无需重载；已有页面换到新 SW 时才需要换掉旧 JS。
    const hadController = !!navigator.serviceWorker.controller;
    let refreshed = false;
    const onControllerChange = () => {
      if (cancelled || !hadController || refreshed) return;
      refreshed = true;
      window.location.reload();
    };
    const checkForUpdates = () => {
      if (!registration || document.visibilityState !== "visible") return;
      if (Date.now() - lastUpdateCheck < 15 * 60 * 1000) return;
      lastUpdateCheck = Date.now();
      registration.update().catch((error) => {
        console.warn("[PWA] Service worker update check failed:", error);
      });
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    document.addEventListener("visibilitychange", checkForUpdates);
    const register = () => {
      if (cancelled) return;
      navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
        .then((result) => {
          if (cancelled) return;
          registration = result;
          checkForUpdates();
        })
        .catch((error) => {
          console.warn("[PWA] Service worker registration failed:", error);
        });
    };

    if (document.readyState === "complete") {
      register();
      return () => {
        cancelled = true;
        navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
        document.removeEventListener("visibilitychange", checkForUpdates);
      };
    }

    window.addEventListener("load", register, { once: true });
    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", checkForUpdates);
      window.removeEventListener("load", register);
    };
  }, []);

  return null;
}
