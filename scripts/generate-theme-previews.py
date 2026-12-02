#!/usr/bin/env python3
"""Generate @2x high-DPI illustrated theme preview PNGs from desklet/lifeprint@phu/themes.js."""

import json
import math
from pathlib import Path
import shutil
import subprocess

import cairo

ROOT = Path(__file__).resolve().parent.parent
DESKLET_DIR = ROOT / "desklet" / "lifeprint@phu"
THEMES_JS = DESKLET_DIR / "themes.js"
OUT_DIR = DESKLET_DIR / "previews"

WIDTH = 440
HEIGHT = 248

# Deterministic 12x7 miniature year grid activity levels (0..4) showing a realistic rhythm.
YEAR_SAMPLE = [
    [0, 1, 2, 0, 1, 3, 4],
    [1, 2, 4, 2, 0, 1, 2],
    [0, 0, 1, 3, 4, 2, 1],
    [2, 3, 1, 0, 1, 2, 0],
    [4, 3, 2, 1, 2, 4, 3],
    [1, 0, 2, 3, 1, 0, 2],
    [0, 1, 3, 4, 3, 2, 1],
    [2, 4, 3, 1, 0, 2, 3],
    [1, 2, 0, 2, 4, 3, 1],
    [0, 3, 4, 2, 1, 0, 2],
    [2, 1, 3, 4, 3, 2, 4],
    [1, 2, 4, 3, 2, 4, 1],
]

TILE_SAMPLE = [
    (4, "24"),
    (2, "9"),
    (0, "0"),
    (3, "16"),
    (1, "4"),
    (4, "31"),
]


def load_themes():
    node = shutil.which("node")
    if node:
        raw = subprocess.check_output(
            [node, "-e", f"const t = require({json.dumps(str(THEMES_JS))}); console.log(JSON.stringify({{order: t.THEME_ORDER, themes: t.THEMES}}));"],
            text=True,
        )
        return json.loads(raw)
    cjs = shutil.which("cjs")
    if cjs:
        code = (
            f"imports.searchPath.unshift({json.dumps(str(DESKLET_DIR))});"
            "const t = imports.themes;"
            "print(JSON.stringify({order: t.THEME_ORDER, themes: t.THEMES}));"
        )
        raw = subprocess.check_output([cjs, "-c", code], text=True)
        return json.loads(raw)
    raise RuntimeError("Need node or cjs to load desklet/lifeprint@phu/themes.js")


def hex_rgb(hex_str, fallback=(0.5, 0.5, 0.5)):
    s = str(hex_str or "").strip().lstrip("#")
    if len(s) != 6:
        return fallback
    return tuple(int(s[i : i + 2], 16) / 255.0 for i in (0, 2, 4))


def mix(a, b, t):
    return tuple(a[i] * (1.0 - t) + b[i] * t for i in range(3))


def luminance(rgb):
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


def contrast_ink(bg, dark_ink, light_ink):
    bg_l = luminance(bg)
    c_d = (bg_l + 0.05) / (luminance(dark_ink) + 0.05)
    c_l = (luminance(light_ink) + 0.05) / (bg_l + 0.05)
    return dark_ink if c_d >= c_l else light_ink


def rounded_rect(cr, x, y, w, h, r):
    r = max(0.0, min(w / 2.0, h / 2.0, r))
    if r < 0.5:
        cr.rectangle(x, y, w, h)
        return
    cr.new_sub_path()
    cr.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    cr.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    cr.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    cr.arc(x + r, y + r, r, math.pi, 1.5 * math.pi)
    cr.close_path()


def chamfer_rect(cr, x, y, w, h, cut):
    c = max(1.0, min(w * 0.34, h * 0.34, cut))
    cr.new_sub_path()
    cr.move_to(x + c, y)
    cr.line_to(x + w - c, y)
    cr.line_to(x + w, y + c)
    cr.line_to(x + w, y + h - c)
    cr.line_to(x + w - c, y + h)
    cr.line_to(x + c, y + h)
    cr.line_to(x, y + h - c)
    cr.line_to(x, y + c)
    cr.close_path()


