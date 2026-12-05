// lib/debug-store.ts
// Lightweight global store: ChatRoom writes current session+messages, DebugPromptPanel reads.

import type { ChatSession, ChatMessage } from "./chat-storage";
import type { LLMContentPart } from "./llm-prompt-assembler";
import { kvGet, kvRemove, kvSet, registerDynamicPrefix } from "./kv-db";

const ACTUAL_PROMPT_PREFIX = "ai_phone_actual_prompt_v1_";
registerDynamicPrefix(ACTUAL_PROMPT_PREFIX);

export type DebugChatState = { session: ChatSession; messages: ChatMessage[] } | null;
export type DebugPromptSnapshot = {
    id: string;
    timestamp: string;
    requestKind: "completion" | "native-tools" | "native-tools-stream";
    provider: string;
    providerKind: string;
    model: string;
    appId: string;
    appTags?: string[];
    sessionId?: string;
    characterName?: string;
    presetName?: string;
    messages: { role: string; content: string | LLMContentPart[]; marker?: string }[];
    tools?: { name: string; description?: string }[];
};

let _state: DebugChatState = null;
const _listeners = new Set<() => void>();
let _promptSnapshot: DebugPromptSnapshot | null = null;
const _promptListeners = new Set<() => void>();
const _actualPrompts = new Map<string, DebugPromptSnapshot>();
const _actualPromptListeners = new Set<() => void>();
let _actualPromptRevision = 0;

export function setDebugChatState(s: DebugChatState): void {
    _state = s;
    _listeners.forEach(fn => fn());
}

export function getDebugChatState(): DebugChatState {
    return _state;
}

export function subscribeDebugChatState(fn: () => void): () => void {
    _listeners.add(fn);
    return () => { _listeners.delete(fn); };
}

export function setDebugPromptSnapshot(snapshot: DebugPromptSnapshot): void {
    _promptSnapshot = snapshot;
    _promptListeners.forEach(fn => fn());
}

export function getDebugPromptSnapshot(): DebugPromptSnapshot | null {
    return _promptSnapshot;
}

export function subscribeDebugPromptSnapshot(fn: () => void): () => void {
    _promptListeners.add(fn);
    return () => { _promptListeners.delete(fn); };
}

/** Last actual chat request per session. Previews never write here. */
export function setLastActualPromptSnapshot(snapshot: DebugPromptSnapshot): void {
    const sessionId = snapshot.sessionId;
    if (!sessionId || (snapshot.appId !== "chat" && snapshot.appId !== "group_chat")) return;
    _actualPrompts.set(sessionId, snapshot);
    if (typeof window !== "undefined") kvSet(ACTUAL_PROMPT_PREFIX + sessionId, JSON.stringify(snapshot));
    _actualPromptRevision++;
    _actualPromptListeners.forEach(listener => listener());
}

export function getLastActualPromptSnapshot(sessionId: string): DebugPromptSnapshot | null {
    if (!sessionId) return null;
    const cached = _actualPrompts.get(sessionId);
    if (cached) return cached;
    const raw = kvGet(ACTUAL_PROMPT_PREFIX + sessionId);
    if (!raw) return null;
    try {
        const value = JSON.parse(raw) as DebugPromptSnapshot;
        if (value.sessionId !== sessionId || !Array.isArray(value.messages)) return null;
        _actualPrompts.set(sessionId, value);
        return value;
    } catch { return null; }
}

export function getActualPromptRevision(): number { return _actualPromptRevision; }

export function subscribeActualPromptSnapshot(listener: () => void): () => void {
    _actualPromptListeners.add(listener);
    return () => { _actualPromptListeners.delete(listener); };
}

export function clearLastActualPromptSnapshot(sessionId: string): void {
    _actualPrompts.delete(sessionId);
    kvRemove(ACTUAL_PROMPT_PREFIX + sessionId);
    _actualPromptRevision++;
    _actualPromptListeners.forEach(listener => listener());
}
