import type { Character, CharacterPastEntry } from "./character-types";
import type { MemoryEntry } from "./memory-types";
import { loadMemoryEntriesByType, saveMemoryEntry, deleteMemoryEntry } from "./memory-storage";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import { simpleLLMCall } from "./api-helpers";

export const PAST_CATEGORIES: Record<CharacterPastEntry["category"], string> = {
  childhood: "童年", school: "上学", work: "工作", people: "身边的人", other: "其他",
};
export const PAST_DISCLOSURES: Record<CharacterPastEntry["disclosure"], string> = {
  spontaneous: "可以主动提", asked: "问到才说", avoid: "不想提",
};

export function createPastId(characterId: string): string {
  return `past_${characterId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function sortCharacterPast(entries: CharacterPastEntry[]): CharacterPastEntry[] {
  return [...entries].sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
}

function activationScore(entry: CharacterPastEntry, context: string): number {
  const text = context.toLowerCase();
  if (!text.trim()) return 0;
  let score = 0;
  const terms = [...entry.keywords, ...entry.people, entry.title]
    .map(term => term.trim().toLowerCase()).filter(term => term.length >= 2);
  for (const term of terms) {
    if (text.includes(term)) score += term.length >= 4 ? 5 : 3;
  }
  // 长标题中的地点、事件名也可命中，但日常常用双字词不单独触发全文。
  const title = entry.title.toLowerCase();
  if (score === 0 && text.length >= 4) {
    for (let i = 0; i + 3 <= title.length; i++) {
      const fragment = title.slice(i, i + 3);
      if (/^[\u3400-\u9fff]{3}$/u.test(fragment) && text.includes(fragment)) { score = 2; break; }
    }
  }
  const topic: Partial<Record<CharacterPastEntry["category"], RegExp>> = {
    childhood: /小时候|童年|儿时/u,
    school: /上学那会|读书那会|学校里|学生时代/u,
    work: /以前的工作|工作经历|刚工作时/u,
    people: /以前的朋友|过去认识的人|家里人以前/u,
  };
  if (topic[entry.category]?.test(text)) score += 1;
  return score;
}

/** 每轮看目录；只有当前话题命中时，才附上最多两篇完整正文。 */
export function buildCharacterPastPrompt(character: Character, recentUserText: string): string {
  const entries = sortCharacterPast(character.past ?? []).filter(entry => entry.remember);
  if (!entries.length) return "";
  const catalog = entries.map((entry, index) =>
    `${index + 1}. ${entry.timeLabel || "时间未定"}｜${entry.title}｜${PAST_CATEGORIES[entry.category]}｜${PAST_DISCLOSURES[entry.disclosure]}｜${entry.summary.slice(0, 100)}${entry.perspective === "other" ? `｜${entry.witnessName || "旁人"}的视角` : ""}`
  ).join("\n");
  const relevant = entries.map(entry => ({ entry, score: activationScore(entry, recentUserText) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || b.entry.order - a.entry.order)
    .slice(0, 2);
  const details = relevant.map(({ entry }) => [
    `【${entry.title}｜${entry.timeLabel}｜${PAST_DISCLOSURES[entry.disclosure]}】`,
    entry.perspective === "other"
      ? `以下是${entry.witnessName || "旁人"}眼里的${character.name}，属于见闻或证词，不能冒充${character.name}的亲身记忆或内心独白。`
      : `以下是${character.name}自己的经历。`,
    entry.body,
  ].join("\n")).join("\n\n");
  return [
    `<character_past name="${character.name.replace(/["<>]/g, "")}">`,
    "以下时间线是该角色已确认的过往，适用于与所有用户身份的对话。目录是线索，不代表此刻要主动讲述。不要编造与它矛盾的童年、求学、工作或人际经历；目录未写到的细节不要冒充已知事实。",
    "【时间线目录】", catalog,
    ...(details ? ["【本轮话题唤起的正文】", details] : []),
    "「问到才说」需对方提起；「不想提」可以回避，但不能否认已经发生的事。别人的视角只能当作别人的看法。",
    "</character_past>",
  ].join("\n");
}