def shape_path(cr, shape, x, y, w, h, r):
    if shape == "chamfer":
        chamfer_rect(cr, x, y, w, h, min(w, h) * 0.25)
    elif shape in ("brutalist", "pixel", "bw_pattern"):
        cr.rectangle(x, y, w, h)
    elif shape == "cartoon":
        rounded_rect(cr, x, y, w, h, max(r, min(w, h) * 0.23))
    elif shape == "clay":
        rounded_rect(cr, x, y, w, h, max(r, min(w, h) * 0.25))
    else:
        rounded_rect(cr, x, y, w, h, r)


def level_colors(theme):
    bg = tuple(v / 255.0 for v in theme["surfaceRgb"])
    accent = hex_rgb(theme["defaultAccentHex"])
    light = bool(theme["light"])
    shape = theme["cellShape"]
    outline = hex_rgb(theme["borderHex"])
    ink = hex_rgb(theme["inkHex"])

    if theme.get("binaryOnly"):
        return bg, ink, outline, [bg, bg, bg, bg, ink], [ink] * 5

    empty_map = {
        "dark": (0.14, 0.16, 0.20),
        "light": (0.91, 0.93, 0.95),
        "seamless_dark": (0.068, 0.068, 0.068),
        "seamless_light": (0.945, 0.945, 0.945),
        "mono": (0.16, 0.17, 0.19),
        "cartoon": (0.96, 0.93, 0.82),
        "sketch": (0.93, 0.89, 0.80),
        "angular": (0.075, 0.11, 0.17),
        "brutalist": (0.98, 0.98, 0.96),
        "retro_arcade": (0.065, 0.08, 0.18),
        "riso": (0.94, 0.91, 0.83),
        "clay": (0.96, 0.97, 0.99),
    }
    empty = empty_map.get(theme["id"], bg)
    active = mix(accent, (1.0, 1.0, 1.0), 0.16) if shape == "clay" else (tuple(c * 0.84 for c in accent) if light else accent)
    weights = (0.0, 0.28, 0.50, 0.74, 0.96) if shape in ("brutalist", "cartoon") else (0.0, 0.22, 0.42, 0.66, 0.90)
    fills = [empty if k == 0 else mix(bg, active, k) for k in weights]
    borders = [outline if shape in ("cartoon", "brutalist", "riso") else mix(f, active, 0.35) for f in fills]
    return bg, ink, outline, fills, borders


def wobble_rect(cr, x, y, w, h, seed, dashed=False):
    for p in range(2):
        cr.save()
        if dashed:
            cr.set_dash([4.0, 3.0], 0)
        d = p * 0.8
        j = lambda k: (((seed >> ((k % 6) * 3)) & 7) / 7.0 - 0.5) * 2.2
        cr.new_sub_path()
        cr.move_to(x + d + j(p), y + d + j(p + 1))
        cr.line_to(x + w - d + j(p + 2), y + d + j(p + 3))
        cr.line_to(x + w - d + j(p + 4), y + h - d + j(p + 5))
        cr.line_to(x + d + j(p + 6), y + h - d + j(p + 7))
        cr.close_path()
        cr.stroke()
        cr.restore()


