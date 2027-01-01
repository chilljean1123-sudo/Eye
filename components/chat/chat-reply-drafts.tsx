"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw, Sparkles, X } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { Toggle } from "@/components/ui/form";
import type { ChatSession } from "@/lib/chat-storage";
import {
    DEFAULT_REPLY_DIRECTIONS, generateReplyDrafts, loadReplyDraftSettings, saveReplyDraftSettings,
    type ReplyDraft, type ReplyDraftSettings,
} from "@/lib/chat-reply-drafts";

export function ChatReplyDraftSettingsPage({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
    const [settings, setSettings] = useState(() => loadReplyDraftSettings(sessionId));
    const update = (patch: Partial<ReplyDraftSettings>) => setSettings(previous => ({ ...previous, ...patch }));
    return (
        <PageShell title="AI 帮我回复" onBack={onClose} className="absolute inset-0 z-[110] bg-[var(--c-page-body-bg)]">
            <div className="page-menu">
                <div className="menu-group">
                    <div className="menu-item">
                        <span className="menu-label flex-1">启用 AI 帮我回复</span>
                        <Toggle checked={settings.enabled} onChange={enabled => update({ enabled })} />
                    </div>
                    <div className="menu-item">
                        <span className="menu-label flex-1">回复条数</span>
                        <div className="flex gap-2">
                            {([2, 3, 4] as const).map(count => (
                                <button key={count} type="button" aria-pressed={settings.count === count}
                                    className={`ui-btn ${settings.count === count ? "ui-btn-primary" : "ui-btn-ghost"}`}
                                    onClick={() => update({ count })}>{count}</button>
                            ))}
                        </div>
                    </div>
                    <div className="menu-item">
                        <span className="menu-label flex-1">角色回复后自动生成</span>
                        <Toggle checked={settings.auto} onChange={auto => update({ auto })} />
                    </div>
                    <div className="menu-item">
                        <span className="menu-label flex-1">草稿带动作旁白</span>
                        <Toggle checked={settings.narration} onChange={narration => update({ narration })} />
                    </div>
                </div>
                <p className="menu-group-desc">优先使用记忆总结副 API，未配置时使用该会话的聊天 API。</p>
                <div className="menu-group chat-reply-directions">
                    {settings.directions.slice(0, settings.count).map((direction, index) => (
                        <div key={index}>
                            <input aria-label={`方向 ${index + 1}`} className="ui-input" maxLength={24} value={direction.title}
                                onChange={e => update({ directions: settings.directions.map((item, i) => i === index ? { ...item, title: e.target.value } : item) })} />
                            <textarea aria-label={`方向 ${index + 1} 指引`} className="ui-input" rows={3} maxLength={600} value={direction.guidance}
                                onChange={e => update({ directions: settings.directions.map((item, i) => i === index ? { ...item, guidance: e.target.value } : item) })} />
                        </div>
                    ))}
                </div>
                <div className="flex gap-2">
                    <button className="ui-btn ui-btn-ghost" onClick={() => update({ directions: DEFAULT_REPLY_DIRECTIONS })}>恢复默认方向</button>
                    <button className="ui-btn ui-btn-primary" onClick={() => { saveReplyDraftSettings(sessionId, settings); onClose(); }}>完成</button>
                </div>
            </div>
        </PageShell>
    );
}

export function ChatReplyDraftPanel({ session, settings, history, autoKey, manualRequest, disabled, onSend }: {
    session: ChatSession;
    settings: ReplyDraftSettings;
    history: string;
    autoKey: string | null;
    manualRequest: number;
    disabled: boolean;
    onSend: (draft: ReplyDraft) => boolean;
}) {
    const [open, setOpen] = useState(false);
    const [drafts, setDrafts] = useState<Array<ReplyDraft | undefined>>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const request = useRef<AbortController | null>(null);
    const lastAutoKey = useRef<string | null>(autoKey);
    const lastManualRequest = useRef(manualRequest);

    const close = () => {
        request.current?.abort();
        request.current = null;
        setBusy(false);
        setOpen(false);
        setDrafts([]);
        setError("");
    };
    useEffect(() => () => request.current?.abort(), []);

    const generate = async (index?: number) => {
        if (disabled || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        setOpen(true);
        setBusy(true);
        setError("");
        const indices = index === undefined ? Array.from({ length: settings.count }, (_, i) => i) : [index];
        try {
            const replies = await generateReplyDrafts(session, settings, history, indices, controller.signal);
            if (controller.signal.aborted) return;
            setDrafts(previous => {
                if (index === undefined) return replies;
                const next = [...previous];
                next[index] = replies[0];
                return next;
            });
        } catch (cause) {
            if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
        } finally {
            if (request.current === controller) {
                request.current = null;
                setBusy(false);
            }
        }
    };

    useEffect(() => {
        if (disabled) {
            close();
            return;
        }
        if (!autoKey || lastAutoKey.current === autoKey) return;
        lastAutoKey.current = autoKey;
        close();
        if (settings.auto) void generate();
    }, [autoKey, disabled, settings.auto]);

    useEffect(() => {
        if (manualRequest === lastManualRequest.current) return;
        lastManualRequest.current = manualRequest;
        void generate();
    }, [manualRequest]);

    if (!open) return (
        <button type="button" className="chat-reply-draft-launch" disabled={disabled} onClick={() => void generate()}>
            <Sparkles size={15} /> 让 AI 帮我想几种回复
        </button>
    );
    return (
        <section className="chat-reply-draft-panel" aria-label="AI 帮我回复">
            <div className="chat-reply-draft-toolbar">
                <span><Sparkles size={14} /> AI 帮我回复</span>
                <button type="button" disabled={busy} onClick={() => void generate()}><RefreshCw size={14} /> 全部重 Roll</button>
                <button type="button" onClick={close} aria-label="关闭候选回复"><X size={17} /></button>
            </div>
            <div className="chat-reply-draft-list">
                {busy && <p role="status">正在拟写…</p>}
                {error && <p role="alert">{error}</p>}
                {drafts.map((draft, index) => draft && index < settings.count && (
                    <article key={index} className="chat-reply-draft-card">
                        <div className="chat-reply-draft-toolbar">
                            <strong>{settings.directions[index].title}</strong>
                            <button type="button" disabled={busy} onClick={() => void generate(index)} aria-label={`重 Roll ${settings.directions[index].title}`}><RefreshCw size={14} /></button>
                        </div>
                        {draft.narration && <p className="chat-meeting-narration">{draft.narration}</p>}
                        {draft.lines.map((line, i) => <p className="chat-reply-draft-line" key={i}>{line}</p>)}
                        <button type="button" className="ui-btn ui-btn-soft-action" disabled={busy || disabled}
                            onClick={() => { if (onSend(draft)) close(); }}>发送这条</button>
                    </article>
                ))}
            </div>
        </section>
    );
}
