from __future__ import annotations

import csv
import gzip
import ipaddress
import json
import os
import socket
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from .config import BUILTIN_DICT_DIR, DICT_DIR
from .tag_dict import CATEGORY_NAME_TO_ID, tag_dictionary

SOURCES_META_FILE = "sources_meta.json"
MAX_DOWNLOAD_BYTES = 128 * 1024 * 1024  # 128 MB safety cap per dictionary file


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


DICT_SOURCES: list[dict[str, Any]] = [
    {
        "id": "model_meta",
        "name": "底模元标签词典（内置）",
        "repo": "Koma Built-in",
        "repo_url": "",
        "description": "Illustrious / NoobAI / Pony / Anima 常用画质词、年代词、美学词与负向起手词。",
        "kind": "builtin",
        "updatable": False,
        "local_file": "01_model_meta_zh.csv",
        "format": "csv4",
        "url": "",
    },
    {
        "id": "wangjue520",
        "name": "Danbooru 精校同义词词典",
        "repo": "wangjue520/danbooru-zh-dict",
        "repo_url": "https://github.com/wangjue520/danbooru-zh-dict",
        "description": "收录图数 ≥ 50 的约 12.5 万核心标签，含主译名与丰富中文同义词（如搜「黑丝」「芙莉莲」精准命中），画师保留原名不机翻。",
        "kind": "online",
        "updatable": True,
        "local_file": "source_wangjue520.csv.gz",
        "format": "wangjue520_csv",
        "url": "https://raw.githubusercontent.com/wangjue520/danbooru-zh-dict/main/dist/danbooru_zh_dict.csv",
    },
    {
        "id": "ffdkj",
        "name": "Danbooru 全量日更词典",
        "repo": "ffdkj/ffdkj-Danbooru_Tag-Chinese-English-Translation-Table",
        "repo_url": "https://github.com/ffdkj/ffdkj-Danbooru_Tag-Chinese-English-Translation-Table",
        "description": "每日更新的 34 万+ 全量标签库（图数 ≥ 10），覆盖最新二游/新番角色与冷门画师，作为精校词典的长尾补全。",
        "kind": "online",
        "updatable": True,
        "local_file": "source_ffdkj.csv.gz",
        "format": "ffdkj_sqlite",
        "url": "https://raw.githubusercontent.com/ffdkj/ffdkj-Danbooru_Tag-Chinese-English-Translation-Table/main/tag.sqlite",
    },
]

SOURCE_BY_ID: dict[str, dict[str, Any]] = {s["id"]: s for s in DICT_SOURCES}


def _meta_path() -> Path:
    return DICT_DIR / SOURCES_META_FILE


def _load_meta() -> dict[str, dict[str, Any]]:
    p = _meta_path()
    if not p.exists():
        return {}
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_meta(meta: dict[str, dict[str, Any]]) -> None:
    DICT_DIR.mkdir(parents=True, exist_ok=True)
    p = _meta_path()
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


_FAKE_IP_NET = ipaddress.ip_network("198.18.0.0/15")


def _is_forbidden_resolved_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    # Allow Clash / Mihomo / Sing-box TUN Fake-IP range (RFC 2544) when resolved from a domain name
    if isinstance(ip, ipaddress.IPv4Address) and ip in _FAKE_IP_NET:
        return False
    return not ip.is_global


def _is_forbidden_host(host: str) -> bool:
    h = (host or "").strip().lower().rstrip(".")
    if not h or h in ("localhost", "ip6-localhost", "ip6-loopback") or h.endswith(".local") or h.endswith(".internal"):
        return True
    try:
        ip = ipaddress.ip_address(h)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        return not ip.is_global
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(h, None, type=socket.SOCK_STREAM)
        for info in infos:
            addr = info[4][0]
            ip = ipaddress.ip_address(addr)
            if _is_forbidden_resolved_ip(ip):
                return True
    except socket.gaierror:
        # Allow DNS errors to fail naturally during HTTP connect (e.g. when using an HTTP proxy)
        return False
    return False


def validate_mirror_prefix(mirror_prefix: str) -> str:
    """Validate optional GitHub mirror prefix to prevent SSRF against loopback/private networks."""
    prefix = mirror_prefix.strip()
    if not prefix:
        return ""
    if "://" not in prefix:
        prefix = "https://" + prefix
    parsed = urlparse(prefix)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("镜像前缀仅支持 http:// 或 https:// 协议")
    if not parsed.hostname:
        raise ValueError("镜像前缀缺少有效域名")
    if parsed.username or parsed.password:
        raise ValueError("镜像前缀不允许包含认证凭据")
    if parsed.query or parsed.fragment:
        raise ValueError("镜像前缀不允许包含查询参数或锚点")
    if _is_forbidden_host(parsed.hostname):
        raise ValueError("镜像前缀不允许指向本机或内网地址")
    if not prefix.endswith("/"):
        prefix += "/"
    return prefix


