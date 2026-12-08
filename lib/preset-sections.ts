import type { Prompt } from "./settings-types";
import { getPromptTags, type TagGroupProfile } from "./content-tag-utils";
import { findTagGroupForTags } from "./custom-app-tag-profiles";

export type PresetSection = "online" | "offline" | "phone" | "video" | "group" | "shared" | `app:${string}`;

const CHAT_SCOPE_TAGS = new Set([
    "chat", "group_chat", "text", "voice", "video", "offline", "followup",
    "timed_wake", "user_timed_wake", "idle_wake", "period_care", "spectator",
]);

/** Sections describe the *actual* tag filter used by the assembler; no prompt is copied or retagged here. */
export function getPresetSection(prompt: Prompt, groups: TagGroupProfile[]): PresetSection {
    if (prompt.marker) return "shared";
    const tags = getPromptTags(prompt);
    if (!tags.length || (tags.length === 1 && tags[0] === "chat")) return "shared";

    const otherTag = tags.find(tag => !CHAT_SCOPE_TAGS.has(tag));
    if (otherTag) {
        const group = findTagGroupForTags(groups, tags);
        return `app:${group && group.id !== "chat" && group.id !== "group_chat" ? group.id : otherTag}`;
    }
    if (tags.includes("offline")) return "offline";
    if (tags.includes("video")) return "video";
    if (tags.includes("voice")) return "phone";
    if (tags.includes("group_chat")) return "group";
    if (tags.includes("chat")) return "online";
    return `app:${tags[0]}`;
}

export function getNewPromptScope(section: PresetSection, groups: TagGroupProfile[]): string[] {
    switch (section) {
        case "online": return ["chat", "text"];
        case "offline": return ["chat", "offline"];
        case "phone": return ["chat", "voice"];
        case "video": return ["chat", "video"];
        case "group": return ["group_chat", "text"];
        case "shared": return [];
        default: {
            const id = section.slice(4);
            const group = groups.find(item => item.id === id);
            return group?.minors[0]?.tags ?? [id];
        }
    }
}
