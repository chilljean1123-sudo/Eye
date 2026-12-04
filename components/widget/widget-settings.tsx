"use client";

import { DAILY_AGENDA_UPDATED_EVENT } from "@/lib/daily-agenda";

// 桌面小组件设置面板：开关 + 角色 + 头像 + 排版模板 + 实时预览 + 推送桌面。
//
// 设计要点：
//  · **模板开放整段 HTML+CSS**，不给死板的开关组。理由见 lib/widget/template.ts：
//    渲染本来就经过 WebView，CSS 能做的都能做，没理由拦着。内置模板只是起点示例。
//  · **实时预览是本页的核心**：改一个字、调一个色号，预览立刻变。
//    预览用 iframe + srcDoc 渲染同一份 HTML——与原生离屏渲染走同一套输入，
//    所以「预览里什么样，桌面上就什么样」。
//  · 默认全关。这是角色往你桌面放东西，属于主动性行为，该由用户明确开启。
//
// 挂载方式与 DeviceActionSettings 一致：直接渲染内容，不套 PageShell、不收 onBack。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Toggle } from "@/components/ui/form";
import { loadCharacters } from "@/lib/character-storage";
import { hydrateKvDb } from "@/lib/kv-db";
import { resolveUserIdentity } from "@/lib/settings-storage";
import {
  DEFAULT_WIDGET_TEMPLATE,
  WIDGET_LIMITS,
  WIDGET_PLACEHOLDERS,
  WIDGET_UPDATED_EVENT,
  canGenerateAvatar,
  deleteWidgetProfile,
  deleteWidgetProfileNative,
  injectWidgetCss,
  loadWidgetProfiles,
  pushWidgetProfileHtml,
  requestPinWidgetProfile,
  saveWidgetProfile,
  type WidgetProfile,
  hasWidgetBridge,
  isWidgetPlaced,
  loadWidgetConfig,
  loadWidgetData,
  loadWidgetProfileData,
  generateFreshWidgetData,
  rememberWidgetLine,
  pushWidgetHtml,
  readWidgetDiagnostics,
  renderWidgetHtml,
  requestPinWidget,
  saveWidgetConfig,
  saveWidgetData,
  saveWidgetProfileData,
  type WidgetConfig,
} from "@/lib/widget";
import {
  DEFAULT_FOCUS_WIDGET_STYLE,
  loadFocusWidgetStyle,
  saveFocusWidgetStyle,
  type FocusWidgetStyle,
} from "@/lib/widget/focus-style";
import {
  focusWidgetPin as shellFocusWidgetPin,
  focusWidgetUpdate as shellFocusWidgetUpdate,
} from "@/lib/device-action/bridge";

const EMPTY_PREVIEW_TEXT = "还没有留下话";

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** #RRGGBB + 不透明度百分比 → rgba() 预览用 */
function hexWithAlpha(hex: string, alphaPct: number): string {
  const h = (hex || "#000000").replace("#", "");
  const r = parseInt(h.slice(0, 2), 16) || 0;
  const g = parseInt(h.slice(2, 4), 16) || 0;
  const b = parseInt(h.slice(4, 6), 16) || 0;
  const a = Math.max(0, Math.min(100, Math.round(alphaPct))) / 100;
  return `rgba(${r},${g},${b},${a.toFixed(2)})`;
}

/** 原生桥先受理 HTML，PNG 会异步生成；等新图落盘后再打开系统添加窗口。 */
async function waitForNewWidgetImage(previousPngAt: number, startedAt: number): Promise<void> {
  if (!readWidgetDiagnostics()) return; // 旧壳没有诊断接口，仍可使用已提交的 HTML。
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const state = readWidgetDiagnostics();
    if (state && state.renderAt >= startedAt && !state.rendering) {
      if (!state.renderOk) throw new Error(state.renderError || "安卓桌面组件渲染失败");
      if (state.pngExists && state.pngAt > previousPngAt) return;
    }
    await new Promise<void>(resolve => setTimeout(resolve, 250));
  }
  throw new Error("新留言已生成，但桌面图片尚未渲染完成；请稍后重试添加组件");
}

