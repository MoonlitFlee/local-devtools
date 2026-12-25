#!/usr/bin/env node
/**
 * dsh-profile-bom-doctor — 自愈守卫：把 DSH profile 里「带 BOM 的 JSON」和「残留的 package.json.lock」
 * 在它们炸掉插件安装之前清掉。
 *
 * 背景：@deepseek-ai/dsh-plugin-manager 读取 profile manifest 用的是裸
 * JSON.parse(readFileSync(file, 'utf8'))，不剥 UTF-8 BOM；profile 的 package.json 一旦带
 * BOM，所有插件安装/更新都会在几百毫秒内以
 * {"code":"operation-error","diagnostic":"Unexpected token '\uFEFF', ..."} 失败，报错不提文件名。
 *
 * 用法：
 *   node dsh-profile-bom-doctor.mjs            # 扫描并修复（默认）
 *   node dsh-profile-bom-doctor.mjs --check    # 只扫描，发现问题退出码 1
 *   node dsh-profile-bom-doctor.mjs --quiet    # 只在有动作时输出
 *   node dsh-profile-bom-doctor.mjs --home <DSH_HOME 目录>
 *
 * 自愈接线：<本目录>\dsh-profile-bom-doctor.cmd 是给 Windows 计划任务用的壳，
 * 计划任务 "DSH Profile BOM Doctor" 在用户登录时跑一次、之后每小时跑一次，静默修 BOM 与死锁。
 *
 * 设计约束：零依赖（只用 node 内置模块）；只删 BOM / 只删死锁；任何不确定的写入前先备份，
 * 写完重新 JSON.parse 校验，校验失败则回滚。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const QUIET = args.includes('--quiet');
const homeArg = args.includes('--home') ? args[args.indexOf('--home') + 1] : undefined;
const HOME = homeArg || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const LOG = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'dsh-profile-doctor.log');
const LOG_MAX = 256 * 1024;

const actions = [];
const problems = [];
const notices = [];
function say(line) { actions.push(line); if (!QUIET) console.log(line); }

function exists(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
function listDir(p) { try { return fs.readdirSync(p); } catch { return []; } }

/** 识别 BOM：EF BB BF = UTF-8；FF FE = UTF-16LE；FE FF = UTF-16BE。返回 {kind, payload}。 */
function inspectBom(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { kind: 'utf8-bom', skip: 3, text: buf.subarray(3).toString('utf8') };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { kind: 'utf16le-bom', skip: 2, text: buf.subarray(2).toString('utf16le') };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const body = Buffer.from(buf.subarray(2));
    body.swap16();
    return { kind: 'utf16be-bom', skip: 2, text: body.toString('utf16le') };
  }
  return null;
}

function atomicWrite(file, content) {
  const tmp = file + '.doctor-tmp-' + process.pid;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

let runBackupRoot;
function backupDir() {
  if (!runBackupRoot) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    runBackupRoot = path.join(path.dirname(LOG), '.dsh-doctor-backup', stamp);
    fs.mkdirSync(runBackupRoot, { recursive: true });
  }
  return runBackupRoot;
}

function healFile(file, rel) {
  if (!exists(file)) return;
  try { healFileUnsafe(file, rel); } catch (error) {
    problems.push('处理失败（已回滚/未改动）: ' + rel + ' :: ' + String(error && error.message || error).slice(0, 160));
  }
}

function healFileUnsafe(file, rel) {
  const buf = fs.readFileSync(file);
  const bom = inspectBom(buf);
  if (!bom) return;
  const isJson = file.toLowerCase().endsWith('.json');
  if (isJson) {
    try { JSON.parse(bom.text); } catch (error) {
      problems.push('BOM 之后仍不是合法 JSON，跳过（未改动）: ' + rel + ' :: ' + String(error && error.message).slice(0, 120));
      return;
    }
  }
  if (CHECK) { problems.push('存在 ' + bom.kind + ': ' + rel); return; }
  const root = backupDir();
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buf);
  atomicWrite(file, bom.text);
  const after = fs.readFileSync(file).toString('utf8');
  if (after !== bom.text) throw new Error('回读内容与解码结果不一致: ' + rel);
  if (isJson) JSON.parse(after);
  say('已剥离 ' + bom.kind.padEnd(12) + ' ' + rel + '  (' + buf.length + ' → ' + after.length + ' 字节, 备份: ' + target + ')');
}

