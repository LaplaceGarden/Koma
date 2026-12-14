from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.comfy_client import _should_bypass_proxy
from app.metadata_parser import _extract_a1111_parameters
from app.schemas import GenerateRequest
from app.tag_dict import tag_dictionary


def test_tag_dictionary_full_coverage_and_ranking() -> None:
    st = tag_dictionary.status()
    assert st["loaded"] is True
    # Merged multi-source Danbooru ZH dictionary (~342k+ tags) + built-in model meta tags
    assert st["entry_count"] > 340000, f"Unexpected entry_count: {st['entry_count']}"
    assert st["zh_entry_count"] > 240000, f"Unexpected zh_entry_count: {st['zh_entry_count']}"

    for en_tag in ("black shoes", "black hat", "see-through clothes", "hand on own hip"):
        hits = tag_dictionary.search(en_tag, 3)
        assert hits and hits[0]["tag"] == en_tag, f"Missing EN tag {en_tag}: {hits}"

    for short_exact in ("pin", "w", "no"):
        hits = tag_dictionary.search(short_exact, 5)
        assert hits and hits[0]["tag"] == short_exact, f"Exact match not #1 for {short_exact}: {hits}"

    bi_hits = tag_dictionary.search("碧", 10)
    assert any(h["tag"] == "blue eyes" for h in bi_hits), f"Alias prefix missed blue eyes: {bi_hits}"

    tshirt_hits = tag_dictionary.search("T恤", 5)
    assert tshirt_hits, "Mixed-case CJK query 'T恤' returned empty"
    ba_hits = tag_dictionary.search("碧蓝档案", 5)
    assert any(h["tag"] == "blue archive" for h in ba_hits), f"Alias 碧蓝档案 missed blue archive: {ba_hits}"
    th_hits = tag_dictionary.search("东方Project", 5)
    assert any(h["tag"] == "touhou" for h in th_hits), f"Alias 东方Project missed touhou: {th_hits}"

    # Verify high-accuracy synonyms & recent anime/game characters
    for zh_q, expected_tag in (
        ("黑丝", "black thighhighs"),
        ("芙莉莲", "frieren"),
        ("菲伦", "fern (sousou no frieren)"),
        ("芙宁娜", "furina (genshin impact)"),
        ("流萤", "firefly (honkai: star rail)"),
        ("星见雅", "hoshimi miyabi"),
    ):
        hits = tag_dictionary.search(zh_q, 5)
        assert any(h["tag"] == expected_tag for h in hits), f"Query '{zh_q}' missed '{expected_tag}': {hits}"

    # Verify built-in Illustrious / NoobAI / Pony meta tags
    for meta_tag in ("masterpiece", "best quality", "newest", "very aesthetic", "year 2025", "score 9"):
        hits = tag_dictionary.search(meta_tag, 3)
        assert hits and hits[0]["tag"] == meta_tag and hits[0]["zh"], f"Missing meta tag {meta_tag}: {hits}"

    assert tag_dictionary.lookup("1girl") == "一个女孩"
    assert tag_dictionary.lookup("highres") == "高分辨率"
    assert tag_dictionary.lookup("masterpiece") == "杰作"


def test_dict_updater_converters_and_status() -> None:
    import sqlite3
    import tempfile
    from app.dict_updater import (
        convert_ffdkj_sqlite_to_gz,
        convert_wangjue520_csv_to_gz,
        dict_update_manager,
    )
    from app.tag_dict import TagDictionary

    st = dict_update_manager.full_status()
    assert st["loaded"] is True
    assert len(st["sources"]) >= 3
    assert any(s["id"] == "wangjue520" and s["updatable"] for s in st["sources"])
    assert any(s["id"] == "ffdkj" and s["updatable"] for s in st["sources"])

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        src_csv = tmp_dir / "w.csv"
        src_csv.write_text(
            "标签,提示词写法,分类,图数,中文名,中文同义词,英文别名,日文/其他别名,说明\n"
            "frieren,frieren,角色,16882,芙莉莲,芙莉蓮,,,葬送的芙莉莲主角\n",
            encoding="utf-8-sig",
        )
        out_w = tmp_dir / "source_wangjue520.csv.gz"
        assert convert_wangjue520_csv_to_gz(src_csv, out_w) == 1

        src_db = tmp_dir / "f.sqlite"
        conn = sqlite3.connect(str(src_db))
        conn.execute("CREATE TABLE tags (name TEXT PRIMARY KEY, category INTEGER, cn_name TEXT, post_count INTEGER)")
        conn.execute("INSERT INTO tags VALUES ('long_tail_char', 4, '冷门角色', 25)")
        conn.commit()
        conn.close()
        out_f = tmp_dir / "source_ffdkj.csv.gz"
        assert convert_ffdkj_sqlite_to_gz(src_db, out_f) == 1

        td = TagDictionary(dict_dirs=[tmp_dir])
        assert td.lookup("frieren") == "芙莉莲"
        assert td.lookup("long_tail_char") == "冷门角色"
        hits = td.search("芙莉莲", 3)
        assert hits and hits[0]["category"] == 4 and hits[0]["post_count"] == 16882


def test_comfy_proxy_bypass_rules() -> None:
    for local_host in ("127.0.0.1", "localhost", "::1", "192.168.1.100", "172.18.0.2", "10.0.0.5", "workstation.local"):
        assert _should_bypass_proxy(local_host) is True, f"Should bypass proxy for {local_host}"
    for remote_host in ("comfy.example.com", "8.8.8.8"):
        assert _should_bypass_proxy(remote_host) is False, f"Should not bypass proxy for {remote_host}"


def test_a1111_lora_stripping_and_cfg_zero() -> None:
    parsed = _extract_a1111_parameters(
        "masterpiece, 1girl, <lora:my_style:0.8>, solo\n"
        "Negative prompt: lowres\n"
        "Steps: 20, CFG scale: 0, Seed: 42"
    )
    assert len(parsed["loras"]) == 1
    assert parsed["loras"][0]["name"] == "my_style"
    assert "<lora:" not in parsed["prompt"]
    assert "1girl" in parsed["prompt"] and "solo" in parsed["prompt"]

    req = GenerateRequest(cfg=0.0)
    assert req.cfg == 0.0


if __name__ == "__main__":
    test_tag_dictionary_full_coverage_and_ranking()
    test_dict_updater_converters_and_status()
    test_comfy_proxy_bypass_rules()
    test_a1111_lora_stripping_and_cfg_zero()
    print("ALL TESTS PASSED!")
