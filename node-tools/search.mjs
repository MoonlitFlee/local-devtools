#!/usr/bin/env node
/**
 * search.mjs - 无需 API key 的联网搜索（web_search 的兜底）。
 *
 * 背景：本机 web_search 走 deepseek-search-api，当前 provider 不是 deepseek-account
 * 且没有 DEEPSEEK_API_KEY，所以每次报 "DeepSeek search has no API key"。
 * 本脚本直接取 Bing 结果页并解析，不依赖任何密钥。
 *
 * 用法: node tools/search.mjs "查询词" [--num 10] [--engine cnbing|bing] [--json]
 */
const argv = process.argv.slice(2);
const opts = { num: 10, engine: "cnbing", json: false };
const q = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--num") opts.num = Number(argv[++i]);
  else if (a === "--engine") opts.engine = argv[++i];
  else if (a === "--json") opts.json = true;
  else if (a === "-h" || a === "--help") { console.log("用法: node tools/search.mjs <查询词> [--num N] [--engine cnbing|bing] [--json]"); process.exit(0); }
  else q.push(a);
}
if (!q.length) { console.error("用法: node tools/search.mjs <查询词> [--num N] [--engine cnbing|bing] [--json]"); process.exit(2); }
const query = q.join(" ");
const host = opts.engine === "bing" ? "https://www.bing.com" : "https://cn.bing.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function decode(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/\s+/g, " ").trim();
}

function parse(html, limit) {
  const out = [];
  for (const b of html.split(/<li class="b_algo"/).slice(1)) {
    const linkM = b.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!linkM) continue;
    const url = linkM[1];
    if (!/^https?:/i.test(url)) continue;
    const snipM = b.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    out.push({ title: decode(linkM[2]), url, snippet: snipM ? decode(snipM[1]).slice(0, 300) : "" });
    if (out.length >= limit) break;
  }
  return out;
}

const url = host + "/search?q=" + encodeURIComponent(query) + "&count=" + (opts.num + 5) + "&setlang=zh-CN";
let html = "";
try {
  const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" }, redirect: "follow", signal: AbortSignal.timeout(20000) });
  html = await r.text();
  if (!r.ok) { console.error("[search] HTTP " + r.status); process.exit(1); }
} catch (e) { console.error("[search] 请求失败: " + (e && e.message ? e.message : e)); process.exit(1); }

const results = parse(html, opts.num);
if (opts.json) console.log(JSON.stringify({ query, engine: opts.engine, results }, null, 2));
else if (!results.length) { console.log("[search] 未解析到结果（页面结构可能变了），query=" + query); process.exitCode = 1; }
else results.forEach((r, i) => console.log((i + 1) + ". " + r.title + "\n   " + r.url + (r.snippet ? "\n   " + r.snippet : "")));
