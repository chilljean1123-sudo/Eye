"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, CalendarDays, ChevronRight, RefreshCw, Sparkles } from "lucide-react";
import { loadCharacters } from "@/lib/character-storage";
import { loadApiConfigs } from "@/lib/settings-storage";
import {
  AGENDA_SLOTS, DAILY_AGENDA_UPDATED_EVENT, ensureDailyAgenda, generateDailyAgenda,
  getAgendaTime, loadDailyAgenda, loadDailyAgendaConfig, saveDailyAgendaConfig,
  type DailyAgendaConfig, type DailyAgendaPlan,
} from "@/lib/daily-agenda";
import "./daily-agenda.css";

export function DailyAgendaBootstrap() {
  useEffect(() => {
    const check = () => {
      const config = loadDailyAgendaConfig();
      if (config.autoUpdate && config.characterId) void ensureDailyAgenda(config.characterId);
    };
    check();
    const timer = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener(DAILY_AGENDA_UPDATED_EVENT, check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener(DAILY_AGENDA_UPDATED_EVENT, check);
    };
  }, []);
  return null;
}

export function DailyAgendaApp({ onClose, onNotice }: { onClose: () => void; onNotice?: (text: string) => void }) {
  const [characters] = useState(() => loadCharacters());
  const [apis] = useState(() => loadApiConfigs());
  const [config, setConfig] = useState<DailyAgendaConfig>(() => {
    const saved = loadDailyAgendaConfig();
    return { ...saved, characterId: saved.characterId || loadCharacters()[0]?.id || "" };
  });
  const [plan, setPlan] = useState<DailyAgendaPlan | null>(() => loadDailyAgenda(loadDailyAgendaConfig().characterId || loadCharacters()[0]?.id || ""));
  const [now, setNow] = useState(() => new Date());
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const character = useMemo(() => characters.find(c => c.id === config.characterId), [characters, config.characterId]);
  const clock = config.characterId ? getAgendaTime(config.characterId, now) : null;

  const refresh = useCallback(() => {
    setNow(new Date());
    setPlan(loadDailyAgenda(config.characterId));
  }, [config.characterId]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener(DAILY_AGENDA_UPDATED_EVENT, refresh);
    return () => { window.clearInterval(timer); window.removeEventListener(DAILY_AGENDA_UPDATED_EVENT, refresh); };
  }, [refresh]);

  useEffect(() => {
    if (!config.characterId || !config.autoUpdate || plan) return;
    void ensureDailyAgenda(config.characterId).then(refresh);
  }, [config.characterId, config.autoUpdate, plan, refresh]);

  const update = (patch: Partial<DailyAgendaConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    saveDailyAgendaConfig(next);
    setError("");
  };

  const generate = async () => {
    if (!config.characterId || generating) return;
    setGenerating(true);
    setError("");
    try {
      const created = await generateDailyAgenda(config.characterId, true);
      setPlan(created);
      onNotice?.("今天的日程已更新");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "日程生成失败");
    } finally { setGenerating(false); }
  };

  return (
    <div className="daily-agenda-app">
      <header className="daily-agenda-bar">
        <button type="button" className="daily-agenda-back" onClick={onClose} aria-label="返回桌面"><ArrowLeft size={23} /></button>
        <span>日程</span>
        <button type="button" className="daily-agenda-refresh" onClick={() => void generate()} disabled={generating || !character} aria-label="重新生成日程"><RefreshCw size={20} className={generating ? "daily-agenda-spin" : ""} /></button>
      </header>
      <div className="daily-agenda-scroll">
        <div className="daily-agenda-heading">
          <span className="daily-agenda-eyebrow"><CalendarDays size={16} /> DAILY PLANNER</span>
          <h1>今天，怎样度过</h1>
          <p>{clock?.date || "选择角色"} <span>·</span> {clock?.timeZone || ""}</p>
        </div>

        <section className="daily-agenda-controls" aria-label="日程设置">
          <label><span>角色</span><span className="daily-agenda-selected">{character?.name || "选择角色"}</span><select aria-label="选择日程角色" value={config.characterId} onChange={e => update({ characterId: e.target.value })}>
            <option value="">选择角色</option>
            {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select><ChevronRight size={16} /></label>
          <label><span>规划 API</span><span className="daily-agenda-selected">{apis.find(api => api.id === config.apiConfigId)?.name || "跟随角色聊天 API"}</span><select aria-label="选择日程规划 API" value={config.apiConfigId} onChange={e => update({ apiConfigId: e.target.value })}>
            <option value="">跟随角色聊天 API</option>
            {apis.map(api => <option key={api.id} value={api.id}>{api.name}</option>)}
          </select><ChevronRight size={16} /></label>
          <label className="daily-agenda-toggle-row"><span>每天自动更新</span><input type="checkbox" checked={config.autoUpdate} onChange={e => update({ autoUpdate: e.target.checked })} /><span className="daily-agenda-switch" /></label>
        </section>

        <div className="daily-agenda-status">
          <span>{character ? `${character.name}的日程` : "还没有角色"}</span>
          <span>{clock?.time || ""}</span>
        </div>

        {(["早上", "中午", "晚上"] as const).map(group => (
          <section className="daily-agenda-section" key={group}>
            <h2>{group}</h2>
            <div className="daily-agenda-card">
              {AGENDA_SLOTS.map((slot, index) => slot.group === group && (
                <div className={`daily-agenda-slot${clock?.slot === index ? " is-current" : ""}`} key={slot.time}>
                  <div className="daily-agenda-time">{slot.time.replace("–", "\n")}</div>
                  <div className="daily-agenda-dot" />
                  <div className="daily-agenda-activity">
                    <span>{plan?.activities[index] || "待规划"}</span>
                    {clock?.slot === index && <small>正在进行</small>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}

        {error && <p className="daily-agenda-error" role="alert">{error}</p>}
        <button type="button" className="daily-agenda-generate" onClick={() => void generate()} disabled={generating || !character}>
          <Sparkles size={18} /> {generating ? "正在规划…" : plan ? "重新规划今天" : "规划今天"}
        </button>
        <p className="daily-agenda-footnote">日程会作为角色的生活线索进入聊天；具体发生的事仍以对话为准。</p>
      </div>
    </div>
  );
}