def paint_cell(cr, shape, x, y, w, h, r, level, bg, ink, outline, fill, border, seed, is_tile=False, text=""):
    if shape == "bw_pattern":
        cr.set_source_rgb(*bg)
        cr.rectangle(x, y, w, h)
        cr.fill()
        cr.set_source_rgb(*ink)
        if not is_tile:
            if level == 0:
                d = max(3.0, min(w, h) * 0.22)
                cr.rectangle(x + (w - d) / 2.0, y + (h - d) / 2.0, d, d)
                cr.fill()
            elif level == 1:
                cr.set_line_width(1.6)
                cr.rectangle(x + 0.8, y + 0.8, w - 1.6, h - 1.6)
                cr.stroke()
            elif level == 2:
                cr.set_line_width(1.6)
                cr.rectangle(x + 0.8, y + 0.8, w - 1.6, h - 1.6)
                cr.stroke()
                cr.move_to(x + w, y)
                cr.line_to(x + w, y + h)
                cr.line_to(x, y + h)
                cr.close_path()
                cr.fill()
            elif level == 3:
                cr.rectangle(x, y, w, h)
                cr.fill()
                hole = max(3.5, min(w, h) * 0.34)
                cr.set_source_rgb(*bg)
                cr.rectangle(x + (w - hole) / 2.0, y + (h - hole) / 2.0, hole, hole)
                cr.fill()
            else:
                cr.rectangle(x, y, w, h)
                cr.fill()
        else:
            if level >= 4:
                cr.rectangle(x, y, w, h)
                cr.fill()
                txt_col = bg
            else:
                bw = 3.2 if level == 3 else (2.0 if level == 2 else 1.4)
                cr.set_line_width(bw)
                cr.rectangle(x + bw / 2, y + bw / 2, w - bw, h - bw)
                cr.stroke()
                if level >= 1:
                    tri = min(w, h) * 0.25
                    cr.move_to(x + w - tri, y)
                    cr.line_to(x + w, y)
                    cr.line_to(x + w, y + tri)
                    cr.close_path()
                    cr.fill()
                if level == 2:
                    tri2 = min(w, h) * 0.22
                    cr.move_to(x, y + h - tri2)
                    cr.line_to(x + tri2, y + h)
                    cr.line_to(x, y + h)
                    cr.close_path()
                    cr.fill()
                elif level == 3:
                    cr.rectangle(x, y + h - 3.5, w, 3.5)
                    cr.fill()
                txt_col = ink
            if text:
                cr.set_source_rgb(*txt_col)
                cr.select_font_face("Noto Sans", 0, 1)
                cr.set_font_size(12.5)
                ext = cr.text_extents(text)
                cr.move_to(x + w / 2 - ext.x_bearing - ext.width / 2, y + h / 2 - ext.y_bearing - ext.height / 2)
                cr.show_text(text)
        return

    off = 2.6 if shape in ("cartoon", "brutalist", "riso") and (is_tile or level > 0 or shape == "cartoon") else 0.0
    bw, bh = w - off * 0.5, h - off * 0.5
    if shape == "clay" and (level > 0 or is_tile):
        cr.set_source_rgba(0.16, 0.22, 0.38, 0.16)
        shape_path(cr, shape, x, y + 2.4, bw, bh, r)
        cr.fill()
    elif off > 0:
        if shape == "cartoon":
            cr.set_source_rgb(*outline)
            shape_path(cr, shape, x + off, y + off, bw, bh, r)
            cr.fill()
        elif shape == "brutalist" and (level >= 2 or is_tile):
            cr.set_source_rgb(*outline)
            cr.rectangle(x + off, y + off, bw, bh)
            cr.fill()
        elif shape == "riso" and level >= 1:
            cr.set_source_rgba(0.114, 0.208, 0.569, 0.65)
            cr.set_line_width(1.3)
            shape_path(cr, shape, x + off, y + off, bw, bh, r)
            cr.stroke()

    cr.set_source_rgb(*fill)
    shape_path(cr, shape, x, y, bw, bh, r)
    cr.fill()

    cr.save()
    shape_path(cr, shape, x, y, bw, bh, r)
    cr.clip()
    if shape == "sketch" and level >= 1:
        step = 5.0 if level >= 3 else 7.0
        cr.set_source_rgba(0.137, 0.125, 0.118, 0.18 if is_tile else 0.42)
        cr.set_line_width(1.1)
        for d in range(-int(bh), int(bw + bh), int(step)):
            cr.move_to(x + d, y + bh)
            cr.line_to(x + d + bh, y)
        cr.stroke()
    elif shape == "cartoon" and level >= 2:
        cr.set_source_rgba(1, 1, 1, 0.48)
        rounded_rect(cr, x + bw * 0.16, y + bh * 0.16, min(bw * 0.36, 14), max(2.2, bh * 0.13), 2)
        cr.fill()
    elif shape == "pixel" and level >= 1:
        b = 2.2 if is_tile else 1.8
        cr.set_source_rgba(*mix(fill, (1, 1, 1), 0.48), 0.9)
        cr.rectangle(x, y, bw, b)
        cr.rectangle(x, y, b, bh)
        cr.fill()
        cr.set_source_rgba(*mix(fill, (0, 0, 0), 0.52), 0.9)
        cr.rectangle(x, y + bh - b, bw, b)
        cr.rectangle(x + bw - b, y, b, bh)
        cr.fill()
    elif shape == "clay":
        cr.set_source_rgba(1, 1, 1, 0.56)
        rounded_rect(cr, x + bw * 0.20, y + max(2.0, bh * 0.11), bw * 0.60, max(1.8, bh * 0.11), 1.5)
        cr.fill()
    elif shape == "chamfer" and level >= 1:
        c = min(bw, bh) * 0.25
        cr.set_source_rgba(*mix(fill, (1, 1, 1), 0.55), 0.9)
        cr.set_line_width(1.3)
        cr.move_to(x + 1, y + c + 1)
        cr.line_to(x + c + 1, y + 1)
        cr.line_to(x + bw - c - 1, y + 1)
        cr.stroke()
    elif shape == "riso" and level >= 2:
        cr.set_source_rgba(0.114, 0.208, 0.569, 0.18 if is_tile else 0.28)
        for py in range(int(y + 4), int(y + bh - 1), 5):
            for px in range(int(x + 4), int(x + bw - 1), 5):
                cr.new_sub_path()
                cr.arc(px, py, 1.0, 0, math.pi * 2)
                cr.fill()
    cr.restore()

    if shape == "sketch":
        cr.set_source_rgba(*outline, 0.85 if level > 0 else 0.45)
        cr.set_line_width(1.2)
        wobble_rect(cr, x + 0.5, y + 0.5, bw - 1.0, bh - 1.0, seed, dashed=(level == 0))
    elif shape in ("cartoon", "brutalist", "riso", "chamfer"):
        cr.set_source_rgba(*outline, 0.9 if (level > 0 or shape in ("cartoon", "brutalist", "riso")) else 0.5)
        cr.set_line_width(1.8 if shape in ("cartoon", "brutalist") else 1.2)
        shape_path(cr, shape, x + 0.8, y + 0.8, bw - 1.6, bh - 1.6, r)
        cr.stroke()

    if is_tile and text:
        txt_col = contrast_ink(fill, (0.07, 0.09, 0.13), (0.96, 0.97, 0.99))
        if shape == "riso" and luminance(fill) > 0.45:
            txt_col = ink
        cr.set_source_rgb(*txt_col)
        cr.select_font_face(theme_font(shape), 0, 1)
        cr.set_font_size(12.0)
        ext = cr.text_extents(text)
        cr.move_to(x + bw / 2 - ext.x_bearing - ext.width / 2, y + bh / 2 - ext.y_bearing - ext.height / 2)
        cr.show_text(text)


