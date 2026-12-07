import type { PresetConfig } from "./settings-types";

export const DEFAULT_PRE_REPLY_REASONING_PROMPT = [
    "在给出本轮最终回复前，先在内部完成检查：",
    "1. 读完最近对话与本轮用户消息，分清已知事实和猜测，不替用户补写未说过的行动或经历。",
    "2. 对照当前角色设定、世界书、记忆、时间及本轮任务，确认回应与已有信息一致。",
    "3. 选定符合角色性格和当前聊天方式的语气、内容与输出格式，再发出回复。",
    "这些检查只用于生成前的内部推敲。最终只发送符合当前模式格式的回复，不输出检查步骤、分析文本或思维标签。",
].join("\n");

/** Only conversational requests use the post-context instruction; utility generators keep their own output contracts. */
export function getPreReplyReasoningPrompt(preset: PresetConfig | null, activeTags: string[]): string {
    if (!preset || preset.pre_reply_reasoning_enabled === false) return "";
    if (!activeTags.some(tag => tag === "chat" || tag === "group_chat" || tag === "story")) return "";
    return (preset.pre_reply_reasoning_prompt ?? DEFAULT_PRE_REPLY_REASONING_PROMPT).trim();
}
