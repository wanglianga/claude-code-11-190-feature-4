#!/usr/bin/env python3
"""
Bake the nameplate close-up asset tree for the pump demonstration desk.

Inputs  : data/source/R{1,2}-{front,back}.png   (the four fixture sample plates,
                                                 544x164, one-char revision diff)
Outputs : public/plates/plates.json              (runtime plate catalog)
          public/plates/sample/R*-*.png          (the four sample plates, byte
                                                 identical to data/source)
          public/plates/audit/preview.jpg         (whole synthetic plate downscale)
          public/plates/audit/tile-c{0..7}-r{0..1}.jpg  (8x2 full-clear tiles)
          data/plates-src/audit-master.png        (synthetic 4096x1024 master,
                                                 source artifact, NOT served)

The synthetic plate follows the existing plaque layout (rounded cream border on
a dark field, cream lettering) but carries dense small spec text and two targets
at opposite ends: the model number's last glyph at the left end (inside tile
c0r0) and the maintenance inspection mark at the right end (inside tile c7r1).
When the whole 4096px plate is fitted to a tablet-width viewport the dense text
and both targets are unreadable; a single-end close-up only needs the preview
plus the one tile that contains the target (well under half of the 16-tile
full-clear byte total).

Regenerate (only needed when changing plate art):
    /opt/python-3.12/bin/python3 -m venv .venv
    .venv/bin/pip install Pillow -i https://pypi.tuna.tsinghua.edu.cn/simple
    .venv/bin/python tools/make_plate_assets.py
"""
from __future__ import annotations

import hashlib
import json
import random
import shutil
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "data" / "source"
SRC_ART = ROOT / "data" / "plates-src"
OUT = ROOT / "public" / "plates"
SAMPLE_OUT = OUT / "sample"
AUDIT_OUT = OUT / "audit"

W, H = 4096, 1024
COLS, ROWS, TILE = 8, 2, 512  # 4096/8 == 1024/2 == 512
assert W == COLS * TILE and H == ROWS * TILE

CREAM = (233, 219, 172)
CREAM_SOFT = (226, 214, 170)
INK_DIM = (196, 206, 192)
TEAL_TOP = (13, 44, 52)
TEAL_BOTTOM = (9, 30, 38)

WQY = "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"
DEJ_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
DEJ = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

SAMPLE_DOCS = [
    # id, source file, side, edition, code, last glyph, target rect (image px)
    ("sample-front-R1", "R1-front.png", "front", "R1", "P17", "7",
     {"x": 172, "y": 32, "w": 66, "h": 88}),
    ("sample-front-R2", "R2-front.png", "front", "R2", "P19", "9",
     {"x": 172, "y": 32, "w": 66, "h": 88}),
    ("sample-back-R1", "R1-back.png", "back", "R1", "P71", "1",
     {"x": 176, "y": 32, "w": 58, "h": 88}),
    ("sample-back-R2", "R2-back.png", "back", "R2", "P79", "9",
     {"x": 172, "y": 32, "w": 66, "h": 88}),
]


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


def vertical_gradient(w: int, h: int, top, bottom) -> Image.Image:
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        t = y / max(1, h - 1)
        row = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        for x in range(w):
            px[x, y] = row
    return img


def centered_text(draw: ImageDraw.ImageDraw, cx: float, y: int, text: str,
                  fnt: ImageFont.FreeTypeFont, fill) -> None:
    box = draw.textbbox((0, 0), text, font=fnt)
    tw = box[2] - box[0]
    draw.text((cx - tw / 2 - box[0], y - box[1]), text, font=fnt, fill=fill)