def theme_font(shape):
    if shape in ("chamfer", "brutalist", "pixel"):
        return "DejaVu Sans Mono"
    if shape == "sketch":
        return "Noto Serif"
    if shape in ("cartoon", "clay"):
        return "Ubuntu"
    return "Noto Sans"


def render_preview(theme):
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, WIDTH, HEIGHT)
    cr = cairo.Context(surface)
    cr.set_source_rgba(0, 0, 0, 0)
    cr.set_operator(cairo.OPERATOR_SOURCE)
    cr.paint()
    cr.set_operator(cairo.OPERATOR_OVER)

    shape = theme["cellShape"]
    bg, ink, outline, fills, borders = level_colors(theme)
    accent = hex_rgb(theme["defaultAccentHex"])
    card_r = 22.0 if shape == "clay" else (18.0 if shape == "cartoon" else (6.0 if shape in ("sketch", "riso") else (0.0 if shape in ("bw_pattern", "chamfer", "brutalist", "pixel") else 14.0)))
    x0, y0, cw, ch = 14.0, 12.0, WIDTH - 32.0, HEIGHT - 28.0

    # Card outer shadow
    if shape in ("cartoon", "brutalist", "riso"):
        cr.set_source_rgb(*outline)
        rounded_rect(cr, x0 + 6.0, y0 + 6.0, cw, ch, card_r)
        cr.fill()
    elif shape == "retro_arcade":
        cr.set_source_rgb(0.01, 0.01, 0.04)
        cr.rectangle(x0 + 5.0, y0 + 5.0, cw, ch)
        cr.fill()
    elif shape == "clay":
        cr.set_source_rgba(0.18, 0.25, 0.42, 0.16)
        rounded_rect(cr, x0, y0 + 5.0, cw, ch, card_r)
        cr.fill()
    elif theme.get("seamless"):
        pass
    elif not theme.get("binaryOnly"):
        cr.set_source_rgba(0, 0, 0, 0.18)
        rounded_rect(cr, x0, y0 + 3.0, cw, ch, card_r)
        cr.fill()

    # Card surface
    cr.set_source_rgb(*bg)
    rounded_rect(cr, x0, y0, cw, ch, card_r)
    cr.fill()

    # Card border
    if theme.get("seamless"):
        hair = (1.0, 1.0, 1.0, 0.14) if not theme["light"] else (0.0, 0.0, 0.0, 0.12)
        cr.set_source_rgba(*hair)
        cr.set_line_width(1.0)
        rounded_rect(cr, x0 + 0.5, y0 + 0.5, cw - 1.0, ch - 1.0, card_r)
        cr.stroke()
    else:
        cr.set_source_rgb(*outline)
        cr.set_line_width(2.4 if shape in ("cartoon", "brutalist", "pixel") else 1.5)
        rounded_rect(cr, x0 + 0.8, y0 + 0.8, cw - 1.6, ch - 1.6, card_r)
        cr.stroke()

    # Header strip
    font_name = theme_font(shape)
    cr.select_font_face(font_name, 0, 1)
    cr.set_source_rgb(*ink)
    cr.set_font_size(14.5)
    cr.move_to(x0 + 18.0, y0 + 28.0)
    cr.show_text("Lifeprint")

    # Mini mode pills ("Year", "M", "W")
    pill_x = x0 + cw - 134.0
    pill_y = y0 + 13.0
    pill_w, pill_h = 116.0, 22.0
    pill_r = 0.0 if shape in ("bw_pattern", "chamfer", "brutalist", "pixel") else (8.0 if shape in ("cartoon", "clay") else 4.0)
    cr.set_source_rgb(*(hex_rgb(theme["cardHex"]) if not theme.get("binaryOnly") else bg))
    rounded_rect(cr, pill_x, pill_y, pill_w, pill_h, pill_r)
    cr.fill()
    cr.set_source_rgb(*outline)
    cr.set_line_width(1.2)
    rounded_rect(cr, pill_x, pill_y, pill_w, pill_h, pill_r)
    cr.stroke()

    modes = ("Year", "M", "W")
    seg_w = pill_w / 3.0
    cr.set_font_size(10.0)
    for idx, label in enumerate(modes):
        sx = pill_x + idx * seg_w
        if idx == 0:
            active_bg = accent if not theme.get("binaryOnly") else ink
            if shape == "brutalist":
                active_bg = (0.067, 0.067, 0.067)
            cr.set_source_rgb(*active_bg)
            rounded_rect(cr, sx + 2, pill_y + 2, seg_w - 2, pill_h - 4, max(0.0, pill_r - 2))
            cr.fill()
            txt_c = bg if theme.get("binaryOnly") else ((0.98, 0.80, 0.08) if shape == "brutalist" else contrast_ink(active_bg, (0.06, 0.08, 0.12), (0.98, 0.99, 1.0)))
        else:
            txt_c = ink
        cr.set_source_rgb(*txt_c)
        ext = cr.text_extents(label)
        cr.move_to(sx + seg_w / 2 - ext.x_bearing - ext.width / 2, pill_y + pill_h / 2 - ext.y_bearing - ext.height / 2)
        cr.show_text(label)

    # Left mini Year heatmap (12 cols x 7 rows)
    gx0 = x0 + 18.0
    gy0 = y0 + 44.0
    cell_s = 16.5
    gap = 4.0
    eff_r = theme["defaultRadius"] * 1.4
    for col in range(12):
        for row in range(7):
            lvl = YEAR_SAMPLE[col][row]
            cx = gx0 + col * (cell_s + gap)
            cy = gy0 + row * (cell_s + gap)
            paint_cell(cr, shape, cx, cy, cell_s, cell_s, eff_r, lvl, bg, ink, outline, fills[lvl], borders[lvl], col * 31 + row * 17, False, "")

    # Subtle divider line
    div_x = gx0 + 12 * (cell_s + gap) + 10.0
    cr.set_source_rgba(*outline, 0.45 if not theme.get("binaryOnly") else 1.0)
    cr.set_line_width(1.2)
    cr.move_to(div_x, gy0 + 2)
    cr.line_to(div_x, gy0 + 7 * (cell_s + gap) - gap - 2)
    cr.stroke()

    # Right mini Month/Week tiles (2x3 with sample values)
    tx0 = div_x + 12.0
    tw, th = 46.0, 42.0
    tgap = 7.0
    for idx, (lvl, txt) in enumerate(TILE_SAMPLE):
        c, r_i = idx % 2, idx // 2
        tx = tx0 + c * (tw + tgap)
        ty = gy0 + r_i * (th + tgap)
        paint_cell(cr, shape, tx, ty, tw, th, max(eff_r, 3.0) if shape not in ("bw_pattern", "chamfer", "brutalist", "pixel") else 0.0,
                   lvl, bg, ink, outline, fills[lvl], borders[lvl], 90 + idx * 13, True, txt)

    # Swatch bar at card bottom left
    sx = x0 + 18.0
    sy = y0 + ch - 18.0
    for idx, sw in enumerate(theme["swatches"]):
        sc = hex_rgb(sw)
        cr.set_source_rgb(*sc)
        cr.new_sub_path()
        if shape in ("bw_pattern", "brutalist", "chamfer", "pixel"):
            cr.rectangle(sx + idx * 16.0, sy, 11.0, 11.0)
        else:
            cr.arc(sx + idx * 16.0 + 5.5, sy + 5.5, 5.5, 0, math.pi * 2)
        cr.fill_preserve()
        cr.set_source_rgb(*outline)
        cr.set_line_width(1.0)
        cr.stroke()

    # Palette tag on bottom right
    cr.select_font_face(font_name, 0, 0)
    cr.set_font_size(10.0)
    cr.set_source_rgba(*ink, 0.78 if not theme.get("binaryOnly") else 1.0)
    tag = theme["category"].upper()
    ext = cr.text_extents(tag)
    cr.move_to(div_x - 10.0 - ext.width, sy + 9.0)
    cr.show_text(tag)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_DIR / f"{theme['id']}.png"
    surface.write_to_png(str(out_path))
    return out_path


def main():
    data = load_themes()
    order = data["order"]
    themes = data["themes"]
    generated = []
    for tid in order:
        generated.append(render_preview(themes[tid]))
    print(f"Generated {len(generated)} theme previews in {OUT_DIR}")


if __name__ == "__main__":
    main()
