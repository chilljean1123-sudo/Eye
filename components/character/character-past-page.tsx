"use client";

import { useRef, useState } from "react";
import { Hourglass, Plus, Sparkles, BookOpen, ImagePlus, Trash2, ArrowLeft, Save, RotateCcw } from "lucide-react";
import type { Character, CharacterPastEntry } from "@/lib/character-types";
import { createPastId, sortCharacterPast, PAST_CATEGORIES, PAST_DISCLOSURES, generateCharacterPastDraft, type GeneratedCharacterPast } from "@/lib/character-past";
import { PageShell } from "@/components/ui/page-shell";

type Props = {
  character: Character;
  onBack: () => void;
  onSave: (entry: CharacterPastEntry) => Promise<void>;
  onDelete: (entry: CharacterPastEntry) => Promise<void>;
};

const categories = Object.entries(PAST_CATEGORIES) as [CharacterPastEntry["category"], string][];
const disclosures = Object.entries(PAST_DISCLOSURES) as [CharacterPastEntry["disclosure"], string][];

function splitWords(text: string): string[] {
  return [...new Set(text.split(/[、，,;；\n]/u).map(word => word.trim()).filter(Boolean))].slice(0, 12);
}

async function readPastImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("请选择图片文件。");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 900 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法读取图片，请换一张图。");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.72);
    if (data.length > 360_000) throw new Error("图片压缩后仍太大，请换一张图或使用图片链接。");
    return data;
  } finally { URL.revokeObjectURL(url); }
}

