import json
import math
import subprocess
from pathlib import Path

import imageio_ffmpeg
import numpy as np
import qrcode
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(r"D:\小逸手机音响")
PROMO = ROOT / "promo"
OUT = PROMO / "output"
ASSETS = PROMO / "assets"

W, H = 1080, 1920
FPS = 24

BG = (11, 24, 22)
PANEL = (16, 38, 34)
PANEL2 = (20, 45, 40)
GREEN = (104, 236, 196)
WARM = (244, 140, 108)
TEXT = (236, 245, 242)
MUTED = (130, 155, 148)
BORDER = (41, 76, 66)
WHITE = (255, 255, 255)
BLACK = (0, 0, 0)
BLUE = (110, 178, 255)
PURPLE = (174, 146, 255)

FONT_BOLD = "C:/Windows/Fonts/msyhbd.ttc"
FONT_REG = "C:/Windows/Fonts/msyh.ttc"
_fonts = {}


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    key = (size, bold)
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)
    return _fonts[key]


def rounded_mask(size, radius):
    mask = Image.new("L", size, 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), radius=radius, fill=255)
    return mask


def ease_out(t):
    t = max(0.0, min(1.0, t))
    return 1 - (1 - t) ** 3


def fade_window(local, duration, fade_in=0.45, fade_out=0.45):
    a = ease_out(local / fade_in)
    b = ease_out((duration - local) / fade_out)
    return max(0.0, min(a, b))


def wrap_text(text, f, max_width):
    lines = []
    current = ""
    for ch in text:
        test = current + ch
        if f.getlength(test) <= max_width or not current:
            current = test
        else:
            lines.append(current)
            current = ch
    if current:
        lines.append(current)
    return lines


def draw_center_text(draw, xy, text, f, fill, anchor="mm", stroke=0, stroke_fill=None):
    draw.text(xy, text, font=f, fill=fill, anchor=anchor, stroke_width=stroke, stroke_fill=stroke_fill)


def draw_wrapped_center(draw, center_x, top_y, text, f, fill, max_width, line_gap=12, max_lines=None):
    lines = wrap_text(text, f, max_width)
    if max_lines:
        lines = lines[:max_lines]
    y = top_y
    line_h = f.size + line_gap
    for line in lines:
        draw.text((center_x, y), line, font=f, fill=fill, anchor="ma")
        y += line_h
    return y


def make_background():
    img = Image.new("RGB", (W, H), BG)
    # radial-ish green glow
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    glow = np.exp(-(((xx - 160) / 700) ** 2 + ((yy - 120) / 650) ** 2))
    glow2 = np.exp(-(((xx - 980) / 520) ** 2 + ((yy - 1720) / 560) ** 2))
    arr = np.zeros((H, W, 3), dtype=np.float32)
    arr[:] = BG
    arr += glow[..., None] * np.array([14, 46, 38], dtype=np.float32)
    arr += glow2[..., None] * np.array([24, 18, 11], dtype=np.float32)
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    d = ImageDraw.Draw(img)
    for x in range(0, W, 90):
        d.line((x, 0, x, H), fill=(18, 37, 33), width=1)
    for y in range(0, H, 90):
        d.line((0, y, W, y), fill=(18, 37, 33), width=1)
    d.rectangle((0, 0, W - 1, H - 1), outline=(22, 48, 42), width=2)
    return img


BASE_BG = make_background()


