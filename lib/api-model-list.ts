import type { ApiConfig } from "./settings-types";
import { buildRequestHeaders, determineBaseUrl, isNativeAnthropicApi, isNativeGoogleApi } from "./api-helpers";

/** Query the selected saved connection, without changing its current model. */
export async function fetchApiModelNames(config: ApiConfig, signal?: AbortSignal): Promise<string[]> {
    const baseUrl = determineBaseUrl(config).trim().replace(/\/$/, "");
    if (!baseUrl) throw new Error("这份 API 缺少 Base URL");
    if (!config.apiKey.trim()) throw new Error("这份 API 缺少密钥");

    const modelsBase = baseUrl.replace(/\/(chat\/completions|completions|embeddings|messages)$/i, "");
    const modelsUrl = /\/models$/i.test(modelsBase) ? modelsBase : `${modelsBase}/models`;
    const googleNative = isNativeGoogleApi(config);
    const anthropicNative = isNativeAnthropicApi(config);
    const url = new URL(modelsUrl);
    if (googleNative) {
        url.searchParams.set("key", config.apiKey);
        url.searchParams.set("pageSize", "1000");
    } else if (anthropicNative) {
        url.searchParams.set("limit", "1000");
    }
    const headers = googleNative ? { "Content-Type": "application/json" } : buildRequestHeaders(config, modelsBase);
    const response = await fetch(url.toString(), { method: "GET", headers, signal });
    if (!response.ok) {
        const error = await response.json().catch(() => null) as { error?: { message?: string } | string; message?: string } | null;
        const detail = typeof error?.error === "string" ? error.error : error?.error?.message || error?.message;
        throw new Error(detail || `拉取失败（HTTP ${response.status}）`);
    }
    const data = await response.json() as { models?: { name?: string }[]; data?: { id?: string }[] };
    const values = googleNative && Array.isArray(data.models)
        ? data.models.map(model => model.name?.replace(/^models\//, ""))
        : Array.isArray(data.data) ? data.data.map(model => model.id) : null;
    if (!values) throw new Error("API 返回的模型列表格式无法识别");
    return [...new Set(values.filter((name): name is string => typeof name === "string" && !!name.trim()).map(name => name.trim()))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}
