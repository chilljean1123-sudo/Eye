import { loadCharacters, saveCharacters } from "./character-storage";
import { loadChatMessages, type ChatMessage } from "./chat-storage";
import { isMediaStoreRef, loadMediaBlob } from "./media-cache-storage";

export const CHARACTER_AVATAR_CHANGED_EVENT = "character-avatar-changed";

const AVATAR_REQUEST = /(?:换|改|更换|修改|设置|设成|设为|用|当|作为).{0,16}头像|头像.{0,16}(?:换|改|更换|修改|设置|设成|设为|用|当)/i;
const AVATAR_NEGATION = /(?:不要|别|不许|禁止|暂时不).{0,12}(?:换|改|设置|头像)/;
const USER_AVATAR_ONLY = /(?:我的|我自己的|用户的)头像/;

function isAvatarRequest(text: string): boolean {
    return AVATAR_REQUEST.test(text) && !AVATAR_NEGATION.test(text)
        && (!USER_AVATAR_ONLY.test(text) || /(?:你的|你自己的|TA的|角色的)头像/.test(text));
}

function isUserImage(message: ChatMessage): boolean {
    return message.role === "user" && Boolean(message.mediaUrl) && (
        message.mediaType === "image"
        || (message.mediaType === "media_file" && message.mediaData?.fileType === "image")
    );
}

export function getUserAvatarImages(sessionId: string): ChatMessage[] {
    return loadChatMessages(sessionId).filter(isUserImage).reverse().slice(0, 20);
}

export function getCurrentAvatarRequest(sessionId: string): { text: string; messageId: string } | null {
    const messages = loadChatMessages(sessionId);
    let lastAssistant = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index].role === "assistant" && messages[index].mediaType !== "tool_call") {
            lastAssistant = index;
            break;
        }
    }
    const textMessages = messages.slice(lastAssistant + 1)
        .filter(message => message.role === "user" && !message.mediaType && message.content.trim());
    const userText = textMessages.map(message => message.content.trim()).join("\n");
    if (!isAvatarRequest(userText)) return null;
    return { text: userText, messageId: textMessages[textMessages.length - 1].id };
}

function isVerifiedAvatarRequest(sessionId: string, requestMessageId: string): boolean {
    const messages = loadChatMessages(sessionId);
    const requestIndex = messages.findIndex(message => message.id === requestMessageId && message.role === "user" && !message.mediaType);
    if (requestIndex < 0) return false;
    const laterUserText = messages.slice(requestIndex + 1).some(message => message.role === "user" && !message.mediaType && message.content.trim());
    if (laterUserText) return false;
    let previousAssistant = -1;
    for (let index = requestIndex - 1; index >= 0; index -= 1) {
        if (messages[index].role === "assistant" && messageIsOrdinaryReply(messages[index])) {
            previousAssistant = index;
            break;
        }
    }
    const text = messages.slice(previousAssistant + 1, requestIndex + 1)
        .filter(message => message.role === "user" && !message.mediaType)
        .map(message => message.content.trim()).join("\n");
    return isAvatarRequest(text);
}

function messageIsOrdinaryReply(message: ChatMessage): boolean {
    return message.mediaType !== "tool_call" && message.mediaType !== "tool_result";
}

function compressAvatar(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const objectUrl = URL.createObjectURL(blob);
        const image = new Image();
        image.onload = () => {
            URL.revokeObjectURL(objectUrl);
            try {
                const side = Math.max(image.naturalWidth, image.naturalHeight);
                if (!side) throw new Error("图片尺寸无效");
                const scale = Math.min(1, 640 / side);
                const canvas = document.createElement("canvas");
                canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
                canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
                const ctx = canvas.getContext("2d");
                if (!ctx) throw new Error("无法处理图片");
                ctx.fillStyle = "#fff";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL("image/jpeg", 0.8));
            } catch (error) { reject(error); }
        };
        image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error("无法读取这张图片")); };
        image.src = objectUrl;
    });
}

async function durableAvatarFromMessage(imageRef: string): Promise<string> {
    if (isMediaStoreRef(imageRef)) {
        const stored = await loadMediaBlob(imageRef);
        if (!stored || stored.category !== "image") throw new Error("图片已从本地缓存中移除");
        return compressAvatar(stored.blob);
    }
    if (imageRef.startsWith("data:image/") && !imageRef.startsWith("data:image/svg+xml")) {
        const response = await fetch(imageRef);
        return compressAvatar(await response.blob());
    }
    if (/^https?:\/\//i.test(imageRef)) {
        try {
            const response = await fetch(imageRef);
            if (response.ok) {
                const blob = await response.blob();
                if (blob.type.startsWith("image/") && blob.type !== "image/svg+xml") return await compressAvatar(blob);
            }
        } catch { /* 跨域图片可直接用原地址显示。 */ }
        return imageRef;
    }
    throw new Error("图片地址无效");
}

export async function changeCharacterAvatarFromChat(sessionId: string, characterId: string, imageIndex: number, requestMessageId: string, imageMessageIds: string[]): Promise<string> {
    if (!isVerifiedAvatarRequest(sessionId, requestMessageId)) throw new Error("只有用户在当前轮明确要求换头像时才能执行");
    if (!Number.isInteger(imageIndex) || imageIndex < 1 || imageIndex > imageMessageIds.length) {
        throw new Error(imageMessageIds.length ? `请选择 1 到 ${imageMessageIds.length} 号用户图片` : "当前聊天没有用户发来的图片");
    }
    const image = loadChatMessages(sessionId).find(message => message.id === imageMessageIds[imageIndex - 1] && isUserImage(message));
    if (!image?.mediaUrl) throw new Error("选中的用户图片已不存在");
    const chars = loadCharacters();
    const index = chars.findIndex(char => char.id === characterId);
    if (index < 0) throw new Error("角色不存在");
    const avatar = await durableAvatarFromMessage(image.mediaUrl);
    chars[index] = { ...chars[index], avatar, updatedAt: new Date().toISOString() };
    saveCharacters(chars);
    window.dispatchEvent(new CustomEvent(CHARACTER_AVATAR_CHANGED_EVENT, { detail: { characterId, avatar } }));
    return `已将${chars[index].name}的头像换成当前聊天中用户发送的第 ${imageIndex} 张图片`;
}