def _validate_request_url_hook(request: httpx.Request) -> None:
    scheme = (request.url.scheme or "").lower()
    host = request.url.host or ""
    if scheme not in ("http", "https") or _is_forbidden_host(host):
        raise ValueError(f"已拦截不安全的下载目标地址: {request.url.host}")


def _apply_mirror(url: str, mirror_prefix: str) -> str:
    prefix = validate_mirror_prefix(mirror_prefix)
    if not prefix:
        return url
    return f"{prefix}{url}"


def convert_wangjue520_csv_to_gz(src_csv: Path, dst_gz: Path) -> int:
    """Convert wangjue520 9-column CSV into compact 4-column gzipped CSV (tag,category,post_count,zh_and_aliases)."""
    count = 0
    tmp_gz = dst_gz.with_name(dst_gz.name + ".tmp")
    try:
        with (
            src_csv.open("r", encoding="utf-8-sig", errors="replace", newline="") as fin,
            gzip.open(tmp_gz, "wt", encoding="utf-8", newline="", compresslevel=6) as fout,
        ):
            reader = csv.reader(fin)
            writer = csv.writer(fout)
            for row in reader:
                if not row:
                    continue
                tag = row[0].strip()
                if not tag or (
                    tag in ("标签", "tag", "name")
                    and len(row) >= 2
                    and row[1].strip() in ("提示词写法", "category", "zh", "cn_name")
                ):
                    continue
                if len(row) < 6:
                    continue
                cat_raw = row[2].strip()
                cat = int(cat_raw) if cat_raw.isdigit() else CATEGORY_NAME_TO_ID.get(cat_raw, -1)
                post_count = int(row[3].strip()) if row[3].strip().isdigit() else 0
                zh_main = row[4].strip()
                zh_syn = row[5].strip()
                zh_all = "|".join(p for p in (zh_main, zh_syn) if p)
                writer.writerow([tag, cat, post_count, zh_all])
                count += 1
        with tag_dictionary.lock:
            os.replace(tmp_gz, dst_gz)
    finally:
        if tmp_gz.exists():
            try:
                tmp_gz.unlink()
            except Exception:
                pass
    return count


def convert_ffdkj_sqlite_to_gz(src_sqlite: Path, dst_gz: Path) -> int:
    """Convert ffdkj SQLite database into compact 4-column gzipped CSV (tag,category,post_count,zh)."""
    count = 0
    tmp_gz = dst_gz.with_name(dst_gz.name + ".tmp")
    conn = sqlite3.connect(str(src_sqlite))
    try:
        tables = [
            r[0]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
        ]
        target_table = None
        col_map: dict[str, str] = {}
        for tbl in tables:
            cols = [r[1] for r in conn.execute(f'PRAGMA table_info("{tbl}")').fetchall()]
            lower_cols = {c.lower(): c for c in cols}
            if "name" in lower_cols and ("cn_name" in lower_cols or "zh" in lower_cols):
                target_table = tbl
                col_map = {
                    "name": lower_cols["name"],
                    "category": lower_cols.get("category", ""),
                    "post_count": lower_cols.get("post_count", ""),
                    "cn_name": lower_cols.get("cn_name") or lower_cols["zh"],
                }
                break
        if not target_table:
            raise ValueError("SQLite 文件中未找到合法的标签数据表")

        cat_expr = f'"{col_map["category"]}"' if col_map["category"] else "-1"
        cnt_expr = f'"{col_map["post_count"]}"' if col_map["post_count"] else "0"
        order_expr = f'ORDER BY "{col_map["post_count"]}" DESC' if col_map["post_count"] else ""
        sql = f'SELECT "{col_map["name"]}", {cat_expr}, {cnt_expr}, "{col_map["cn_name"]}" FROM "{target_table}" {order_expr}'

        with gzip.open(tmp_gz, "wt", encoding="utf-8", newline="", compresslevel=6) as fout:
            writer = csv.writer(fout)
            for name, cat, post_count, cn_name in conn.execute(sql):
                tag = str(name or "").strip()
                if not tag:
                    continue
                cat_int = int(cat) if cat is not None and str(cat).lstrip("-").isdigit() else -1
                cnt_int = int(post_count) if post_count is not None and str(post_count).isdigit() else 0
                zh = str(cn_name or "").strip()
                writer.writerow([tag, cat_int, cnt_int, zh])
                count += 1
        with tag_dictionary.lock:
            os.replace(tmp_gz, dst_gz)
    finally:
        conn.close()
        if tmp_gz.exists():
            try:
                tmp_gz.unlink()
            except Exception:
                pass
    return count


