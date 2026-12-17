// Собрать прототип «5-го элемента» v2 в один HTML-файл: node scripts/fifth2-page.mjs [выход]
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

const out = process.argv[2] ?? "/tmp/fifth2.html";
const worker = await build({ entryPoints: ["src/lib/fifth2/worker.ts"], bundle: true, format: "iife", minify: true, write: false });
const app = await build({
  entryPoints: ["scripts/fifth2-page-entry.tsx"],
  bundle: true,
  format: "esm",
  minify: true,
  write: false,
  outdir: "/tmp/f2out",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  banner: { js: `globalThis.__FIFTH2_WORKER_SRC=${JSON.stringify(worker.outputFiles[0].text)};` },
});
const js = app.outputFiles.find((f) => f.path.endsWith(".js")).text;
const css = app.outputFiles.find((f) => f.path.endsWith(".css")).text;
const vars = readFileSync("src/styles.css", "utf8").match(/:root \{[\s\S]*?\n\}/)[0];
const html = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>5-й элемент v2</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Golos+Text:wght@400;600;700&family=Unbounded:wght@500;600;700&display=swap" rel="stylesheet">
<style>
/* VOICE: игровой стол проекта «Время деньги». IDEA: алхимический стол — рынок стихий между двумя башнями.
   PICTURE: сам стол. COLOUR/TYPE: палитра сайта «часовая патина», Unbounded + Golos Text. LAYOUT: соперник сверху, время и рынок в центре, вы снизу. */
${vars}
*{box-sizing:border-box;min-width:0}
body{margin:0;min-height:100vh;background:radial-gradient(ellipse 70% 55% at 75% 18%,#16504c 0%,transparent 70%),var(--bg);color:var(--text);font:400 16px/1.5 var(--body);overflow-x:clip;padding:clamp(14px,3vw,32px) max(4vw,12px)}
${css}
</style></head><body><div id="root"><p style="font:600 20px var(--display)">5-й элемент v2 — загрузка…</p></div>
<script type="module">${js.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
writeFileSync(out, html);
console.log(`${out}: ${(html.length / 1024).toFixed(0)} КБ`);
