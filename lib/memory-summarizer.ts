// lib/memory-summarizer.ts
// Auto-summarization engine: summarizes short-term events into long-term memories.
// Trigger: every N events (configurable). Short-term events are NOT deleted after summarization.

import type { MemoryEntry } from "./memory-types";
import { DEFAULT_SUMMARIZATION_PROMPT } from "./memory-types";
import {
    loadMemoryConfig,
    loadMemoryEntriesByType,
    saveMemoryEntry,
    deleteMemoryEntries,
    getEventCounter,
    setEventCounter,
    setAutoSummaryStatus,
    getLastSummarizedTimestamp,
    setLastSummarizedTimestamp,
    incrementCoreMemoryCounter,
} from "./memory-storage";
import { resolveAuxiliaryApiConfig, resolveMemorySummaryApiConfig } from "./settings-storage";
import { loadNativeTimeline, formatTimelineForSummarization, filterTimelineByAllowedSources } from "./short-term-assembler";
import { generateEmbedding, resolveEmbeddingModel } from "./memory-embedding";
import { simpleLLMCall } from "./api-helpers";
import { maybeRunCoreMemoryPipeline } from "./core-memory-builder";

/** Per-character lock to prevent concurrent summarization. */
const summarizingSet = new Set<string>();
const checkedBacklog = new Set<string>();
const failedUntil = new Map<string, number>();

/**
 * Count new events after the saved watermark, then summarize one bounded batch.
 * The counter is a fast path; first use also checks older unprocessed history.
 */
export async function maybeRunSummarization(
    characterId: string,
    characterName: string
): Promise<void> {
    const config = loadMemoryConfig();
    if (!config.autoSummarizeEnabled) return;

    if (summarizingSet.has(characterId)) return;
    if (Date.now() < (failedUntil.get(characterId) ?? 0)) return;
    const counter = getEventCounter(characterId);
    // 首次打开时顺手补查积压记录，旧版本未累计成功的事件也能进入自动总结。
    if (counter < config.summarizationEventInterval && checkedBacklog.has(characterId)) return;
    checkedBacklog.add(characterId);
    summarizingSet.add(characterId);
    try {
        const pending = filterTimelineByAllowedSources(
            loadNativeTimeline(characterId, { afterTimestamp: getLastSummarizedTimestamp(characterId) ?? undefined }),
            config.shortTermAllowedSources,
        );
        if (pending.length < config.summarizationEventInterval) {
            setEventCounter(characterId, pending.length);
            return;
        }
        const result = await runSummarizationPipeline(characterId, characterName, { batchSize: config.summarizationEventInterval });
        setAutoSummaryStatus(characterId, result.success ? undefined : result.error || "总结失败");
        if (!result.success) {
            setEventCounter(characterId, pending.length);
            failedUntil.set(characterId, Date.now() + 2 * 60_000);
            console.warn("[MemorySummarizer] Auto summary failed:", result.error);
        }
    } catch (err) {
        setAutoSummaryStatus(characterId, err instanceof Error ? err.message : String(err));
        setEventCounter(characterId, Math.max(counter, config.summarizationEventInterval));
        failedUntil.set(characterId, Date.now() + 2 * 60_000);
        throw err;
    } finally {
        summarizingSet.delete(characterId);
    }
}

/**
 * Run the full summarization pipeline.
 * Reads events since last summarization, summarizes them, saves as long-term memory.
 * Does NOT delete short-term events — they are only trimmed by token budget elsewhere.
 * The dedicated summary API takes priority, followed by the character's chat API.
 */