export async function syncCharacterPastMemory(character: Character, entry: CharacterPastEntry): Promise<void> {
  const id = `mem_${entry.id}`;
  if (!entry.remember) { await deleteMemoryEntry(id); return; }
  const existing = (await loadMemoryEntriesByType(character.id, "long_term")).find(memory => memory.id === id);
  const now = new Date().toISOString();
  const tags = [...new Set([entry.title, PAST_CATEGORIES[entry.category], ...entry.people, ...entry.keywords])].slice(0, 12);
  const memory: MemoryEntry = {
    id, characterId: character.id, sourceApp: "chat", type: "long_term",
    content: `【${character.name}的过往·${entry.title}】${entry.timeLabel}。${entry.summary}${entry.perspective === "other" ? `（${entry.witnessName || "旁人"}的视角）` : ""}`,
    importance: 0.9, createdAt: existing?.createdAt ?? now, updatedAt: now,
    metadata: { origin: "character_past", pastEntryId: entry.id, tags },
  };
  await saveMemoryEntry(memory);
}

export async function deleteCharacterPastMemory(entryId: string): Promise<void> {
  await deleteMemoryEntry(`mem_${entryId}`);
}

/** 角色卡版本切换后，同步清理旧版本的过往记忆并重建当前版本的索引。 */
export async function reconcileCharacterPastMemories(character: Character): Promise<void> {
  const past = character.past ?? [];
  const activeIds = new Set(past.filter(entry => entry.remember).map(entry => entry.id));
  const memories = await loadMemoryEntriesByType(character.id, "long_term");
  for (const memory of memories) {
    if (memory.metadata?.origin === "character_past" && !activeIds.has(String(memory.metadata.pastEntryId))) {
      await deleteMemoryEntry(memory.id);
    }
  }
  for (const entry of past) if (entry.remember) await syncCharacterPastMemory(character, entry);
}

export async function generateCharacterPastDraft(character: Character, entry: CharacterPastEntry, facts: string): Promise<string> {
  const slot = resolveBinding(loadBindingConfig(), character.id, "chat");
  const api = loadApiConfigs().find(item => item.id === slot.apiConfigId);
  if (!api) throw new Error("先为这个角色绑定聊天 API，才能生成过往。");
  if (!facts.trim() && !entry.summary.trim() && !entry.body.trim()) throw new Error("先写几句真实素材或一句话概要，再让 AI 扩写。");
  const result = await simpleLLMCall(api, [
    { role: "system", content: "你是角色生平档案的写作助手。请根据给定角色卡和已确认素材撰写可供用户审阅的过往故事草稿。不得与设定冲突；未提供的重大事件、亲属身份、承诺或伤害不要杜撰成既定事实。只输出正文，不要标题、标签或解释。" },
    { role: "user", content: [
      `角色：${character.name}\n角色设定：${character.persona.slice(0, 5000)}\n性格：${character.personality || "未填写"}`,
      `时间：${entry.timeLabel}；事件：${entry.title}；类别：${PAST_CATEGORIES[entry.category]}`,
      `视角：${entry.perspective === "self" ? "角色自己的有限回忆" : `${entry.witnessName || "一位旁人"}眼中的TA，只写此人能观察到的事`}`,
      `已确认素材：${facts.trim() || entry.summary || entry.body}`,
      `已有正文（若有，请据此改写）：${entry.body || "无"}`,
      "写成 300-700 字的自然叙述，保持具体、克制；不确定的地方不要补成事实。",
    ].join("\n\n") },
  ], { temperature: 0.6, max_tokens: 8192, label: `角色过往·${character.name}` });
  if (result.error || !result.content?.trim() || result.wasTruncated) {
    throw new Error(result.error || "生成未完成，请重试或换一个模型。");
  }
  return result.content.trim();
}