def build_camera_remote_source():
    """Keep the real camera UI while replacing the preview with a clear demo object."""
    src = Image.open(ROOT / "cam.png").convert("RGB")
    w, h = src.size
    top_h, bottom_y = 330, 2100
    preview_h = bottom_y - top_h
    yy, xx = np.mgrid[0:preview_h, 0:w].astype(np.float32)
    arr = np.zeros((preview_h, w, 3), dtype=np.float32)
    arr[:] = (24, 29, 27)
    arr += (np.exp(-(((xx - 160) / 620) ** 2 + ((yy - 120) / 700) ** 2))[..., None] * np.array([25, 31, 27]))
    arr += (np.exp(-(((xx - 960) / 520) ** 2 + ((yy - 1250) / 700) ** 2))[..., None] * np.array([28, 18, 13]))
    rng = np.random.default_rng(7)
    arr += rng.normal(0, 4.0, arr.shape)
    desk = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
    dd = ImageDraw.Draw(desk, "RGBA")
    for k in range(12):
        y = 80 + k * 145
        dd.line((0, y, w, y - 130), fill=(66, 74, 68, 28), width=3)

    remote = Image.new("RGBA", (310, 820), (0, 0, 0, 0))
    rd = ImageDraw.Draw(remote, "RGBA")
    rd.rounded_rectangle((22, 18, 288, 802), radius=72, fill=(222, 226, 220, 255), outline=(126, 136, 130, 255), width=5)
    rd.rounded_rectangle((84, 70, 226, 190), radius=26, fill=(29, 45, 41, 255), outline=(97, 118, 112, 255), width=3)
    rd.ellipse((120, 94, 190, 164), outline=(104, 236, 196, 255), width=8)
    rd.text((155, 232), "CURTAIN", font=font(25, True), fill=(60, 77, 72, 255), anchor="mm")
    positions = [(105, 330), (205, 330), (105, 455), (205, 455), (155, 585), (155, 680)]
    labels = ["▲", "■", "+", "−", "停", "关"]
    for (bx, by), lab in zip(positions, labels):
        col = (104, 214, 180, 255) if lab in ("+", "停") else (82, 95, 91, 255)
        rd.ellipse((bx - 38, by - 38, bx + 38, by + 38), fill=col, outline=(95, 110, 104, 255), width=3)
        rd.text((bx, by), lab, font=font(28, True), fill=(18, 27, 25, 255), anchor="mm")
    rotated = remote.rotate(-14, resample=Image.Resampling.BICUBIC, expand=True)
    shadow = Image.new("RGBA", (rotated.width + 120, rotated.height + 120), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rounded_rectangle((60, 70, 60 + rotated.width, 70 + rotated.height), radius=70, fill=(0, 0, 0, 135))
    shadow = shadow.filter(ImageFilter.GaussianBlur(34))
    desk.alpha_composite(shadow, ((w - shadow.width) // 2 + 24, (preview_h - shadow.height) // 2 + 48))
    desk.alpha_composite(rotated, ((w - rotated.width) // 2 - 8, (preview_h - rotated.height) // 2 - 22))
    dd2 = ImageDraw.Draw(desk, "RGBA")
    # Camera viewfinder corners.
    for cx, cy, sx, sy in [(110, 120, 1, 1), (w - 110, 120, -1, 1), (110, preview_h - 110, 1, -1), (w - 110, preview_h - 110, -1, -1)]:
        dd2.line((cx, cy, cx + sx * 75, cy), fill=(104, 236, 196, 230), width=7)
        dd2.line((cx, cy, cx, cy + sy * 75), fill=(104, 236, 196, 230), width=7)

    out = src.copy()
    out.paste(Image.fromarray(np.array(desk.convert("RGB"))), (0, top_h))
    return out


CAMERA_SOURCE = build_camera_remote_source()


class PhoneCache:
    def __init__(self):
        self.cache = {}
        self.sources = {
            "harmony_ai": ROOT / "docs/screenshots/2.1_AI语音助手首页.jpeg",
            "harmony_usb": ROOT / "docs/screenshots/2.1_USB音响模式.jpeg",
            "android_ai": ROOT / "a_ai_now.png",
            "android_home": ROOT / "a_ai_now.png",
            "android_usb": ROOT / "a_usb.png",
        }

    def get(self, key, height):
        k = (key, height)
        if k in self.cache:
            return self.cache[k]
        if key == "camera":
            crop = CAMERA_SOURCE.crop((0, 64, CAMERA_SOURCE.width, CAMERA_SOURCE.height))
        else:
            src = Image.open(self.sources[key]).convert("RGB")
            # Trim status/navigation bars lightly based on source aspect.
            if key in ("android_home", "android_ai"):
                crop = src.crop((0, int(src.height * 0.028), src.width, src.height))
            elif src.height >= 2300:
                crop = src.crop((0, int(src.height * 0.028), src.width, int(src.height * 0.965)))
            else:
                crop = src
        width = int(height * crop.width / crop.height)
        crop = crop.resize((width, height), Image.LANCZOS)
        radius = int(height * 0.045)
        mask = rounded_mask(crop.size, radius)
        phone = crop.convert("RGBA")
        phone.putalpha(mask)
        # bezel
        bezel = Image.new("RGBA", (width + 20, height + 20), (0, 0, 0, 0))
        bd = ImageDraw.Draw(bezel)
        bd.rounded_rectangle((0, 0, width + 19, height + 19), radius=radius + 10, fill=(4, 10, 9, 255), outline=(48, 76, 69, 255), width=3)
        bezel.alpha_composite(phone, (10, 10))
        # shadow
        canvas = Image.new("RGBA", (width + 100, height + 100), (0, 0, 0, 0))
        shadow = Image.new("RGBA", (width + 20, height + 20), (0, 0, 0, 0))
        sd = ImageDraw.Draw(shadow)
        sd.rounded_rectangle((0, 0, width + 19, height + 19), radius=radius + 10, fill=(0, 0, 0, 165))
        shadow = shadow.filter(ImageFilter.GaussianBlur(22))
        canvas.alpha_composite(shadow, (40, 48))
        canvas.alpha_composite(bezel, (40, 40))
        self.cache[k] = canvas
        return canvas


PHONES = PhoneCache()


def paste_phone(canvas, key, height, center_x, top_y, alpha=255):
    phone = PHONES.get(key, height)
    x = int(center_x - phone.width / 2)
    y = int(top_y - 40)
    if alpha < 255:
        phone = phone.copy()
        a = phone.getchannel("A").point(lambda v: int(v * alpha / 255))
        phone.putalpha(a)
    canvas.alpha_composite(phone, (x, y))
    return x + 50, y + 50, phone.width - 100, phone.height - 100


def pill(draw, box, text, fg=TEXT, bg=PANEL, outline=BORDER, f=None, pad_x=26, pad_y=12):
    f = f or font(30, True)
    x0, y0, x1, y1 = box
    draw.rounded_rectangle((x0, y0, x1, y1), radius=(y1 - y0) // 2, fill=bg, outline=outline, width=2)
    draw.text(((x0 + x1) / 2, (y0 + y1) / 2), text, font=f, fill=fg, anchor="mm")


def draw_header(canvas, scene_fade=1.0):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = int(210 * scene_fade)
    d.text((58, 65), "AI助手", font=font(27, True), fill=(*GREEN, a), anchor="la")
    d.text((W - 58, 65), "Elyrium · 逸穹工作室", font=font(24), fill=(*MUTED, a), anchor="ra")
    d.line((58, 112, W - 58, 112), fill=(*BORDER, int(180 * scene_fade)), width=2)


def draw_progress(canvas, scene_index, total_scenes, local, duration):
    d = ImageDraw.Draw(canvas, "RGBA")
    y = 1872
    n = total_scenes
    gap = 10
    x0, x1 = 250, W - 250
    widths = [(x1 - x0 - gap * (n - 1)) / n] * n
    x = x0
    for i in range(n):
        w = widths[i]
        d.rounded_rectangle((x, y, x + w, y + 7), radius=4, fill=(*BORDER, 190))
        if i < scene_index:
            d.rounded_rectangle((x, y, x + w, y + 7), radius=4, fill=(*GREEN, 220))
        elif i == scene_index:
            fill_w = max(8, w * min(1.0, local / max(0.1, duration)))
            d.rounded_rectangle((x, y, x + fill_w, y + 7), radius=4, fill=(*GREEN, 255))
        x += w + gap
    d.text((W / 2, 1904), "开源测试版 · github.com/laodou-xiaoyi/xiaoyi-harmony-voice", font=font(20), fill=(*MUTED, 210), anchor="ma")


def draw_title(canvas, title, alpha=255, y=155):
    d = ImageDraw.Draw(canvas, "RGBA")
    f = font(64, True)
    # fit title into width
    while f.getlength(title) > W - 110 and f.size > 42:
        f = font(f.size - 2, True)
    d.text((W / 2, y), title, font=f, fill=(*TEXT, alpha), anchor="ma")


def draw_subtitles(canvas, text, scene_fade=1.0):
    d = ImageDraw.Draw(canvas, "RGBA")
    f = font(36, False)
    lines = wrap_text(text, f, W - 160)
    lines = lines[:3]
    line_h = 52
    box_h = len(lines) * line_h + 38
    y1 = 1845
    y0 = y1 - box_h
    d.rounded_rectangle((58, y0, W - 58, y1), radius=24, fill=(8, 18, 16, int(220 * scene_fade)), outline=(*BORDER, int(200 * scene_fade)), width=2)
    yy = y0 + 20
    for line in lines:
        d.text((W / 2, yy), line, font=f, fill=(*TEXT, int(245 * scene_fade)), anchor="ma")
        yy += line_h


def draw_waveform(draw, x, y, width, height, phase, color, bars=22, alpha=255):
    gap = width / bars
    for i in range(bars):
        amp = 0.24 + 0.76 * abs(math.sin(phase * 5.2 + i * 0.67) * math.cos(phase * 2.1 + i * 0.31))
        bh = max(8, int(height * amp))
        bx = int(x + i * gap)
        draw.rounded_rectangle((bx, y + (height - bh) // 2, bx + max(4, int(gap * 0.48)), y + (height + bh) // 2), radius=4, fill=(*color, alpha))


def draw_arrow(draw, start, end, color, width=8, alpha=255):
    draw.line((start[0], start[1], end[0], end[1]), fill=(*color, alpha), width=width)
    ang = math.atan2(end[1] - start[1], end[0] - start[0])
    size = 22
    p1 = (end[0] - size * math.cos(ang - 0.55), end[1] - size * math.sin(ang - 0.55))
    p2 = (end[0] - size * math.cos(ang + 0.55), end[1] - size * math.sin(ang + 0.55))
    draw.polygon([end, p1, p2], fill=(*color, alpha))


def moving_dot(draw, start, end, t, color, radius=9):
    t = t % 1.0
    x = start[0] + (end[0] - start[0]) * t
    y = start[1] + (end[1] - start[1]) * t
    draw.ellipse((x - radius - 6, y - radius - 6, x + radius + 6, y + radius + 6), fill=(*color, 45))
    draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=(*color, 255))


def draw_role_icon(draw, cx, cy, radius, char, color, alpha=255):
    draw.ellipse((cx - radius, cy - radius, cx + radius, cy + radius), fill=(*color, int(42 * alpha / 255)), outline=(*color, int(230 * alpha / 255)), width=5)
    draw.text((cx, cy - 4), char, font=font(int(radius * 0.92), True), fill=(*TEXT, alpha), anchor="mm")


_PHOTO_THUMB_CACHE = {}


def photo_thumb(size):
    size = int(size)
    if size not in _PHOTO_THUMB_CACHE:
        crop = CAMERA_SOURCE.crop((0, 700, CAMERA_SOURCE.width, 1780)).convert("RGB")
        crop = crop.resize((size, size), Image.LANCZOS).convert("RGBA")
        crop.putalpha(rounded_mask((size, size), max(12, int(size * 0.16))))
        _PHOTO_THUMB_CACHE[size] = crop
    return _PHOTO_THUMB_CACHE[size]


def scene_1(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.9)
    draw_title(canvas, scene.get("on_screen", "AI的眼睛、耳朵、嘴巴"), alpha=int(a * 255), y=142)
    pill(d, (100, 238, 980, 312), "没有麦克风、没有音响？一部手机就够", fg=WARM, bg=(30, 26, 22, int(238 * a)), outline=(*WARM, int(205 * a)), f=font(30, True))
    roles = [("眼", "替 AI 看", BLUE), ("耳", "听你说", GREEN), ("嘴", "替 AI 说", WARM)]
    for i, (char, label, color) in enumerate(roles):
        appear = ease_out((local - 0.15 - i * 0.18) / 0.55) * a
        cx = 205 + i * 335
        draw_role_icon(d, cx, 445, 84, char, color, alpha=int(255 * appear))
        d.text((cx, 568), label, font=font(31, True), fill=(*TEXT, int(245 * appear)), anchor="ma")
    x0, y0, w, h = paste_phone(canvas, "harmony_ai", 760, 540, int(650 + (1 - p) * 45), alpha=int(a * 255))
    pill(d, (42, 1000, 285, 1074), "电脑麦克风", fg=GREEN, bg=(12, 30, 27, int(232 * a)), outline=(*GREEN, int(175 * a)), f=font(27, True))
    pill(d, (795, 1000, 1038, 1074), "电脑扬声器", fg=WARM, bg=(12, 30, 27, int(232 * a)), outline=(*WARM, int(175 * a)), f=font(27, True))
    draw_arrow(d, (288, 1037), (x0 + 5, 1037), GREEN, width=6, alpha=int(190 * a))
    draw_arrow(d, (x0 + w - 5, 1037), (792, 1037), WARM, width=6, alpha=int(190 * a))
    moving_dot(d, (288, 1037), (x0 + 5, 1037), local * 0.8, GREEN, radius=6)
    moving_dot(d, (x0 + w - 5, 1037), (792, 1037), local * 0.8 + 0.4, WARM, radius=6)
    pill(d, (92, 1474, 988, 1548), "一部手机 = AI 的感官 + 电脑的语音入口", fg=GREEN, bg=(12, 32, 28, int(236 * a)), outline=(*GREEN, int(190 * a)), f=font(30, True))


def scene_2(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, scene.get("on_screen", "耳朵：听你说"), alpha=int(a * 255), y=146)
    pill(d, (185, 242, 895, 312), "手机本地识别 · 离线也能用", fg=GREEN, bg=(12, 34, 29, int(235 * a)), outline=(*GREEN, int(190 * a)), f=font(30, True))
    x0, y0, w, h = paste_phone(canvas, "android_home", 860, 275, int(350 + (1 - p) * 50), alpha=int(a * 255))
    card_x0, card_x1 = 590, 1015
    boxes = [
        (390, 535, "① 你说话", GREEN, "声波进入手机"),
        (650, 805, "② 手机本地识别", BLUE, "离线圈成文字"),
        (920, 1080, "③ 送进电脑端 AI", WARM, "WorkBuddy / DeepSeek / 豆包"),
    ]
    for i, (by0, by1, title, color, sub) in enumerate(boxes):
        ca = ease_out((local - 0.15 - i * 0.16) / 0.5) * a
        d.rounded_rectangle((card_x0, by0, card_x1, by1), radius=26, fill=(16, 40, 35, int(238 * ca)), outline=(*color, int(180 * ca)), width=3)
        d.text(((card_x0 + card_x1) / 2, by0 + 42), title, font=font(29, True), fill=(*color, int(245 * ca)), anchor="mm")
        d.text(((card_x0 + card_x1) / 2, by0 + 92), sub, font=font(24), fill=(*TEXT, int(235 * ca)), anchor="mm")
        if i < 2:
            draw_arrow(d, ((card_x0 + card_x1) / 2, by1 + 8), ((card_x0 + card_x1) / 2, by1 + 98), color, width=5, alpha=int(175 * ca))
            moving_dot(d, ((card_x0 + card_x1) / 2, by1 + 8), ((card_x0 + card_x1) / 2, by1 + 98), local * 1.1 + i * 0.3, color, radius=6)
    pill(d, (560, 1180, 1015, 1254), "识别在手机 · 文字才出发", fg=TEXT, bg=(12, 30, 27, int(232 * a)), outline=(*BORDER, int(215 * a)), f=font(27, True))


def scene_3(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, scene.get("on_screen", "嘴巴：替 AI 说话"), alpha=int(a * 255), y=146)
    pill(d, (140, 242, 940, 312), "电脑端 AI 回答 → 手机系统朗读", fg=WARM, bg=(31, 25, 21, int(235 * a)), outline=(*WARM, int(185 * a)), f=font(30, True))
    x0, y0, w, h = paste_phone(canvas, "android_home", 850, 265, int(350 + (1 - p) * 50), alpha=int(a * 255))
    # Desktop AI reply card
    cx0, cy0, cx1, cy1 = 590, 380, 1015, 755
    d.rounded_rectangle((cx0, cy0, cx1, cy1), radius=28, fill=(16, 40, 35, int(240 * a)), outline=(*GREEN, int(190 * a)), width=3)
    d.text(((cx0 + cx1) / 2, cy0 + 46), "电脑端 AI 回复", font=font(29, True), fill=(*GREEN, int(245 * a)), anchor="mm")
    d.rounded_rectangle((cx0 + 26, cy0 + 92, cx1 - 26, cy0 + 190), radius=20, fill=(11, 27, 24, int(240 * a)), outline=(*BORDER, int(220 * a)), width=2)
    d.text((cx0 + 46, cy0 + 115), "已经看完，结论是……", font=font(27), fill=(*TEXT, int(240 * a)), anchor="la")
    d.rounded_rectangle((cx0 + 26, cy0 + 220, cx1 - 26, cy0 + 326), radius=20, fill=(24, 54, 47, int(240 * a)), outline=(*GREEN, int(140 * a)), width=2)
    d.text((cx0 + 46, cy0 + 243), "回复文字传回手机", font=font(27, True), fill=(*GREEN, int(245 * a)), anchor="la")
    draw_arrow(d, (cx0, cy0 + 252), (x0 + w + 12, y0 + 342), WARM, width=7, alpha=int(190 * a))
    moving_dot(d, (cx0, cy0 + 252), (x0 + w + 12, y0 + 342), local * 0.9, WARM, radius=7)
    # Speaker waves from the phone
    sx, sy = x0 + w - 28, y0 + 160
    for i, r in enumerate((40, 68, 96)):
        pulse = int((175 + 55 * math.sin(local * 5.0 - i)) * a)
        d.arc((sx - r, sy - r, sx + r, sy + r), 300, 55, fill=(*WARM, pulse), width=7)
    draw_waveform(d, 590, 865, 420, 160, local + 0.6, WARM, bars=18, alpha=int(225 * a))
    pill(d, (610, 1070, 1000, 1146), "系统朗读 · 直接念给你听", fg=WARM, bg=(30, 24, 20, int(235 * a)), outline=(*WARM, int(185 * a)), f=font(28, True))
    pill(d, (110, 1300, 970, 1374), "文字回手机 → 手机替 AI 开口", fg=TEXT, bg=(12, 30, 27, int(232 * a)), outline=(*BORDER, int(215 * a)), f=font(29, True))


def scene_4(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.75)
    draw_title(canvas, scene.get("on_screen", "拍这张，直接送进 AI"), alpha=int(a * 255), y=138)
    pill(d, (72, 236, 1008, 310), "眼睛：手机上看到的东西，一拍就经 WiFi 送电脑端 AI", fg=GREEN, bg=(12, 34, 29, int(238 * a)), outline=(*GREEN, int(195 * a)), f=font(29, True))
    px0, py0, pw, ph = paste_phone(canvas, "camera", 820, 255, int(350 + (1 - p) * 35), alpha=int(a * 255))
    # Highlight the real “拍这张” button in the camera screenshot.
    pulse = 0.5 + 0.5 * math.sin(local * 6.0)
    bx0 = px0 + int(pw * 0.35)
    bx1 = px0 + int(pw * 0.65)
    by0 = py0 + int(ph * 0.91)
    by1 = py0 + int(ph * 0.985)
    d.rounded_rectangle((bx0, by0, bx1, by1), radius=16, outline=(*GREEN, int((180 + 70 * pulse) * a)), width=5)
    # Desktop AI card.
    cx0, cy0, cx1, cy1 = 535, 338, 1020, 1190
    d.rounded_rectangle((cx0, cy0, cx1, cy1), radius=30, fill=(13, 32, 28, int(244 * a)), outline=(*GREEN, int(190 * a)), width=4)
    d.rounded_rectangle((cx0 + 20, cy0 + 20, cx1 - 20, cy0 + 94), radius=20, fill=(21, 53, 46, int(246 * a)))
    d.ellipse((cx0 + 42, cy0 + 47, cx0 + 62, cy0 + 67), fill=(*GREEN, int(250 * a)))
    d.text((cx0 + 82, cy0 + 57), "电脑端 AI · 豆包工作", font=font(27, True), fill=(*TEXT, int(245 * a)), anchor="lm")
    # User message with the camera photo.
    d.rounded_rectangle((cx0 + 24, cy0 + 126, cx1 - 24, cy0 + 392), radius=22, fill=(9, 25, 22, int(242 * a)), outline=(*BLUE, int(125 * a)), width=2)
    d.text((cx0 + 46, cy0 + 148), "用户：这是什么？", font=font(25, True), fill=(*BLUE, int(245 * a)), anchor="la")
    thumb = photo_thumb(176)
    canvas.alpha_composite(thumb, (cx0 + 42, cy0 + 192))
    d.text((cx0 + 244, cy0 + 230), "照片已到达", font=font(29, True), fill=(*GREEN, int(245 * a)), anchor="la")
    d.text((cx0 + 244, cy0 + 282), "无需先传电脑", font=font(25), fill=(*TEXT, int(232 * a)), anchor="la")
    # AI answer.
    d.rounded_rectangle((cx0 + 24, cy0 + 426, cx1 - 24, cy0 + 702), radius=22, fill=(22, 48, 42, int(244 * a)), outline=(*GREEN, int(160 * a)), width=2)
    d.text((cx0 + 46, cy0 + 450), "豆包：", font=font(26, True), fill=(*GREEN, int(245 * a)), anchor="la")
    answer_lines = ["这是电动窗帘遥控器", "单通道款，可控制", "开、停、关。"]
    yy = cy0 + 500
    for line in answer_lines:
        d.text((cx0 + 46, yy), line, font=font(31, True), fill=(*TEXT, int(245 * a)), anchor="la")
        yy += 48
    pill(d, (cx0 + 42, cy0 + 742, cx1 - 42, cy0 + 810), "已实测 · AI 当场看图回答", fg=GREEN, bg=(12, 36, 30, int(236 * a)), outline=(*GREEN, int(175 * a)), f=font(24, True))
    # WiFi network transfer path phone -> AI.
    sy = py0 + int(ph * 0.56)
    draw_arrow(d, (px0 + pw + 6, sy), (cx0 - 10, sy), GREEN, width=8, alpha=int(205 * a))
    moving_dot(d, (px0 + pw + 6, sy), (cx0 - 10, sy), local * 0.75, WARM, radius=8)
    # Flying photo thumbnail.
    if local > 1.15:
        ft = ((local - 1.15) / 2.7) % 1.0
        fx = int((px0 + pw - 15) + (cx0 + 60 - (px0 + pw - 15)) * ft)
        fy = int(sy - 44 - math.sin(ft * math.pi) * 76)
        canvas.alpha_composite(photo_thumb(86), (fx, fy))
    # Bottom flow strip.
    flow_y0, flow_y1 = 1262, 1334
    pill(d, (70, flow_y0, 306, flow_y1), "手机一拍", fg=GREEN, bg=(12, 34, 29, int(236 * a)), outline=(*GREEN, int(175 * a)), f=font(27, True))
    pill(d, (420, flow_y0, 660, flow_y1), "WiFi 网络", fg=WARM, bg=(31, 25, 21, int(236 * a)), outline=(*WARM, int(175 * a)), f=font(27, True))
    pill(d, (770, flow_y0, 1010, flow_y1), "AI 看图回答", fg=GREEN, bg=(12, 34, 29, int(236 * a)), outline=(*GREEN, int(175 * a)), f=font(27, True))
    draw_arrow(d, (315, 1298), (411, 1298), GREEN, width=5, alpha=int(180 * a))
    draw_arrow(d, (669, 1298), (761, 1298), WARM, width=5, alpha=int(180 * a))
    d.text((W / 2, 1380), "当前已真机验证：豆包图片通道", font=font(24), fill=(*MUTED, int(235 * a)), anchor="ma")


def scene_5(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, scene.get("on_screen", "选文件发给 AI"), alpha=int(a * 255), y=142)
    pill(d, (105, 240, 975, 312), "手机里的照片、文件，直接交给支持附件的 AI", fg=GREEN, bg=(12, 34, 29, int(236 * a)), outline=(*GREEN, int(185 * a)), f=font(28, True))
    px0, py0, pw, ph = paste_phone(canvas, "android_home", 810, 245, int(350 + (1 - p) * 40), alpha=int(a * 255))
    # Highlight the real “选文件发给AI” button on the phone screenshot.
    pulse = 0.5 + 0.5 * math.sin(local * 5.5)
    hx0 = px0 + int(pw * 0.51)
    hx1 = px0 + int(pw * 0.95)
    hy0 = py0 + int(ph * 0.765)
    hy1 = py0 + int(ph * 0.85)
    d.rounded_rectangle((hx0, hy0, hx1, hy1), radius=18, outline=(*GREEN, int((185 + 65 * pulse) * a)), width=5)
    # Destination AI card.
    cx0, cy0, cx1, cy1 = 540, 340, 1020, 1180
    d.rounded_rectangle((cx0, cy0, cx1, cy1), radius=30, fill=(13, 32, 28, int(244 * a)), outline=(*WARM, int(185 * a)), width=4)
    d.text((cx0 + 34, cy0 + 42), "电脑端 AI", font=font(31, True), fill=(*WARM, int(245 * a)), anchor="la")
    d.text((cx0 + 34, cy0 + 90), "豆包工作 · 支持附件", font=font(24), fill=(*TEXT, int(238 * a)), anchor="la")
    # File drop zone inside AI window.
    d.rounded_rectangle((cx0 + 34, cy0 + 160, cx1 - 34, cy1 - 112), radius=22, fill=(9, 25, 22, int(242 * a)), outline=(*BORDER, int(220 * a)), width=2)
    d.rounded_rectangle((cx0 + 64, cy0 + 200, cx1 - 64, cy0 + 570), radius=24, outline=(*WARM, int(150 * a)), width=3)
    d.text(((cx0 + cx1) / 2, cy0 + 325), "＋", font=font(70, True), fill=(*WARM, int(230 * a)), anchor="mm")
    d.text(((cx0 + cx1) / 2, cy0 + 420), "手机文件经 WiFi 直接交给 AI", font=font(27, True), fill=(*TEXT, int(242 * a)), anchor="mm")
    d.text(((cx0 + cx1) / 2, cy0 + 474), "不用先拷到电脑再上传", font=font(24), fill=(*MUTED, int(238 * a)), anchor="mm")
    pill(d, (cx0 + 46, cy1 - 86, cx1 - 46, cy1 - 18), "已真机验证：豆包拍照图片通道", fg=GREEN, bg=(12, 36, 30, int(236 * a)), outline=(*GREEN, int(170 * a)), f=font(23, True))
    files = [("JPG", "照片", BLUE), ("PDF", "资料", WARM), ("XLSX", "表格", GREEN), ("DOCX", "文档", PURPLE)]
    if local >= 0.55:
        seq = (local - 0.55) / 0.95
        ext, label, color = files[int(seq) % len(files)]
        ft = seq - math.floor(seq)
        if ft <= 0.88:
            sx0, sy0 = px0 + pw * 0.62, py0 + ph * 0.72
            tx0, ty0 = cx0 + 245, cy0 + 390
            fx = int(sx0 + (tx0 - sx0) * ft)
            fy = int(sy0 + (ty0 - sy0) * ft - math.sin(ft * math.pi) * 70)
            d.rounded_rectangle((fx - 56, fy - 46, fx + 56, fy + 46), radius=18, fill=(17, 43, 37, int(242 * a)), outline=(*color, int(205 * a)), width=3)
            d.text((fx, fy - 12), ext, font=font(25, True), fill=(*color, int(250 * a)), anchor="mm")
            d.text((fx, fy + 22), label, font=font(19), fill=(*TEXT, int(232 * a)), anchor="mm")
    # Transfer arrow.
    sy = py0 + int(ph * 0.55)
    draw_arrow(d, (px0 + pw + 4, sy), (cx0 - 8, sy), WARM, width=8, alpha=int(195 * a))
    moving_dot(d, (px0 + pw + 4, sy), (cx0 - 8, sy), local * 0.75, GREEN, radius=8)
    pill(d, (384, sy - 90, 536, sy - 32), "WiFi 发送", fg=WARM, bg=(31, 25, 21, int(236 * a)), outline=(*WARM, int(175 * a)), f=font(23, True))
    pill(d, (80, 1278, 1000, 1352), "手机里现成的资料 → 经 WiFi 直接送进电脑端 AI", fg=TEXT, bg=(12, 30, 27, int(232 * a)), outline=(*BORDER, int(215 * a)), f=font(28, True))
    d.text((W / 2, 1394), "DSH 插件保留图片/文件能力；其他文字通道不上传附件", font=font(22), fill=(*MUTED, int(232 * a)), anchor="ma")


def scene_6(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, scene.get("on_screen", "一个语音桥，连多个 AI"), alpha=int(a * 255), y=146)
    x0, y0, w, h = paste_phone(canvas, "harmony_ai", 620, 205, int(380 + (1 - p) * 55), alpha=int(a * 255))
    bx, by = 520, 690
    pulse = 1.0 + 0.06 * math.sin(local * 5.0)
    r = int(68 * pulse)
    d.ellipse((bx - r - 26, by - r - 26, bx + r + 26, by + r + 26), fill=(*GREEN, int(30 * a)))
    d.ellipse((bx - r, by - r, bx + r, by + r), fill=(18, 58, 50, int(245 * a)), outline=(*GREEN, int(245 * a)), width=5)
    d.text((bx, by - 12), "语音桥", font=font(30, True), fill=(*GREEN, int(255 * a)), anchor="mm")
    d.text((bx, by + 24), "独立进程", font=font(19), fill=(*MUTED, int(240 * a)), anchor="mm")
    draw_arrow(d, (x0 + w + 4, 690), (440, 690), GREEN, width=7, alpha=int(200 * a))
    moving_dot(d, (x0 + w + 4, 690), (440, 690), local * 0.9, GREEN, radius=7)
    names = [
        ("W", "WorkBuddy", GREEN),
        ("D", "DeepSeek", BLUE),
        ("豆", "豆包工作", WARM),
        ("G", "GPT / Codex", PURPLE),
        ("Q", "Qoder", (255, 206, 110)),
    ]
    card_x0, card_x1 = 650, 1020
    start_y = 390
    step = 195
    active = min(2, int(local / 0.9))
    for i, (letter, name, color) in enumerate(names):
        y0c = start_y + i * step
        ca = ease_out((local - 0.2 - i * 0.06) / 0.45) * a
        box_fill = (18, 42, 37, int(235 * ca)) if i != active else (22, 52, 46, int(250 * ca))
        outline = (*color, int((200 if i == active else 100) * ca))
        d.rounded_rectangle((card_x0, y0c, card_x1, y0c + 128), radius=24, fill=box_fill, outline=outline, width=4 if i == active else 2)
        d.rounded_rectangle((card_x0 + 16, y0c + 22, card_x0 + 98, y0c + 104), radius=20, fill=(*color, int((205 if i == active else 110) * ca)))
        d.text((card_x0 + 57, y0c + 62), letter, font=font(37, True), fill=(11, 24, 22, int(255 * ca)), anchor="mm")
        name_font = font(24 if len(name) > 9 else 29, True)
        d.text((card_x0 + 120, y0c + 63), name, font=name_font, fill=(*TEXT, int((255 if i == active else 200) * ca)), anchor="lm")
        if i == active:
            draw_arrow(d, (600, by), (card_x0 - 8, y0c + 64), color, width=6, alpha=int(175 * ca))
            moving_dot(d, (600, by), (card_x0 - 8, y0c + 64), local * 1.2 + i * 0.2, color, radius=7)
    pill(d, (120, 1370, 960, 1444), "WorkBuddy · DeepSeek · 豆包 已真机验证", fg=GREEN, bg=(12, 34, 29, int(235 * a)), outline=(*GREEN, int(175 * a)), f=font(28, True))


def scene_7(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, scene.get("on_screen", "手机也能当电脑听写"), alpha=int(a * 255), y=146)
    wx0, wy0, wx1, wy1 = 115, 330, 965, 1135
    d.rounded_rectangle((wx0, wy0, wx1, wy1), radius=28, fill=(245, 248, 247, int(246 * a)), outline=(*GREEN, int(180 * a)), width=4)
    d.rounded_rectangle((wx0, wy0, wx1, wy0 + 104), radius=28, fill=(22, 52, 46, int(250 * a)))
    d.rectangle((wx0, wy0 + 72, wx1, wy0 + 104), fill=(22, 52, 46, int(250 * a)))
    tabs = ["Word", "WPS", "记事本", "表格"]
    active = min(3, int(local / 1.45))
    for i, t in enumerate(tabs):
        tx = wx0 + 38 + i * 205
        fy = wy0 + 28
        if i == active:
            d.rounded_rectangle((tx - 12, fy - 12, tx + 158, fy + 58), radius=16, fill=(*GREEN, int(230 * a)))
            fg = BG
        else:
            fg = (210, 228, 222)
        d.text((tx + 72, fy + 23), t, font=font(27, True), fill=(*fg, int(240 * a)), anchor="mm")
    text = "小逸，把这句话直接写进电脑文档。"
    shown = text[: int(len(text) * min(1.0, max(0.0, (local - 0.55) / 3.0)))]
    if active == 3:
        for row in range(6):
            for col in range(5):
                cx0 = wx0 + 54 + col * 155
                cy0 = wy0 + 170 + row * 112
                d.rectangle((cx0, cy0, cx0 + 155, cy0 + 112), fill=(255, 255, 255, int(245 * a)), outline=(186, 202, 197, int(230 * a)), width=2)
        cell_text = shown[-14:]
        d.text((wx0 + 54 + 14, wy0 + 170 + 20), cell_text, font=font(27, True), fill=(18, 42, 37, 255))
        d.rectangle((wx0 + 54, wy0 + 170, wx0 + 209, wy0 + 282), outline=(*GREEN, int(255 * a)), width=5)
    else:
        tx, ty = wx0 + 60, wy0 + 190
        lines = wrap_text(shown + "▌", font(42, True), wx1 - wx0 - 120)
        yy = ty
        for line in lines[:5]:
            d.text((tx, yy), line, font=font(42, True), fill=(20, 42, 37, 255))
            yy += 70
        d.text((wx1 - 44, wy1 - 95), "手机语音 → 当前光标", font=font(27), fill=(88, 112, 106, 255), anchor="ra")
    paste_phone(canvas, "android_home", 560, 235, 930, alpha=int(a * 255))
    for i, label in enumerate(["Word", "WPS", "记事本", "表格单元格"]):
        bx = 460 + (i % 2) * 270
        by = 1225 + (i // 2) * 95
        pill(d, (bx, by, bx + 245, by + 66), label, fg=TEXT, bg=(12, 30, 27, int(230 * a)), outline=(*BORDER, int(220 * a)), f=font(26, True))


def scene_8(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, scene.get("on_screen", "USB音响，不为放歌"), alpha=int(a * 255), y=138)
    pill(d, (105, 232, 975, 304), "电脑没有麦克风、没有音响？一部手机就够", fg=WARM, bg=(31, 25, 21, int(238 * a)), outline=(*WARM, int(195 * a)), f=font(29, True))
    # Phone and PC setup.
    px0, py0, pw, ph = paste_phone(canvas, "harmony_usb", 640, 215, int(355 + (1 - p) * 40), alpha=int(a * 255))
    cx0, cy0, cx1, cy1 = 505, 390, 1010, 790
    d.rounded_rectangle((cx0, cy0, cx1, cy1), radius=28, fill=(16, 38, 34, int(244 * a)), outline=(*GREEN, int(180 * a)), width=4)
    d.rounded_rectangle((cx0 + 36, cy0 + 34, cx1 - 36, cy1 - 74), radius=12, fill=(7, 19, 17, int(246 * a)), outline=(*BORDER, int(220 * a)), width=2)
    d.rectangle((cx0 + 180, cy1 - 2, cx0 + 325, cy1 + 58), fill=(25, 48, 43, int(246 * a)))
    d.rounded_rectangle((cx0 + 86, cy1 + 48, cx0 + 420, cy1 + 72), radius=10, fill=(25, 48, 43, int(246 * a)))
    d.text(((cx0 + cx1) / 2, cy0 + 180), "电脑桌面", font=font(34, True), fill=(*TEXT, int(245 * a)), anchor="mm")
    d.text(((cx0 + cx1) / 2, cy0 + 240), "语音交互电脑", font=font(28, True), fill=(*GREEN, int(245 * a)), anchor="mm")
    # No-mic / no-speaker tags.
    for i, text in enumerate(("无麦克风", "无音响")):
        bx0 = 760 + (i % 2) * -1 * 0
        pill(d, (cx0 + 44 + i * 210, cy0 - 46, cx0 + 236 + i * 236, cy0 + 18), text, fg=WARM, bg=(42, 22, 18, int(240 * a)), outline=(*WARM, int(190 * a)), f=font(24, True))
    # USB cable and packets.
    cable = [(px0 + pw - 5, py0 + ph - 110), (455, 1030), (560, 960), (660, 910), (780, 850)]
    d.line(cable, fill=(*WARM, int(225 * a)), width=11, joint="curve")
    for idx, pt in enumerate(cable):
        moving_dot(d, cable[idx], cable[(idx + 1) % len(cable)], local * 0.75 + idx * 0.16, GREEN if idx % 2 == 0 else WARM, radius=7)
    pill(d, (86, 1035, 400, 1110), "手机麦克风", fg=GREEN, bg=(12, 34, 29, int(236 * a)), outline=(*GREEN, int(180 * a)), f=font(27, True))
    pill(d, (680, 885, 995, 960), "手机扬声器", fg=WARM, bg=(31, 25, 21, int(236 * a)), outline=(*WARM, int(180 * a)), f=font(27, True))
    # Big equation.
    pill(d, (100, 1128, 980, 1208), "一部手机 = 电脑麦克风 + 电脑扬声器", fg=GREEN, bg=(12, 36, 30, int(240 * a)), outline=(*GREEN, int(195 * a)), f=font(33, True))
    # Two-way voice flow.
    flow = [("你说", GREEN), ("手机麦克风", GREEN), ("电脑听见", BLUE), ("电脑回答", WARM), ("手机说出", WARM), ("你听见", GREEN)]
    xs = [40, 365, 700]
    for row, indices in enumerate(([0, 1, 2], [5, 4, 3])):
        yy0 = 1242 + row * 92
        for slot, idx in enumerate(indices):
            text, color = flow[idx]
            x0 = xs[slot]
            pill(d, (x0, yy0, x0 + 300, yy0 + 64), text, fg=color, bg=(12, 30, 27, int(232 * a)), outline=(*color, int(175 * a)), f=font(24, True))
        if row == 0:
            draw_arrow(d, (345, yy0 + 32), (360, yy0 + 32), GREEN, width=4, alpha=int(170 * a))
            draw_arrow(d, (670, yy0 + 32), (695, yy0 + 32), BLUE, width=4, alpha=int(170 * a))
        else:
            draw_arrow(d, (700, yy0 + 32), (670, yy0 + 32), WARM, width=4, alpha=int(170 * a))
            draw_arrow(d, (360, yy0 + 32), (345, yy0 + 32), WARM, width=4, alpha=int(170 * a))
    d.text((W / 2, 1452), "最终目的：语音交互 · 控制电脑桌面", font=font(35, True), fill=(*WARM, int(245 * a)), anchor="ma")


def scene_9(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, scene.get("on_screen", "一根USB线，不走WiFi"), alpha=int(a * 255), y=146)
    pill(d, (170, 238, 910, 310), "手机与电脑 · 一根线双向实时传输", fg=GREEN, bg=(12, 34, 29, int(236 * a)), outline=(*GREEN, int(185 * a)), f=font(30, True))
    px0, py0, pw, ph = paste_phone(canvas, "harmony_usb", 780, 230, int(365 + (1 - p) * 40), alpha=int(a * 255))
    # PC box.
    px1, py1, px2, py2 = 545, 395, 1010, 860
    d.rounded_rectangle((px1, py1, px2, py2), radius=28, fill=(16, 38, 34, int(244 * a)), outline=(*GREEN, int(180 * a)), width=4)
    d.rounded_rectangle((px1 + 38, py1 + 36, px2 - 38, py2 - 76), radius=12, fill=(7, 19, 17, int(246 * a)), outline=(*BORDER, int(220 * a)), width=2)
    d.text(((px1 + px2) / 2, py1 + 175), "电脑端", font=font(35, True), fill=(*TEXT, int(245 * a)), anchor="mm")
    d.text(((px1 + px2) / 2, py1 + 232), "AI / 语音软件", font=font(28, True), fill=(*GREEN, int(245 * a)), anchor="mm")
    # Bidirectional cable.
    sy = py0 + int(ph * 0.56)
    draw_arrow(d, (px0 + pw + 5, sy - 34), (px1 - 10, sy - 34), GREEN, width=8, alpha=int(210 * a))
    draw_arrow(d, (px1 - 10, sy + 34), (px0 + pw + 5, sy + 34), WARM, width=8, alpha=int(210 * a))
    moving_dot(d, (px0 + pw + 5, sy - 34), (px1 - 10, sy - 34), local * 0.8, GREEN, radius=7)
    moving_dot(d, (px1 - 10, sy + 34), (px0 + pw + 5, sy + 34), local * 0.8 + 0.45, WARM, radius=7)
    pill(d, (400, sy - 92, 535, sy - 38), "USB 线", fg=TEXT, bg=(12, 30, 27, int(236 * a)), outline=(*WARM, int(170 * a)), f=font(23, True))
    # Direction labels.
    pill(d, (455, 925, 1015, 1000), "你的声音 → 电脑听见", fg=GREEN, bg=(12, 34, 29, int(235 * a)), outline=(*GREEN, int(175 * a)), f=font(27, True))
    pill(d, (455, 1030, 1015, 1105), "电脑声音 → 手机播放", fg=WARM, bg=(31, 25, 21, int(235 * a)), outline=(*WARM, int(175 * a)), f=font(27, True))
    # Tech chips.
    pill(d, (80, 1235, 505, 1310), "安卓 ADB · 鸿蒙 HDC", fg=BLUE, bg=(12, 30, 27, int(232 * a)), outline=(*BLUE, int(170 * a)), f=font(26, True))
    pill(d, (565, 1235, 1000, 1310), "VB-CABLE + WASAPI", fg=GREEN, bg=(12, 30, 27, int(232 * a)), outline=(*GREEN, int(170 * a)), f=font(25, True))
    # WiFi crossed.
    cx, cy = W / 2, 1430
    for r in (62, 42, 22):
        d.arc((cx - r, cy - r, cx + r, cy + r), 210, 330, fill=(*MUTED, int(210 * a)), width=6)
    d.ellipse((cx - 7, cy + 20, cx + 7, cy + 34), fill=(*MUTED, int(210 * a)))
    d.line((cx - 72, cy - 68, cx + 72, cy + 56), fill=(*WARM, int(245 * a)), width=11)
    pill(d, (310, 1502, 770, 1568), "不走 WiFi / 路由器", fg=WARM, bg=(31, 25, 21, int(235 * a)), outline=(*WARM, int(180 * a)), f=font(27, True))


def make_qr():
    qr = qrcode.QRCode(version=3, box_size=10, border=2)
    qr.add_data("https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice")
    qr.make(fit=True)
    img = qr.make_image(fill_color=(11, 24, 22), back_color=(236, 245, 242)).convert("RGB")
    return img


QR_IMG = make_qr()


def scene_10(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration, 0.45, 0.3)
    p = ease_out(local / 0.8)
    draw_title(canvas, scene.get("on_screen", "一部手机，四个角色"), alpha=int(a * 255), y=140)
    pill(d, (70, 232, 1010, 304), "眼睛、耳朵、嘴巴 + 电脑的麦克风与音箱", fg=GREEN, bg=(12, 34, 29, int(236 * a)), outline=(*GREEN, int(190 * a)), f=font(30, True))
    cards = [
        ("眼睛", "拍照直传", "手机一拍，送进 AI", BLUE),
        ("耳朵", "本地识别", "离线听你说", GREEN),
        ("嘴巴", "系统朗读", "替 AI 开口回答", WARM),
        ("电脑", "麦克风 + 音箱", "没外设也能语音交互", PURPLE),
    ]
    for i, (role, headline, sub, color) in enumerate(cards):
        col = i % 2
        row = i // 2
        bx0 = 76 + col * 478
        by0 = 335 + row * 270
        ca = ease_out((local - 0.1 - i * 0.08) / 0.5) * a
        d.rounded_rectangle((bx0, by0, bx0 + 450, by0 + 232), radius=28, fill=(15, 39, 34, int(238 * ca)), outline=(*color, int(185 * ca)), width=4)
        draw_role_icon(d, bx0 + 82, by0 + 82, 48, role[0], color, alpha=int(255 * ca))
        d.text((bx0 + 154, by0 + 50), role, font=font(31, True), fill=(*color, int(245 * ca)), anchor="la")
        d.text((bx0 + 154, by0 + 96), headline, font=font(37, True), fill=(*TEXT, int(248 * ca)), anchor="la")
        d.text((bx0 + 38, by0 + 172), sub, font=font(25), fill=(*MUTED, int(240 * ca)), anchor="la")
    # QR and project card
    qr_size = 350
    qr = QR_IMG.resize((qr_size, qr_size), Image.NEAREST).convert("RGBA")
    qr_x, qr_y = 90, int(970 + (1 - p) * 30)
    d.rounded_rectangle((qr_x - 24, qr_y - 24, qr_x + qr_size + 24, qr_y + qr_size + 24), radius=28, fill=(236, 245, 242, int(255 * a)), outline=(*GREEN, int(215 * a)), width=5)
    canvas.alpha_composite(qr, (qr_x, qr_y))
    tx = 500
    d.text((tx, 980), "开源测试版", font=font(34, True), fill=(*WARM, int(248 * a)), anchor="la")
    d.text((tx, 1045), "GitHub 搜", font=font(26), fill=(*MUTED, int(240 * a)), anchor="la")
    d.text((tx, 1093), "AI助手", font=font(44, True), fill=(*GREEN, int(250 * a)), anchor="la")
    d.text((tx, 1162), "laodou-xiaoyi/", font=font(25, True), fill=(*TEXT, int(238 * a)), anchor="la")
    d.text((tx, 1200), "xiaoyi-harmony-voice", font=font(25, True), fill=(*TEXT, int(238 * a)), anchor="la")
    d.text((tx, 1270), "逸穹工作室（Elyrium）", font=font(29, True), fill=(*GREEN, int(245 * a)), anchor="la")
    d.text((tx, 1316), "作者：老豆、小逸 · Apache-2.0", font=font(22), fill=(*MUTED, int(238 * a)), anchor="la")
    pill(d, (110, 1438, 970, 1512), "扫码打开 GitHub · 源码 / 安装包 / 说明书", fg=TEXT, bg=(12, 30, 27, int(232 * a)), outline=(*BORDER, int(215 * a)), f=font(27, True))


SCENE_DRAWERS = [scene_1, scene_2, scene_3, scene_4, scene_5, scene_6, scene_7, scene_8, scene_9, scene_10]


def draw_scene_base(canvas, scene, local, total_scenes):
    idx = scene["index"] - 1
    duration = scene["duration"]
    a = fade_window(local, duration)
    # subtle scene transition flash
    drawer = SCENE_DRAWERS[idx]
    drawer(canvas, local, duration, scene)
    draw_header(canvas, a)
    draw_subtitles(canvas, scene["voiceover"], a)
    draw_progress(canvas, idx, total_scenes, local, duration)
    if local < 0.28:
        fade = int(255 * (1 - local / 0.28))
        overlay = Image.new("RGBA", (W, H), (*BG, fade))
        canvas.alpha_composite(overlay)


def render():
    timeline = json.loads((OUT / "timeline.json").read_text(encoding="utf-8"))
    scenes = timeline["scenes"]
    total = timeline["total_duration"]
    total_frames = int(round(total * FPS))
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    out_mp4 = OUT / "xiaoyi-voice-promo-v2.mp4"
    cmd = [
        ffmpeg, "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-i", str(OUT / "narration_mix.wav"),
        "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart",
        str(out_mp4),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    try:
        for frame_idx in range(total_frames):
            t = frame_idx / FPS
            scene = scenes[-1]
            for s in scenes:
                if s["start"] <= t < s["start"] + s["duration"]:
                    scene = s
                    break
            local = t - scene["start"]
            canvas = BASE_BG.convert("RGBA")
            draw_scene_base(canvas, scene, local, len(scenes))
            proc.stdin.write(canvas.convert("RGB").tobytes())
            if frame_idx % 120 == 0:
                print(f"render {frame_idx}/{total_frames} t={t:.1f}s scene={scene['index']}", flush=True)
    finally:
        proc.stdin.close()
        proc.wait()
    # Cover images from scene 1 and final CTA
    cover = BASE_BG.convert("RGBA")
    draw_scene_base(cover, {**scenes[0], "voiceover": timeline["tagline"]}, 3.0, len(scenes))
    cover.convert("RGB").save(OUT / "cover_vertical.png")
    # 16:9 cover for desktop platforms
    wide = Image.new("RGB", (1280, 720), BG)
    wd = ImageDraw.Draw(wide)
    wd.rounded_rectangle((35, 35, 1245, 685), radius=36, fill=(14, 34, 30), outline=GREEN, width=4)
    wd.text((90, 95), "AI助手", font=font(78, True), fill=GREEN)
    wd.text((90, 200), "一部手机 = AI的眼睛、耳朵、嘴巴", font=font(55, True), fill=TEXT)
    wd.text((90, 292), "WiFi 拍照/文件直传 AI · 本地识别朗读 · 电脑麦克风与音箱", font=font(31), fill=MUTED)
    wd.text((90, 350), "没有麦克风、没有音响？USB 音响一根线搞定", font=font(31), fill=MUTED)
    wd.text((90, 420), "WorkBuddy / DeepSeek / 豆包已真机验证", font=font(27, True), fill=GREEN)
    wd.text((90, 520), "逸穹工作室（Elyrium）｜老豆、小逸", font=font(34, True), fill=GREEN)
    wd.text((90, 585), "github.com/laodou-xiaoyi/xiaoyi-harmony-voice", font=font(30, True), fill=TEXT)
    qr2 = QR_IMG.resize((250, 250), Image.NEAREST).convert("RGB")
    wide.paste(qr2, (930, 315))
    wide.save(OUT / "cover_16x9.png")
    print(json.dumps({"video": str(out_mp4), "duration": total, "frames": total_frames, "fps": FPS}, ensure_ascii=False))


if __name__ == "__main__":
    render()
