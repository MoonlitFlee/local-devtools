# DSH profile BOM 事故与自愈守卫

> 2026-10-28 · DSH Web GUI 插件市场「安装 dsh-unlag」报 operation-error。

## 症状

插件市场点安装/升级，红字弹出：

```
{"code":"operation-error","diagnostic":"Unexpected token '\ufeff', \"\ufeff{\n  \"name\"... is not valid JSON"}
```

失败只花 171 ms——不是下载或装包失败，是**在解析 profile 清单时就炸了**。

## 根因

`<DSH_HOME>\profiles\desktop\package.json` 开头多了 UTF-8 BOM（`EF BB BF`）。

DSH 在 `@deepseek-ai/dsh-app-boot/lib/index.js` 的 `readProfileManifest()` 里对清单做的是**裸** `JSON.parse(readFileSync(path,"utf8"))`，不剥 BOM、无 try/catch：

```js
raw = readFileSync(path, "utf8");
const parsed = JSON.parse(raw);   // ← BOM 在这里抛
```

两条都走它：
- 安装/升级插件：`dsh-plugin-manager/lib/types/operations.js:317` → `runProfilePnpm()`
- **应用启动**：`loadProfileDirectory()` 第一行就 `readProfileManifest(...)`

所以 BOM 不只让安装失败，profile 带 BOM 时连下次启动都会挂。

### 复现（已实测）

造一个带 BOM 的 profile 清单，用 Electron-as-node 跑 DSH 自己的 CLI：

```
SyntaxError: Unexpected token '\ufeff', "\ufeff{\n  "name"... is not valid JSON
    at JSON.parse (<anonymous>)
    at readProfileManifest (.../dsh-app-boot/lib/index.js:913:22)
    at runProfilePnpm (.../dsh-plugin-manager/lib/types/operations.js:317:24)
```

和截图里的 diagnostic 逐字一致。用守卫修掉 BOM 后同一命令越过该错误，只因环境里没有 pnpm 而结束——说明卡点确实只在 BOM 这一层。

## 现场修复（已完成）

1. 剥掉 `profiles\desktop\package.json` 的 BOM（原始文件留档 `.profile-package.json.bom-backup`，首 4 字节 `EF BB BF 7B`）。
2. 清掉上一轮中断留下的死锁 `package.json.lock`（内容 `31800`，该 pid 已不存在）。
3. 走 DSH 自己的 headless 安装通道装成 1.14.8：

```
"<安装目录>\DeepSeek Harness.exe" \
  "...\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" \
  plugin --profile desktop add dsh-unlag@1.14.8
```

环境需 `ELECTRON_RUN_AS_NODE=1`、`DSH_HOME=<你的 .dsh>`；只有 desktop-host 的 CLI 会给 desktop profile 注入 pnpm（裸 `node .../dsh/lib/bin.js` 没有）。结果：`- dsh-unlag 1.12.5` / `+ dsh-unlag 1.14.8` / `Done in 11.8s`。

> 运行中的应用内存里仍是旧版，重载或重启后才是 1.14.8。

## 自愈守卫

| 文件 | 作用 |
| --- | --- |
| `dsh-profile-bom-doctor.mjs` | 扫描并修掉 profile 里所有带 BOM 的 JSON；清理死锁 |
| `dsh-profile-bom-doctor.cmd` | 找 DSH 运行时 node 执行上面的脚本（找不到就回退 Electron-as-node） |
| `dsh-profile-doctor.log` | 每轮记录：时间、home、profiles、mode、问题数 |
| `.dsh-doctor-backup\<时间戳>\…` | 每次改动前的原文件备份 |
| `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\DSH-Profile-BOM-Doctor.vbs` | 登录时静默跑一轮（无窗口） |

扫描面：`profiles\<p>\{package.json, *.json, cordis.patch.yml, pnpm-workspace.yaml, pnpm-lock.yaml, .plugin-manager\run.json}`、`node_modules` 下全部 package.json（一级 + `@scope` 二级）、`link:` 依赖指向目录的 package.json。

修法：识别 `EF BB BF`（UTF-8 BOM）/ `FF FE`（UTF-16LE）/ `FE FF`（UTF-16BE），剥 BOM（UTF-16 转 UTF-8）后**原子写**（tmp → fsync → rename），写完回读逐字符比对、`.json` 再 `JSON.parse` 校验，不符则报错不落地。

### 用法

```bat
node dsh-profile-bom-doctor.mjs           :: 检查并修复（默认 --fix）
node dsh-profile-bom-doctor.mjs --check   :: 只检查，有问题退出码 1
node dsh-profile-bom-doctor.mjs --home D:\other\.dsh --quiet
```

装完插件报错、或发现清单被编辑器写成带 BOM，直接跑一次 `dsh-profile-bom-doctor.cmd` 即可；登录时也会自动跑一次。

### 停用

删除启动文件夹里的 `DSH-Profile-BOM-Doctor.vbs` 就停止自动运行，三个文件留着也不影响 DSH。

## 教训

- 计划任务这条路在这台机器上走不通：`Register-ScheduledTask` 与 `schtasks /Create /SC ONLOGON` 都是 **Access is denied**（0x80070005），所以退到启动文件夹（用户级、免提权、删文件即停用）。
- 早先的探针踩过坑：PowerShell `1> $out` 重定向写 UTF-16（自带 `FF FE`）会伪造出根本不存在的 BOM 问题；沙箱下 spawn 带管道 stdio 报 `EPERM`，用 `stdio: ['ignore', fd, fd]` 直写文件绕过。
