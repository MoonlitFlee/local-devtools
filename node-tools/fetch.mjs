#!/usr/bin/env node
/**
 * fetch.mjs - 无需 API key 的网页抓取（web_fetch 的兜底）。
 *
 * 背景：本机 web_fetch / web_search 都走 deepseek-* 网关，provider 不是 deepseek-account
 * 且没有 DEEPSEEK_API_KEY 时报 "DeepSeek web access has no API key"。本脚本用 node 内置
 * fetch 直接抓，自动跟随重定向并输出正文文本。
 *
 * 用法: node tools/fetch.mjs <url> [--raw] [--max 4000] [--json]
 *   --raw   输出原始 HTML（默认去标签转纯文本）
 *   --max   输出字符上限（默认 4000）
 */
const argv = process.argv.slice(2);
const opts = { raw: false, max: 4000 };
const urls = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--raw") opts.raw = true;
  else if (a === "--max") opts.max = Number(argv[++i]);
  else if (a === "-h" || a === "--help") { console.log("用法: node tools/fetch.mjs <url> [--raw] [--max 4000]"); process.exit(0); }
  else urls.push(a);
}
if (!urls.length) { console.error("用法: node tools/fetch.mjs <url> [--raw] [--max 4000]"); process.exit(2); }
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function toText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/[ \t\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

for (const url of urls) {
  try {
    const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" }, redirect: "follow", signal: AbortSignal.timeout(30000) });
    const buf = await r.arrayBuffer();
    const html = new TextDecoder("utf-8").decode(buf);
    const body = opts.raw ? html : toText(html);
    console.log("# " + url + " -> " + r.status + " " + (r.headers.get("content-type") || "") + " (" + buf.byteLength + " B)");
    console.log(body.slice(0, opts.max));
  } catch (e) {
    console.error("# " + url + " 抓取失败: " + (e && e.message ? e.message : e));
    process.exitCode = 1;
  }
}
