from __future__ import annotations

import csv
import gzip
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

from .config import BUILTIN_DICT_DIR, DICT_DIR

_LEADING_DIGITS_RE = re.compile(r"^\d+(?=(?:超高|高|低)分辨率)")
_TRAILING_NSFW_MARKER_RE = re.compile(r"\|禁$")
_ALIAS_SPLIT_RE = re.compile(r"[|、]+")
_OUTER_PARENS_RE = re.compile(r"^[（(](.+)[）)]$")

CATEGORY_NAME_TO_ID: dict[str, int] = {
    "通用": 0,
    "general": 0,
    "画师": 1,
    "artist": 1,
    "艺术家": 1,
    "作品": 3,
    "版权": 3,
    "copyright": 3,
    "角色": 4,
    "character": 4,
    "元标签": 5,
    "元数据": 5,
    "meta": 5,
}

CATEGORY_ID_TO_LABEL: dict[int, str] = {
    0: "通用",
    1: "画师",
    3: "作品",
    4: "角色",
    5: "元标签",
}

# Managed online dictionary filenames in priority order (higher priority first)
MANAGED_SOURCE_FILES: tuple[str, ...] = (
    "source_wangjue520.csv.gz",
    "source_ffdkj.csv.gz",
)


@dataclass(frozen=True, slots=True)
class DictEntry:
    tag: str                          # Display tag with spaces (e.g. "long hair")
    tag_lower: str                    # Lowercased space form
    raw_lower: str                    # Lowercased underscore form (e.g. "long_hair")
    zh: str                           # Concise primary Chinese label (may be "" for EN-only/artist tags)
    zh_all: str                       # Cleaned full Chinese aliases (e.g. "长发|齐腰")
    zh_lower: str                     # Lowercased zh_all for substring search
    zh_parts_lower: tuple[str, ...]   # Lowercased individual alias segments for exact/prefix search
    category: int                     # Danbooru category: 0=general, 1=artist, 3=copyright, 4=character, 5=meta, -1=unknown
    post_count: int                   # Danbooru post count (0 if unknown)
    rank: int                         # Popularity rank (0 = most frequent)


def _clean_zh(raw_zh: str) -> tuple[str, str, tuple[str, ...]]:
    """Return (primary_concise_zh, cleaned_full_zh, lowercased_parts)."""
    text = raw_zh.strip()
    if not text:
        return "", "", ()
    parts: list[str] = []
    index_parts: list[str] = []
    for seg in text.split("|"):
        s = seg.strip()
        if not s or s == "禁":
            continue
        s = _LEADING_DIGITS_RE.sub("", s).strip()
        if s and s not in parts:
            parts.append(s)
        for sub in _ALIAS_SPLIT_RE.split(s):
            sub_clean = sub.strip()
            if not sub_clean or sub_clean == "禁":
                continue
            low = sub_clean.lower()
            if low not in index_parts:
                index_parts.append(low)
            m = _OUTER_PARENS_RE.match(sub_clean)
            if m:
                inner = m.group(1).strip().lower()
                if inner and inner not in index_parts:
                    index_parts.append(inner)
    if not parts:
        cleaned = _TRAILING_NSFW_MARKER_RE.sub("", text).strip()
        if not cleaned:
            return "", "", ()
        return cleaned, cleaned, (cleaned.lower(),)
    return parts[0], "|".join(parts), tuple(index_parts)


def _parse_category(raw: str) -> int:
    s = raw.strip().lower()
    if not s:
        return -1
    if s.isdigit():
        return int(s)
    return CATEGORY_NAME_TO_ID.get(s, -1)


def _parse_int(raw: str) -> int:
    s = raw.strip()
    if not s:
        return 0
    try:
        return int(s)
    except ValueError:
        return 0


def _iter_csv_rows(path: Path) -> Iterator[list[str]]:
    if path.name.endswith(".gz"):
        with gzip.open(path, "rt", encoding="utf-8-sig", errors="replace", newline="") as f:
            yield from csv.reader(f)
    else:
        with path.open("r", encoding="utf-8-sig", errors="replace", newline="") as f:
            yield from csv.reader(f)


