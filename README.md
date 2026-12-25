# local-devtools

几个自用的零依赖 / 低依赖小工具，整理成一个仓库方便取用。

| 目录 / 文件 | 用途 | 依赖 |
|---|---|---|
| `dir_scan.py` | 扫描指定目录，生成体积/文件数/最近修改/git 状态的索引 CSV、重复文件清单与原始 JSON（只读） | Python 标准库 |
| `dsh-profile-bom-doctor/` | DSH profile 的 BOM / 死锁自愈守卫：扫描并剥离 JSON 的 BOM、清理残留 `package.json.lock`，写前备份、写后回读校验 | Node.js 18+（Windows 启动脚本） |
| `node-tools/asar-cat.mjs`、`asar-grep.mjs` | 读取 / 检索 Electron `app.asar` 内文件（通过 Electron 的 `ELECTRON_RUN_AS_NODE=1`） | Node.js + Electron 可执行文件 |
| `node-tools/fetch.mjs`、`search.mjs` | 抓取网页并去标签转文本；用 Bing HTML 搜索并解析标题/链接 | Node.js 标准库 |

## 用法

### dir_scan.py

```bash
python dir_scan.py [根目录] [输出目录]
# 默认根目录为当前目录，输出到 <根目录>/_整理清单
```

输出 `00_索引表.csv`、`重复文件清单.csv`、`_scan_raw.json`。只读取文件（前后 64KB 校验 + ≤512MB 全量哈希），不修改、不删除任何被扫描文件。

### dsh-profile-bom-doctor

```bat
dsh-profile-bom-doctor.cmd --check
dsh-profile-bom-doctor.cmd --fix
dsh-profile-bom-doctor.cmd --quiet --fix --home %USERPROFILE%\.dsh
```

- 默认（无参数）= `--quiet --fix`，适合放进登录启动项。
- 只处理 `<DSH_HOME>/profiles/*/package.json` 等 JSON 的 UTF-8 BOM 与死锁文件，改动前备份到 `.dsh-doctor-backup/<时间戳>/`，写入后 `JSON.parse` 回读校验。
- 事故复盘见 `dsh-profile-bom-doctor/dsh-profile-bom-guard.md`。

### node-tools

```bash
# 读取 asar 内某个文件（路径相对 app.asar 内的 dsh/ 目录），或列出目录
node node-tools/asar-cat.mjs dsh/lib/index.js --lines 1:80
node node-tools/asar-grep.mjs "readProfileManifest" --include "*.js" -C 3 --limit 10

# 网页抓取与搜索
node node-tools/fetch.mjs https://example.com
node node-tools/search.mjs "关键词" --num 8
```

`asar-cat` / `asar-grep` 默认寻找 DeepSeek Harness 的 Electron 可执行文件；可用环境变量 `DSH_DESKTOP_EXE` 覆盖（`asar-grep` 还支持 `--exe <path>`），需指向带 `resources/app.asar` 的 Electron 应用。`asar-cat` 的路径参数是 asar 内相对路径（如 `dsh/lib/index.js`），也接受绝对路径。

## 许可

MIT License，见 `LICENSE`。脚本均来自本人自用工具，已移除本机用户名、绝对路径与日志。
