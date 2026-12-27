import asyncio
import json
import math
import subprocess
import wave
from pathlib import Path

import edge_tts
import imageio_ffmpeg
import numpy as np

ROOT = Path(r"D:\小逸手机音响\promo")
ASSETS = ROOT / "assets"
OUT = ROOT / "output"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
VOICE = "zh-CN-XiaoxiaoNeural"
RATE = "+30%"
SR = 48000


async def synth(text: str, mp3: Path) -> None:
    communicate = edge_tts.Communicate(text, VOICE, rate=RATE)
    await communicate.save(str(mp3))


def decode_wav(src: Path, dst: Path) -> None:
    subprocess.run(
        [FFMPEG, "-y", "-loglevel", "error", "-i", str(src), "-ar", str(SR), "-ac", "1", str(dst)],
        check=True,
    )


def read_wav_mono(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wf:
        frames = wf.readframes(wf.getnframes())
        data = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    return data


def make_music(duration: float) -> np.ndarray:
    n = int(SR * duration)
    t = np.arange(n, dtype=np.float32) / SR
    # Original soft synth pad, no third-party music.
    chords = [
        (130.81, 164.81, 196.00, 246.94),   # Cmaj7
        (110.00, 130.81, 164.81, 196.00),   # Am7
        (87.31, 110.00, 130.81, 164.81),    # Fmaj7
        (98.00, 123.47, 146.83, 196.00),    # G
    ]
    out = np.zeros(n, dtype=np.float32)
    bar = 4.0
    for idx, start in enumerate(np.arange(0, duration, bar)):
        end = min(duration, start + bar)
        i0, i1 = int(start * SR), int(end * SR)
        if i1 <= i0:
            continue
        local = t[i0:i1] - start
        env = np.minimum(1.0, local / 0.8) * np.minimum(1.0, (end - start - local + 0.2) / 0.8)
        chord = chords[idx % len(chords)]
        pad = np.zeros(i1 - i0, dtype=np.float32)
        for j, freq in enumerate(chord):
            detune = 1.0 + (j - 1.5) * 0.0015
            pad += 0.20 * np.sin(2 * math.pi * freq * detune * local)
            pad += 0.07 * np.sin(2 * math.pi * freq * 2.0 * detune * local)
        out[i0:i1] += pad * env * 0.045
    # soft pulse
    beat = 0.5
    for start in np.arange(0, duration, beat):
        i = int(start * SR)
        length = int(0.06 * SR)
        if i + length > n:
            break
        local = np.arange(length) / SR
        out[i:i + length] += 0.018 * np.exp(-local * 45.0) * np.sin(2 * math.pi * 75 * local)
    # gentle fade in/out
    fade = int(0.8 * SR)
    out[:fade] *= np.linspace(0, 1, fade, dtype=np.float32)
    out[-fade:] *= np.linspace(1, 0, fade, dtype=np.float32)
    return out


async def main() -> None:
    data = json.loads((OUT / "workbuddy_script.json").read_text(encoding="utf-8"))
    scenes = data["scenes"]
    timeline = []
    cursor = 0.0
    for i, scene in enumerate(scenes, 1):
        mp3 = ASSETS / f"vo_{i:02d}.mp3"
        wav = ASSETS / f"vo_{i:02d}.wav"
        await synth(scene["voiceover"], mp3)
        decode_wav(mp3, wav)
        voice = read_wav_mono(wav)
        voice_duration = len(voice) / SR
        duration = max(3.6, math.ceil((voice_duration + 0.55) * 10) / 10)
        timeline.append({
            **scene,
            "index": i,
            "start": round(cursor, 2),
            "duration": round(duration, 2),
            "voice_file": f"vo_{i:02d}.wav",
            "voice_duration": round(voice_duration, 2),
        })
        cursor += duration

    total = cursor
    voice_track = np.zeros(int(SR * total) + SR, dtype=np.float32)
    for scene in timeline:
        voice = read_wav_mono(ASSETS / scene["voice_file"])
        start = int((scene["start"] + 0.30) * SR)
        has_stereo = False
        with wave.open(str(ASSETS / scene["voice_file"]), "rb") as wf:
            has_stereo = wf.getnchannels() > 1
        end = min(len(voice_track), start + len(voice))
        voice_track[start:end] += voice[: end - start] * 0.95
    total = round(total, 2)
    voice_track = voice_track[: int(SR * total)]
    music = make_music(total)
    mix = np.clip(voice_track + music, -0.98, 0.98)
    stereo = np.column_stack([mix, mix]).reshape(-1)
    pcm = (stereo * 32767.0).astype("<i2")
    with wave.open(str(OUT / "narration_mix.wav"), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())
    (OUT / "timeline.json").write_text(json.dumps({
        "title": data["title"],
        "tagline": data["tagline"],
        "total_duration": total,
        "scenes": timeline,
        "platforms": data["platforms"],
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "total_duration": total,
        "scenes": [
            {"i": s["index"], "start": s["start"], "duration": s["duration"], "voice": s["voice_duration"]}
            for s in timeline
        ],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
