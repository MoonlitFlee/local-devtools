#!/usr/bin/env node
/**
 * asar-cat.mjs - 打印 app.asar（或 asar 内目录）里的文件内容。
 * 纯 node 下无法读 .asar，本脚本会自动用 DeepSeek Harness.exe + ELECTRON_RUN_AS_NODE=1 重跑自己。
 * 用法: node tools/asar-cat.mjs <asar 内路径或目录> [--lines 1:120]
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
const positional = [];
let range;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--lines") range = argv[++i];
  else if (argv[i] === "-h" || argv[i] === "--help") { console.log("用法: node tools/asar-cat.mjs <asar路径> [--lines a:b]"); process.exit(0); }
  else positional.push(argv[i]);
}
function resolveExe() {
  const cands = [process.env.DSH_DESKTOP_EXE,
    path.join(process.env.LOCALAPPDATA || "", "Programs", "DeepSeek Harness", "DeepSeek Harness.exe"),
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  return undefined;
}
const exe = resolveExe();
function toAbs(p) {
  if (/^[a-zA-Z]:[\\/]/.test(p)) return p;
  const base = path.join(path.dirname(exe || "."), "resources", "app.asar", "dsh");
  return path.join(base, p);
}
if (!positional.length) { console.error("需要路径"); process.exit(2); }
const target = toAbs(positional[0]);
if (!process.versions.electron) {
  const r = spawnSync(exe, [path.resolve(process.argv[1]), target, ...(range ? ["--lines", range] : [])], {
    stdio: "inherit", windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  process.exit(r.status ?? 1);
}
if (!fs.existsSync(target)) { console.error("不存在: " + target); process.exit(3); }
const st = fs.statSync(target);
if (st.isDirectory && st.isDirectory()) {
  for (const e of fs.readdirSync(target, { withFileTypes: true })) console.log((e.isDirectory() ? "[dir] " : "      ") + e.name);
  process.exit(0);
}
let text = fs.readFileSync(target, "utf8");
if (range) {
  const [a, b] = range.split(":").map((x) => Number(x));
  text = text.split(/\r?\n/).slice(Math.max(0, a - 1), b > 0 ? b : undefined).join("\n");
}
process.stdout.write(text);
