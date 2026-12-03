import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// 默认配置即可部署。若后续需要 ISR/按标签缓存，再在这里接入 R2 增量缓存：
// https://opennext.js.org/cloudflare/caching
export default defineCloudflareConfig({});
