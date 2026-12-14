export type ChatTypingRhythm = "quick" | "normal" | "hesitant";

export type ChatTypingSpeedConfig = {
    /** 关闭时仍使用自动节奏；开启后以下数值作为角色的基础速度。 */
    customEnabled?: boolean;
    secondsPerCharacter?: number;
    messageIntervalSeconds?: number;
    /** 0 表示不限制。 */
    maxWaitSeconds?: number;
};

export const DEFAULT_CHAT_TYPING_SPEED: Required<ChatTypingSpeedConfig> = {
    customEnabled: false,
    secondsPerCharacter: 0.35,
    messageIntervalSeconds: 0.8,
    maxWaitSeconds: 0,
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export function normalizeChatTypingSpeedConfig(value: ChatTypingSpeedConfig | null | undefined): Required<ChatTypingSpeedConfig> {
    const secondsPerCharacter = Number(value?.secondsPerCharacter);
    const messageIntervalSeconds = Number(value?.messageIntervalSeconds);
    const maxWaitSeconds = Number(value?.maxWaitSeconds);
    return {
        customEnabled: value?.customEnabled === true,
        secondsPerCharacter: Number.isFinite(secondsPerCharacter)
            ? Math.round(clamp(secondsPerCharacter, 0.05, 1.2) * 100) / 100
            : DEFAULT_CHAT_TYPING_SPEED.secondsPerCharacter,
        messageIntervalSeconds: Number.isFinite(messageIntervalSeconds)
            ? Math.round(clamp(messageIntervalSeconds, 0, 5) * 10) / 10
            : DEFAULT_CHAT_TYPING_SPEED.messageIntervalSeconds,
        maxWaitSeconds: Number.isFinite(maxWaitSeconds)
            ? Math.round(clamp(maxWaitSeconds, 0, 30))
            : DEFAULT_CHAT_TYPING_SPEED.maxWaitSeconds,
    };
}

export function inferChatTypingRhythm(content: string): ChatTypingRhythm {
    const text = content.replace(/\s+/g, "").trim();
    if (!text) return "quick";
    if (/(?:…{1,}|\.{2,}|。{2,})|(?:^|[，。！？!?])(?:嗯|呃|唔|那个|其实|算了|不知道|可能|要不|可是|但是)/u.test(text)) {
        return "hesitant";
    }
    if (Array.from(text).length <= 6 || /^(?:哈+|呵+|嘿+|笑死|草+|艹+|操+|卧槽|好+|行+|嗯+|哦+|啊+|诶+|？+|\?+|！+|!+|6+)$/u.test(text)) {
        return "quick";
    }
    return "normal";
}

function stableJitter(content: string): number {
    let hash = 0;
    for (const char of content) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
    return 0.9 + (hash % 21) / 100;
}

function visibleCharacterCount(content: string): number {
    const plain = content
        .replace(/<[^>]+>/g, "")
        .replace(/\[[^\]]{1,80}\]/g, "")
        .replace(/\s+/g, "");
    return Math.max(1, Array.from(plain).length);
}

export function calculateChatTypingDelayMs(
    value: ChatTypingSpeedConfig | null | undefined,
    content: string,
    options?: {
        hasPreviousMessage?: boolean;
        rhythm?: ChatTypingRhythm;
        naturalJitter?: boolean;
    },
): number {
    const config = normalizeChatTypingSpeedConfig(value);
    const rhythm = options?.rhythm ?? inferChatTypingRhythm(content);
    // 自动模式沿用一套舒适的基准；自定义模式才读取滑块数值。
    const perCharacter = config.customEnabled ? config.secondsPerCharacter : 0.28;
    const interval = options?.hasPreviousMessage
        ? (config.customEnabled ? config.messageIntervalSeconds : 0.65)
        : 0;
    const rhythmMultiplier = rhythm === "quick" ? 0.63 : rhythm === "hesitant" ? 1.85 : 1;
    const thoughtPause = rhythm === "quick" ? 0.3 : rhythm === "hesitant" ? 1.2 : 1.1;
    const jitter = options?.naturalJitter === false ? 1 : stableJitter(content);
    let seconds = ((visibleCharacterCount(content) * perCharacter * rhythmMultiplier) + thoughtPause + interval) * jitter;

    if (config.customEnabled && config.maxWaitSeconds > 0) {
        seconds = Math.min(seconds, config.maxWaitSeconds);
    }
    // 「不限」只代表不受用户设置封顶；仍留一个 5 分钟技术保护，避免异常长文本永久占住会话。
    return Math.round(clamp(seconds * 1000, 250, 300_000));
}
