"use client";

import { useEffect } from "react";

import { CHAT_MESSAGE_NOTICE_EVENT, type ChatMessageNoticeDetail } from "@/lib/chat-notification-events";
import { isCompatibilityFeatureEnabled } from "@/lib/device-compatibility";
import { ensureShellSubscription, isShellEnvironment } from "@/lib/push-client";

type NativeNotificationBridge = {
  notify?: (title: string, body: string, avatar: string, sessionId: string) => boolean;
};

/** The native service handles server-generated messages when the WebView is suspended. */
export function ShellPushRegistrar() {
  useEffect(() => {
    if (!isShellEnvironment()) return;

    let subscribed = false;
    let registering = false;
    const register = async () => {
      if (subscribed || registering) return;
      registering = true;
      try {
        subscribed = (await ensureShellSubscription()).ok;
      } finally {
        registering = false;
      }
    };
    void register();
    const onVisible = () => { if (document.visibilityState === "visible") void register(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", register);
    const retry = window.setInterval(() => { void register(); }, 60_000);

    let lastKey = "";
    let lastAt = 0;
    const onMessage = (event: Event) => {
      if (!document.hidden || !isCompatibilityFeatureEnabled("notifications")) return;
      const detail = (event as CustomEvent<ChatMessageNoticeDetail>).detail;
      if (!detail?.sessionId || !detail.body?.trim()) return;
      const title = detail.senderName?.trim() || "新消息";
      const body = detail.body.trim();
      const key = `${detail.sessionId}\u0000${title}\u0000${body}`;
      const now = Date.now();
      if (key === lastKey && now - lastAt < 250) return;
      const bridge = (window as typeof window & { AndroidShell?: NativeNotificationBridge }).AndroidShell;
      if (typeof bridge?.notify !== "function") return;
      const avatar = detail.avatar?.trim() || "";
      const safeAvatar = avatar.length <= 400_000 && /^(data:image\/|https?:\/\/)/i.test(avatar) ? avatar : "";
      try {
        if (bridge.notify(title, body, safeAvatar, detail.sessionId)) {
          lastKey = key;
          lastAt = now;
        }
      } catch { /* The shell may be closing while a message arrives. */ }
    };
    window.addEventListener(CHAT_MESSAGE_NOTICE_EVENT, onMessage);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", register);
      window.clearInterval(retry);
      window.removeEventListener(CHAT_MESSAGE_NOTICE_EVENT, onMessage);
    };
  }, []);

  return null;
}