class DictUpdateManager:
    """Manages multi-source dictionary status and background online updates."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._state: dict[str, Any] = {
            "updating": False,
            "phase": "idle",  # idle | downloading | converting | reloading | done | error
            "current_source_id": "",
            "current_source_name": "",
            "completed_sources": 0,
            "total_sources": 0,
            "downloaded_bytes": 0,
            "total_bytes": 0,
            "percent": 0,
            "started_at": None,
            "finished_at": None,
            "results": [],
            "error": "",
        }

    def get_sources_status(self) -> list[dict[str, Any]]:
        meta = _load_meta()
        items: list[dict[str, Any]] = []
        for src in DICT_SOURCES:
            sid = src["id"]
            m = meta.get(sid, {})
            if src["kind"] == "builtin":
                p = BUILTIN_DICT_DIR / src["local_file"]
                installed = p.exists()
                size_bytes = p.stat().st_size if installed else 0
                items.append({
                    **src,
                    "installed": installed,
                    "using_downloaded": False,
                    "size_bytes": size_bytes,
                    "entry_count": m.get("entry_count"),
                    "updated_at": None,
                    "last_error": "",
                })
            else:
                p = DICT_DIR / src["local_file"]
                installed = p.exists() and p.is_file() and p.stat().st_size > 0
                size_bytes = p.stat().st_size if installed else 0
                items.append({
                    **src,
                    "installed": installed,
                    "using_downloaded": installed,
                    "size_bytes": size_bytes,
                    "entry_count": m.get("entry_count") if installed else None,
                    "updated_at": m.get("updated_at") if installed else None,
                    "last_error": m.get("last_error", ""),
                })
        return items

    def get_update_state(self) -> dict[str, Any]:
        with self._lock:
            return {
                **self._state,
                "results": list(self._state["results"]),
            }

    def full_status(self) -> dict[str, Any]:
        base = tag_dictionary.status()
        base["sources"] = self.get_sources_status()
        base["update_state"] = self.get_update_state()
        return base

    def start_update(self, source_ids: list[str] | None = None, mirror_prefix: str = "") -> dict[str, Any]:
        # Validate mirror_prefix upfront before acquiring worker thread
        validated_mirror = validate_mirror_prefix(mirror_prefix)
        with self._lock:
            if self._state["updating"]:
                return {"started": False, "already_running": True, "update_state": self.get_update_state()}

            if source_ids:
                targets = [SOURCE_BY_ID[sid] for sid in source_ids if sid in SOURCE_BY_ID and SOURCE_BY_ID[sid]["updatable"]]
            else:
                targets = [s for s in DICT_SOURCES if s["updatable"]]

            if not targets:
                return {"started": False, "error": "没有可更新的在线词典源", "update_state": self.get_update_state()}

            self._state = {
                "updating": True,
                "phase": "downloading",
                "current_source_id": targets[0]["id"],
                "current_source_name": targets[0]["name"],
                "completed_sources": 0,
                "total_sources": len(targets),
                "downloaded_bytes": 0,
                "total_bytes": 0,
                "percent": 0,
                "started_at": _utc_now(),
                "finished_at": None,
                "results": [],
                "error": "",
            }

            t = threading.Thread(
                target=self._run_update_worker,
                args=(targets, validated_mirror),
                daemon=True,
                name="koma-dict-updater",
            )
            t.start()
            return {"started": True, "already_running": False, "update_state": self.get_update_state()}

    def _run_update_worker(self, targets: list[dict[str, Any]], mirror_prefix: str) -> None:
        DICT_DIR.mkdir(parents=True, exist_ok=True)
        results: list[dict[str, Any]] = []
        any_succeeded = False

        for idx, src in enumerate(targets):
            sid = src["id"]
            sname = src["name"]
            download_url = _apply_mirror(src["url"], mirror_prefix)
            tmp_raw = DICT_DIR / f".download_{sid}_{int(time.time())}.tmp"
            dst_gz = DICT_DIR / src["local_file"]

            with self._lock:
                self._state.update({
                    "phase": "downloading",
                    "current_source_id": sid,
                    "current_source_name": sname,
                    "completed_sources": idx,
                    "downloaded_bytes": 0,
                    "total_bytes": 0,
                    "percent": 0,
                })

            try:
                timeout = httpx.Timeout(connect=20.0, read=180.0, write=30.0, pool=20.0)
                with httpx.Client(
                    follow_redirects=True,
                    timeout=timeout,
                    event_hooks={"request": [_validate_request_url_hook]},
                ) as client:
                    with client.stream("GET", download_url, headers={"User-Agent": "Koma-DictUpdater/1.0"}) as resp:
                        resp.raise_for_status()
                        total = int(resp.headers.get("content-length") or 0)
                        if total > MAX_DOWNLOAD_BYTES:
                            raise ValueError(f"词典文件过大（超过 {MAX_DOWNLOAD_BYTES // (1024 * 1024)} MB 上限）")
                        downloaded = 0
                        with tmp_raw.open("wb") as f:
                            for chunk in resp.iter_bytes(chunk_size=65536):
                                if not chunk:
                                    continue
                                downloaded += len(chunk)
                                if downloaded > MAX_DOWNLOAD_BYTES:
                                    raise ValueError(f"下载体积超过 {MAX_DOWNLOAD_BYTES // (1024 * 1024)} MB 安全上限，已中止")
                                f.write(chunk)
                                pct = int(downloaded * 100 / total) if total > 0 else 0
                                with self._lock:
                                    self._state["downloaded_bytes"] = downloaded
                                    self._state["total_bytes"] = total
                                    self._state["percent"] = min(pct, 99)

                with self._lock:
                    self._state["phase"] = "converting"
                    self._state["percent"] = 99

                if src["format"] == "wangjue520_csv":
                    entry_count = convert_wangjue520_csv_to_gz(tmp_raw, dst_gz)
                elif src["format"] == "ffdkj_sqlite":
                    entry_count = convert_ffdkj_sqlite_to_gz(tmp_raw, dst_gz)
                else:
                    raise ValueError(f"不支持的词典格式: {src['format']}")

                if entry_count <= 0:
                    raise ValueError("下载的词典文件为空或解析失败")

                now = _utc_now()
                with self._lock:
                    meta = _load_meta()
                    meta[sid] = {
                        "updated_at": now,
                        "entry_count": entry_count,
                        "file_size": dst_gz.stat().st_size,
                        "last_error": "",
                    }
                    _save_meta(meta)
                any_succeeded = True
                results.append({
                    "id": sid,
                    "name": sname,
                    "ok": True,
                    "entry_count": entry_count,
                    "updated_at": now,
                    "error": "",
                })
            except Exception as exc:
                err_msg = str(exc) or exc.__class__.__name__
                with self._lock:
                    meta = _load_meta()
                    prev = meta.get(sid, {})
                    prev["last_error"] = err_msg
                    meta[sid] = prev
                    _save_meta(meta)
                results.append({
                    "id": sid,
                    "name": sname,
                    "ok": False,
                    "entry_count": 0,
                    "updated_at": None,
                    "error": err_msg,
                })
            finally:
                if tmp_raw.exists():
                    try:
                        tmp_raw.unlink()
                    except Exception:
                        pass

        if any_succeeded:
            with self._lock:
                self._state["phase"] = "reloading"
            tag_dictionary.reload()

        all_failed = all(not r["ok"] for r in results)
        with self._lock:
            self._state.update({
                "updating": False,
                "phase": "error" if all_failed else "done",
                "completed_sources": len(targets),
                "percent": 100 if not all_failed else self._state["percent"],
                "finished_at": _utc_now(),
                "results": results,
                "error": results[0]["error"] if all_failed and results else "",
            })

    def reset_source(self, source_id: str) -> dict[str, Any]:
        src = SOURCE_BY_ID.get(source_id)
        if not src or not src["updatable"]:
            raise ValueError("指定的词典源不可重置")
        with self._lock:
            if self._state["updating"]:
                raise RuntimeError("词典正在更新中，请等待更新完成后再重置")
            p = DICT_DIR / src["local_file"]
            with tag_dictionary.lock:
                if p.exists():
                    p.unlink()
            meta = _load_meta()
            if source_id in meta:
                del meta[source_id]
                _save_meta(meta)
        tag_dictionary.reload()
        return self.full_status()


dict_update_manager = DictUpdateManager()
