import { NextResponse } from "next/server";
import { proxyFetch } from "@/lib/proxy-fetch";

export const runtime = "nodejs";
export const maxDuration = 25;

type FishVoice = { _id?: unknown; title?: unknown; state?: unknown; created_at?: unknown };

export async function POST(request: Request) {
    const input = await request.json().catch(() => ({}));
    const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    const pageNumber = Number(input.pageNumber ?? 1);
    if (!apiKey) return NextResponse.json({ message: "请先填写 Fish Audio API Key" }, { status: 400 });
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 100) {
        return NextResponse.json({ message: "页码无效" }, { status: 400 });
    }

    try {
        const url = new URL("https://api.fish.audio/model");
        url.searchParams.set("self", "true");
        url.searchParams.set("page_size", "50");
        url.searchParams.set("page_number", String(pageNumber));
        url.searchParams.set("sort_by", "created_at");
        const response = await proxyFetch(url.toString(), {
            headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
            signal: AbortSignal.timeout(20_000),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
            const message = payload && typeof payload === "object" && "message" in payload ? String(payload.message) : `Fish Audio 声音库请求失败 (${response.status})`;
            return NextResponse.json({ message: message.slice(0, 300) }, { status: response.status >= 500 ? 502 : response.status });
        }
        if (!payload || typeof payload !== "object" || !Array.isArray(payload.items)) {
            return NextResponse.json({ message: "Fish Audio 声音库返回格式异常" }, { status: 502 });
        }
        const voices = (payload.items as FishVoice[]).flatMap(item => {
            if (typeof item?._id !== "string" || !item._id.trim()) return [];
            const name = typeof item.title === "string" && item.title.trim() ? item.title.trim() : item._id;
            return [{ id: item._id, name, state: typeof item.state === "string" ? item.state : "" }];
        });
        const hasMore = pageNumber < 100 && (typeof payload.has_more === "boolean" ? payload.has_more : voices.length >= 50);
        return NextResponse.json({ voices, hasMore });
    } catch (error) {
        return NextResponse.json({ message: error instanceof Error ? error.message.slice(0, 300) : "声音库连接失败" }, { status: 502 });
    }
}
