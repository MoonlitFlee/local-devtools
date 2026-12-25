#!/usr/bin/env node
/**
 * asar-grep.mjs - 在 Electron app.asar（以及任何目录）里做文本搜索。
 *
 * 为什么需要它：Windows 上 rg/grep 无法进入 .asar 虚拟路径
 * （rg 报 "IO error for operation ... (os error 3)"），而 Electron 的 fs 可以。
 * 本脚本在纯 node 下会自动用 DeepSeek Harness.exe + ELECTRON_RUN_AS_NODE=1 重启自己。
 *
 * 用法:
 *   node tools/asar-grep.mjs <pattern> [root...] [--re] [--include glob] [--ci]
 *                              [--max-size 2097152] [--limit 200] [-C n] [--files] [--exe path]
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
const opts = { re: false, include: undefined, ci: false, maxSize: 2 * 1024 * 1024, limit: 200, context: 0, filesOnly: false, exe: undefined };
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--re") opts.re = true;
  else if (a === "--include") opts.include = argv[++i];
  else if (a === "--ci") opts.ci = true;
  else if (a === "--max-size") opts.maxSize = Number(argv[++i]);
  else if (a === "--limit") opts.limit = Number(argv[++i]);
  else if (a === "-C" || a === "--context") opts.context = Number(argv[++i]);
  else if (a === "--files") opts.filesOnly = true;
  else if (a === "--exe") opts.exe = argv[++i];
  else positional.push(a);
}

function resolveExe() {
  const cands = [opts.exe, process.env.DSH_DESKTOP_EXE,
    path.join(process.env.LOCALAPPDATA || "", "Programs", "DeepSeek Harness", "DeepSeek Harness.exe"),
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  return undefined;
}

if (!positional.length) {
  console.error("[asar-grep] 需要 pattern。例: node tools/asar-grep.mjs readProfileManifest --include *.js");
  process.exit(2);
}
const pattern = positional.shift();
const exe = resolveExe();
const roots = positional.length ? positional
  : [path.join(path.dirname(exe || "."), "resources", "app.asar", "dsh")];

if (!process.versions.electron) {
  if (!exe) { console.error("[asar-grep] 找不到 DeepSeek Harness.exe，请用 --exe 指定"); process.exit(3); }
  const r = spawnSync(exe, [path.resolve(process.argv[1]), ...argv], {
    stdio: "inherit", windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  process.exit(r.status ?? 1);
}

const matcher = (() => {
  if (opts.re) {
    try { const re = new RegExp(pattern, opts.ci ? "i" : ""); return (s) => re.test(s); }
    catch (e) { console.error("[asar-grep] 非法正则: " + e.message); process.exit(2); }
  }
  const needle = opts.ci ? pattern.toLowerCase() : pattern;
  return (s) => (opts.ci ? s.toLowerCase() : s).includes(needle);
})();
const includeRe = opts.include ? globToRe(opts.include) : undefined;

function globToRe(g) {
  const esc = g.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/\\\\]*").replace(/\?/g, ".");
  return new RegExp("(^|[/\\\\])" + esc + "$", "i");
}

let hits = 0, scanned = 0, skipped = 0;
function test(file, st) {
  if (hits >= opts.limit) return;
  if ((st.size || 0) > opts.maxSize) { skipped++; return; }
  if (includeRe && !includeRe.test(file)) { skipped++; return; }
  let buf;
  try { buf = fs.readFileSync(file); } catch { skipped++; return; }
  if (buf.includes(0)) { skipped++; return; }
  const text = buf.toString("utf8");
  if (!text) { skipped++; return; }
  scanned++;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!matcher(lines[i])) continue;
    if (opts.filesOnly) { console.log(file); hits++; break; }
    if (opts.context) {
      for (let k = Math.max(0, i - opts.context); k <= Math.min(lines.length - 1, i + opts.context); k++)
        console.log(file + ":" + (k + 1) + (k === i ? ":" : "-") + " " + lines[k].slice(0, 400));
      console.log("--");
    } else console.log(file + ":" + (i + 1) + ": " + lines[i].slice(0, 400));
    hits++;
    if (hits >= opts.limit) { console.error("[asar-grep] 达到 --limit " + opts.limit + "，已截断"); return; }
  }
}

function walk(p) {
  let st;
  try { st = fs.statSync(p); } catch { return; }
  if (!st.isDirectory || !st.isDirectory()) { test(p, st); return; }
  let entries = [];
  try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch (e) { console.error("# 无法列目录 " + p + " :: " + e.message); return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    const f = path.join(p, ent.name);
    if (ent.isDirectory()) walk(f); else { let s; try { s = fs.statSync(f); } catch { continue; } test(f, s); }
  }
}

for (const r of roots) { if (!fs.existsSync(r)) { console.error("# 不存在: " + r); continue; } walk(r); }
console.error("[asar-grep] 扫描 " + scanned + " 文件，命中 " + hits + "，跳过 " + skipped);
process.exit(hits ? 0 : 1);
