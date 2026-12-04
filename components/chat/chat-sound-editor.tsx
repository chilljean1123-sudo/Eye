"use client";

import { useRef, useState, type CSSProperties } from "react";
import { AudioLines, MessageSquare, PhoneIncoming, PhoneOff, PhoneOutgoing, Play, Send, X, type LucideIcon } from "lucide-react";
import type { ChatSoundConfig, ChatSoundKind } from "@/lib/chat-storage";
import { saveChatAudioToIndexedDB } from "@/lib/chat-asset-storage";

export const SOUND_ITEMS: Array<{ kind: ChatSoundKind; icon: LucideIcon; label: string; desc: string }> = [
    { kind: "newMessage", icon: MessageSquare, label: "新消息音效", desc: "角色发来新消息时播放" },
    { kind: "sendMessage", icon: Send, label: "发送消息音效", desc: "发出消息时播放" },
    { kind: "incomingCall", icon: PhoneIncoming, label: "来电音效", desc: "来电等待接听时循环播放" },
    { kind: "outgoingCall", icon: PhoneOutgoing, label: "致电音效", desc: "呼叫等待接通时循环播放" },
    { kind: "hangup", icon: PhoneOff, label: "挂断音效", desc: "通话结束或挂断时播放" },
];

export function ChatSoundSourceEditor({ config, emptyHint, canPreview, onPatch, onPreview }: {
    config: ChatSoundConfig;
    emptyHint?: string;
    canPreview?: boolean;
    onPatch: (patch: Partial<ChatSoundConfig>) => void;
    onPreview: () => void;
}) {
    const [urlDraft, setUrlDraft] = useState("");
    const fileInputRef = useRef<HTMLInputElement>(null);
    const changeFile = async (file?: File) => {
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) { alert("音频文件过大，请控制在 8MB 以内"); return; }
        try {
            const id = await saveChatAudioToIndexedDB(file);
            onPatch({ sourceType: "file", value: id });
        } catch { alert("音频文件保存失败，请换一个文件重试"); }
    };
    const applyUrl = () => {
        const url = urlDraft.trim();
        if (!url) return;
        if (!/^(https?:\/\/|data:audio)/i.test(url)) { alert("请输入 http(s) 开头的音频链接"); return; }
        onPatch({ sourceType: "url", value: url });
    };
    const hasSource = Boolean(config.value);
    const previewEnabled = canPreview === undefined ? hasSource : canPreview;
    return <>
        <input ref={fileInputRef} type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac" className="hidden" onChange={event => { void changeFile(event.target.files?.[0]); event.target.value = ""; }} />
        <div className="chat-sound-editor-row">
            <button type="button" className="ui-btn ui-btn-outline chat-sound-file-btn" onClick={() => fileInputRef.current?.click()}><AudioLines size={14} /> 选择音频文件</button>
            <span className="chat-sound-source">{config.sourceType === "file" ? "已用音频文件" : config.sourceType === "url" ? "已用音频 URL" : (emptyHint || "未设置音频")}</span>
            <div className="chat-sound-editor-actions">
                <button type="button" className="ui-btn ui-btn-ghost h-8 w-8 p-0" disabled={!previewEnabled} onClick={onPreview} aria-label="试听" title="试听"><Play size={14} /></button>
                {hasSource ? <button type="button" className="ui-btn ui-btn-ghost h-8 w-8 p-0" onClick={() => onPatch({ sourceType: undefined, value: undefined })} aria-label="清除音频" title="清除音频"><X size={14} /></button> : null}
            </div>
        </div>
        <div className="chat-sound-editor-row">
            <span className="chat-sound-or">或</span>
            <input className="ui-input flex-1 h-8 ts-12" placeholder="输入音频 URL（mp3 / wav 等）" value={urlDraft || (config.sourceType === "url" ? config.value || "" : "")} onChange={event => setUrlDraft(event.target.value)} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            <button type="button" className="ui-btn ui-btn-soft-action" onClick={applyUrl}>使用</button>
        </div>
    </>;
}

export function ChatSoundRows({ sounds, onChange, onPreview }: {
    sounds: Record<string, ChatSoundConfig | undefined>;
    onChange: (kind: ChatSoundKind, patch: Partial<ChatSoundConfig>) => void;
    onPreview: (kind: ChatSoundKind) => void;
}) {
    return <div className="menu-group">
        {SOUND_ITEMS.map(({ kind, icon: Icon, label, desc }) => {
            const config = sounds[kind] || {};
            const enabled = config.enabled === true;
            return <div key={kind} className="chat-sound-block">
                <div className="menu-item">
                    <span className="chat-info-icon" style={{ "--icon-color": "var(--c-icon)" } as CSSProperties}><Icon size={20} strokeWidth={1.75} /></span>
                    <div className="menu-label-group"><span className="menu-label">{label}</span><span className="menu-desc">{desc}</span></div>
                    <div className="menu-right"><button type="button" className="ui-btn ui-btn-ghost h-8 w-8 p-0" disabled={!config.value} onClick={() => onPreview(kind)} aria-label="试听"><Play size={14} /></button><input type="checkbox" checked={enabled} onChange={event => onChange(kind, { enabled: event.target.checked })} /></div>
                </div>
                {enabled ? <div className="chat-sound-editor"><ChatSoundSourceEditor config={config} onPatch={patch => onChange(kind, patch)} onPreview={() => onPreview(kind)} />{kind === "newMessage" ? <div className="chat-sound-subtoggles"><label className="chat-sound-subtoggle"><span className="menu-label-group"><span className="menu-label">实时聊天不通知</span><span className="menu-desc">正打开该聊天时不播放新消息音效</span></span><input type="checkbox" checked={config.muteActiveChat === true} onChange={event => onChange(kind, { muteActiveChat: event.target.checked })} /></label><label className="chat-sound-subtoggle"><span className="menu-label-group"><span className="menu-label">多条消息只通知1次</span><span className="menu-desc">同一角色连续消息只播一次</span></span><input type="checkbox" checked={config.notifyOncePerBurst === true} onChange={event => onChange(kind, { notifyOncePerBurst: event.target.checked })} /></label></div> : null}</div> : null}
            </div>;
        })}
    </div>;
}
