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


class PhoneCache:
    def __init__(self):
        self.cache = {}
        self.sources = {
            "harmony_ai": ROOT / "docs/screenshots/2.1_AI语音助手首页.jpeg",
            "harmony_usb": ROOT / "docs/screenshots/2.1_USB音响模式.jpeg",
            "android_ai": ROOT / "a_ai_reply.png",
            "android_home": ROOT / "a_ai_now.png",
            "android_usb": ROOT / "a_usb.png",
        }

    def get(self, key, height):
        k = (key, height)
        if k in self.cache:
            return self.cache[k]
        src = Image.open(self.sources[key]).convert("RGB")
        # Trim status/navigation bars lightly based on source aspect.
        if src.height >= 2300:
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
    d.text((58, 65), "小逸鸿蒙双模式", font=font(27, True), fill=(*GREEN, a), anchor="la")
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


def scene_1(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.9)
    draw_title(canvas, "手机只做两件事", alpha=int(a * 255), y=150)
    # two feature pills
    pill(d, (95, 265, 985, 375), "① AI 语音助手    ② USB 音响", fg=GREEN, bg=(14, 38, 33, int(235 * a)), outline=(*GREEN, int(200 * a)), f=font(43, True))
    paste_phone(canvas, "harmony_ai", 920, 540, int(420 + (1 - p) * 70), alpha=int(a * 255))
    # floating callouts
    if local > 0.9:
        ca = ease_out((local - 0.9) / 0.5) * a
        pill(d, (70, 520, 330, 592), "本地识别", fg=TEXT, bg=(12, 30, 27, int(230 * ca)), outline=(*BORDER, int(220 * ca)), f=font(30, True))
        pill(d, (750, 520, 1010, 592), "系统朗读", fg=TEXT, bg=(12, 30, 27, int(230 * ca)), outline=(*BORDER, int(220 * ca)), f=font(30, True))
    if local > 2.0:
        ca = ease_out((local - 2.0) / 0.5) * a
        pill(d, (70, 900, 325, 974), "电脑听写", fg=TEXT, bg=(12, 30, 27, int(230 * ca)), outline=(*BORDER, int(220 * ca)), f=font(30, True))
        pill(d, (755, 900, 1010, 974), "虚拟声卡", fg=TEXT, bg=(12, 30, 27, int(230 * ca)), outline=(*BORDER, int(220 * ca)), f=font(30, True))


def scene_2(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, "逸穹工作室 · 开源项目", alpha=int(a * 255), y=146)
    d.text((W / 2, 248), "Elyrium ｜ 作者：老豆、小逸", font=font(36, True), fill=(*GREEN, int(240 * a)), anchor="ma")
    # two phones side-by-side
    y = int(355 + (1 - p) * 80)
    paste_phone(canvas, "harmony_ai", 720, 300, y, alpha=int(a * 255))
    paste_phone(canvas, "android_home", 720, 790, y, alpha=int(a * 255))
    pill(d, (115, 1115, 485, 1183), "鸿蒙 2.1.0", fg=TEXT, bg=(14, 38, 33, int(230 * a)), outline=(*BORDER, int(220 * a)), f=font(31, True))
    pill(d, (605, 1115, 975, 1183), "安卓 2.1.0", fg=TEXT, bg=(14, 38, 33, int(230 * a)), outline=(*BORDER, int(220 * a)), f=font(31, True))
    # repo card
    card_a = ease_out((local - 1.6) / 0.6) * a
    d.rounded_rectangle((90, 1270, W - 90, 1515), radius=28, fill=(14, 34, 30, int(235 * card_a)), outline=(*GREEN, int(160 * card_a)), width=3)
    d.text((W / 2, 1320), "GitHub · 开源测试版", font=font(35, True), fill=(*GREEN, int(245 * card_a)), anchor="ma")
    d.text((W / 2, 1395), "laodou-xiaoyi / xiaoyi-harmony-voice", font=font(32, True), fill=(*TEXT, int(245 * card_a)), anchor="ma")
    d.text((W / 2, 1455), "Apache-2.0 · 源码 / 安装包 / 使用说明", font=font(25), fill=(*MUTED, int(230 * card_a)), anchor="ma")


