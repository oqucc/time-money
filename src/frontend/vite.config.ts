import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { icpBindgen } from "@icp-sdk/bindgen/plugins/vite";
import { execSync } from "node:child_process";

const environment = process.env.ICP_ENVIRONMENT || "local";
// Канистры, к которым обращается фронтенд.
const CANISTERS = ["time_core", "ledger", "game_pineapple", "cashback"];

// В dev-режиме Vite имитирует cookie `ic_env`, которую в продакшене ставит
// канистра фронтенда: ID канистр + корневой ключ сети.
function devServerConfig() {
  const sh = (cmd: string) => execSync(cmd, { encoding: "utf-8", stdio: "pipe" }).trim();
  const status = JSON.parse(sh(`icp network status -e ${environment} --json`));
  const ids = CANISTERS.map(
    (n) => `PUBLIC_CANISTER_ID:${n}=${sh(`icp canister status ${n} -e ${environment} --id-only`)}`,
  ).join("&");
  return {
    headers: {
      "Set-Cookie": `ic_env=${encodeURIComponent(`${ids}&ic_root_key=${status.root_key}`)}; SameSite=Lax;`,
    },
    proxy: { "/api": { target: status.api_url, changeOrigin: true } },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [
    react(),
    icpBindgen({ didFile: "../time_core/time_core.did", outDir: "./src/bindings" }),
    icpBindgen({ didFile: "../candid/icrc1_ledger.did", outDir: "./src/bindings" }),
    icpBindgen({ didFile: "../game_pineapple/game_pineapple.did", outDir: "./src/bindings" }),
    icpBindgen({ didFile: "../cashback/cashback.did", outDir: "./src/bindings" }),
  ],
  ...(command === "serve" ? { server: devServerConfig() } : {}),
}));
