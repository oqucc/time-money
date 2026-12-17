import { build } from "esbuild";
import { execFileSync } from "node:child_process";
const check = process.argv[2] === "--check";
const fifth = process.argv[2] === "--fifth";
const fifth2 = process.argv[2] === "--fifth2";
const entry = process.argv[2] === "--honey" ? "scripts/honeySim.ts" : process.argv[2] === "--honey-check" ? "scripts/honeyCheck.ts" : process.argv[2] === "--fifth-decide" ? "scripts/fifthDecide.ts" : fifth2 ? "scripts/fifth2Sim.ts" : process.argv[2] === "--fifth2-check" ? "scripts/fifth2Check.ts" : process.argv[2] === "--fifth-check" ? "scripts/fifthCheck.ts" : check ? "scripts/botCheck.ts" : fifth ? "scripts/fifthSim.ts" : "scripts/botSim.ts";
await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: `/tmp/botRun-${entry.split("/").pop()}.mjs` });
execFileSync("node", [`/tmp/botRun-${entry.split("/").pop()}.mjs`, ...process.argv.slice(check || fifth || fifth2 || (process.argv[2].startsWith("--fifth") || process.argv[2].startsWith("--honey")) ? 3 : 2)], { stdio: "inherit" });
