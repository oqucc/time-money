import { build } from "esbuild";
import { execFileSync } from "node:child_process";
const check = process.argv[2] === "--check";
const fifth = process.argv[2] === "--fifth";
const entry = process.argv[2] === "--fifth-check" ? "scripts/fifthCheck.ts" : check ? "scripts/botCheck.ts" : fifth ? "scripts/fifthSim.ts" : "scripts/botSim.ts";
await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: `/tmp/botRun-${entry.split("/").pop()}.mjs` });
execFileSync("node", [`/tmp/botRun-${entry.split("/").pop()}.mjs`, ...process.argv.slice(check || fifth || process.argv[2] === "--fifth-check" ? 3 : 2)], { stdio: "inherit" });