export function CharacterPastPage({ character, onBack, onSave, onDelete }: Props) {
  const [draft, setDraft] = useState<CharacterPastEntry | null>(null);
  const [facts, setFacts] = useState("");
  const [peopleText, setPeopleText] = useState("");
  const [keywordsText, setKeywordsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const manuallyChosen = useRef(new Set<"order" | "category" | "disclosure" | "perspective">());
  const entries = sortCharacterPast(character.past ?? []);

  const openNew = () => {
    const now = new Date().toISOString();
    manuallyChosen.current.clear();
    setDraft({ id: createPastId(character.id), title: "", timeLabel: "", order: 0,
      summary: "", category: "other", disclosure: "asked", perspective: "self", people: [], keywords: [], body: "", remember: true,
      createdAt: now, updatedAt: now });
    setFacts(""); setPeopleText(""); setKeywordsText(""); setError("");
  };
  const patch = (value: Partial<CharacterPastEntry>) => setDraft(current => current ? { ...current, ...value } : null);

  const mergeGenerated = (current: CharacterPastEntry, generated: GeneratedCharacterPast, writeBody: boolean) => {
    const people = splitWords(peopleText);
    const keywords = splitWords(keywordsText);
    const perspective = manuallyChosen.current.has("perspective") ? current.perspective : generated.perspective;
    const next: CharacterPastEntry = {
      ...current,
      title: current.title.trim() || generated.title,
      timeLabel: current.timeLabel.trim() || generated.timeLabel,
      order: current.order > 0 ? current.order : generated.order,
      summary: current.summary.trim() || generated.summary,
      category: manuallyChosen.current.has("category") ? current.category : generated.category,
      disclosure: manuallyChosen.current.has("disclosure") ? current.disclosure : generated.disclosure,
      perspective,
      witnessName: perspective === "other" ? current.witnessName?.trim() || generated.witnessName : undefined,
      people: people.length ? people : generated.people,
      keywords: keywords.length ? keywords : generated.keywords,
      body: writeBody ? generated.body : current.body,
    };
    setDraft(next);
    setPeopleText(next.people.join("、"));
    setKeywordsText(next.keywords.join("、"));
    return next;
  };

  const save = async () => {
    if (!draft || busy) return;
    setBusy(true); setError("");
    try {
      let ready = draft;
      if (ready.body.length > 6000) throw new Error("正文请控制在 6000 字以内。");
      if (!ready.body.trim() || !ready.title.trim() || !ready.timeLabel.trim() || !ready.summary.trim() || ready.order <= 0
          || (ready.perspective === "other" && !ready.witnessName?.trim()) || !splitWords(peopleText).length || !splitWords(keywordsText).length) {
        const writeBody = !ready.body.trim();
        const generated = await generateCharacterPastDraft(character, ready, facts, { writeBody, existing: entries, people: splitWords(peopleText), keywords: splitWords(keywordsText) });
        ready = mergeGenerated(ready, generated, writeBody);
      }
      if (!ready.title.trim() || !ready.summary.trim() || !ready.body.trim()) throw new Error("标题、概要和正文都要填写。");
      if (ready.perspective === "other" && !ready.witnessName?.trim()) throw new Error("请写下讲述这段往事的人是谁。");
      if (ready.body.length > 6000) throw new Error("正文请控制在 6000 字以内。");
      await onSave({ ...ready, title: ready.title.trim(), timeLabel: ready.timeLabel.trim(), summary: ready.summary.trim(),
        body: ready.body.trim(), updatedAt: new Date().toISOString() });
      setDraft(null); setFacts("");
    } catch (err) { setError(err instanceof Error ? err.message : "保存失败，请重试。"); }
    finally { setBusy(false); }
  };

  const generate = async () => {
    if (!draft || busy) return;
    setBusy(true); setError("");
    try {
      const generated = await generateCharacterPastDraft(character, draft, facts, { existing: entries, people: splitWords(peopleText), keywords: splitWords(keywordsText) });
      mergeGenerated(draft, generated, true);
    } catch (err) { setError(err instanceof Error ? err.message : "生成失败。"); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!draft || busy) return;
    if (!entries.some(entry => entry.id === draft.id)) { setDraft(null); return; }
    if (!window.confirm(`删除「${draft.title}」这段过往？`)) return;
    setBusy(true); setError("");
    try { await onDelete(draft); setDraft(null); }
    catch (err) { setError(err instanceof Error ? err.message : "删除失败。"); }
    finally { setBusy(false); }
  };

  return (
    <PageShell title="过往" onBack={draft ? () => { if (!busy) setDraft(null); } : onBack}
      className="char-past-page" rightAction={<span className="char-past-count">{entries.length} 段经历</span>}>
      <div className="char-past-content">
        <div className="char-past-hero">
          <div className="char-past-hourglass"><Hourglass size={32} strokeWidth={1.2} /></div>
          <div><span className="char-past-eyebrow">THE YEARS THAT MADE THEM</span><h2>{character.name}的过往</h2></div>
          <p>那些真实发生过的事，会慢慢成为 TA 说话时的底色。</p>
          <span className="char-past-shared">同一角色的所有用户身份共用</span>
        </div>

        {!draft ? (
          <div className="char-past-list">
            <div className="char-past-list-top"><span>时间线</span><button type="button" onClick={openNew}><Plus size={16} /> 写一段</button></div>
            {entries.length ? entries.map(entry => (
              <button className="char-past-card" type="button" key={entry.id} onClick={() => { manuallyChosen.current = new Set(["order", "category", "disclosure", "perspective"]); setDraft({ ...entry }); setPeopleText(entry.people.join("、")); setKeywordsText(entry.keywords.join("、")); setFacts(""); setError(""); }}>
                <span className="char-past-card-node" />
                <div className="char-past-card-meta"><span>{entry.timeLabel || "时间未定"}</span><span>{PAST_CATEGORIES[entry.category]}</span></div>
                <div className="char-past-card-main">
                  <div><strong>{entry.title}</strong><p>{entry.summary}</p>
                    <small>{entry.perspective === "other" ? `${entry.witnessName || "旁人"}的视角` : "TA 自己的回忆"} · {PAST_DISCLOSURES[entry.disclosure]}{!entry.remember ? " · 暂不注入记忆" : ""}</small>
                  </div>
                  {entry.imageUrl && <img src={entry.imageUrl} alt="往事配图" />}
                </div>
              </button>
            )) : <div className="char-past-empty"><BookOpen size={27} strokeWidth={1.2} /><p>时间线还空着。写下第一段，TA 才有迹可循。</p></div>}
          </div>
        ) : (
          <div className="char-past-editor">
            <div className="char-past-editor-head"><button type="button" onClick={() => setDraft(null)} disabled={busy}><ArrowLeft size={16} /> 时间线</button><span>{entries.some(entry => entry.id === draft.id) ? "编辑往事" : "新的往事"}</span></div>
            <label>标题<input value={draft.title} maxLength={100} onChange={event => patch({ title: event.target.value })} placeholder="例如：体育馆后头的储物室" /></label>
            <div className="char-past-grid"><label>那是什么时候<input value={draft.timeLabel} maxLength={80} onChange={event => patch({ timeLabel: event.target.value })} placeholder="十七岁那年的秋天" /></label><label>时间顺序<input type="number" value={draft.order || ""} placeholder="自动安排" onChange={event => { manuallyChosen.current.add("order"); patch({ order: Number(event.target.value) || 0 }); }} /></label></div>
            <label>一句话概要<textarea rows={2} value={draft.summary} maxLength={300} onChange={event => patch({ summary: event.target.value })} placeholder="这件事发生了什么，后来留下了什么" /></label>
            <div className="char-past-field"><span>属于哪段岁月</span><div className="char-past-pills">{categories.map(([key, label]) => <button type="button" key={key} className={draft.category === key ? "selected" : ""} onClick={() => { manuallyChosen.current.add("category"); patch({ category: key }); }}>{label}</button>)}</div></div>
            <div className="char-past-field"><span>TA 会怎么提起</span><div className="char-past-pills">{disclosures.map(([key, label]) => <button type="button" key={key} className={draft.disclosure === key ? "selected" : ""} onClick={() => { manuallyChosen.current.add("disclosure"); patch({ disclosure: key }); }}>{label}</button>)}</div></div>
            <div className="char-past-field"><span>谁在讲这件事</span><div className="char-past-pills"><button type="button" className={draft.perspective === "self" ? "selected" : ""} onClick={() => { manuallyChosen.current.add("perspective"); patch({ perspective: "self" }); }}>TA 自己</button><button type="button" className={draft.perspective === "other" ? "selected" : ""} onClick={() => { manuallyChosen.current.add("perspective"); patch({ perspective: "other" }); }}>别人眼里的 TA</button></div></div>
            {draft.perspective === "other" && <label>讲述者是谁<input value={draft.witnessName || ""} maxLength={70} onChange={event => patch({ witnessName: event.target.value })} placeholder="例如：赵鹏、班主任、邻居" /></label>}
            <label>涉及的人<input value={peopleText} onChange={event => setPeopleText(event.target.value)} placeholder="用顿号分隔人名" /></label>
            <label>唤起关键词<input value={keywordsText} onChange={event => setKeywordsText(event.target.value)} placeholder="地点、物件、事件名；聊到这些才想起正文" /></label>
            <label>给 AI 的真实素材<textarea rows={3} value={facts} onChange={event => setFacts(event.target.value)} placeholder="只写你确定的事实。AI 会据此起草，不会直接保存。" /></label>
            <div className="char-past-ai"><button type="button" onClick={generate} disabled={busy}><Sparkles size={16} /> {busy ? "处理中…" : "用 API 起草并补全"}</button>
              <button type="button" disabled={busy || !draft.body.trim()} onClick={() => { manuallyChosen.current.add("perspective"); setFacts(draft.body); setDraft({ ...draft, id: createPastId(character.id), title: `${draft.title} · 另一种视角`, perspective: "other", witnessName: "", body: "", createdAt: new Date().toISOString() }); }}><RotateCcw size={15} /> 换个视角另写</button></div>
            <label>正文<textarea className="char-past-body-input" rows={10} value={draft.body} onChange={event => patch({ body: event.target.value })} placeholder="从当时的场景写起。无论手写还是 AI 起草，保存前都可以改。" /></label>
            <label>配图<input value={draft.imageUrl?.startsWith("data:") ? "" : draft.imageUrl || ""} onChange={event => patch({ imageUrl: event.target.value })} placeholder="可填图片链接，或选择本机图片" /></label>
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={async event => { const file = event.target.files?.[0]; if (!file) return; try { patch({ imageUrl: await readPastImage(file) }); setError(""); } catch (err) { setError(err instanceof Error ? err.message : "图片读取失败"); } event.target.value = ""; }} />
            <button className="char-past-image-button" type="button" onClick={() => fileRef.current?.click()}><ImagePlus size={15} /> 从本机选图</button>
            {draft.imageUrl && <div className="char-past-image-preview"><img src={draft.imageUrl} alt="过往配图预览" /><button type="button" onClick={() => patch({ imageUrl: undefined })}>移除配图</button></div>}
            <label className="char-past-remember"><input type="checkbox" checked={draft.remember} onChange={event => patch({ remember: event.target.checked })} /> 让 TA 记得这件事 <small>勾选后写入长期记忆，目录每轮可见，正文按话题唤起</small></label>
            {error && <p className="char-past-error" role="alert">{error}</p>}
            <div className="char-past-actions"><button type="button" className="char-past-save" onClick={save} disabled={busy}><Save size={16} /> 保存这段过往</button><button type="button" className="char-past-delete" onClick={remove} disabled={busy}><Trash2 size={16} /> 删除</button></div>
          </div>
        )}
      </div>
    </PageShell>
  );
}
