// lib/memory-service.ts
// High-level memory orchestration: retrieve long-term memories for prompt injection.

import type { MemoryConfig, MemoryEntry } from "./memory-types";
import { loadMemoryEntriesByType, saveMemoryEntry } from "./memory-storage";
import { resolveAuxiliaryApiConfig } from "./settings-storage";
import { generateEmbedding, resolveEmbeddingModel, cosineSimilarity, keywordSearch } from "./memory-embedding";
import { estimateTokens } from "./token-counter";

const LONG_TERM_RECALL_LIMIT = 12;
const failedEmbeddingUntil = new Map<string, number>();

/** 每轮按主题召回，最近两条兜底；已绑定向量模型时补齐旧记忆的向量。 */
export async function retrieveMemoriesForPrompt(
    characterId: string,
    currentContext: string,
    config: MemoryConfig
): Promise<MemoryEntry[]> {
    const longTermEntries = await loadMemoryEntriesByType(characterId, "long_term");
    if (longTermEntries.length === 0 || config.longTermTokenBudget <= 0) return [];

    const query = currentContext.slice(-1600).trim();
    const newest = [...longTermEntries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const vectorRanked: MemoryEntry[] = [];
    const embeddingApiConfig = config.vectorRecallEnabled ? resolveAuxiliaryApiConfig("embeddingApiConfigId") : null;
    const model = embeddingApiConfig && resolveEmbeddingModel(embeddingApiConfig);
    const embeddingKey = embeddingApiConfig && model ? `${embeddingApiConfig.id}:${model}` : "";
    if (query && embeddingApiConfig && model && Date.now() >= (failedEmbeddingUntil.get(embeddingKey) ?? 0)) {
        const queryEmbedding = await generateEmbedding(query, embeddingApiConfig);
        if (queryEmbedding) {
            // 老记忆没有向量时渐进补齐，每轮最多两条，避免一次请求打爆 API。
            const missing = newest.filter(entry => !entry.embedding?.length).slice(0, 2);
            await Promise.all(missing.map(async entry => {
                const tags = Array.isArray(entry.metadata?.tags) ? entry.metadata.tags.join(" ") : "";
                const embedding = await generateEmbedding(`${entry.content} ${tags}`, embeddingApiConfig);
                if (!embedding) return;
                entry.embedding = embedding;
                try { await saveMemoryEntry(entry); } catch (err) { console.warn("[MemoryRecall] Embedding save failed:", err); }
            }));
            vectorRanked.push(...longTermEntries
                .filter(entry => entry.embedding?.length === queryEmbedding.length)
                .map(entry => ({ entry, score: cosineSimilarity(queryEmbedding, entry.embedding!) }))
                .sort((a, b) => b.score - a.score)
                .map(item => item.entry));
        } else {
            failedEmbeddingUntil.set(embeddingKey, Date.now() + 5 * 60_000);
        }
    }

    const keywordRanked = query ? keywordSearch(query, longTermEntries, LONG_TERM_RECALL_LIMIT).map(item => item.entry) : [];
    const candidates = [
        ...newest.slice(0, 2),
        ...vectorRanked.slice(0, LONG_TERM_RECALL_LIMIT),
        ...keywordRanked,
        ...newest,
    ];
    const seen = new Set<string>();
    return fillByBudget(candidates.filter(entry => {
        if (seen.has(entry.id)) return false;
        seen.add(entry.id);
        return true;
    }), config.longTermTokenBudget, LONG_TERM_RECALL_LIMIT);
}

export async function retrieveCoreMemoriesForPrompt(
    characterId: string,
    config: MemoryConfig,
): Promise<MemoryEntry[]> {
    const coreEntries = await loadMemoryEntriesByType(characterId, "core");
    if (coreEntries.length === 0) return [];

    const sorted = [...coreEntries].sort((a, b) => {
        const aActive = a.metadata?.active ? 1 : 0;
        const bActive = b.metadata?.active ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;
        const aDate = String(a.metadata?.eventDate ?? a.updatedAt ?? a.createdAt);
        const bDate = String(b.metadata?.eventDate ?? b.updatedAt ?? b.createdAt);
        return bDate.localeCompare(aDate);
    });

    return fillByBudget(sorted, config.coreMemoryTokenBudget);
}

/** Pick entries in order until token budget is exhausted. */
function fillByBudget(entries: MemoryEntry[], budget: number, limit = Infinity): MemoryEntry[] {
    const result: MemoryEntry[] = [];
    let used = 0;
    for (const entry of entries) {
        const tokens = estimateTokens(entry.content) + 4;
        if (result.length >= limit) break;
        if (used + tokens > budget) continue;
        result.push(entry);
        used += tokens;
    }
    return result;
}
