# -*- coding: utf-8 -*-
"""扫描指定根目录，生成目录索引表、重复文件清单与看板数据。

用法：
    python scan.py [根目录] [输出目录]

输出（写入输出目录）：
    00_索引表.csv        每个顶层条目一行：体积 / 文件数 / 最近修改 / git 状态 / 分类
    重复文件清单.csv     内容完全相同的文件分组（只列不删）
    _scan_raw.json       完整数据，供 build_dashboard.py 生成看板

只读扫描，不修改被扫描目录里的任何文件。
"""
import csv
import hashlib
import json
import os
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.getcwd())
OUT = os.path.abspath(sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "_整理清单"))

# 重复检测只看这个大小以上的文件；全量哈希只做到这个大小为止，超过的标“未全量校验”
DUP_MIN_SIZE = 64 * 1024
DUP_FULL_HASH_LIMIT = 512 * 1024 * 1024

MANAGEMENT_NOTE = "本目录（整理清单）"


def fmt_size(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f}" if unit == "B" else f"{n:.2f}"
        n /= 1024.0
    return str(n)


def fmt_size_unit(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return unit
        n /= 1024.0
    return "GB"


def fmt_time(ts):
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M") if ts else ""


def classify(name):
    if name.startswith("项目_"):
        return "项目工程"
    if name.startswith("工具_"):
        return "环境与工具链"
    if name.startswith("AI_"):
        return "AI 助手运行时"
    if name.startswith("_") or name.startswith("."):
        return "管理 / 隐藏目录"
    return "待归类"


def scan_dir(path, ext_counter, dup_candidates):
    """迭代遍历，返回 (体积, 文件数, 最新修改时间)。"""
    total = 0
    files = 0
    newest = 0
    stack = [path]
    while stack:
        d = stack.pop()
        try:
            it = os.scandir(d)
        except OSError:
            continue
        with it:
            for e in it:
                try:
                    if e.is_symlink():
                        continue
                    if e.is_dir(follow_symlinks=False):
                        stack.append(e.path)
                    elif e.is_file(follow_symlinks=False):
                        st = e.stat(follow_symlinks=False)
                        total += st.st_size
                        files += 1
                        if st.st_mtime > newest:
                            newest = st.st_mtime
                        ext_counter[os.path.splitext(e.name)[1].lower() or "(无后缀)"] += 1
                        if st.st_size >= DUP_MIN_SIZE:
                            dup_candidates.append((st.st_size, e.path, st.st_mtime))
                except OSError:
                    continue
    return total, files, newest


def git_info(path):
    if not os.path.isdir(os.path.join(path, ".git")):
        return None
    info = {"last_commit": "", "dirty": False, "branch": ""}
    try:
        r = subprocess.run(["git", "-C", path, "log", "-1", "--format=%ci"], capture_output=True, text=True, timeout=20)
        info["last_commit"] = r.stdout.strip()[:16] if r.returncode == 0 else ""
        r = subprocess.run(["git", "-C", path, "status", "--porcelain"], capture_output=True, text=True, timeout=60, encoding="utf-8")
        info["dirty"] = bool(r.stdout.strip()) if r.returncode == 0 else False
        r = subprocess.run(["git", "-C", path, "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True, timeout=20)
        info["branch"] = r.stdout.strip() if r.returncode == 0 else ""
    except Exception:
        pass
    return info


def hash_file(path, limit=None):
    h = hashlib.md5()
    try:
        with open(path, "rb") as f:
            if limit:
                h.update(f.read(limit))
            else:
                for chunk in iter(lambda: f.read(1024 * 1024), b""):
                    h.update(chunk)
    except OSError:
        return None
    return h.hexdigest()


def find_duplicates(candidates):
    by_size = defaultdict(list)
    for size, path, mtime in candidates:
        by_size[size].append((path, mtime))
    groups = []
    for size, items in by_size.items():
        if len(items) < 2:
            continue
        # 先比头部 64KB，再对比尾部，最后（文件不大时）全量校验
        by_partial = defaultdict(list)
        for path, mtime in items:
            head = hash_file(path, 64 * 1024)
            by_partial[(head,)].append((path, mtime))
        for (head,), items2 in by_partial.items():
            if head is None or len(items2) < 2:
                continue
            if size <= DUP_FULL_HASH_LIMIT:
                by_full = defaultdict(list)
                for path, mtime in items2:
                    by_full[hash_file(path)].append((path, mtime))
                for digest, items3 in by_full.items():
                    if digest and len(items3) >= 2:
                        groups.append({"size": size, "verified": True, "items": items3})
            else:
                groups.append({"size": size, "verified": False, "items": items2})
    groups.sort(key=lambda g: g["size"] * (len(g["items"]) - 1), reverse=True)
    return groups


def main():
    os.makedirs(OUT, exist_ok=True)
    rows = []
    dup_candidates = []
    ext_total = Counter()

    entries = sorted(os.scandir(ROOT), key=lambda e: e.name.lower())
    for e in entries:
        try:
            if e.is_symlink():
                continue
            ext_counter = Counter()
            if e.is_dir(follow_symlinks=False):
                size, files, newest = scan_dir(e.path, ext_counter, dup_candidates)
                top_ext = ", ".join(f"{k}×{v}" for k, v in ext_counter.most_common(4))
                git = git_info(e.path)
                rows.append({
                    "名称": e.name,
                    "类型": "目录",
                    "体积": fmt_size(size),
                    "单位": fmt_size_unit(size),
                    "体积_字节": size,
                    "文件数": files,
                    "最近修改": fmt_time(newest),
                    "主要文件类型": top_ext,
                    "Git": ("有未提交改动" if git["dirty"] else "干净") if git else "",
                    "最近提交": git["last_commit"] if git else "",
                    "分类": MANAGEMENT_NOTE if e.name == "_整理清单" else classify(e.name),
                })
                ext_total.update(ext_counter)
            elif e.is_file(follow_symlinks=False):
                st = e.stat(follow_symlinks=False)
                rows.append({
                    "名称": e.name,
                    "类型": "文件",
                    "体积": fmt_size(st.st_size),
                    "单位": fmt_size_unit(st.st_size),
                    "体积_字节": st.st_size,
                    "文件数": 1,
                    "最近修改": fmt_time(st.st_mtime),
                    "主要文件类型": os.path.splitext(e.name)[1].lower() or "(无后缀)",
                    "Git": "",
                    "最近提交": "",
                    "分类": "待归类",
                })
                if st.st_size >= DUP_MIN_SIZE:
                    dup_candidates.append((st.st_size, e.path, st.st_mtime))
        except OSError:
            continue

    dup_groups = find_duplicates(dup_candidates)

    with open(os.path.join(OUT, "00_索引表.csv"), "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)

    with open(os.path.join(OUT, "重复文件清单.csv"), "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["组号", "单份大小", "份数", "冗余体积", "已全量校验", "文件路径"])
        for i, g in enumerate(dup_groups, 1):
            for path, mtime in g["items"]:
                w.writerow([i, f"{fmt_size(g['size'])} {fmt_size_unit(g['size'])}", len(g["items"]),
                            f"{fmt_size(g['size'] * (len(g['items']) - 1))} {fmt_size_unit(g['size'])}",
                            "是" if g["verified"] else "否(>512MB 仅比对首尾)", path])

    summary = {
        "root": ROOT,
        "scanned_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "top_level_dirs": sum(1 for r in rows if r["类型"] == "目录"),
        "top_level_files": sum(1 for r in rows if r["类型"] == "文件"),
        "total_files": sum(r["文件数"] for r in rows),
        "total_bytes": sum(r["体积_字节"] for r in rows),
        "dup_groups": len(dup_groups),
        "dup_waste_bytes": sum(g["size"] * (len(g["items"]) - 1) for g in dup_groups if g["verified"]),
        "dup_waste_unverified_bytes": sum(g["size"] * (len(g["items"]) - 1) for g in dup_groups if not g["verified"]),
    }
    with open(os.path.join(OUT, "_scan_raw.json"), "w", encoding="utf-8") as f:
        json.dump({"summary": summary, "rows": rows, "duplicates": dup_groups}, f, ensure_ascii=False, indent=1)

    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
