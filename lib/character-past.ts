import type { Character, CharacterPastEntry } from "./character-types";
import type { MemoryEntry } from "./memory-types";
import { loadMemoryEntriesByType, saveMemoryEntry, deleteMemoryEntry } from "./memory-storage";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import { simpleLLMCall } from "./api-helpers";
import { jsonrepair } from "jsonrepair";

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

export type GeneratedCharacterPast = Pick<CharacterPastEntry, "title" | "timeLabel" | "order" | "summary" | "category" | "disclosure" | "perspective" | "witnessName" | "people" | "keywords" | "body">;

/** 从用户给出的事实/正文提取可审阅的草稿，缺少依据的时间和人名保持未知。 */
export async function generateCharacterPastDraft(
  character: Character, entry: CharacterPastEntry, facts: string,
  options: { writeBody?: boolean; existing?: CharacterPastEntry[]; people?: string[]; keywords?: string[] } = {},
): Promise<GeneratedCharacterPast> {
  const slot = resolveBinding(loadBindingConfig(), character.id, "chat");
  const api = loadApiConfigs().find(item => item.id === slot.apiConfigId);
  if (!api) throw new Error("先为这个角色绑定聊天 API，才能生成过往。");
  if (!facts.trim() && !entry.summary.trim() && !entry.body.trim()) throw new Error("先写几句真实素材或一句话概要，再让 AI 扩写。");
  const writeBody = options.writeBody !== false;
  const timeline = sortCharacterPast(options.existing ?? []).filter(item => item.id !== entry.id)
    .map(item => `${item.order}｜${item.timeLabel}｜${item.title}`).join("\n") || "暂无";
  const result = await simpleLLMCall(api, [
    { role: "system", content: [
      "你是角色过往档案的整理助手。只输出一个 JSON 对象，不要 Markdown、解释或思维过程。字段：title, timeLabel, order, summary, category, disclosure, perspective, witnessName, people, keywords, body。",
      "根据用户已确认素材和正文补齐档案字段；角色卡只用于核对设定，不能从角色卡虚构一段未提供的经历。不得杜撰重大事件、具体年月、年龄、人名或关系。",
      "title 简短具体；summary 一句话；people 只列素材明确提到的人名；keywords 是素材中有依据的地点、物件、事件或主题，数组最多 12 个；timeLabel 无依据时写「时间未详」。",
      "order 是时间线排序数字，参考已有目录；无法判断先后时放在最后。category 只能是 childhood/school/work/people/other；disclosure 只能是 spontaneous/asked/avoid；perspective 只能是 self/other。旁人视角无署名时 witnessName 写「一位旁人」，不得编名字。",
      writeBody ? "body 写成 300-700 字的自然叙述，保持具体、克制；没有依据的细节不要写成事实。" : "body 输出空字符串；用户已写的正文由程序保留，不要复述。",
    ].join("\n") },
    { role: "user", content: [
      `角色：${character.name}\n角色设定：${character.persona.slice(0, 5000)}\n性格：${character.personality || "未填写"}`,
      `当前已填写字段：${JSON.stringify({ title: entry.title, timeLabel: entry.timeLabel, order: entry.order, summary: entry.summary, category: entry.category, disclosure: entry.disclosure, perspective: entry.perspective, witnessName: entry.witnessName, people: options.people ?? entry.people, keywords: options.keywords ?? entry.keywords })}`,
      `已确认素材：${facts.trim() || "未另填"}`,
      `已有正文：${entry.body || "无"}`,
      `现有时间线目录：\n${timeline}`,
      "请补全空字段；已有的明确事实不能改动。",
    ].join("\n\n") },
  ], { temperature: 0.45, max_tokens: 8192, label: `角色过往·${character.name}` });
  if (result.error || !result.content?.trim() || result.wasTruncated) {
    throw new Error(result.error || "生成未完成，请重试或换一个模型。");
  }
  try {
    const match = result.content.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("模型没有返回档案数据");
    const data = JSON.parse(jsonrepair(match[0])) as Record<string, unknown>;
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("档案格式无效");
    const string = (key: string, limit: number) => typeof data[key] === "string" ? (data[key] as string).trim().slice(0, limit) : "";
    const words = (key: string) => {
      const values = Array.isArray(data[key]) ? data[key] as unknown[] : typeof data[key] === "string" ? (data[key] as string).split(/[、，,;；\n]/u) : [];
      return [...new Set(values.filter((value): value is string => typeof value === "string").map(value => value.trim().slice(0, 60)).filter(Boolean))].slice(0, 12);
    };
    const pick = <T extends string>(key: string, values: readonly T[], fallback: T): T => values.find(value => value === data[key]) ?? fallback;
    const body = writeBody ? string("body", 6000) : entry.body.trim();
    const title = string("title", 100);
    const summary = string("summary", 300);
    if (!body || !title || !summary) throw new Error("模型没有完整生成标题、概要与正文");
    const lastOrder = Math.max(0, ...(options.existing ?? []).filter(item => item.id !== entry.id).map(item => item.order));
    const proposedOrder = Number(data.order);
    return {
      title, timeLabel: string("timeLabel", 80) || "时间未详",
      order: Number.isFinite(proposedOrder) && proposedOrder > 0 ? Math.min(100000, proposedOrder) : lastOrder + 1,
      summary,
      category: pick("category", ["childhood", "school", "work", "people", "other"] as const, "other"),
      disclosure: pick("disclosure", ["spontaneous", "asked", "avoid"] as const, "asked"),
      perspective: pick("perspective", ["self", "other"] as const, entry.perspective),
      witnessName: string("witnessName", 70) || "一位旁人",
      people: words("people"), keywords: words("keywords"), body,
    };
  } catch (error) {
    throw new Error(error instanceof Error ? `过往档案解析失败：${error.message}` : "过往档案解析失败，请重试。");
  }
}