export function WidgetSettings({ onNotice }: { onNotice?: (msg: string) => void }) {
  const [config, setConfig] = useState<WidgetConfig>(() => loadWidgetConfig());
  const [templateDraft, setTemplateDraft] = useState(() => {
    const current = loadWidgetConfig();
    return current.useCustomTemplate && current.customTemplate ? current.customTemplate : DEFAULT_WIDGET_TEMPLATE;
  });
  const [templateExpanded, setTemplateExpanded] = useState(false);
  const [placed, setPlaced] = useState(() => isWidgetPlaced());
  // 预览要跟着「内容版本」重算：角色刚留了新话时，预览也该变
  const [dataVersion, setDataVersion] = useState(0);
  /** 诊断结果（逐行）。null = 还没点过「检查」。 */
  const [diagnosis, setDiagnosis] = useState<string[] | null>(null);
  const [profiles, setProfiles] = useState<WidgetProfile[]>(() => loadWidgetProfiles());
  const [profileDraft, setProfileDraft] = useState<WidgetProfile | null>(null);
  /** 专注倒计时小组件的样式（独立卡，随改随预览，保存才推送壳侧） */
  const [focusStyle, setFocusStyle] = useState<FocusWidgetStyle>(() => loadFocusWidgetStyle());
  const [generating, setGenerating] = useState(false);
  const creatingRef = useRef(false);

  const [characters, setCharacters] = useState(() => loadCharacters().map(c => ({ id: c.id, name: c.name, avatar: c.avatar ?? "" })));
  const selectedCharacterId = characters.some(c => c.id === config.characterId)
    ? config.characterId
    : characters[0]?.id || "";

  const refresh = useCallback(() => {
    setCharacters(loadCharacters().map(c => ({ id: c.id, name: c.name, avatar: c.avatar ?? "" })));
    setConfig(loadWidgetConfig());
    setPlaced(isWidgetPlaced());
    setProfiles(loadWidgetProfiles());
    setDataVersion(v => v + 1);
  }, []);

  useEffect(() => {
    let active = true;
    void hydrateKvDb().then(() => { if (active) refresh(); });
    return () => { active = false; };
  }, [refresh]);

  useEffect(() => {
    const onChange = () => refresh();
    window.addEventListener(WIDGET_UPDATED_EVENT, onChange);
    window.addEventListener(DAILY_AGENDA_UPDATED_EVENT, onChange);
    const onVisible = () => { if (document.visibilityState === "visible") { setPlaced(isWidgetPlaced()); refresh(); } };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(WIDGET_UPDATED_EVENT, onChange);
      window.removeEventListener(DAILY_AGENDA_UPDATED_EVENT, onChange);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const update = useCallback((patch: Partial<WidgetConfig>) => {
    // 持久化必须在 React 状态更新器之外完成；事件监听器会同步读取这份配置。
    const next = { ...loadWidgetConfig(), ...patch };
    saveWidgetConfig(next);
    setConfig(next);
  }, []);

  useEffect(() => {
    if (selectedCharacterId && config.characterId !== selectedCharacterId) {
      update({ characterId: selectedCharacterId });
    }
  }, [selectedCharacterId, config.characterId, update]);

  const activeCharacterName = characters.find(c => c.id === selectedCharacterId)?.name ?? "角色";
  const activeCharacterAvatar = characters.find(c => c.id === selectedCharacterId)?.avatar ?? "";

  /**
   * 预览 HTML。
   *
   * 用「真实数据优先、没有就用示例」：用户已经让角色留过话时看到的就是真的那一条，
   * 还没留过则显示示例，免得预览区一片空白让人以为坏了。
   */
  const previewHtml = useMemo(() => {
    void dataVersion; // 依赖它：数据变了要重算
    const real = generating ? null : loadWidgetData(selectedCharacterId);
    // 头像优先级：已有头像 > 角色卡头像。
    // 没开「生成状态头像」、也从没生成过时，以前一律空着 → 预览只剩首字，
    // 跟角色卡里设的头像对不上（用户实报「头像不同步」）。
    const data = real && real.characterId === selectedCharacterId
      ? { ...real, avatar: real.avatar || activeCharacterAvatar }
      : {
        characterId: selectedCharacterId,
        text: generating ? "正在请角色写一句话…" : EMPTY_PREVIEW_TEXT,
        status: "",
        avatar: activeCharacterAvatar,
        updatedAt: new Date().toISOString(),
        source: "manual" as const,
      };
    return renderWidgetHtml(templateDraft, data, activeCharacterName, "你");
  }, [templateDraft, selectedCharacterId, activeCharacterName, activeCharacterAvatar, dataVersion, generating]);

  const saveTemplate = useCallback(() => {
    update({ useCustomTemplate: true, customTemplate: templateDraft });
    onNotice?.("模板已保存");
  }, [templateDraft, update, onNotice]);

  const resetTemplate = useCallback(() => {
    setTemplateDraft(DEFAULT_WIDGET_TEMPLATE);
    update({ useCustomTemplate: false, customTemplate: "" });
    onNotice?.("已恢复内置模板");
  }, [update, onNotice]);

  /** 把当前预览推到原生，立刻画到桌面上。 */
  const pushToNative = useCallback(() => {
    if (!hasWidgetBridge()) {
      onNotice?.("当前 App 版本不支持桌面小组件，需要更新安卓壳");
      return;
    }
    if (!loadWidgetData(selectedCharacterId)) {
      onNotice?.("还没有角色留言，请先让角色写一句");
      return;
    }
    const ok = pushWidgetHtml(previewHtml, {
      widthDp: config.widthDp,
      heightDp: config.heightDp,
      scale: config.scale,
    });
    onNotice?.(ok ? "已推送到桌面" : "推送失败，请检查壳版本");
  }, [previewHtml, selectedCharacterId, config.widthDp, config.heightDp, config.scale, onNotice]);

  /** 先获得当前角色的新留言并交给安卓壳，成功后才请求创建系统组件。 */
  const writeFreshDefault = useCallback(async (pin: boolean) => {
    if (creatingRef.current) return;
    if (!selectedCharacterId) { onNotice?.("请先选择角色"); return; }
    if (!hasWidgetBridge()) { onNotice?.("当前 App 版本不支持桌面小组件，需要更新安卓壳"); return; }
    if (loadWidgetConfig().characterId !== selectedCharacterId) update({ characterId: selectedCharacterId });
    creatingRef.current = true;
    setGenerating(true);
    onNotice?.("正在请角色写一句新留言…");
    try {
      const data = await generateFreshWidgetData(selectedCharacterId);
      const character = loadCharacters().find(item => item.id === selectedCharacterId);
      const current = loadWidgetConfig();
      const html = renderWidgetHtml(
        current.useCustomTemplate ? current.customTemplate : "",
        data,
        character?.name || "角色",
        resolveUserIdentity(selectedCharacterId)?.name || "你",
      );
      const previousPngAt = readWidgetDiagnostics()?.pngAt ?? 0;
      const startedAt = Date.now();
      const pushed = pushWidgetHtml(html, { widthDp: current.widthDp, heightDp: current.heightDp, scale: current.scale });
      if (!pushed) throw new Error("新留言未能推送到安卓桌面，请检查组件桥后重试");
      saveWidgetData(data);
      rememberWidgetLine(data);
      setDataVersion(v => v + 1);
      if (pin) {
        await waitForNewWidgetImage(previousPngAt, startedAt);
        const accepted = requestPinWidget();
        onNotice?.(accepted
          ? "新留言已生成，已请求系统添加桌面组件"
          : "新留言已生成；当前启动器未弹出添加窗口，可从系统桌面手动添加组件");
      } else {
        onNotice?.("角色的新留言已更新到桌面");
      }
    } catch (error) {
      onNotice?.(error instanceof Error ? error.message : "生成桌面留言失败，请重试");
    } finally {
      creatingRef.current = false;
      setGenerating(false);
    }
  }, [selectedCharacterId, update, onNotice]);

  /** 保存专注组件样式并推到壳侧（styleOnly：不动正在运行的会话状态）。 */
  const saveFocusStyleAndPush = useCallback(() => {
    saveFocusWidgetStyle(focusStyle);
    const r = shellFocusWidgetUpdate(JSON.stringify({ styleOnly: true, style: focusStyle }));
    onNotice?.(r.ok ? "样式已保存并推送到桌面" : (r.reason || "推送失败，请检查壳版本"));
  }, [focusStyle, onNotice]);

  const resetFocusStyle = useCallback(() => {
    setFocusStyle({ ...DEFAULT_FOCUS_WIDGET_STYLE });
    saveFocusWidgetStyle(DEFAULT_FOCUS_WIDGET_STYLE);
    onNotice?.("已恢复默认样式，记得点「保存并推送桌面」");
  }, [onNotice]);

  const pinFocusWidget = useCallback(() => {
    const r = shellFocusWidgetPin();
    onNotice?.(r.ok ? "已请求系统添加专注组件" : (r.reason || "当前启动器不支持从应用内添加，请在桌面长按手动添加"));
  }, [onNotice]);

  const createProfile = useCallback(() => {
    const now = new Date().toISOString();
    const profile: WidgetProfile = {
      id: "widget-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
      name: "自定义小组件 " + (profiles.length + 1),
      characterId: selectedCharacterId,
      template: templateDraft || DEFAULT_WIDGET_TEMPLATE,
      customCss: "",
      widthDp: config.widthDp,
      heightDp: config.heightDp,
      scale: config.scale,
      createdAt: now,
      updatedAt: now,
    };
    setProfileDraft(profile);
    onNotice?.("已创建独立配置。可以分别选择角色、编辑 HTML/CSS，再添加到真实桌面。");
  }, [profiles.length, config, selectedCharacterId, templateDraft, onNotice]);

  const profilePreviewHtml = useMemo(() => {
    if (!profileDraft) return "";
    const character = characters.find(item => item.id === profileDraft.characterId);
    const actual = loadWidgetProfileData(profileDraft.id);
    const data = actual ?? {
      characterId: profileDraft.characterId,
      text: EMPTY_PREVIEW_TEXT,
      status: "",
      avatar: character?.avatar ?? "",
      updatedAt: new Date().toISOString(),
      source: "manual" as const,
    };
    return injectWidgetCss(
      renderWidgetHtml(profileDraft.template || DEFAULT_WIDGET_TEMPLATE, data, character?.name ?? "角色", "你"),
      profileDraft.customCss,
    );
  }, [profileDraft, characters, dataVersion]);

  const patchProfileDraft = (patch: Partial<WidgetProfile>) => {
    setProfileDraft(current => current ? { ...current, ...patch } : current);
  };

  const persistProfileDraft = () => {
    if (!profileDraft) return;
    saveWidgetProfile(profileDraft);
    setProfiles(loadWidgetProfiles());
    onNotice?.("已保存「" + profileDraft.name + "」配置。");
  };

  const pushProfileDraft = () => {
    if (!profileDraft) return;
    if (!loadWidgetProfileData(profileDraft.id)) {
      onNotice?.("该独立组件还没有留言，请先添加到桌面并生成第一句");
      return;
    }
    saveWidgetProfile(profileDraft);
    setProfiles(loadWidgetProfiles());
    if (!hasWidgetBridge()) { onNotice?.("当前 App 版本没有桌面小组件桥，请安装新版 APK。"); return; }
    const ok = pushWidgetProfileHtml(profileDraft.id, profilePreviewHtml, {
      widthDp: profileDraft.widthDp, heightDp: profileDraft.heightDp, scale: profileDraft.scale,
    });
    onNotice?.(ok ? "已提交该配置的原生渲染。添加前请确认桌面诊断显示渲染成功。" : "当前 APK 尚不支持独立小组件配置，需要更新安卓壳。");
  };

  const placeProfileDraft = async () => {
    if (!profileDraft || creatingRef.current) return;
    if (!hasWidgetBridge()) { onNotice?.("当前 App 版本没有桌面小组件桥，请安装新版 APK。"); return; }
    if (!profileDraft.characterId) { onNotice?.("请先选择角色"); return; }
    creatingRef.current = true;
    setGenerating(true);
    onNotice?.("正在请角色为新组件写一句话…");

    try {
      // 新实例先拿到专属留言，再保存配置；不能先用该角色备份的旧内容渲染。
      const data = await generateFreshWidgetData(profileDraft.characterId);
      const now = new Date().toISOString();
      const instanceProfile: WidgetProfile = {
        ...profileDraft,
        id: "widget-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
        name: (profileDraft.name.trim() || "桌面实例") + " · 实例 " + (profiles.length + 1),
        createdAt: now,
        updatedAt: now,
      };
      const character = loadCharacters().find(item => item.id === data.characterId);
      const html = injectWidgetCss(
        renderWidgetHtml(instanceProfile.template, data, character?.name || "角色", resolveUserIdentity(data.characterId)?.name || "你"),
        instanceProfile.customCss,
      );
      const pushed = pushWidgetProfileHtml(instanceProfile.id, html, {
        widthDp: instanceProfile.widthDp, heightDp: instanceProfile.heightDp, scale: instanceProfile.scale,
      });
      if (!pushed) throw new Error("新留言未能推送到安卓桌面，请检查组件桥后重试");
      saveWidgetProfileData(instanceProfile.id, data);
      saveWidgetProfile(instanceProfile);
      rememberWidgetLine(data);
      setProfiles(loadWidgetProfiles());
      const accepted = requestPinWidgetProfile(instanceProfile.id);
      if (accepted) setProfileDraft(instanceProfile);
      onNotice?.(accepted
        ? "新留言已生成，已请求系统添加「" + instanceProfile.name + "」"
        : "新留言已生成；当前启动器未弹出添加窗口，可从系统桌面手动添加组件");
    } catch (error) {
      onNotice?.(error instanceof Error ? error.message : "生成独立组件留言失败，请重试");
    } finally {
      creatingRef.current = false;
      setGenerating(false);
    }
  };

  const removeProfileDraft = () => {
    if (!profileDraft) return;
    const removed = deleteWidgetProfileNative(profileDraft.id);
    deleteWidgetProfile(profileDraft.id);
    setProfiles(loadWidgetProfiles());
    setProfileDraft(null);
    onNotice?.(removed ? "已删除配置；关联的桌面实例已恢复为默认小组件。" : "已删除本地配置。旧 APK 里的桌面实例无法按配置清理，更新新版 APK 后即可管理独立实例。");
  };

  const bridgeOk = hasWidgetBridge();
  const previewWidth = clampInt(config.widthDp, WIDGET_LIMITS.widthDp.min, WIDGET_LIMITS.widthDp.max);
  const previewHeight = clampInt(config.heightDp, WIDGET_LIMITS.heightDp.min, WIDGET_LIMITS.heightDp.max);

  /**
   * 逐段检查小组件链路，把每一步的真实状态列出来。
   *
   * 为什么要它：桌面上只显示应用图标时，网页侧和原生侧**各自看起来都正常**——
   * 预览是 iframe 自己画的（走不到原生），而原生渲染失败原来是静默的。
   * 两边都「正常」、只有桌面不对，用户和我们都没有依据可判断，只能猜。
   *
   * 分两段：
   *   ① 网页侧（旧壳也能查）：桥在不在、总开关开没开、桌面上放没放、这次推送受不受理；
   *   ② 原生侧（需要新壳）：HTML 收到没、PNG 落盘没、最后一次渲染成败与原因。
   */
  const runDiagnosis = useCallback(() => {
    const lines: string[] = [];
    const bridgeOk = hasWidgetBridge();
    lines.push(bridgeOk ? "✓ 壳提供了小组件桥" : "✗ 当前 App 版本没有小组件桥（需要更新安卓壳）");
    const cfg = loadWidgetConfig();
    lines.push(cfg.enabled
      ? "✓ 总开关已打开"
      : "✗ 总开关关着——网页不会推任何内容给桌面，桌面只能显示应用图标");
    if (bridgeOk) {
      lines.push(isWidgetPlaced() ? "✓ 桌面上已有小组件实例" : "✗ 桌面上还没放小组件");
    }
    // 刻意**不**在这里推一次 HTML。
    // 诊断一旦顺手触发渲染，就会自己把状态变成「正在渲染」——看到的永远是
    // 「正在渲染」而不是结论；而且每点一次就堆一个离屏 WebView，越点越卡。
    // 要重推请用旁边的「推送到桌面」，两件事分开做。
    const diag = readWidgetDiagnostics();
    lines.push("");
    if (!diag) {
      lines.push("原生侧详情需要新壳才有——现在只能判断上面这几项。");
      lines.push("更新安卓壳后，这里会显示 PNG 是否落盘、渲染成败与原因。");
    } else {
      lines.push(diag.hasHtml ? `✓ 壳已收到 HTML（${diag.htmlChars} 字）` : "✗ 壳手里没有 HTML");
      lines.push(diag.pngExists
        ? `✓ PNG 已落盘（约 ${Math.max(1, Math.round(diag.pngBytes / 1024))} KB）`
        : "✗ PNG 还没落盘——桌面只能显示应用图标");
      if (diag.rendering) lines.push("… 正在渲染");
      else if (diag.renderAt <= 0) lines.push("… 还没渲染过");
      else if (diag.renderOk) lines.push("✓ 上一次渲染成功");
      else lines.push(`✗ 上一次渲染失败：${diag.renderError || "原生没有记录原因"}`);
    }
    setDiagnosis(lines);
  }, [previewHtml]);

  return (
    <div className="widget-settings">
      {/* ── 实时预览 ── */}
      <div className="ws-preview-card">
        <div className="ws-preview-head">
          <b>桌面预览</b>
          <span>{previewWidth} × {previewHeight} dp</span>
        </div>
        <div className="ws-preview-stage">
          {/* 用 iframe 而不是 dangerouslySetInnerHTML：
              模板是用户可自由编辑的 HTML，塞进主文档会污染全局样式，
              而且一旦里面带 <style> 就会影响整个设置页。 */}
          {/* key 用渲染结果本身：内容一变就强制重建 iframe。
              只更新 srcDoc 属性时，浏览器有时会沿用旧的内部文档、看上去「改了没反应」。 */}
          <iframe
            key={previewHtml}
            title="小组件预览"
            className="ws-preview-frame"
            srcDoc={previewHtml}
            sandbox=""
            style={{ width: `${previewWidth}px`, height: `${previewHeight}px` }}
          />
        </div>
        <div className="ws-preview-actions">
          <button type="button" className="ws-btn ghost" onClick={() => { void writeFreshDefault(false); }} disabled={!selectedCharacterId || !config.enabled || generating}>
            {generating ? "正在生成…" : "让角色写一句"}
          </button>
          <button type="button" className="ws-btn" onClick={pushToNative} disabled={generating || !config.enabled}>
            同步现有内容
          </button>
        </div>
        {/* 桌面不对时，用户和我们都得有个依据——别让人只能看着图标干着急。 */}
        <div className="ws-preview-actions">
          <button type="button" className="ws-btn ghost" onClick={runDiagnosis}>
            检查桌面为什么不对
          </button>
        </div>
        {diagnosis ? (
          <div className="ws-diagnosis">
            {diagnosis.map((line, index) => (
              <p
                key={index}
                className={line.startsWith("✓") ? "is-ok" : line.startsWith("✗") ? "is-bad" : "is-plain"}
              >{line || "\u00a0"}</p>
            ))}
          </div>
        ) : null}
      </div>

      {/* ── 开关与角色 ── */}
      <div className="ws-card">
        <div className="ws-row">
          <div className="ws-row-text">
            <b>开启桌面小组件</b>
            <p>角色可以在你手机桌面上留一句话，不打开 App 也能看见</p>
          </div>
          <Toggle checked={config.enabled} onChange={v => update({ enabled: v })} />
        </div>

        {config.enabled ? (
          <>
            <label className="ws-field">
              显示哪个角色
              <select value={selectedCharacterId} onChange={e => update({ characterId: e.target.value })}>
                {characters.length === 0 ? <option value="">还没有角色</option> : null}
                {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>

            {!bridgeOk ? (
              <p className="ws-warn">当前 App 版本不支持桌面小组件——需要更新安卓壳。</p>
            ) : (
              <div className="ws-inline-row">
                <span>{placed ? "桌面已有实例，可再添加一个同款小组件" : "还没有放到桌面上"}</span>
                <button type="button" className="ws-link" onClick={() => { void writeFreshDefault(true); }} disabled={generating || !selectedCharacterId}>
                  {generating ? "正在写新留言…" : placed ? "再添加默认组件" : "创建桌面实例"}
                </button>
              </div>
            )}
            <p className="ws-hint">创建前会先请当前角色写一句新留言，不会直接套用备份里的旧句子。</p>
          </>
        ) : null}
      </div>

      {config.enabled ? (
        <>
          {/* ── 尺寸 ── */}
          <div className="ws-card">
            <span className="ws-card-title">尺寸</span>
            <div className="ws-grid2">
              <label className="ws-field">
                宽（dp）
                <input type="number" min={WIDGET_LIMITS.widthDp.min} max={WIDGET_LIMITS.widthDp.max}
                  value={config.widthDp}
                  onChange={e => update({ widthDp: clampInt(Number(e.target.value) || config.widthDp, WIDGET_LIMITS.widthDp.min, WIDGET_LIMITS.widthDp.max) })} />
              </label>
              <label className="ws-field">
                高（dp）
                <input type="number" min={WIDGET_LIMITS.heightDp.min} max={WIDGET_LIMITS.heightDp.max}
                  value={config.heightDp}
                  onChange={e => update({ heightDp: clampInt(Number(e.target.value) || config.heightDp, WIDGET_LIMITS.heightDp.min, WIDGET_LIMITS.heightDp.max) })} />
              </label>
            </div>
            <label className="ws-field">
              清晰度
              <select value={config.scale} onChange={e => update({ scale: Number(e.target.value) })}>
                <option value={1}>省空间（图更小）</option>
                <option value={2}>标准</option>
                <option value={3}>清晰（图更大）</option>
              </select>
            </label>
            <p className="ws-hint">尺寸只是申请的空间，桌面上实际显示多大由系统按图标格数决定，超出部分会被裁掉。</p>
          </div>

          {/* ── 模板 ── */}
          <div className="ws-card">
            <div className="ws-card-head">
              <span className="ws-card-title">排版模板</span>
              <button type="button" className="ws-link" onClick={() => setTemplateExpanded(v => !v)}>
                {templateExpanded ? "收起" : "编辑"}
              </button>
            </div>
            <p className="ws-hint">
              这里可以写任意 HTML 和 CSS——渐变、圆角、阴影、字体、透明度、对齐都能用。
              桌面上显示什么，就是这段代码渲染出来的样子。日程占位符读取所选角色在 Eye「日程」里的当前时段和下一段安排。小手机运行且调度可用时会刷新；应用完全退出后不保证实时后台更新。
            </p>

            {templateExpanded ? (
              <>
                <textarea
                  className="ws-template"
                  spellCheck={false}
                  value={templateDraft}
                  onChange={e => setTemplateDraft(e.target.value)}
                  rows={16}
                  aria-label="小组件 HTML 模板"
                />
                <div className="ws-template-actions">
                  <button type="button" className="ws-btn ghost" onClick={resetTemplate}>恢复内置模板</button>
                  <button type="button" className="ws-btn" onClick={saveTemplate}>保存模板</button>
                </div>
              </>
            ) : null}

            <details className="ws-more">
              <summary>可用的占位符</summary>
              <div className="ws-placeholders">
                {WIDGET_PLACEHOLDERS.map(item => (
                  <div className="ws-placeholder-row" key={item.token}>
                    <code>{item.token}</code>
                    <span>{item.desc}</span>
                  </div>
                ))}
                <div className="ws-placeholder-row">
                  <code>{"{{avatarInner}}"}</code>
                  <span>已拼好的头像块（有图放图，没图放首字）</span>
                </div>
                <div className="ws-placeholder-row">
                  <code>{"{{statusChip}}"}</code>
                  <span>已拼好的状态胶囊（没状态时是空串）</span>
                </div>
              </div>
            </details>
          </div>

          {/* ── 状态头像 ── */}
          <div className="ws-card">
            <div className="ws-row">
              <div className="ws-row-text">
                <b>让角色生成状态头像</b>
                <p>每次留话时配一张图，而不是用角色卡里的头像</p>
              </div>
              <Toggle checked={config.useGeneratedAvatar} onChange={v => update({ useGeneratedAvatar: v })} />
            </div>
            {config.useGeneratedAvatar && !canGenerateAvatar() ? (
              <p className="ws-warn">你还没有配置图像生成 API——头像会自动降级成「角色名首字 + 底色」。在「设置 → 图像生成 API」里配置。</p>
            ) : null}
            <p className="ws-hint">
              生图比换句话慢很多，失败时静默沿用上一张，不会影响留话。
              没配生图或生成失败时，头像用角色名首字加一个稳定底色，每个角色颜色不同。
            </p>
          </div>

          {/* ── 主动生成 ── */}
          <div className="ws-card">
            <div className="ws-row">
              <div className="ws-row-text">
                <b>让角色自己换</b>
                <p>没跟你说话时，也会隔段时间在桌面上换一句</p>
              </div>
              <Toggle checked={config.autoEnabled} onChange={v => update({ autoEnabled: v })} />
            </div>
            {config.autoEnabled ? (
              <label className="ws-field">
                多久换一次（小时）
                {/* 自己填，不再给死档位：1~168 小时（一周）之间任意整数 */}
                <input
                  type="number"
                  inputMode="numeric"
                  min={WIDGET_LIMITS.autoIntervalHours.min}
                  max={WIDGET_LIMITS.autoIntervalHours.max}
                  value={config.autoIntervalHours}
                  onChange={e => update({
                    autoIntervalHours: clampInt(
                      Number(e.target.value) || config.autoIntervalHours,
                      WIDGET_LIMITS.autoIntervalHours.min,
                      WIDGET_LIMITS.autoIntervalHours.max,
                    ),
                  })}
                />
              </label>
            ) : null}
            <p className="ws-hint">
              自动生成会在小手机打开或后台保活时触发，错过的时间点不会补。
              首次创建会立即使用「桌面小组件」绑定的 API 生成一次；未单独绑定时沿用该角色的聊天 API。此后自动换话按这里的间隔执行。
            </p>
          </div>

          {/* ── 角色工具 ── */}
          <div className="ws-card">
            <span className="ws-card-title">让角色也能主动留话</span>
            <p className="ws-hint">
              开启后角色会多一个「在桌面留句话」的动作。开关在
              「设置 → 聊天工具箱 → 内置能力」里——那是所有角色能力的总闸，
              这里不重复造一份，免得两处不一致。
            </p>
          </div>
        </>
      ) : null}

      {/* ── 专注倒计时（独立小组件）── */}
      <div className="ws-card">
        <div className="ws-card-head">
          <span className="ws-card-title">⏳ 专注倒计时（独立小组件）</span>
        </div>
        <p className="ws-hint">
          专注 / 锁机会话的秒级倒计时卡（原生 Chronometer 走表，改时间无效），
          与上面的角色留言卡互相独立。样式随改随预览，点保存才落到桌面。
        </p>

        {/* 实时预览：与原生 RemoteViews 渲染同一份输入（背景色+不透明度/文字色/次要色/圆角/行开关） */}
        <div style={{ display: "flex", justifyContent: "center", padding: "6px 0 14px" }}>
          <div
            style={{
              width: 250,
              padding: 16,
              borderRadius: focusStyle.radius,
              background: hexWithAlpha(focusStyle.bg, focusStyle.bgAlpha),
              border: "1px solid rgba(128,128,128,.18)",
            }}
          >
            <div style={{ color: hexWithAlpha(focusStyle.textColor, focusStyle.dimAlpha), fontSize: 11, letterSpacing: 2 }}>专注 · FOCUS</div>
            <div style={{ color: focusStyle.textColor, fontSize: 34, fontFamily: "monospace", marginTop: 4 }}>25:00</div>
            <div style={{ height: 5, borderRadius: 3, background: hexWithAlpha(focusStyle.textColor, 14), marginTop: 10, overflow: "hidden" }}>
              <div style={{ width: "38%", height: "100%", borderRadius: 3, background: "linear-gradient(90deg,#7C8CFF,#5EEAD4)" }} />
            </div>
            {focusStyle.showTask ? (
              <div style={{ color: focusStyle.textColor, fontSize: 12, marginTop: 12, opacity: 0.92 }}>背 20 个单词 · 第 2/4 组</div>
            ) : null}
            {focusStyle.showTa ? (
              <div style={{ color: hexWithAlpha(focusStyle.textColor, focusStyle.dimAlpha), fontSize: 11, marginTop: 6 }}>Alex · 陪你把这段时间走完</div>
            ) : null}
          </div>
        </div>

        <div className="ws-grid2">
          <label className="ws-field">
            背景色
            <input type="color" value={focusStyle.bg} onChange={e => setFocusStyle(s => ({ ...s, bg: e.target.value }))} />
          </label>
          <label className="ws-field">
            背景不透明度 {focusStyle.bgAlpha}%
            <input type="range" min={0} max={100} value={focusStyle.bgAlpha} onChange={e => setFocusStyle(s => ({ ...s, bgAlpha: Number(e.target.value) }))} />
          </label>
          <label className="ws-field">
            文字色
            <input type="color" value={focusStyle.textColor} onChange={e => setFocusStyle(s => ({ ...s, textColor: e.target.value }))} />
          </label>
          <label className="ws-field">
            次要文字 {focusStyle.dimAlpha}%
            <input type="range" min={0} max={100} value={focusStyle.dimAlpha} onChange={e => setFocusStyle(s => ({ ...s, dimAlpha: Number(e.target.value) }))} />
          </label>
          <label className="ws-field">
            圆角
            <select value={focusStyle.radius} onChange={e => setFocusStyle(s => ({ ...s, radius: Number(e.target.value) }))}>
              <option value={8}>小（8dp）</option>
              <option value={16}>中（16dp）</option>
              <option value={24}>大（24dp）</option>
            </select>
          </label>
        </div>

        <div className="ws-row">
          <div className="ws-row-text">
            <b>显示任务行</b>
            <p>当前专注任务（没填任务时显示占位语）</p>
          </div>
          <Toggle checked={focusStyle.showTask} onChange={v => setFocusStyle(s => ({ ...s, showTask: v }))} />
        </div>
        <div className="ws-row">
          <div className="ws-row-text">
            <b>显示 TA 行</b>
            <p>陪伴角色名与那句鼓励语</p>
          </div>
          <Toggle checked={focusStyle.showTa} onChange={v => setFocusStyle(s => ({ ...s, showTa: v }))} />
        </div>

        <p className="ws-hint">进度条颜色跟随内置配色；会话运行中保存样式不影响正在走的倒计时。</p>
        <div className="ws-template-actions">
          <button type="button" className="ws-btn ghost" onClick={resetFocusStyle}>恢复默认</button>
          <button type="button" className="ws-btn" onClick={saveFocusStyleAndPush}>保存并推送桌面</button>
        </div>
        <div className="ws-inline-row">
          <span>还没有放到桌面上？</span>
          <button type="button" className="ws-link" onClick={pinFocusWidget}>添加专注组件到桌面</button>
        </div>
      </div>

    </div>
  );
}
