"use client";

// 全局/私聊提示音：音频来源可以是本地文件（IndexedDB）或 URL。
import { useEffect, useRef } from "react";
import {
    CHAT_MESSAGE_PUSHED_EVENT,
    findChatSessionById,
    getActiveChatSessionId,
    resolveChatSoundConfig,
    type ChatMessage,
    type ChatSession,
    type ChatSoundKind,
} from "./chat-storage";
import { getChatAudioFromIndexedDB } from "./chat-asset-storage";

type SessionLike = Pick<ChatSession, "sounds"> | null | undefined;
const dataUrlCache = new Map<string, string>();

async function resolveChatSoundSrc(kind: ChatSoundKind, session?: SessionLike): Promise<string | null> {
    const config = resolveChatSoundConfig(kind, session);
    if (!config.value) return null;
    if (config.sourceType === "url" || config.value.startsWith("data:") || /^https?:/i.test(config.value)) return config.value;
    const cached = dataUrlCache.get(config.value);
    if (cached) return cached;
    const dataUrl = await getChatAudioFromIndexedDB(config.value);
    if (!dataUrl) return null;
    dataUrlCache.set(config.value, dataUrl);
    return dataUrl;
}

export async function previewChatSound(kind: ChatSoundKind, session?: SessionLike): Promise<void> {
    const src = await resolveChatSoundSrc(kind, session);
    if (!src) return;
    const audio = new Audio(src);
    audio.play().catch(() => {});
}

export async function playChatSoundOnce(kind: ChatSoundKind, session?: SessionLike): Promise<void> {
    const config = resolveChatSoundConfig(kind, session);
    if (!config.enabled || !config.value) return;
    await previewChatSound(kind, session);
}

type ActiveSoundLoop = { audio: HTMLAudioElement; token: object };
let activeSoundLoop: ActiveSoundLoop | null = null;
let soundLoopSeq = 0;
function stopActiveSoundLoop(): void {
    activeSoundLoop?.audio.pause();
    activeSoundLoop = null;
}

export function startChatSoundLoop(kind: ChatSoundKind, session?: SessionLike): () => void {
    const config = resolveChatSoundConfig(kind, session);
    if (!config.enabled || !config.value) return () => {};
    let cancelled = false;
    const token = {};
    const seq = ++soundLoopSeq;
    void resolveChatSoundSrc(kind, session).then(src => {
        if (cancelled || !src || seq !== soundLoopSeq) return;
        stopActiveSoundLoop();
        const audio = new Audio(src);
        audio.loop = true;
        activeSoundLoop = { audio, token };
        audio.play().catch(() => {});
    });
    return () => {
        cancelled = true;
        if (activeSoundLoop?.token === token) stopActiveSoundLoop();
    };
}

export function useCallScreenSounds(opts: { initiator: "user" | "character"; callState: string; session?: SessionLike }): void {
    const hangupPlayedRef = useRef(false);
    const realMountRef = useRef(false);
    const sessionRef = useRef(opts.session);
    sessionRef.current = opts.session;
    useEffect(() => {
        if (opts.callState !== "CONNECTING") return;
        return startChatSoundLoop(opts.initiator === "character" ? "incomingCall" : "outgoingCall", sessionRef.current);
    }, [opts.callState, opts.initiator]);
    useEffect(() => {
        if (opts.callState === "ENDED" && !hangupPlayedRef.current) {
            hangupPlayedRef.current = true;
            void playChatSoundOnce("hangup", sessionRef.current);
        }
    }, [opts.callState]);
    useEffect(() => {
        const timer = setTimeout(() => { realMountRef.current = true; }, 300);
        return () => {
            clearTimeout(timer);
            if (realMountRef.current && !hangupPlayedRef.current) {
                hangupPlayedRef.current = true;
                void playChatSoundOnce("hangup", sessionRef.current);
            }
        };
    }, []);
}

const CALL_SYS_MSG_RE = /\[我(?:向.+?)?(?:发起了|挂断了|拒绝了|取消了)群?(?:语音|视频)通话/;
const SILENT_ASSISTANT_MEDIA_TYPES = new Set(["tool_call", "tool_result", "tool_notice", "memory_write_request", "voice_call", "video_call", "system_instruction", "group_admin_notice"]);
const SILENT_ORIGINS = new Set(["reading_discuss", "story_floating_phone"]);
let miniChatSoundSessionId: string | null = null;
export function setMiniChatSoundSessionId(sessionId: string | null): void { miniChatSoundSessionId = sessionId; }
function isSessionBeingWatched(sessionId: string): boolean {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
    return getActiveChatSessionId() === sessionId || miniChatSoundSessionId === sessionId;
}
const BURST_NOTIFY_WINDOW_MS = 10_000;
const burstLastSoundAt = new Map<string, number>();
function burstKey(msg: ChatMessage): string { return msg.senderCharacterId || msg.sessionId; }

/** 常驻桌面层安装一次：用户发送、角色新消息分别播放对应提示音。 */
export function installChatSoundListener(): () => void {
    if (typeof window === "undefined") return () => {};
    const onPushed = (event: Event) => {
        const msg = (event as CustomEvent<{ message?: ChatMessage }>).detail?.message;
        if (!msg) return;
        const session = findChatSessionById(msg.sessionId);
        if (msg.role === "user") {
            if (msg.origin && SILENT_ORIGINS.has(msg.origin)) return;
            if (CALL_SYS_MSG_RE.test(msg.content)) return;
            void playChatSoundOnce("sendMessage", session);
            return;
        }
        if (msg.role !== "assistant") return;
        const config = resolveChatSoundConfig("newMessage", session);
        if (!config.enabled || !config.value) return;
        if (SILENT_ASSISTANT_MEDIA_TYPES.has(msg.mediaType || "") || (msg.origin && SILENT_ORIGINS.has(msg.origin)) || CALL_SYS_MSG_RE.test(msg.content)) return;
        if (!msg.content.trim() && !msg.mediaType) return;
        if (config.muteActiveChat && isSessionBeingWatched(msg.sessionId)) return;
        if (config.notifyOncePerBurst) {
            const last = burstLastSoundAt.get(burstKey(msg)) || 0;
            if (Date.now() - last < BURST_NOTIFY_WINDOW_MS) return;
            burstLastSoundAt.set(burstKey(msg), Date.now());
        }
        void playChatSoundOnce("newMessage", session);
    };
    window.addEventListener(CHAT_MESSAGE_PUSHED_EVENT, onPushed);
    return () => window.removeEventListener(CHAT_MESSAGE_PUSHED_EVENT, onPushed);
}