def scene_3(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, "本地识别 · 系统朗读", alpha=int(a * 255), y=150)
    x0, y0, w, h = paste_phone(canvas, "android_ai", 930, 510, int(300 + (1 - p) * 50), alpha=int(a * 255))
    # waveform beside phone
    draw_waveform(d, 760, 560, 250, 210, local, GREEN, bars=14, alpha=int(230 * a))
    draw_waveform(d, 760, 850, 250, 180, local + 0.7, WARM, bars=14, alpha=int(210 * a))
    pill(d, (735, 510, 1030, 575), "语音识别", fg=TEXT, bg=(12, 30, 27, int(230 * a)), outline=(*BORDER, int(220 * a)), f=font(29, True))
    pill(d, (735, 1042, 1030, 1107), "系统朗读", fg=TEXT, bg=(12, 30, 27, int(230 * a)), outline=(*BORDER, int(220 * a)), f=font(29, True))
    pill(d, (55, 1195, 355, 1270), "离线可用", fg=GREEN, bg=(12, 30, 27, int(230 * a)), outline=(*GREEN, int(180 * a)), f=font(31, True))
    d.text((205, 1308), "说一句 → 识别 → 回复", font=font(27), fill=(*MUTED, int(235 * a)), anchor="ma")


def scene_4(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, "一个语音桥 连多个 AI", alpha=int(a * 255), y=150)
    # phone left
    paste_phone(canvas, "harmony_ai", 640, 205, int(380 + (1 - p) * 60), alpha=int(a * 255))
    # bridge node
    bx, by = 520, 690
    pulse = 1.0 + 0.06 * math.sin(local * 5.0)
    r = int(68 * pulse)
    d.ellipse((bx - r - 26, by - r - 26, bx + r + 26, by + r + 26), fill=(*GREEN, int(30 * a)))
    d.ellipse((bx - r, by - r, bx + r, by + r), fill=(18, 58, 50, int(245 * a)), outline=(*GREEN, int(245 * a)), width=5)
    d.text((bx, by - 12), "语音桥", font=font(30, True), fill=(*GREEN, int(255 * a)), anchor="mm")
    d.text((bx, by + 24), "独立进程", font=font(19), fill=(*MUTED, int(240 * a)), anchor="mm")
    # connector phone -> bridge
    draw_arrow(d, (330, 690), (440, 690), GREEN, width=7, alpha=int(200 * a))
    moving_dot(d, (330, 690), (440, 690), local * 0.9, GREEN, radius=7)
    # AI cards
    names = [
        ("W", "WorkBuddy", GREEN),
        ("D", "DeepSeek", BLUE),
        ("豆", "豆包工作", WARM),
        ("G", "ChatGPT / Codex", PURPLE),
        ("Q", "Qoder", (255, 206, 110)),
    ]
    card_x0, card_x1 = 650, 1020
    start_y = 430
    step = 180
    active = int(local / 0.85) % len(names)
    for i, (letter, name, color) in enumerate(names):
        y0 = start_y + i * step
        ca = ease_out((local - 0.25 - i * 0.06) / 0.45) * a
        active_boost = 1.0 if i == active else 0.45
        box_fill = (18, 42, 37, int(235 * ca)) if i != active else (22, 52, 46, int(250 * ca))
        outline = (*color, int((200 if i == active else 95) * ca))
        d.rounded_rectangle((card_x0, y0, card_x1, y0 + 128), radius=24, fill=box_fill, outline=outline, width=4 if i == active else 2)
        d.rounded_rectangle((card_x0 + 16, y0 + 22, card_x0 + 98, y0 + 104), radius=20, fill=(*color, int((205 if i == active else 95) * ca)))
        d.text((card_x0 + 57, y0 + 62), letter, font=font(37, True), fill=(11, 24, 22, int(255 * ca)), anchor="mm")
        d.text((card_x0 + 120, y0 + 63), name, font=font(31, True), fill=(*TEXT, int((255 if i == active else 190) * ca)), anchor="lm")
        # line bridge -> card
        if i == active:
            draw_arrow(d, (600, by), (card_x0 - 8, y0 + 64), color, width=6, alpha=int(175 * ca))
            moving_dot(d, (600, by), (card_x0 - 8, y0 + 64), local * 1.2 + i * 0.2, color, radius=7)
    d.text((W / 2, 1460), "WorkBuddy / DeepSeek / 豆包已真机验证", font=font(31, True), fill=(*GREEN, int(240 * a)), anchor="ma")


