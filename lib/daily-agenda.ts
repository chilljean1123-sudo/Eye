"use client";

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import { loadCharacters } from "./character-storage";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import { simpleLLMCall } from "./api-helpers";
import { formatZonedPromptTimestamp, normalizeTimeZone, getSystemTimeZone } from "./character-time";
import { buildCalendarScheduleMarker } from "./calendar-storage";
import { getWeekStartIso } from "./calendar-utils";

const CONFIG_KEY = "ai_phone_daily_agenda_config_v1";
const PLANS_KEY = "ai_phone_daily_agenda_plans_v1";
registerKvMigration(CONFIG_KEY);
registerKvMigration(PLANS_KEY);

export const AGENDA_SLOTS = [
  { group: "早上", time: "00:00–08:00", start: 0, end: 8 },
  { group: "早上", time: "08:00–10:00", start: 8, end: 10 },
  { group: "早上", time: "10:00–12:00", start: 10, end: 12 },
  { group: "中午", time: "12:00–14:00", start: 12, end: 14 },
  { group: "中午", time: "14:00–16:00", start: 14, end: 16 },
  { group: "中午", time: "16:00–18:00", start: 16, end: 18 },
  { group: "晚上", time: "18:00–20:00", start: 18, end: 20 },
  { group: "晚上", time: "20:00–22:00", start: 20, end: 22 },
  { group: "晚上", time: "22:00–24:00", start: 22, end: 24 },
] as const;

export type DailyAgendaConfig = { characterId: string; apiConfigId: string; autoUpdate: boolean };
export type DailyAgendaPlan = { characterId: string; date: string; activities: string[]; updatedAt: string };
const DEFAULT_CONFIG: DailyAgendaConfig = { characterId: "", apiConfigId: "", autoUpdate: false };
const inFlight = new Map<string, Promise<DailyAgendaPlan>>();
const failedAt = new Map<string, number>();
export const DAILY_AGENDA_UPDATED_EVENT = "daily-agenda-updated";

