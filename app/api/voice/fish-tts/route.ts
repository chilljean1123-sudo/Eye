import { NextResponse } from "next/server";
import { proxyFetch } from "@/lib/proxy-fetch";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
    const input = await request.json().catch(() => ({}));
    const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    const text = typeof input.text === "string" ? input.text.trim() : "";
    const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : "s2.1-pro-free";
    const referenceId = typeof input.referenceId === "string" ? input.referenceId.trim() : "";
    if (!apiKey || !text || text.length > 10_000 || model.length > 80 || referenceId.length > 120) {
        return NextResponse.json({ message: "请检查 Fish Audio 密钥、文字、模型和声音 ID" }, { status: 400 });
    }

    try {
        const response = await proxyFetch("https://api.fish.audio/v1/tts", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
                Accept: "audio/mpeg",
                model,
            },
            body: JSON.stringify({ text, format: "mp3", ...(referenceId ? { reference_id: referenceId } : {}) }),
            signal: AbortSignal.timeout(55_000),
        });
        const contentType = response.headers.get("content-type") || "";
        if (!response.ok || /json|text\/|html/i.test(contentType)) {
            const raw = await response.text().catch(() => "");
            let payload: Record<string, unknown> | null = null;
            try { payload = JSON.parse(raw) as Record<string, unknown>; } catch { /* 非 JSON 错误正文 */ }
            const message = payload && typeof payload.message === "string" ? payload.message : raw.slice(0, 300) || `Fish Audio 语音合成失败 (${response.status})`;
            return NextResponse.json({ message: message.slice(0, 300) }, { status: response.ok || response.status >= 500 ? 502 : response.status });
        }
        const audio = await response.arrayBuffer();
        if (!audio.byteLength) return NextResponse.json({ message: "Fish Audio 未返回音频" }, { status: 502 });
        return new Response(audio, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
    } catch (error) {
        return NextResponse.json({ message: error instanceof Error ? error.message.slice(0, 300) : "语音服务连接失败" }, { status: 502 });
    }
}
