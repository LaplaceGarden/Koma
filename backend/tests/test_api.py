from __future__ import annotations

import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

# Use an isolated temporary data directory for clean test execution
TEST_DATA_DIR = Path(tempfile.mkdtemp(prefix="koma_test_"))
os.environ["KOMA_DATA_DIR"] = str(TEST_DATA_DIR)

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402


def run_all_tests() -> None:
    try:
        with TestClient(app) as client:
            # 1. Health & System status
            r = client.get("/api/health")
            assert r.status_code == 200 and r.json()["status"] == "ok"

            r = client.get("/api/system/status")
            assert r.status_code == 200
            status = r.json()
            assert status["counts"]["categories"] >= 8
            assert status["counts"]["tags"] >= 40
            print("[PASS] 1. Health & seeded SQLite verified")

            # 2. Categories & Tags CRUD
            r = client.post(
                "/api/tags/categories",
                json={"name": "画师专精", "description": "特定画师测试", "color_token": "pink", "sort_order": 99},
            )
            assert r.status_code == 200, r.text
            cat_id = r.json()["id"]

            r = client.patch(f"/api/tags/categories/{cat_id}", json={"description": "已更新描述"})
            assert r.status_code == 200 and r.json()["description"] == "已更新描述"

            r = client.post(
                "/api/tags",
                json={
                    "category_id": cat_id,
                    "text": "artist:sample_painter",
                    "label_zh": "示例画师",
                    "polarity": "positive",
                    "default_weight": 1.15,
                    "model_hint": "illustrious",
                    "notes": "测试备注",
                    "is_favorite": True,
                },
            )
            assert r.status_code == 200, r.text
            tag_id = r.json()["id"]

            r = client.patch(f"/api/tags/{tag_id}", json={"label_zh": "示例画师(改)", "default_weight": 1.2})
            assert r.status_code == 200 and r.json()["default_weight"] == 1.2

            # Batch parse Booru prompt with weights
            r = client.post(
                "/api/tags/batch-import",
                json={
                    "raw_prompt": "starry night, (glowing petals:1.25), translucent wings, starry night",
                    "category_id": cat_id,
                    "polarity": "positive",
                    "model_hint": "anima",
                },
            )
            assert r.status_code == 200 and r.json()["created"] == 3, r.text

            # Export & delete tag
            exp = client.get("/api/tags/export").json()
            assert len(exp["tags"]) >= 44
            assert client.delete(f"/api/tags/{tag_id}").status_code == 200

            # Safe category deletion migrating tags to first category
            first_cat_id = client.get("/api/tags/categories").json()[0]["id"]
            assert client.delete(f"/api/tags/categories/{cat_id}?move_to_category_id={first_cat_id}").status_code == 200
            print("[PASS] 2. Categories & Prompt Tags CRUD + batch parse + safe migration verified")

            # 3. Workflow builder verification (Illustrious-XL + LoRA & Anima UNET/Qwen)
            r = client.post(
                "/api/generate/preview-workflow",
                json={
                    "model_arch": "illustrious",
                    "checkpoint": "illustriousXL_v10.safetensors",
                    "loras": [{"name": "style_a.safetensors", "strength_model": 0.75, "strength_clip": 0.75, "enabled": True}],
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}, {"text": "silver hair", "weight": 1.2, "muted": False}],
                    "negative_tags": [{"text": "lowres", "weight": 1.0, "muted": False}],
                    "steps": 28,
                    "cfg": 6.0,
                },
            )
            assert r.status_code == 200, r.text
            wf_il = r.json()["workflow"]
            classes_il = {node["class_type"] for node in wf_il.values()}
            assert {"CheckpointLoaderSimple", "LoraLoader", "KSampler", "VAEDecode", "SaveImage"} <= classes_il

            r = client.post(
                "/api/generate/preview-workflow",
                json={
                    "model_arch": "anima",
                    "unet_name": "anima_aesthetic_v1.safetensors",
                    "clip_name": "qwen_3_06b_base.safetensors",
                    "clip_type": "qwen_image",
                    "vae_name": "qwen_image_vae.safetensors",
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}],
                    "natural_prompt": "A serene night street with neon rain reflections.",
                    "steps": 25,
                    "cfg": 5.0,
                },
            )
            assert r.status_code == 200, r.text
            wf_an = r.json()["workflow"]
            classes_an = {node["class_type"] for node in wf_an.values()}
            assert {"UNETLoader", "CLIPLoader", "VAELoader", "KSampler", "VAEDecode", "SaveImage"} <= classes_an
            print("[PASS] 3. ComfyUI Illustrious-XL & Anima workflow graph builders verified")

            # 4. Sandbox End-to-End Generation + PNG Metadata Roundtrip + Thumbnail Caching
            r = client.post(
                "/api/generate",
                json={
                    "engine": "sandbox",
                    "model_arch": "illustrious",
                    "positive_tags": [
                        {"text": "1girl", "weight": 1.0, "muted": False},
                        {"text": "cherry blossoms", "weight": 1.1, "muted": False},
                    ],
                    "negative_tags": [{"text": "worst quality", "weight": 1.0, "muted": False}],
                    "steps": 12,
                    "cfg": 6.0,
                    "width": 512,
                    "height": 768,
                    "seed": 424242,
                    "batch_size": 1,
                },
            )
            assert r.status_code == 200, r.text
            job_id = r.json()["id"]

            # Wait briefly for async sandbox job to finish
            art_id = None
            for _ in range(40):
                jobs = client.get("/api/generate/jobs?limit=5").json()
                match = next((j for j in jobs if j["id"] == job_id), None)
                if match and match["status"] == "completed":
                    art_id = match["artifact_ids"][0]
                    break
                time.sleep(0.15)
            assert art_id is not None, "Sandbox generation did not complete in time"

            art = client.get(f"/api/artifacts/{art_id}").json()
            assert art["seed"] == "424242"
            assert art["steps"] == 12
            assert "cherry blossoms" in art["prompt"]
            assert art["width"] == 512 and art["height"] == 768

            # Verify original & lazy WebP thumbnail streaming
            img_r = client.get(f"/api/artifacts/{art_id}/image")
            assert img_r.status_code == 200 and len(img_r.content) > 1000
            thumb_r = client.get(f"/api/artifacts/{art_id}/thumb?w=320")
            assert thumb_r.status_code == 200 and thumb_r.headers["content-type"] == "image/webp"
            assert len(thumb_r.content) < len(img_r.content)
            print("[PASS] 4. Sandbox generation, embedded PNG metadata parse, and WebP thumbnail verified")

            # 5. Artifacts Update, Extract Tags, Duplicate Hardlink Dedupe, PNG->WebP with EXIF preservation
            upd = client.patch(
                f"/api/artifacts/{art_id}",
                json={"is_favorite": True, "rating": 5, "notes": "黄金构图", "custom_tags": ["壁纸", "樱花"]},
            )
            assert upd.status_code == 200 and upd.json()["rating"] == 5 and upd.json()["is_favorite"] is True

            # Create an exact physical duplicate in a second zero-copy watched folder to test hardlink dedupe!
            extra_dir = TEST_DATA_DIR / "extra_watch"
            extra_dir.mkdir(parents=True, exist_ok=True)
            dup_copy = extra_dir / "duplicate_copy.png"
            shutil.copy2(art["file_path"], dup_copy)

            wf_resp = client.post("/api/system/folders", json={"name": "外部目录", "path": str(extra_dir)})
            assert wf_resp.status_code == 200, wf_resp.text

            dups = client.get("/api/system/storage/duplicates").json()
            assert len(dups) == 1 and dups[0]["physical_copies"] == 2

            dedupe_res = client.post(
                "/api/system/storage/dedupe",
                json={"mode": "hardlink", "keep_strategy": "favorited_or_oldest"},
            ).json()
            assert dedupe_res["processed_files"] == 1 and dedupe_res["freed_bytes"] > 0
            # Verify both paths now share the exact same physical inode!
            assert os.stat(art["file_path"]).st_ino == os.stat(dup_copy).st_ino
            # And duplicate scanner now reports 0 physical duplicates!
            assert len(client.get("/api/system/storage/duplicates").json()) == 0

            # Test PNG -> WebP conversion while preserving metadata
            opt = client.post(
                "/api/system/storage/optimize-webp",
                json={"lossless": False, "quality": 90, "min_size_kb": 1, "limit": 10},
            ).json()
            assert opt["converted"] >= 1 and opt["saved_bytes"] > 0

            # Re-read metadata directly from the converted WebP file on disk to prove metadata survived!
            from app.metadata_parser import extract_image_metadata

            converted_art = client.get(f"/api/artifacts/{art_id}").json()
            assert converted_art["file_ext"] == "webp"
            disk_meta = extract_image_metadata(Path(converted_art["file_path"]))
            assert disk_meta["seed"] == "424242" and "cherry blossoms" in disk_meta["prompt"]

            # Test extra_model_paths.yaml generator
            yml = client.post(
                "/api/system/storage/extra-model-paths",
                json={"base_path": "D:\\AI-Models", "include_a1111_style": True},
            ).json()
            assert "diffusion_models:" in yml["yaml"] and "D:\\AI-Models" in yml["yaml"]

            # Test Soft-delete & Restore
            assert client.delete(f"/api/artifacts/{art_id}").status_code == 200
            trashed = client.get("/api/artifacts?trashed=true").json()
            assert trashed["total"] >= 1
            assert client.post(f"/api/artifacts/{art_id}/restore").status_code == 200
            print("[PASS] 5. Artifact CRUD, NTFS/APFS hardlink dedupe, WebP EXIF conversion & YAML generator verified")

            # 6. ComfyUI Workflow Library: builtin list, UI-format friendly error, PNG import, from-artifact, & smart node binding
            wfs = client.get("/api/workflows").json()
            assert len(wfs) >= 2, f"Expected >=2 builtin ComfyUI workflows, got {len(wfs)}"

            # Reject UI-format JSON with helpful guidance
            ui_fmt_err = client.post(
                "/api/workflows/inspect",
                json={"workflow_json": '{"nodes": [{"id": 1}], "links": []}'},
            )
            assert ui_fmt_err.status_code == 400 and "Save (API Format)" in ui_fmt_err.json()["detail"]

            # Import ComfyUI API workflow directly from a generated ComfyUI-metadata PNG!
            # Generate a fresh PNG first so it still has PNG format
            r_png = client.post(
                "/api/generate",
                json={
                    "engine": "sandbox",
                    "model_arch": "anima",
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}],
                    "steps": 10,
                    "cfg": 5.0,
                    "width": 512,
                    "height": 512,
                    "seed": 77777,
                },
            )
            png_job_id = r_png.json()["id"]
            png_art_id = None
            for _ in range(40):
                jobs = client.get("/api/generate/jobs?limit=5").json()
                match = next((j for j in jobs if j["id"] == png_job_id), None)
                if match and match["status"] == "completed":
                    png_art_id = match["artifact_ids"][0]
                    break
                time.sleep(0.15)
            assert png_art_id is not None

            # Extract workflow from Artifact directly (verify Anima Sandbox graph is 100% valid ComfyUI!)
            extracted_wf = client.post(f"/api/workflows/from-artifact/{png_art_id}").json()
            assert extracted_wf["node_count"] >= 8
            node_classes = {n["class_type"] for n in extracted_wf["nodes"]}
            assert {"UNETLoader", "CLIPLoader", "VAELoader", "KSampler", "VAEDecode", "SaveImage"} <= node_classes
            assert extracted_wf["bindings"].get("sampler_node") is not None
            assert extracted_wf["bindings"].get("positive_node") is not None

            # Import workflow directly via multipart .png upload
            png_art = client.get(f"/api/artifacts/{png_art_id}").json()
            with open(png_art["file_path"], "rb") as f:
                imp_r = client.post(
                    "/api/workflows/import-file",
                    files={"file": ("my_comfy_render.png", f, "image/png")},
                    data={"name": "PNG提取测试流", "save": "true"},
                )
            assert imp_r.status_code == 200 and imp_r.json()["saved"] is True
            imp_wf_id = imp_r.json()["workflow"]["id"]
            pos_nid = imp_r.json()["workflow"]["bindings"]["positive_node"]
            neg_nid = imp_r.json()["workflow"]["bindings"]["negative_node"]
            samp_nid = imp_r.json()["workflow"]["bindings"]["sampler_node"]
            lat_nid = imp_r.json()["workflow"]["bindings"]["latent_node"]

            # Verify smart node binding injection preserves custom nodes and injects new prompt/seed/steps/cfg!
            prev_wf = client.post(
                "/api/generate/preview-workflow",
                json={
                    "model_arch": "custom",
                    "workflow_id": imp_wf_id,
                    "positive_tags": [{"text": "masterpiece", "weight": 1.0, "muted": False}, {"text": "sunset", "weight": 1.2, "muted": False}],
                    "negative_tags": [{"text": "blurry", "weight": 1.0, "muted": False}],
                    "steps": 30,
                    "cfg": 5.5,
                    "width": 832,
                    "height": 1216,
                    "seed": "1084729384723984123",  # 64-bit ComfyUI seed!
                },
            )
            assert prev_wf.status_code == 200, prev_wf.text
            injected = prev_wf.json()["workflow"]
            assert "(sunset:1.2)" in injected[pos_nid]["inputs"]["text"]
            assert injected[neg_nid]["inputs"]["text"] == "blurry"
            assert injected[samp_nid]["inputs"]["seed"] == 1084729384723984123
            assert injected[samp_nid]["inputs"]["steps"] == 30
            assert injected[lat_nid]["inputs"]["width"] == 832

            # Verify explicit "" ("不覆盖") keeps workflow's original positive prompt untouched!
            no_ov = client.post(
                "/api/generate/preview-workflow",
                json={
                    "model_arch": "custom",
                    "workflow_id": imp_wf_id,
                    "workflow_bindings": {"positive_node": ""},
                    "positive_tags": [{"text": "should_not_inject", "weight": 1.0, "muted": False}],
                },
            )
            assert no_ov.status_code == 200, no_ov.text
            assert "should_not_inject" not in no_ov.json()["workflow"][pos_nid]["inputs"]["text"]

            # Verify custom arch with no workflow selected returns 400 (no silent Illustrious fallback)
            empty_custom = client.post(
                "/api/generate",
                json={"model_arch": "custom", "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}]},
            )
            assert empty_custom.status_code == 400

            assert client.delete(f"/api/workflows/{imp_wf_id}").status_code == 200
            print("[PASS] 6. ComfyUI Workflow Library (PNG/JSON import, 64-bit seed, smart bindings & no-override) verified")

            # 7. Code Review Regression Suite (P0 Security, Chinese WebP EXIF, Parser Weights, 409 Renames, Curated Folder Preserve)
            # 7a. Cross-origin write guard (403) & settings whitelist + URL validation (400)
            csrf_r = client.post(
                "/api/system/folders/scan",
                headers={"Origin": "https://evil.example.com"},
            )
            assert csrf_r.status_code == 403, f"Expected 403 for cross-origin POST, got {csrf_r.status_code}"
            assert client.patch("/api/system/settings", json={"settings": {"unknown_key": "1"}}).status_code == 400
            assert client.patch("/api/system/settings", json={"settings": {"comfyui_url": "file:///etc/passwd"}}).status_code == 400

            # 7b. Exact weight formatting & nested parentheses preservation
            from app.metadata_parser import compose_prompt_string, parse_weighted_prompt_tags

            assert compose_prompt_string([{"text": "silver hair", "weight": 1.2}, {"text": "masterpiece", "weight": 2.0}]) == "(silver hair:1.2), (masterpiece:2)"
            parsed_nested = parse_weighted_prompt_tags("((masterpiece)), watercolor (medium), (glowing eyes:1.25)")
            by_name = {x["text"]: x["weight"] for x in parsed_nested}
            assert by_name["masterpiece"] == 1.21
            assert by_name["watercolor (medium)"] == 1.0
            assert by_name["glowing eyes"] == 1.25

            # 7c. Native typed placeholder substitution in custom ComfyUI JSON
            typed_prev = client.post(
                "/api/generate/preview-workflow",
                json={
                    "model_arch": "custom",
                    "custom_workflow_json": '{"1":{"class_type":"KSampler","inputs":{"steps":"{{steps}}","cfg":"{{cfg}}","seed":"{{seed}}"}}}',
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}],
                    "steps": 24,
                    "cfg": 5.5,
                    "seed": "1084729384723984123",
                },
            )
            assert typed_prev.status_code == 200, typed_prev.text
            ks_in = typed_prev.json()["workflow"]["1"]["inputs"]
            assert ks_in["steps"] == 24 and isinstance(ks_in["steps"], int)
            assert ks_in["cfg"] == 5.5 and isinstance(ks_in["cfg"], float)
            assert ks_in["seed"] == 1084729384723984123 and isinstance(ks_in["seed"], int)

            # 7d. Chinese prompt + ComfyUI workflow preserved losslessly after PNG -> WebP conversion (no '????')
            r_cn = client.post(
                "/api/generate",
                json={
                    "engine": "sandbox",
                    "model_arch": "anima",
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}],
                    "natural_prompt": "樱花飘落的东京雨夜，银发少女微笑",
                    "steps": 10,
                    "cfg": 5.0,
                    "width": 512,
                    "height": 512,
                    "seed": "987654321098765432",
                },
            )
            cn_job_id = r_cn.json()["id"]
            cn_art_id = None
            for _ in range(40):
                jobs = client.get("/api/generate/jobs?limit=5").json()
                match = next((j for j in jobs if j["id"] == cn_job_id), None)
                if match and match["status"] == "completed":
                    cn_art_id = match["artifact_ids"][0]
                    break
                time.sleep(0.15)
            assert cn_art_id is not None

            # Verify cancelling completed job returns 409
            assert client.post(f"/api/generate/jobs/{cn_job_id}/cancel").status_code == 409

            opt_cn = client.post(
                "/api/artifacts/batch",
                json={"ids": [cn_art_id], "action": "convert_webp", "webp_lossless": False, "webp_quality": 90},
            )
            assert opt_cn.status_code == 200 and opt_cn.json()["affected"] == 1
            cn_art = client.get(f"/api/artifacts/{cn_art_id}").json()
            cn_disk_meta = extract_image_metadata(Path(cn_art["file_path"]))
            assert "樱花飘落的东京雨夜" in cn_disk_meta["prompt"], f"Chinese metadata corrupted: {cn_disk_meta['prompt']}"
            assert cn_disk_meta["seed"] == "987654321098765432"
            assert "UNETLoader" in cn_disk_meta["raw_metadata"]

            # 7e. Rename conflict on preset & workflow returns 409 instead of 500
            presets = client.get("/api/tags/presets").json()
            assert len(presets) >= 2
            assert client.patch(f"/api/tags/presets/{presets[1]['id']}", json={"name": presets[0]["name"]}).status_code == 409
            wfs_now = client.get("/api/workflows").json()
            assert len(wfs_now) >= 2
            assert client.patch(f"/api/workflows/{wfs_now[1]['id']}", json={"name": wfs_now[0]["name"]}).status_code == 409

            # 7f. Removing watched folder preserves user-curated (favorited) artifact!
            curated_dir = TEST_DATA_DIR / "curated_watch"
            curated_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(cn_art["file_path"], curated_dir / "keep_me.webp")
            f_add = client.post("/api/system/folders", json={"name": "测试挂载", "path": str(curated_dir)}).json()
            f_arts = client.get(f"/api/artifacts?folder_id={f_add['id']}").json()["items"]
            assert len(f_arts) == 1
            curated_aid = f_arts[0]["id"]
            client.patch(f"/api/artifacts/{curated_aid}", json={"is_favorite": True, "notes": "珍藏原图"})
            rem_res = client.delete(f"/api/system/folders/{f_add['id']}").json()
            assert rem_res["preserved_curated"] == 1
            kept = client.get(f"/api/artifacts/{curated_aid}")
            assert kept.status_code == 200 and kept.json()["notes"] == "珍藏原图"

            print("[PASS] 7. Code review P0/P1/P2/P3 regression tests all verified")

            # 8. Round-2 Regression Tests (Custom Port Origin, DNS Rebinding Host/Sec-Fetch-Site, URL Normalization, Stored Empty Pos Node, Seed Cap)
            # 8a. Same-origin custom port (e.g. --port 8080) allowed; port 7890 foreign origin, DNS rebinding Host & cross-site Sec-Fetch-Site blocked (403)
            ok_custom_port = client.post(
                "/api/system/folders/scan",
                headers={"Host": "127.0.0.1:8080", "Origin": "http://127.0.0.1:8080"},
            )
            assert ok_custom_port.status_code == 200, f"Custom port origin wrongly blocked: {ok_custom_port.status_code}"
            foreign_7890_origin = client.post(
                "/api/system/folders/scan",
                headers={"Host": "127.0.0.1:17890", "Origin": "http://127.0.0.1:7890"},
            )
            assert foreign_7890_origin.status_code == 403, f"Foreign port 7890 origin should be blocked: {foreign_7890_origin.status_code}"
            dns_rebind = client.get("/api/artifacts", headers={"Host": "evil.example.com:17890"})
            assert dns_rebind.status_code == 403
            sec_fetch_block = client.get("/api/artifacts", headers={"Sec-Fetch-Site": "cross-site"})
            assert sec_fetch_block.status_code == 403

            # 8b. ComfyUI URL with #fragment / ?query normalized cleanly + comfyui_output_dir auto-scanned synchronously
            norm_dir = TEST_DATA_DIR / "comfy_sync_out"
            norm_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(cn_art["file_path"], norm_dir / "sync_check.webp")
            url_norm_r = client.patch(
                "/api/system/settings",
                json={
                    "settings": {
                        "comfyui_url": "http://127.0.0.1:8188/?__theme=dark#top",
                        "comfyui_output_dir": str(norm_dir),
                    }
                },
            )
            assert url_norm_r.status_code == 200
            assert url_norm_r.json()["comfyui_url"] == "http://127.0.0.1:8188"
            # Immediately indexed without waiting on an async background task!
            sync_arts = client.get("/api/artifacts?q=sync_check.webp").json()
            assert sync_arts["total"] == 1

            # 8c. Stored custom workflow with no positive_node allows empty Studio positive tags
            no_text_wf = client.post(
                "/api/workflows",
                json={
                    "name": "纯采样无文本节点测试流",
                    "workflow_json": '{"1":{"class_type":"EmptyLatentImage","inputs":{"width":512,"height":512,"batch_size":1}}}',
                    "bindings": {},
                },
            ).json()
            empty_pos_ok = client.post(
                "/api/generate",
                json={"engine": "sandbox", "model_arch": "custom", "workflow_id": no_text_wf["id"], "positive_tags": []},
            )
            assert empty_pos_ok.status_code == 200, empty_pos_ok.text
            client.delete(f"/api/workflows/{no_text_wf['id']}")

            # 8d. Out-of-range > uint64 seed rejected with 422
            bad_seed = client.post(
                "/api/generate",
                json={
                    "engine": "sandbox",
                    "model_arch": "illustrious",
                    "positive_tags": [{"text": "1girl", "weight": 1.0, "muted": False}],
                    "seed": "999999999999999999999999",
                },
            )
            assert bad_seed.status_code == 422

            print("[PASS] 8. Round-2 review regressions (custom port, DNS rebind, URL normalize, sync scan, no-text wf, uint64 seed) verified")

            # 9. Port availability probe (127.0.0.1, 0.0.0.0 wildcard, [::] dual-stack, and fallback selection)
            import socket
            from server import find_available_port, is_port_available

            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as free_sock:
                free_sock.bind(("127.0.0.1", 0))
                free_port = free_sock.getsockname()[1]
            assert is_port_available("127.0.0.1", free_port) is True

            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as lo_sock:
                lo_sock.bind(("127.0.0.1", 0))
                lo_sock.listen(1)
                lo_port = lo_sock.getsockname()[1]
                assert is_port_available("127.0.0.1", lo_port) is False
                chosen = find_available_port("127.0.0.1", preferred=lo_port, fallbacks=(free_port,))
                assert chosen == free_port

            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as any_sock:
                any_sock.bind(("0.0.0.0", 0))
                any_sock.listen(1)
                any_port = any_sock.getsockname()[1]
                assert is_port_available("127.0.0.1", any_port) is False

            try:
                with socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as dual_sock:
                    dual_sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
                    dual_sock.bind(("::", 0))
                    dual_sock.listen(1)
                    dual_port = dual_sock.getsockname()[1]
                    assert is_port_available("127.0.0.1", dual_port) is False
            except OSError:
                pass  # Skip IPv6 dual-stack assertion if host disables IPv6

            print("[PASS] 9. Port availability & fallback probe (loopback, 0.0.0.0, [::] dual-stack) verified")

            # 10. Built-in offline dictionary, LAN proxy bypass, A1111 LoRA stripping & CFG=0
            from test_dict_and_fixes import (
                test_a1111_lora_stripping_and_cfg_zero,
                test_comfy_proxy_bypass_rules,
                test_tag_dictionary_full_coverage_and_ranking,
            )

            test_tag_dictionary_full_coverage_and_ranking()
            test_comfy_proxy_bypass_rules()
            test_a1111_lora_stripping_and_cfg_zero()
            print("[PASS] 10. Built-in offline dictionary, proxy bypass, LoRA stripping & CFG=0 verified")

            # 11. P0 regression suite (launcher lifecycle, SDXL VAE guard, multi-stage metadata, cancel order, LoRA subdirs)
            import unittest
            from test_p0_regressions import P0RegressionTests

            suite = unittest.defaultTestLoader.loadTestsFromTestCase(P0RegressionTests)
            result = unittest.TextTestRunner(verbosity=1).run(suite)
            assert result.wasSuccessful(), "P0RegressionTests failed!"
            print("[PASS] 11. P0 regression suite verified")

        print("\nALL BACKEND TESTS PASSED!")
    finally:
        shutil.rmtree(TEST_DATA_DIR, ignore_errors=True)


if __name__ == "__main__":
    run_all_tests()
