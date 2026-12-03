import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  accountId: "fb49e71a72a0ac941b139d2001531768",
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
    },
  }),
});