def build_audit_master() -> tuple[Image.Image, dict]:
    base = vertical_gradient(W, H, TEAL_TOP, TEAL_BOTTOM).convert("RGBA")
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)

    # Plaque frame, matching the sample layout (rounded cream border).
    d.rounded_rectangle([26, 26, W - 26, H - 26], radius=96,
                        outline=(*CREAM, 255), width=16)
    d.rounded_rectangle([54, 54, W - 54, H - 54], radius=78,
                        outline=(*CREAM_SOFT, 120), width=4)

    # Weathered speckles like the reference plates (deterministic).
    rnd = random.Random(20261211)
    for _ in range(340):
        x = rnd.randint(48, W - 48)
        y = rnd.randint(48, H - 48)
        r = rnd.choice([1, 1, 1, 2, 2])
        a = rnd.randint(22, 88)
        d.ellipse([x - r, y - r, x + r, y + r], fill=(236, 226, 192, a))

    # Corner screws (top-left is occupied by the eyebrow; the bottom-right
    # corner is reserved for the service mark).
    for sx, sy in [(W - 92, 92), (88, H - 88)]:
        d.ellipse([sx - 27, sy - 27, sx + 27, sy + 27], fill=(176, 156, 104, 255))
        d.ellipse([sx - 12, sy - 12, sx + 12, sy + 12], fill=(70, 62, 40, 255))
        d.line([sx - 14, sy, sx + 14, sy], fill=(220, 206, 160, 220), width=5)

    # ---- Left end: model number block + dense spec rows -------------------
    f_eyebrow = font(WQY, 46)
    f_sub = font(DEJ_BOLD, 34)
    f_code = font(DEJ_BOLD, 168)
    f_row = font(WQY, 44)

    d.text((96, 82), "科技馆工程展厅 · 水泵检修铭牌", font=f_eyebrow,
           fill=(*CREAM, 240))
    d.text((98, 150), "CENTRIFUGAL PUMP · SERVICE PLATE", font=f_sub,
           fill=(*CREAM_SOFT, 170))

    code_x, code_y = 96, 232
    code = "P17"
    d.text((code_x, code_y), code, font=f_code, fill=(*CREAM, 255))
    # Exact pixel box of the final glyph ('7') -> the registered left target.
    pre_w = d.textlength("P1", font=f_code)
    last_box = d.textbbox((code_x + pre_w, code_y), "7", font=f_code)
    pad = 26
    code_last_rect = {
        "x": int(last_box[0] - pad), "y": int(last_box[1] - pad),
        "w": int((last_box[2] - last_box[0]) + pad * 2),
        "h": int((last_box[3] - last_box[1]) + pad * 2),
    }

    left_rows = [
        "出厂编号  NO.2026-0417",
        "制造日期  2026-09 · 批次 B-04",
        "额定流量  50 m³/h　额定扬程 32 m",
        "额定转速  2950 r/min　功率 15 kW",
        "泵体材质  HT200　叶轮 直叶片 ×6",
        "出厂检验  QC-07 · 核验合格",
    ]
    ry = 470
    for row in left_rows:
        d.text((96, ry), row, font=f_row, fill=(*INK_DIM, 225))
        ry += 72

    # ---- Middle: dense parameter table (unreadable when fit to tablet) ----
    f_head = font(WQY, 42)
    f_cell = font(WQY, 44)
    tx0, tx1 = 880, 3380
    d.text((tx0 + 10, 108), "参数项 PARAMETER", font=f_head, fill=(*CREAM, 220))
    d.text((2050, 108), "数值 VALUE", font=f_head, fill=(*CREAM, 220))
    table = [
        ("型号规格", "P17-6B 卧式单级离心泵"),
        ("泵体材质", "HT200 灰铸铁"),
        ("叶轮形式", "直叶片 · 6 片"),
        ("吸入口径", "DN100"),
        ("排出口径", "DN80"),
        ("额定流量", "50 m³/h"),
        ("额定扬程", "32 m"),
        ("额定转速", "2950 r/min"),
        ("配套电机", "15 kW / 4 极"),
        ("防护绝缘", "IP55 / F 级"),
        ("执行标准", "GB/T 3216-2016"),
        ("安装方式", "底座固定式"),
    ]
    y0, gap = 190, 60
    d.line([tx0, y0 - 14, tx1, y0 - 14], fill=(*CREAM_SOFT, 40), width=3)
    for i, (k, v) in enumerate(table):
        y = y0 + i * gap
        d.text((tx0 + 10, y), k, font=f_cell, fill=(*INK_DIM, 230))
        d.text((2050, y), v, font=f_cell, fill=(*CREAM_SOFT, 235))
        d.line([tx0, y + gap - 12, tx1, y + gap - 12],
               fill=(*CREAM_SOFT, 26), width=2)
    d.line([1990, y0 - 14, 1990, y0 + len(table) * gap - 12],
           fill=(*CREAM_SOFT, 30), width=2)

    # ---- Right end: maintenance inspection mark (tile c7r1) ---------------
    # A clean rounded-rectangle inspection stamp so every glyph stays legible
    # when the endpoint tile is zoomed (no arcs crossing the lettering).
    sx0, sy0, sx1, sy1 = 3624, 548, 4048, 972
    d.rounded_rectangle([sx0, sy0, sx1, sy1], radius=44,
                        outline=(*CREAM, 255), width=11)
    d.rounded_rectangle([sx0 + 20, sy0 + 20, sx1 - 20, sy1 - 20], radius=30,
                        outline=(*CREAM_SOFT, 150), width=4)
    ccx = (sx0 + sx1) / 2
    f_stamp = font(WQY, 68)
    centered_text(d, ccx, sy0 + 34, "检修合格", f_stamp, (*CREAM, 255))
    # bold check mark centered in the middle band
    d.line([(ccx - 88, 722), (ccx - 26, 788), (ccx + 100, 674)],
           fill=(*CREAM, 255), width=28, joint="curve")
    f_stamp_tag = font(WQY, 40)
    centered_text(d, ccx, 838, "检修标记", f_stamp_tag, (*CREAM, 255))
    f_stamp_date = font(DEJ_BOLD, 38)
    centered_text(d, ccx, 900, "2026-12", f_stamp_date, (*CREAM_SOFT, 235))
    mark_rect = {"x": sx0 - 12, "y": sy0 - 12,
                 "w": (sx1 - sx0) + 24, "h": (sy1 - sy0) + 24}

    master = Image.alpha_composite(base, layer).convert("RGB")
    targets = [
        {"id": "code-last", "label": "编号末位（左端）", "expect": "7",
         "rect": code_last_rect},
        {"id": "service-mark", "label": "检修标记（右端）", "expect": "检修合格",
         "rect": mark_rect},
    ]
    return master, {"targets": targets}


