export type DownloadFileOptions = {
    disableNativeShare?: boolean;
    nativeShareOnly?: boolean;
};

type AndroidSaveBridge = {
    saveBase64File?: (fileName: string, base64: string) => boolean;
    saveBase64Media?: (fileName: string, base64: string, kind: string) => boolean;
    beginChunkedFile?: (fileName: string) => string;
    appendChunkedFile?: (token: string, base64: string) => boolean;
    finishChunkedFile?: (token: string) => boolean;
    abortChunkedFile?: (token: string) => void;
};

function androidSaveBridge(): AndroidSaveBridge | null {
    if (typeof window === "undefined") return null;
    return (window as typeof window & { AndroidShell?: AndroidSaveBridge }).AndroidShell ?? null;
}

export function isFloatShell(): boolean {
    return typeof navigator !== "undefined" && /FloatShell\//i.test(navigator.userAgent);
}

async function encodeBase64(blob: Blob): Promise<string> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
}

async function saveThroughAndroid(blob: Blob, filename: string, bridge: AndroidSaveBridge): Promise<void> {
    const isImage = /^image\//i.test(blob.type) || /\.(?:png|jpe?g|webp|gif|heic)$/i.test(filename);
    const isAudio = /^audio\//i.test(blob.type) || /\.(?:mp3|m4a|wav|ogg)$/i.test(filename);
    // The secure bridge limits a single JSON call to 8 MB. Keep the Base64 payload well below it.
    if (blob.size <= 4 * 1024 * 1024) {
        const base64 = await encodeBase64(blob);
        const saved = bridge.saveBase64Media
            ? bridge.saveBase64Media(filename, base64, isImage ? "image" : isAudio ? "audio" : "file")
            : bridge.saveBase64File?.(filename, base64);
        if (saved !== true) throw new Error("手机保存失败，请检查存储空间后重试。");
        return;
    }

    if (!bridge.beginChunkedFile || !bridge.appendChunkedFile || !bridge.finishChunkedFile) {
        throw new Error("当前 APK 不支持大文件导出，请更新 APK 后重试。");
    }
    // Large files are streamed to the public Downloads folder in small chunks so neither
    // WebView's JavaScript bridge nor the JS heap needs to hold the whole Base64 file.
    const token = bridge.beginChunkedFile(filename);
    if (!token) throw new Error("无法在手机下载目录创建文件。");
    let finished = false;
    try {
        for (let offset = 0; offset < blob.size; offset += 256 * 1024) {
            const part = await encodeBase64(blob.slice(offset, offset + 256 * 1024));
            if (!bridge.appendChunkedFile(token, part)) throw new Error("写入手机文件时出错。");
        }
        if (!bridge.finishChunkedFile(token)) throw new Error("手机文件保存未完成。");
        finished = true;
    } finally {
        if (!finished) bridge.abortChunkedFile?.(token);
    }
}

export function isAndroidBrowser(): boolean {
    return typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
}

export function isIOSBrowser(): boolean {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    const platform = navigator.platform || "";
    return /iPad|iPhone|iPod/i.test(ua) || (platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export async function downloadFile(blob: Blob, filename: string, options: DownloadFileOptions = {}): Promise<void> {
    const bridge = androidSaveBridge();
    if (bridge?.saveBase64Media || bridge?.saveBase64File) {
        await saveThroughAndroid(blob, filename, bridge);
        return;
    }
    if (isFloatShell()) throw new Error("APK 文件保存接口未连接，请重新打开应用后重试。");
    const url = URL.createObjectURL(blob);
    const anchorDownload = () => {
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
    };

    const shouldUseNativeShare = options.nativeShareOnly || (!options.disableNativeShare && isIOSBrowser());
    if (shouldUseNativeShare) {
        const file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
        const canNativeShare = typeof navigator !== "undefined"
            && typeof navigator.share === "function"
            && typeof navigator.canShare === "function"
            && navigator.canShare({ files: [file] });
        if (canNativeShare) {
            try {
                await navigator.share({ files: [file] });
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                return;
            } catch (err) {
                // User explicitly dismissed the share sheet → respect it, don't force a download.
                if (err instanceof DOMException && err.name === "AbortError") {
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    return;
                }
                // Any other failure (webview without real file-share support, lost user
                // activation, etc.) is surfaced to the caller on iOS instead of opening
                // the blob URL, which can navigate away from the app.
            }
        }
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        throw new Error("当前浏览器没有成功打开系统分享，请在 Safari 中重试，或导出轻量备份后再试。");
    }

    anchorDownload();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadUrl(url: string, filename: string): Promise<void> {
    let blob: Blob | null = null;

    try {
        const res = await fetch(url);
        if (res.ok) blob = await res.blob();
    } catch { /* CORS or network error — try proxy */ }

    if (!blob && /^https?:\/\//.test(url)) {
        try {
            const res = await fetch("/api/tool-proxy", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ url, method: "GET" }),
            });
            if (res.ok) blob = await res.blob();
        } catch { /* proxy also failed */ }
    }

    if (blob) {
        await downloadFile(blob, filename);
    } else {
        if (isFloatShell()) throw new Error("无法读取文件，未保存到手机。请检查图片或文件地址后重试。");
        const a = document.createElement("a");
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
    }
}
