import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  accountId: "ff83ffa5a47b064c371d47e9951c8c43",
  worker: defineWorker({
    name: "eye",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-12-03",
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      NEXT_PUBLIC_SELF_HOSTED_MODE: bindings.text("true"),
      SUPABASE_URL: bindings.text("https://wfmkzyhroqdwjslpapld.supabase.co"),
    },
  }),
});