function processProfile(dir, name) {
  const jsonish = ['package.json'];
  for (const f of listDir(dir)) if (f.toLowerCase().endsWith('.json') || f === 'cordis.patch.yml' || f === 'pnpm-workspace.yaml' || f === 'pnpm-lock.yaml') jsonish.push(f);
  for (const f of new Set(jsonish)) healFile(path.join(dir, f), 'profiles/' + name + '/' + f);

  const runJson = path.join(dir, '.plugin-manager', 'run.json');
  healFile(runJson, 'profiles/' + name + '/.plugin-manager/run.json');

  // 每个已安装插件的 package.json（一级 + @scope 二级）
  const nm = path.join(dir, 'node_modules');
  for (const entry of listDir(nm)) {
    if (entry.startsWith('.')) continue;
    const dirs = entry.startsWith('@') ? listDir(path.join(nm, entry)).map((n) => path.join(entry, n)) : [entry];
    for (const d of dirs) {
      const manifest = path.join(nm, d, 'package.json');
      if (exists(manifest)) healFile(manifest, 'profiles/' + name + '/node_modules/' + d.replace(/\\/g, '/') + '/package.json');
    }
  }

  // link: 依赖指向的外部目录
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return; }
  for (const [dep, spec] of Object.entries(manifest.dependencies || {})) {
    if (typeof spec !== 'string' || !spec.startsWith('link:')) continue;
    const target = path.resolve(dir, spec.slice(5));
    const manifest2 = path.join(target, 'package.json');
    if (exists(manifest2)) healFile(manifest2, 'link/' + dep + '/package.json');
  }

  // 残留锁：插件管理器的 withFileLock 会写 package.json.lock，进程被强杀后锁会留着
  const lockFile = path.join(dir, 'package.json.lock');
  if (exists(lockFile)) {
    const raw = fs.readFileSync(lockFile, 'utf8').trim();
    const pid = Number(raw);
    let alive = false;
    if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); alive = true; } catch { alive = false; } }
    const rel = 'profiles/' + name + '/package.json.lock';
    if (alive) { notices.push('锁被活动进程持有，保留: ' + rel + ' (pid ' + pid + ')'); }
    else if (CHECK) { problems.push('残留死锁: ' + rel + ' (pid ' + raw + ' 已不存在)'); }
    else { fs.unlinkSync(lockFile); say('已清理残留死锁 ' + rel + ' (pid ' + raw + ' 已不存在)'); }
  }
}

function main() {
  if (!fs.existsSync(HOME)) { console.error('dsh-profile-bom-doctor: 找不到 DSH_HOME: ' + HOME); process.exit(2); }
  const profilesDir = path.join(HOME, 'profiles');
  const names = listDir(profilesDir);
  let scanned = 0;
  for (const name of names) {
    const dir = path.join(profilesDir, name);
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
    scanned += 1;
    try { processProfile(dir, name); } catch (error) {
      problems.push('profile 处理失败: ' + name + ' :: ' + String(error && error.message || error).slice(0, 160));
    }
  }
  const summary = '[doctor] ' + new Date().toISOString() + ' home=' + HOME + ' profiles=' + scanned + ' mode=' + (CHECK ? 'check' : 'fix') + ' actions=' + actions.length + ' problems=' + problems.length + '\n' + actions.concat(notices, problems).map((l) => '  ' + l).join('\n') + '\n';
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > LOG_MAX) fs.writeFileSync(LOG, '');
    fs.appendFileSync(LOG, summary);
  } catch { /* 日志失败不影响判定 */ }
  if (!QUIET) console.log('[doctor] profiles=' + scanned + ' actions=' + actions.length + ' problems=' + problems.length);
  if (CHECK) for (const p of problems) console.error('  ✗ ' + p);
  for (const n of notices) if (!QUIET) console.error('  · ' + n);
  if (problems.length > 0) process.exit(1);
  process.exit(0);
}
main();