def _parse_row(row: list[str]) -> tuple[str, int, int, str] | None:
    """
    Parse a row from supported dictionary CSV schemas into (raw_tag, category, post_count, raw_zh).
    Supported formats:
      - 9-col wangjue520 CSV: 标签,提示词写法,分类,图数,中文名,中文同义词,英文别名,日文/其他别名,说明
      - 4-col standard CSV:   tag,category,post_count,zh_or_aliases
      - 2-col legacy CSV:     tag,zh_translation
      - 1-col EN-only CSV:    tag
    """
    if not row:
        return None
    raw_tag = row[0].strip()
    if not raw_tag or raw_tag.startswith("#"):
        return None
    # Skip header rows
    if raw_tag in ("标签", "tag", "name") and len(row) >= 2 and row[1].strip() in ("提示词写法", "category", "zh", "cn_name"):
        return None

    ncols = len(row)
    if ncols >= 6 and (row[2].strip() in CATEGORY_NAME_TO_ID or row[2].strip().isdigit()) and row[3].strip().isdigit():
        # wangjue520 9-column format
        cat = _parse_category(row[2])
        count = _parse_int(row[3])
        zh_main = row[4].strip()
        zh_syn = row[5].strip()
        raw_zh = "|".join(p for p in (zh_main, zh_syn) if p)
        return raw_tag, cat, count, raw_zh

    if ncols >= 4 and (row[1].strip().isdigit() or row[1].strip().lower() in CATEGORY_NAME_TO_ID) and row[2].strip().isdigit():
        # 4-column format: tag,category,post_count,zh_or_aliases
        cat = _parse_category(row[1])
        count = _parse_int(row[2])
        raw_zh = row[3].strip()
        return raw_tag, cat, count, raw_zh

    if ncols >= 2:
        return raw_tag, -1, 0, row[1].strip()

    return raw_tag, -1, 0, ""


def _list_dict_files_in_dir(d: Path) -> list[Path]:
    if not d.exists() or not d.is_dir():
        return []
    files: list[Path] = []
    for p in d.iterdir():
        if not p.is_file():
            continue
        name = p.name
        if name.startswith("."):
            continue
        if name.endswith(".csv") or name.endswith(".csv.gz"):
            files.append(p)
    return sorted(files, key=lambda p: p.name)