export async function runSummarizationPipeline(
    characterId: string,
    characterName: string,
    options?: {
        force?: boolean;
        /** 手动指定总结起点（覆盖进度水位线）；force 为真时忽略 */
        sinceTimestamp?: string;
        /** 自动总结按批推进水位线，避免积压历史一次超出模型上下文。 */
        batchSize?: number;
    }
): Promise<{ success: boolean; error?: string }> {
    const config = loadMemoryConfig();

    // Resolve API from auxiliary binding
    const apiConfig = resolveMemorySummaryApiConfig(characterId);
    if (!apiConfig) return { success: false, error: "未找到可用记忆总结 API，请检查角色聊天绑定或辅助 API 绑定" };

    // Read native app data (chat messages, moments) directly — no separate event log
    const afterTimestamp = options?.force
        ? undefined
        : options?.sinceTimestamp ?? (getLastSummarizedTimestamp(characterId) ?? undefined);
    // 记忆来源开关同样作用于长期总结：被关掉的来源不进总结素材。
    // 进度水位线取「过滤后」最后一条的时间，因此关掉的来源不会把水位线推过头，
    // 但已被水位线越过的内容重新打开后也不会回补——这一点在设置里已注明。
    const pendingEntries = filterTimelineByAllowedSources(
        loadNativeTimeline(characterId, afterTimestamp ? { afterTimestamp } : undefined),
        config.shortTermAllowedSources,
    );
    let batchEnd = options?.batchSize ? Math.min(options.batchSize, pendingEntries.length) : pendingEntries.length;
    // 同一毫秒落库的多气泡共享时间戳；整组一起总结，避免水位线略过剩余气泡。
    while (batchEnd < pendingEntries.length && pendingEntries[batchEnd].timestamp === pendingEntries[batchEnd - 1].timestamp) {
        batchEnd++;
    }
    const allEntries = pendingEntries.slice(0, batchEnd);

    if (allEntries.length < 4) {
        if (!options?.force) setEventCounter(characterId, pendingEntries.length);
        return { success: false, error: allEntries.length === 0 ? "没有可总结的事件" : "事件不足 4 条" };
    }

    const formatted = formatTimelineForSummarization(allEntries);
    if (!formatted) return { success: false, error: "格式化事件数据失败" };

    const { eventsText, earliest, latest } = formatted;

    // Use user-editable prompt template from config, with placeholder substitution
    const promptTemplate = config.summarizationPrompt?.trim() || DEFAULT_SUMMARIZATION_PROMPT;
    const summaryPrompt = promptTemplate
        .replace(/\{\{char\}\}/gi, characterName)
        .replace(/\{\{earliest\}\}/gi, earliest)
        .replace(/\{\{latest\}\}/gi, latest)
        .replace(/\{\{events\}\}/gi, eventsText)
        + "\n\n在正文最后另起一行写：标签：关键词1、关键词2。提取 2-6 个可检索的具体人物、地点、事件或偏好；正文不要包含标签行。";

    // Call LLM for summarization — compatible with all providers
    // label 用于在「底层调用大模型日志」中标识这是记忆总结调用
    const result = await simpleLLMCall(
        apiConfig,
        [{ role: "user", content: summaryPrompt }],
        { temperature: 0.3, label: `记忆总结·${characterName}` },
    );

    if (!result.content) {
        return { success: false, error: result.error || "LLM 返回了空内容" };
    }

    if (result.wasTruncated) {
        console.warn("[MemorySummarizer] Summary generation truncated:", result.finishReason);
        return { success: false, error: "记忆总结结果疑似被截断，已取消入库，请稍后重试或提高模型输出上限" };
    }

    const rawSummary = result.content.trim();
    const tagLine = rawSummary.match(/(?:^|\n)标签[：:]\s*([^\n]+)\s*$/u);
    const tags = tagLine
        ? [...new Set(tagLine[1].split(/[、，,;；/]/u).map(tag => tag.trim().replace(/^#/, "")).filter(Boolean))].slice(0, 6)
        : [];
    const summary = tagLine ? rawSummary.slice(0, tagLine.index).trim() : rawSummary;
    if (!summary) return { success: false, error: "记忆总结正文为空" };

    // Generate embedding for the summary (only if vector recall is enabled)
    let embedding: number[] | undefined;
    const embeddingApiConfig = config.vectorRecallEnabled ? resolveAuxiliaryApiConfig("embeddingApiConfigId") : null;
    if (embeddingApiConfig && resolveEmbeddingModel(embeddingApiConfig)) {
        try {
            const emb = await generateEmbedding([summary, ...tags].join(" "), embeddingApiConfig);
            if (emb) embedding = emb;
        } catch { /* ignore */ }
    }

    // Determine sourceApp: use the most common source among summarized entries
    const sourceCounts = new Map<string, number>();
    for (const e of allEntries) {
        sourceCounts.set(e.sourceApp, (sourceCounts.get(e.sourceApp) || 0) + 1);
    }
    let dominantSource = "chat";
    let maxCount = 0;
    for (const [src, count] of sourceCounts) {
        if (count > maxCount) { dominantSource = src; maxCount = count; }
    }
    const sourceSessionIds = Array.from(new Set(
        allEntries
            .map(entry => entry.sessionId)
            .filter((sessionId): sessionId is string => Boolean(sessionId)),
    ));

    // Save as long-term memory
    const now = new Date().toISOString();
    const longTermEntry: MemoryEntry = {
        id: `mem_lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        characterId,
        sourceApp: dominantSource as MemoryEntry["sourceApp"],
        type: "long_term",
        content: summary,
        embedding,
        importance: 0.8,
        createdAt: now,
        updatedAt: now,
        metadata: {
            summarizedEvents: allEntries.length,
            tags,
            timeSpan: `${earliest} ~ ${latest}`,
            sourceSessionIds,
        },
    };
    await saveMemoryEntry(longTermEntry);

    // 更新水位线，并保留本批之后尚未总结的事件数。
    setLastSummarizedTimestamp(characterId, latest);
    const remaining = filterTimelineByAllowedSources(
        loadNativeTimeline(characterId, { afterTimestamp: latest }),
        config.shortTermAllowedSources,
    );
    setEventCounter(characterId, remaining.length);

    // Enforce long-term limit
    const allLongTerm = await loadMemoryEntriesByType(characterId, "long_term");
    // 角色卡明确写下的过往属于设定，不随自动摘要的数量上限被清理。
    const summarizedEntries = allLongTerm.filter(entry => entry.metadata?.origin !== "character_past");
    if (summarizedEntries.length > config.maxLongTermEntries) {
        const excess = summarizedEntries.slice(0, summarizedEntries.length - config.maxLongTermEntries);
        await deleteMemoryEntries(excess.map(e => e.id));
    }

    incrementCoreMemoryCounter(characterId);
    try { await maybeRunCoreMemoryPipeline(characterId, characterName); }
    catch (err) { console.warn("[MemorySummarizer] Core memory rebuild failed:", err); }

    console.log(`[MemorySummarizer] Summarized ${allEntries.length} entries → 1 long-term memory`);
    return { success: true };
}