def scene_5(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, "手机当电脑听写输入", alpha=int(a * 255), y=150)
    # desktop editor window
    wx0, wy0, wx1, wy1 = 115, 340, 965, 1150
    d.rounded_rectangle((wx0, wy0, wx1, wy1), radius=28, fill=(245, 248, 247, int(246 * a)), outline=(*GREEN, int(180 * a)), width=4)
    d.rounded_rectangle((wx0, wy0, wx1, wy0 + 104), radius=28, fill=(22, 52, 46, int(250 * a)))
    d.rectangle((wx0, wy0 + 72, wx1, wy0 + 104), fill=(22, 52, 46, int(250 * a)))
    tabs = ["Word", "WPS", "记事本", "表格"]
    active = min(3, int(local / 1.55))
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
    shown = text[: int(len(text) * min(1.0, max(0.0, (local - 0.55) / 3.2)))]
    if active == 3:
        # spreadsheet grid
        for row in range(6):
            for col in range(5):
                cx0 = wx0 + 54 + col * 155
                cy0 = wy0 + 170 + row * 112
                d.rectangle((cx0, cy0, cx0 + 155, cy0 + 112), fill=(255, 255, 255, int(245 * a)), outline=(186, 202, 197, int(230 * a)), width=2)
        cell_text = shown[-14:]
        d.text((wx0 + 54 + 14, wy0 + 170 + 20), cell_text, font=font(27, True), fill=(18, 42, 37, 255))
        d.rectangle((wx0 + 54, wy0 + 170, wx0 + 209, wy0 + 282), outline=(*GREEN, int(255 * a)), width=5)
    else:
        # document text
        tx, ty = wx0 + 60, wy0 + 190
        lines = wrap_text(shown + "▌", font(42, True), wx1 - wx0 - 120)
        yy = ty
        for line in lines[:5]:
            d.text((tx, yy), line, font=font(42, True), fill=(20, 42, 37, 255))
            yy += 70
        d.text((tx, wy1 - 95), "手机语音 → 当前光标", font=font(27), fill=(88, 112, 106, 255))
    # phone small at left/bottom
    paste_phone(canvas, "android_ai", 570, 235, 930, alpha=int(a * 255))
    # labels
    for i, label in enumerate(["Word", "WPS", "记事本", "表格单元格"]):
        bx = 460 + (i % 2) * 270
        by = 1230 + (i // 2) * 95
        pill(d, (bx, by, bx + 245, by + 66), label, fg=TEXT, bg=(12, 30, 27, int(230 * a)), outline=(*BORDER, int(220 * a)), f=font(26, True))


def scene_6(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, "一根 USB 线 变成音响", alpha=int(a * 255), y=150)
    # phone
    paste_phone(canvas, "harmony_usb", 760, 255, int(360 + (1 - p) * 50), alpha=int(a * 255))
    # PC monitor
    px0, py0, px1, py1 = 500, 475, 995, 905
    d.rounded_rectangle((px0, py0, px1, py1), radius=26, fill=(17, 36, 32, int(245 * a)), outline=(*GREEN, int(180 * a)), width=4)
    d.rounded_rectangle((px0 + 32, py0 + 32, px1 - 32, py1 - 72), radius=12, fill=(8, 20, 18, int(245 * a)), outline=(*BORDER, int(220 * a)), width=2)
    d.rectangle((px0 + 185, py1, px0 + 310, py1 + 62), fill=(25, 48, 43, int(245 * a)))
    d.rounded_rectangle((px0 + 95, py1 + 54, px0 + 400, py1 + 76), radius=10, fill=(25, 48, 43, int(245 * a)))
    d.text(((px0 + px1) / 2, py0 + 160), "电脑端", font=font(35, True), fill=(*TEXT, int(245 * a)), anchor="mm")
    d.text(((px0 + px1) / 2, py0 + 220), "VB-CABLE + WASAPI", font=font(26, True), fill=(*GREEN, int(240 * a)), anchor="mm")
    # cable
    cable = [(415, 930), (470, 1050), (570, 1080), (700, 1010), (700, 925)]
    d.line(cable, fill=(*WARM, int(230 * a)), width=12, joint="curve")
    moving_dot(d, cable[0], cable[1], local * 0.8, WARM, radius=7)
    moving_dot(d, cable[1], cable[2], local * 0.8 + 0.25, WARM, radius=7)
    moving_dot(d, cable[2], cable[3], local * 0.8 + 0.5, WARM, radius=7)
    moving_dot(d, cable[3], cable[4], local * 0.8 + 0.75, WARM, radius=7)
    # bidirectional labels
    pill(d, (420, 1090, 1015, 1160), "手机麦克风 → 电脑虚拟麦克风", fg=GREEN, bg=(12, 30, 27, int(235 * a)), outline=(*GREEN, int(180 * a)), f=font(27, True))
    pill(d, (420, 1190, 1015, 1260), "电脑声音 → 手机扬声器", fg=WARM, bg=(12, 30, 27, int(235 * a)), outline=(*WARM, int(180 * a)), f=font(27, True))
    draw_waveform(d, 470, 1295, 430, 110, local, GREEN, bars=18, alpha=int(220 * a))
    draw_waveform(d, 470, 1420, 430, 95, local + 0.8, WARM, bars=18, alpha=int(180 * a))


def scene_7(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration)
    p = ease_out(local / 0.8)
    draw_title(canvas, "不走 WiFi 只走 USB 线", alpha=int(a * 255), y=150)
    # main chain
    y = 540
    # phone box
    d.rounded_rectangle((85, y, 330, y + 320), radius=34, fill=(16, 42, 36, int(245 * a)), outline=(*GREEN, int(220 * a)), width=4)
    d.rounded_rectangle((170, y + 42, 245, y + 52), radius=5, fill=(*MUTED, int(200 * a)))
    d.text((207, y + 155), "手机", font=font(42, True), fill=(*TEXT, int(245 * a)), anchor="mm")
    d.text((207, y + 225), "麦克风 / 扬声器", font=font(23), fill=(*MUTED, int(240 * a)), anchor="mm")
    # PC box
    d.rounded_rectangle((750, y, 995, y + 320), radius=34, fill=(16, 42, 36, int(245 * a)), outline=(*GREEN, int(220 * a)), width=4)
    d.rounded_rectangle((780, y + 50, 965, y + 190), radius=14, fill=(8, 20, 18, int(250 * a)), outline=(*BORDER, int(240 * a)), width=2)
    d.rectangle((845, y + 190, 900, y + 238), fill=(30, 58, 52, int(245 * a)))
    d.rounded_rectangle((810, y + 232, 935, y + 252), radius=10, fill=(30, 58, 52, int(245 * a)))
    d.text((872, y + 270), "电脑", font=font(32, True), fill=(*TEXT, int(245 * a)), anchor="mm")
    # USB cable + moving packets
    draw_arrow(d, (345, y + 160), (735, y + 160), WARM, width=12, alpha=int(230 * a))
    moving_dot(d, (345, y + 160), (735, y + 160), local * 0.75, WARM, radius=10)
    moving_dot(d, (345, y + 160), (735, y + 160), local * 0.75 + 0.5, GREEN, radius=10)
    pill(d, (365, y + 50, 715, y + 118), "USB 数据线", fg=TEXT, bg=(12, 30, 27, int(235 * a)), outline=(*WARM, int(190 * a)), f=font(28, True))
    pill(d, (330, y + 220, 750, y + 288), "16 kHz PCM · 双向音频", fg=TEXT, bg=(12, 30, 27, int(235 * a)), outline=(*BORDER, int(220 * a)), f=font(25, True))
    # tech cards
    d.rounded_rectangle((90, 1010, 515, 1220), radius=28, fill=(14, 34, 30, int(235 * a)), outline=(*BLUE, int(170 * a)), width=3)
    d.text((302, 1070), "手机 → 电脑", font=font(31, True), fill=(*BLUE, int(245 * a)), anchor="mm")
    d.text((302, 1135), "HDC / ADB 反向端口", font=font(29, True), fill=(*TEXT, int(245 * a)), anchor="mm")
    d.rounded_rectangle((565, 1010, 990, 1220), radius=28, fill=(14, 34, 30, int(235 * a)), outline=(*GREEN, int(170 * a)), width=3)
    d.text((777, 1070), "电脑端虚拟声卡", font=font(31, True), fill=(*GREEN, int(245 * a)), anchor="mm")
    d.text((777, 1135), "VB-CABLE + WASAPI 回环", font=font(27, True), fill=(*TEXT, int(245 * a)), anchor="mm")
    # WiFi crossed
    cx, cy = W / 2, 1435
    for r in (72, 48, 24):
        d.arc((cx - r, cy - r, cx + r, cy + r), 210, 330, fill=(*MUTED, int(210 * a)), width=7)
    d.ellipse((cx - 8, cy + 25, cx + 8, cy + 41), fill=(*MUTED, int(210 * a)))
    d.line((cx - 82, cy - 75, cx + 82, cy + 65), fill=(*WARM, int(245 * a)), width=12)
    pill(d, (365, 1515, 715, 1580), "不经过 WiFi / 路由器", fg=WARM, bg=(12, 30, 27, int(235 * a)), outline=(*WARM, int(180 * a)), f=font(28, True))


def make_qr():
    qr = qrcode.QRCode(version=3, box_size=10, border=2)
    qr.add_data("https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice")
    qr.make(fit=True)
    img = qr.make_image(fill_color=(11, 24, 22), back_color=(236, 245, 242)).convert("RGB")
    return img


QR_IMG = make_qr()


def scene_8(canvas, local, duration, scene):
    d = ImageDraw.Draw(canvas, "RGBA")
    a = fade_window(local, duration, 0.45, 0.3)
    p = ease_out(local / 0.8)
    draw_title(canvas, "开源测试版 欢迎来试", alpha=int(a * 255), y=150)
    d.text((W / 2, 255), "WorkBuddy · DeepSeek · 豆包 已真机验证", font=font(34, True), fill=(*GREEN, int(245 * a)), anchor="ma")
    # feature badges
    badges = ["AI 语音助手", "电脑听写", "USB 音响", "鸿蒙 + 安卓"]
    for i, b in enumerate(badges):
        col = i % 2
        row = i // 2
        bx0 = 135 + col * 415
        by0 = 360 + row * 100
        pill(d, (bx0, by0, bx0 + 385, by0 + 68), b, fg=TEXT, bg=(14, 36, 32, int(235 * a)), outline=(*BORDER, int(220 * a)), f=font(29, True))
    # QR card
    qr_size = 430
    qr = QR_IMG.resize((qr_size, qr_size), Image.NEAREST).convert("RGBA")
    qr_x = (W - qr_size) // 2
    qr_y = int(630 + (1 - p) * 35)
    d.rounded_rectangle((qr_x - 28, qr_y - 28, qr_x + qr_size + 28, qr_y + qr_size + 28), radius=30, fill=(236, 245, 242, int(255 * a)), outline=(*GREEN, int(220 * a)), width=6)
    canvas.alpha_composite(qr, (qr_x, qr_y))
    d.text((W / 2, 1175), "扫码打开 GitHub 开源仓库", font=font(36, True), fill=(*TEXT, int(245 * a)), anchor="ma")
    d.text((W / 2, 1242), "laodou-xiaoyi/xiaoyi-harmony-voice", font=font(29, True), fill=(*GREEN, int(245 * a)), anchor="ma")
    # credit
    d.rounded_rectangle((140, 1375, W - 140, 1545), radius=30, fill=(14, 34, 30, int(235 * a)), outline=(*GREEN, int(150 * a)), width=3)
    d.text((W / 2, 1425), "逸穹工作室（Elyrium）", font=font(42, True), fill=(*GREEN, int(250 * a)), anchor="mm")
    d.text((W / 2, 1493), "作者：老豆、小逸 · Apache-2.0", font=font(28), fill=(*MUTED, int(245 * a)), anchor="mm")


SCENE_DRAWERS = [scene_1, scene_2, scene_3, scene_4, scene_5, scene_6, scene_7, scene_8]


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
    out_mp4 = OUT / "xiaoyi-voice-promo-52s.mp4"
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
    wd.text((90, 95), "小逸鸿蒙双模式", font=font(78, True), fill=GREEN)
    wd.text((90, 205), "AI 语音助手 + USB 音响", font=font(64, True), fill=TEXT)
    wd.text((90, 310), "手机本地识别 · 一个语音桥连 WorkBuddy / DeepSeek / 豆包", font=font(32), fill=MUTED)
    wd.text((90, 370), "一根 USB 线，手机变成电脑麦克风与扬声器", font=font(32), fill=MUTED)
    wd.text((90, 520), "逸穹工作室（Elyrium）｜老豆、小逸", font=font(34, True), fill=GREEN)
    wd.text((90, 585), "github.com/laodou-xiaoyi/xiaoyi-harmony-voice", font=font(30, True), fill=TEXT)
    qr2 = QR_IMG.resize((250, 250), Image.NEAREST).convert("RGB")
    wide.paste(qr2, (930, 315))
    wide.save(OUT / "cover_16x9.png")
    print(json.dumps({"video": str(out_mp4), "duration": total, "frames": total_frames, "fps": FPS}, ensure_ascii=False))


if __name__ == "__main__":
    render()