export function loadDailyAgendaConfig(): DailyAgendaConfig {
  try {
    const raw = kvGet(CONFIG_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<DailyAgendaConfig> : {};
    return {
      characterId: typeof parsed.characterId === "string" ? parsed.characterId : "",
      apiConfigId: typeof parsed.apiConfigId === "string" ? parsed.apiConfigId : "",
      autoUpdate: parsed.autoUpdate === true,
    };
  } catch { return { ...DEFAULT_CONFIG }; }
}

export function saveDailyAgendaConfig(config: DailyAgendaConfig): void {
  kvSet(CONFIG_KEY, JSON.stringify(config));
  if (typeof window !== "undefined") window.dispatchEvent(new Event(DAILY_AGENDA_UPDATED_EVENT));
}

function allPlans(): DailyAgendaPlan[] {
  try {
    const raw = kvGet(PLANS_KEY);
    const items: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(items) ? items.filter((item): item is DailyAgendaPlan =>
      !!item && typeof item === "object" && typeof item.characterId === "string"
      && typeof item.date === "string" && Array.isArray(item.activities) && item.activities.length === 9) : [];
  } catch { return []; }
}

export function getAgendaTime(characterId: string, now = new Date()) {
  const character = loadCharacters().find(c => c.id === characterId);
  const timeZone = normalizeTimeZone(character?.timeZone) || getSystemTimeZone();
  const local = formatZonedPromptTimestamp(now, timeZone);
  const hour = Number(local.slice(11, 13));
  return { date: local.slice(0, 10), time: local.slice(11, 16), timeZone, slot: AGENDA_SLOTS.findIndex(s => hour >= s.start && hour < s.end) };
}

export function loadDailyAgenda(characterId: string, now = new Date()): DailyAgendaPlan | null {
  if (!characterId) return null;
  const date = getAgendaTime(characterId, now).date;
  return allPlans().find(item => item.characterId === characterId && item.date === date) ?? null;
}

function cleanOutput(content: string): string[] {
  const text = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("API 没有返回九段日程 JSON");
  const parsed: unknown = JSON.parse(text.slice(start, end + 1));
  if (!Array.isArray(parsed) || parsed.length !== AGENDA_SLOTS.length) throw new Error("日程必须恰好包含九个时段");
  const activities = parsed.map(item => typeof item === "string" ? item.trim() : "");
  if (activities.some(item => !item || item.length > 100)) throw new Error("日程内容缺失或过长");
  return activities;
}

export async function generateDailyAgenda(characterId: string, force = false): Promise<DailyAgendaPlan> {
  const character = loadCharacters().find(c => c.id === characterId);
  if (!character) throw new Error("请先选择角色");
  const current = loadDailyAgenda(characterId);
  if (current && !force) return current;
  if (inFlight.has(characterId)) return inFlight.get(characterId)!;

  const task = (async () => {
    const config = loadDailyAgendaConfig();
    const apiConfigs = loadApiConfigs();
    const boundId = resolveBinding(loadBindingConfig(), characterId, "chat").apiConfigId;
    const api = apiConfigs.find(c => c.id === config.apiConfigId)
      ?? apiConfigs.find(c => c.id === boundId);
    if (!api) throw new Error("请在日程里选择 API，或先为角色绑定聊天 API");
    const { date, timeZone } = getAgendaTime(characterId);
    const existing = loadDailyAgenda(characterId);
    const weekly = buildCalendarScheduleMarker("character", characterId, getWeekStartIso(new Date(`${date}T12:00:00`)));
    const prompt = [
      `为角色「${character.name}」规划 ${date}（${timeZone}）的一天。`,
      `人设：${character.persona.slice(0, 2500)}`,
      character.personality ? `性格：${character.personality.slice(0, 600)}` : "",
      `已有周日历（参考，不要冲突）：${weekly.slice(0, 2500)}`,
      existing ? `原日程（重新生成时可参考）：${existing.activities.join("；")}` : "",
      "下面九段时间依次是：" + AGENDA_SLOTS.map(s => `${s.group} ${s.time}`).join("、"),
      "严格只输出一个 JSON 字符串数组，恰好九项，按上述顺序逐项写角色在做什么。每项一句简短、具体、符合人设的日常活动；允许睡眠、通勤、工作和空闲，不要九段全排满任务。不要替用户规划，不要假装已经真实发生。",
    ].filter(Boolean).join("\n");
    const result = await simpleLLMCall(api, [
      { role: "system", content: "你是角色日程规划器。只返回有效 JSON 字符串数组，不要 Markdown 或解释。" },
      { role: "user", content: prompt },
    ], { temperature: 0.7 });
    const activities = cleanOutput(result.content || "");
    const plan = { characterId, date, activities, updatedAt: new Date().toISOString() };
    kvSet(PLANS_KEY, JSON.stringify([plan, ...allPlans().filter(p => !(p.characterId === characterId && p.date === date))].slice(0, 120)));
    failedAt.delete(characterId);
    if (typeof window !== "undefined") window.dispatchEvent(new Event(DAILY_AGENDA_UPDATED_EVENT));
    return plan;
  })();
  inFlight.set(characterId, task);
  try { return await task; } finally { inFlight.delete(characterId); }
}

export async function ensureDailyAgenda(characterId: string): Promise<void> {
  if (!loadDailyAgendaConfig().autoUpdate || loadDailyAgenda(characterId)) return;
  if (Date.now() - (failedAt.get(characterId) ?? 0) < 5 * 60_000) return;
  try { await generateDailyAgenda(characterId); }
  catch (error) { failedAt.set(characterId, Date.now()); console.warn("[日程] 自动更新失败", error); }
}

export function buildDailyAgendaPrompt(characterId: string, now = new Date()): string {
  const plan = loadDailyAgenda(characterId, now);
  if (!plan) return "";
  const { slot, time, timeZone } = getAgendaTime(characterId, now);
  if (slot < 0) return "";
  return [
    `【角色今日生活日程】${plan.date} ${timeZone}，角色当地时间 ${time}。`,
    ...AGENDA_SLOTS.map((s, i) => `${i === slot ? "【当前】" : ""}${s.group} ${s.time}：${plan.activities[i]}`),
    `角色当前计划：${plan.activities[slot]}。这是计划/情境线索，不保证事情已经发生；结合聊天现实和角色人设自然表达，不能当成用户的日程，也不要机械报时。`,
  ].join("\n");
}
