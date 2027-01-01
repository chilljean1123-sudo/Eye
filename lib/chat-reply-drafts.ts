import { simpleLLMCall } from "./api-helpers";
import { kvGet, kvSet } from "./kv-db";
import { loadApiConfigs, loadBindingConfig, resolveBinding, resolveUserIdentity } from "./settings-storage";
import { loadCharacters } from "./character-storage";
import type { ChatSession } from "./chat-storage";

export const DEFAULT_REPLY_DIRECTIONS = [
    { title: "推剧情", guidance: "接住刚才的情节，自然推动下一步。" },
    { title: "亲密氛围", guidance: "顺着已有关系表达亲近，留出对方回应的空间。" },
    { title: "轻松一点", guidance: "用自然的小玩笑缓和气氛。" },
    { title: "认真回应", guidance: "真诚回应对方刚表达的感受或请求。" },
];

export type ReplyDraftSettings = {
    enabled: boolean;
    count: 2 | 3 | 4;
    auto: boolean;
    narration: boolean;
    directions: typeof DEFAULT_REPLY_DIRECTIONS;
};

export type ReplyDraft = { narration: string; lines: string[] };
const key = (sessionId: string) => `chat-reply-drafts:${sessionId}`;

export function loadReplyDraftSettings(sessionId: string): ReplyDraftSettings {
    let saved: Partial<ReplyDraftSettings> | null = null;
    try { saved = JSON.parse(kvGet(key(sessionId)) || "null"); } catch { /* use defaults */ }
    return {
        enabled: saved?.enabled === true,
        count: saved?.count === 2 || saved?.count === 4 ? saved.count : 3,
        auto: saved?.auto === true,
        narration: saved?.narration !== false,
        directions: DEFAULT_REPLY_DIRECTIONS.map((fallback, i) => ({
            title: saved?.directions?.[i]?.title?.trim() || fallback.title,
            guidance: saved?.directions?.[i]?.guidance?.trim() || fallback.guidance,
        })),
    };
}

export function saveReplyDraftSettings(sessionId: string, settings: ReplyDraftSettings): void {
    kvSet(key(sessionId), JSON.stringify(settings));
}

export function parseReplyDrafts(text: string, count: number, allowNarration: boolean): ReplyDraft[] {
    const parsed: unknown = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
    if (!Array.isArray(parsed) || parsed.length !== count) throw new Error("候选回复数量不完整");
    return parsed.map(item => {
        if (!item || !Array.isArray(item.lines)) throw new Error("候选回复格式不完整");
        const lines = item.lines.flatMap((line: unknown) => typeof line === "string" ? line.split(/\r?\n/) : [])
            .map((line: string) => line.trim()).filter(Boolean).slice(0, 6);
        if (!lines.length) throw new Error("候选回复缺少台词");
        return { lines, narration: allowNarration && typeof item.narration === "string" ? item.narration.trim() : "" };
    });
}

export async function generateReplyDrafts(
    session: ChatSession,
    settings: ReplyDraftSettings,
    history: string,
    indices: number[],
    signal: AbortSignal,
): Promise<ReplyDraft[]> {
    const bindings = loadBindingConfig();
    const apiConfigs = loadApiConfigs();
    const primary = resolveBinding(bindings, session.isGroup ? undefined : session.contactId, session.isGroup ? "group_chat" : "chat").apiConfigId;
    const config = apiConfigs.find(api => api.id === bindings.memorySummaryApiConfigId && api.apiKey)
        || apiConfigs.find(api => api.id === primary);
    if (!config) throw new Error("请先绑定聊天 API");
    const user = resolveUserIdentity(session.contactId, "chat");
    const counterpart = session.isGroup ? session.groupName || "群聊成员" : loadCharacters().find(item => item.id === session.contactId)?.name || "对方";
    const result = await simpleLLMCall(config, [
        { role: "system", content: [
            `你给用户「${user?.name || "我"}」写线下会面时可直接发送的回复草稿，对方是「${counterpart}」。`,
            "只写用户能说出口的话与用户自己的动作。承接已有情节，不替对方发言，不虚构既定事实。每条台词用独立数组元素。",
            settings.narration ? "动作旁白写到 narration。" : "只写台词，narration 必须为空字符串。",
            `只返回 JSON 数组，严格按方向顺序给出 ${indices.length} 项，每项形如 {"narration":"","lines":["台词"]}。`,
            ...indices.map(i => `${settings.directions[i].title}：${settings.directions[i].guidance}`),
        ].join("\n") },
        { role: "user", content: history || "暂无对话，给出自然的见面开场。" },
    ], { signal, label: "AI 帮我回复", max_tokens: 2400 });
    if (result.wasTruncated || !result.content) throw new Error(result.error || "草稿生成不完整");
    return parseReplyDrafts(result.content, indices.length, settings.narration);
}
