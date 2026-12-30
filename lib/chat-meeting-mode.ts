import { kvGet, kvSet } from "./kv-db";

export type ChatMeetingMode = "online" | "inline" | "offline";
const MODE_KEY = "chat-offline-mode:";

export function loadChatMeetingMode(sessionId: string): ChatMeetingMode {
    const saved = kvGet(MODE_KEY + sessionId);
    if (saved === "1") return "offline";
    return saved === "inline" ? "inline" : "online";
}

export function saveChatMeetingMode(sessionId: string, mode: ChatMeetingMode): void {
    kvSet(MODE_KEY + sessionId, mode === "offline" ? "1" : mode);
}

export function getChatMeetingInstruction(sessionId: string): string {
    const saved = kvGet(MODE_KEY + sessionId);
    if (saved === "online") {
        return "当前正在用手机线上聊天。历史里的面对面互动已经结束，本轮恢复正常消息格式，不输出 [见面旁白]，不要把对方描述成此刻就在身边。";
    }
    if (saved !== "inline") return "";
    return [
        "当前双方正在同一个地点面对面交谈。气泡是角色当面说出口的话，优先遵守这里的场景规则。",
        "动作、神态或环境变化可用独立的 [见面旁白]简短描写[/见面旁白] 表达。旁白与台词分行，块内写成一段。",
        "台词用普通文本，每条另起一行。不要套用长篇线下章节格式，不替用户发言或决定用户的动作。",
    ].join("\n");
}