def tile_index_for(rect: dict) -> tuple[int, int]:
    cx = rect["x"] + rect["w"] / 2
    cy = rect["y"] + rect["h"] / 2
    return min(COLS - 1, int(cx / TILE)), min(ROWS - 1, int(cy / TILE))


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    SAMPLE_OUT.mkdir(parents=True, exist_ok=True)
    AUDIT_OUT.mkdir(parents=True, exist_ok=True)
    SRC_ART.mkdir(parents=True, exist_ok=True)

    documents = []

    # 1) The four fixture sample plates: copy byte-identical, single-tile docs.
    for doc_id, fname, side, edition, code, last, rect in SAMPLE_DOCS:
        src = SOURCE / fname
        dst = SAMPLE_OUT / fname
        shutil.copyfile(src, dst)
        raw = dst.read_bytes()
        documents.append({
            "id": doc_id,
            "kind": "sample",
            "component": "叶轮护罩铭牌",
            "partId": 7,
            "side": side,
            "edition": edition,
            "title": f"{'正面' if side == 'front' else '背面'}铭牌 · {edition} 版",
            "code": code,
            "lastGlyph": last,
            "width": 544,
            "height": 164,
            "fullClearBytes": len(raw),
            "tiles": [{
                "url": f"plates/sample/{fname}", "x": 0, "y": 0,
                "w": 544, "h": 164, "bytes": len(raw),
                "sha256": sha256_file(dst),
            }],
            "targets": [{
                "id": "code-last", "label": "编号末位", "expect": last,
                "rect": rect,
            }],
        })

    # 2) Synthetic dense two-target plate + preview + full-res tile grid.
    master, meta = build_audit_master()
    master_path = SRC_ART / "audit-master.png"
    master.save(master_path, format="PNG", optimize=True)
    full_jpg = SRC_ART / "audit-full.jpg"
    master.save(full_jpg, format="JPEG", quality=92, subsampling=0, optimize=True)

    preview = master.resize((1280, 320), Image.LANCZOS)
    preview_path = AUDIT_OUT / "preview.jpg"
    preview.save(preview_path, format="JPEG", quality=78, optimize=True)

    tiles = []
    total_tile_bytes = 0
    for r in range(ROWS):
        for c in range(COLS):
            box = (c * TILE, r * TILE, (c + 1) * TILE, (r + 1) * TILE)
            tile_img = master.crop(box)
            name = f"tile-c{c}-r{r}.jpg"
            tpath = AUDIT_OUT / name
            tile_img.save(tpath, format="JPEG", quality=90, subsampling=0,
                         optimize=True)
            size = tpath.stat().st_size
            total_tile_bytes += size
            tiles.append({
                "url": f"plates/audit/{name}", "x": box[0], "y": box[1],
                "w": TILE, "h": TILE, "bytes": size,
                "sha256": sha256_file(tpath),
            })

    for t in meta["targets"]:
        tc, tr = tile_index_for(t["rect"])
        t["tileCol"] = tc
        t["tileRow"] = tr
        # The registered target must sit inside its hinted full-res tile.
        assert t["rect"]["x"] >= tc * TILE and t["rect"]["y"] >= tr * TILE
        assert t["rect"]["x"] + t["rect"]["w"] <= (tc + 1) * TILE
        assert t["rect"]["y"] + t["rect"]["h"] <= (tr + 1) * TILE, t

    preview_bytes = preview_path.stat().st_size
    documents.append({
        "id": "audit-dense",
        "kind": "audit",
        "component": "叶轮护罩铭牌 · 合成验收大图",
        "partId": 7,
        "side": "audit",
        "edition": "AUDIT",
        "title": "合成密集铭牌（两端目标 · 4096×1024）",
        "code": "P17",
        "lastGlyph": "7",
        "width": W,
        "height": H,
        "preview": {
            "url": "plates/audit/preview.jpg", "x": 0, "y": 0,
            "w": 1280, "h": 320, "bytes": preview_bytes,
        },
        "fullClearBytes": total_tile_bytes,
        "masterBytes": master_path.stat().st_size,
        "fullJpgBytes": full_jpg.stat().st_size,
        "grid": {"cols": COLS, "rows": ROWS, "tile": TILE},
        "tiles": tiles,
        "targets": meta["targets"],
    })

    catalog = {
        "version": 1,
        "generator": "tools/make_plate_assets.py",
        "encoding": "Tile rects are in source image pixels; tile URLs are "
                    "relative to the site root. fullClearBytes is the sum of "
                    "all full-resolution tile bodies (the complete clear image "
                    "through the tile pipeline).",
        "documents": documents,
    }
    manifest_path = OUT / "plates.json"
    manifest_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
                             encoding="utf-8")

    # 3) Console summary for the baking log.
    print(f"wrote {manifest_path.relative_to(ROOT)}")
    for doc in documents:
        tb = doc.get("fullClearBytes", 0)
        print(f"  {doc['id']:<18} {doc['width']}x{doc['height']:<5} "
              f"clear={tb/1024:8.1f} KiB  targets="
              f"{[(t['id'], t['expect'], t.get('tileCol'), t.get('tileRow')) for t in doc['targets']]}")
    audit = documents[-1]
    for t in audit["targets"]:
        tc, tr = t["tileCol"], t["tileRow"]
        tile_bytes = sum(x["bytes"] for x in audit["tiles"]
                         if x["x"] // TILE == tc and x["y"] // TILE == tr)
        first_clear = preview_bytes + tile_bytes
        print(f"  endpoint {t['id']:<12} tile(c{tc},r{tr})={tile_bytes/1024:6.1f} KiB "
              f"+ preview {preview_bytes/1024:5.1f} = first-clear "
              f"{first_clear/1024:6.1f} KiB = "
              f"{first_clear / audit['fullClearBytes'] * 100:5.1f}% of full clear")


if __name__ == "__main__":
    main()
