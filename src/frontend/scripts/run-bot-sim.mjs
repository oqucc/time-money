import { build } from "esbuild";
import { execFileSync } from "node:child_process";
const check = process.argv[2] === "--check";
const entry = check ? "scripts/botCheck.ts" : "scripts/botSim.ts";
await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: "/tmp/botRun.mjs" });
execFileSync("node", ["/tmp/botRun.mjs", ...process.argv.slice(check ? 3 : 2)], { stdio: "inherit" });