class TagDictionary:
    """
    100% offline multi-source Danbooru EN <-> ZH tag dictionary.
    Loading priority:
      1. User custom CSV/CSV.GZ files in `data/dict/` (excluding managed `source_*.csv.gz`)
      2. Built-in high-priority meta files in `backend/app/assets/dict/` (`0*.csv*`)
      3. Managed downloaded online dictionaries in `data/dict/` (`source_wangjue520.csv.gz`, `source_ffdkj.csv.gz`)
      4. Built-in bundled offline dictionaries in `backend/app/assets/dict/` (e.g. `danbooru_zh.csv.gz`)
    """

    def __init__(self, dict_dirs: list[Path] | None = None) -> None:
        self.dict_dirs = dict_dirs
        self._lock = threading.RLock()
        self._loaded = False
        self._entries: list[DictEntry] = []
        self._by_key: dict[str, DictEntry] = {}
        self._by_zh_exact: dict[str, list[DictEntry]] = {}
        self._files: list[str] = []
        self._file_stats: list[dict[str, Any]] = []

    def _collect_ordered_files(self) -> list[Path]:
        if self.dict_dirs is not None:
            ordered: list[Path] = []
            for d in self.dict_dirs:
                ordered.extend(_list_dict_files_in_dir(d))
            return ordered

        user_files = _list_dict_files_in_dir(DICT_DIR)
        builtin_files = _list_dict_files_in_dir(BUILTIN_DICT_DIR)

        managed_set = set(MANAGED_SOURCE_FILES)
        user_custom = [p for p in user_files if p.name not in managed_set and not p.name.startswith("source_")]
        builtin_meta = [p for p in builtin_files if p.name.startswith("0")]
        builtin_rest = [p for p in builtin_files if not p.name.startswith("0")]

        managed_present: list[Path] = []
        for fname in MANAGED_SOURCE_FILES:
            candidate = DICT_DIR / fname
            if candidate.exists() and candidate.is_file():
                managed_present.append(candidate)
        for p in user_files:
            if p.name.startswith("source_") and p.name not in managed_set:
                managed_present.append(p)

        return user_custom + builtin_meta + managed_present + builtin_rest

    @property
    def lock(self) -> threading.RLock:
        return self._lock

    def _ensure_loaded(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            self._load_unlocked()

    def reload(self) -> dict[str, Any]:
        with self._lock:
            self._loaded = False
            self._load_unlocked()
            return self.status()

    def _load_unlocked(self) -> None:
        raw_items: list[tuple[int, int, DictEntry]] = []
        by_key: dict[str, DictEntry] = {}
        loaded_files: list[str] = []
        file_stats: list[dict[str, Any]] = []

        load_seq = 0
        for csv_path in self._collect_ordered_files():
            file_added = 0
            try:
                for row in _iter_csv_rows(csv_path):
                    parsed = _parse_row(row)
                    if parsed is None:
                        continue
                    raw_tag, cat, post_count, raw_zh = parsed
                    display_tag = raw_tag.replace("_", " ").strip()
                    tag_lower = display_tag.lower()
                    raw_lower = raw_tag.lower()
                    if not tag_lower:
                        continue

                    existing = by_key.get(tag_lower)
                    if existing is not None:
                        merged_cat = existing.category if existing.category >= 0 else cat
                        merged_count = max(existing.post_count, post_count)
                        need_zh_backfill = (not existing.zh) and (merged_cat != 1) and bool(raw_zh)
                        need_meta_backfill = (merged_cat != existing.category) or (merged_count != existing.post_count)
                        if not need_zh_backfill and not need_meta_backfill:
                            continue

                        if need_zh_backfill:
                            primary_zh, all_zh, parts_lower = _clean_zh(raw_zh)
                        else:
                            primary_zh, all_zh, parts_lower = existing.zh, existing.zh_all, existing.zh_parts_lower

                        updated = DictEntry(
                            tag=existing.tag,
                            tag_lower=existing.tag_lower,
                            raw_lower=existing.raw_lower,
                            zh=primary_zh,
                            zh_all=all_zh,
                            zh_lower=all_zh.lower(),
                            zh_parts_lower=parts_lower,
                            category=merged_cat,
                            post_count=merged_count,
                            rank=existing.rank,
                        )
                        by_key[tag_lower] = updated
                        if raw_lower != tag_lower:
                            by_key[raw_lower] = updated
                        continue

                    primary_zh, all_zh, parts_lower = _clean_zh(raw_zh)
                    entry = DictEntry(
                        tag=display_tag,
                        tag_lower=tag_lower,
                        raw_lower=raw_lower,
                        zh=primary_zh,
                        zh_all=all_zh,
                        zh_lower=all_zh.lower(),
                        zh_parts_lower=parts_lower,
                        category=cat,
                        post_count=post_count,
                        rank=load_seq,
                    )
                    by_key[tag_lower] = entry
                    if raw_lower != tag_lower:
                        by_key[raw_lower] = entry
                    raw_items.append((post_count, load_seq, entry))
                    load_seq += 1
                    file_added += 1

                if file_added > 0:
                    loaded_files.append(csv_path.name)
                    file_stats.append({
                        "file": csv_path.name,
                        "dir": str(csv_path.parent),
                        "added_count": file_added,
                        "size_bytes": csv_path.stat().st_size,
                    })
            except Exception:
                continue

        # Refresh entries with any backfilled translations and sort by popularity (post_count DESC, load_seq ASC)
        has_counts = any(item[0] > 0 for item in raw_items)
        resolved: list[tuple[int, int, DictEntry]] = []
        for _, seq, orig in raw_items:
            latest = by_key[orig.tag_lower]
            resolved.append((latest.post_count, seq, latest))

        if has_counts:
            resolved.sort(key=lambda item: (-item[0], item[1]))

        entries: list[DictEntry] = []
        final_by_key: dict[str, DictEntry] = {}
        by_zh_exact: dict[str, list[DictEntry]] = {}

        for rank, (_, _, e) in enumerate(resolved):
            ranked = DictEntry(
                tag=e.tag,
                tag_lower=e.tag_lower,
                raw_lower=e.raw_lower,
                zh=e.zh,
                zh_all=e.zh_all,
                zh_lower=e.zh_lower,
                zh_parts_lower=e.zh_parts_lower,
                category=e.category,
                post_count=e.post_count,
                rank=rank,
            )
            entries.append(ranked)
            final_by_key[ranked.tag_lower] = ranked
            if ranked.raw_lower != ranked.tag_lower:
                final_by_key[ranked.raw_lower] = ranked
            for part in ranked.zh_parts_lower:
                bucket = by_zh_exact.get(part)
                if bucket is None:
                    by_zh_exact[part] = [ranked]
                elif len(bucket) < 16:
                    bucket.append(ranked)

        self._entries = entries
        self._by_key = final_by_key
        self._by_zh_exact = by_zh_exact
        self._files = loaded_files
        self._file_stats = file_stats
        self._loaded = True

    def status(self) -> dict[str, Any]:
        self._ensure_loaded()
        zh_count = sum(1 for e in self._entries if e.zh)
        return {
            "loaded": len(self._entries) > 0,
            "entry_count": len(self._entries),
            "zh_entry_count": zh_count,
            "files": list(self._files),
            "file_stats": list(self._file_stats),
            "dict_dir": str(BUILTIN_DICT_DIR),
            "user_dict_dir": str(DICT_DIR),
        }

    def lookup(self, text: str) -> str:
        """Return concise Chinese label for an English tag, or '' if not found."""
        self._ensure_loaded()
        key = text.strip().replace(r"\(", "(").replace(r"\)", ")").lower()
        if not key:
            return ""
        entry = self._by_key.get(key)
        if entry:
            return entry.zh
        alt = key.replace("_", " ") if "_" in key else key.replace(" ", "_")
        entry = self._by_key.get(alt)
        return entry.zh if entry else ""

    def lookup_batch(self, texts: list[str]) -> dict[str, str]:
        self._ensure_loaded()
        out: dict[str, str] = {}
        for t in texts:
            zh = self.lookup(t)
            if zh:
                out[t] = zh
        return out

    def search(self, query: str, limit: int = 15) -> list[dict[str, Any]]:
        """
        Fast offline bidirectional search (English or Chinese).
        Ranked by: O(1) exact match -> prefix match -> substring match, tie-broken by Danbooru popularity.
        """
        self._ensure_loaded()
        q = query.strip().replace(r"\(", "(").replace(r"\)", ")").lower()
        if not q or not self._entries:
            return []

        q_space = q.replace("_", " ")
        q_under = q.replace(" ", "_")
        cap = max(1, min(int(limit), 50))
        is_cjk = any("\u4e00" <= ch <= "\u9fff" for ch in q)

        exact: list[DictEntry] = []
        seen_tags: set[str] = set()

        # 1. O(1) exact matches first so low-frequency exact hits are never missed
        if is_cjk:
            for e in self._by_zh_exact.get(q, ()):
                if e.tag_lower not in seen_tags:
                    seen_tags.add(e.tag_lower)
                    exact.append(e)
        else:
            for key in (q_space, q_under):
                e = self._by_key.get(key)
                if e and e.tag_lower not in seen_tags:
                    seen_tags.add(e.tag_lower)
                    exact.append(e)
            for e in self._by_zh_exact.get(q, ()):
                if e.tag_lower not in seen_tags:
                    seen_tags.add(e.tag_lower)
                    exact.append(e)

        prefix: list[DictEntry] = []
        contains: list[DictEntry] = []

        # 2. Scan frequency-ordered entries for prefix & substring matches
        for e in self._entries:
            if e.tag_lower in seen_tags:
                continue
            if is_cjk:
                if not e.zh_lower:
                    continue
                if any(part.startswith(q) for part in e.zh_parts_lower):
                    prefix.append(e)
                elif q in e.zh_lower:
                    contains.append(e)
            else:
                if e.tag_lower.startswith(q_space) or e.raw_lower.startswith(q_under):
                    prefix.append(e)
                elif q_space in e.tag_lower or (e.zh_lower and q in e.zh_lower):
                    contains.append(e)

            # Safe early exit: exact matches were already collected in O(1),
            # so once prefix alone fills the remaining cap, no lower-frequency item can rank higher.
            if len(exact) + len(prefix) >= cap:
                break

        merged = (exact + prefix + contains)[:cap]
        return [
            {
                "tag": e.tag,
                "zh": e.zh,
                "zh_all": e.zh_all,
                "category": e.category,
                "category_label": CATEGORY_ID_TO_LABEL.get(e.category, ""),
                "post_count": e.post_count,
                "rank": e.rank,
            }
            for e in merged
        ]


tag_dictionary = TagDictionary()
