#!/usr/bin/env python3
"""End-to-end check for phone mic -> CABLE Input -> CABLE Output."""

from __future__ import annotations

import json
import math
import sys
import threading
import time

import numpy as np
import pyaudiowpatch as pyaudio


def find_devices(pa):
    wasapi_index = int(pa.get_host_api_info_by_type(pyaudio.paWASAPI)["index"])
    play_device = None
    mic_device = None
    for index in range(pa.get_device_count()):
        info = pa.get_device_info_by_index(index)
        if int(info.get("hostApi", -1)) != wasapi_index:
            continue
        name = str(info.get("name", ""))
        if "[Loopback]" in name:
            continue
        if (
            play_device is None
            and "Realtek(R) Audio" in name
            and "Digital" not in name
            and int(info.get("maxOutputChannels", 0)) > 0
        ):
            play_device = info
        if (
            mic_device is None
            and "CABLE Output" in name
            and int(info.get("maxInputChannels", 0)) > 0
        ):
            mic_device = info
    if play_device is None:
        raise RuntimeError("Realtek WASAPI output device not found")
    if mic_device is None:
        raise RuntimeError("VB-CABLE Output recording device not found")
    return play_device, mic_device


def main() -> int:
    pa = pyaudio.PyAudio()
    try:
        play_device, mic_device = find_devices(pa)
        sample_rate = int(round(float(mic_device["defaultSampleRate"])))
        frames_per_buffer = max(160, int(sample_rate * 0.02))
        captured: list[np.ndarray] = []
        stop_flag = threading.Event()

        mic_stream = pa.open(
            format=pyaudio.paFloat32,
            channels=2,
            rate=sample_rate,
            input=True,
            input_device_index=int(mic_device["index"]),
            frames_per_buffer=frames_per_buffer,
        )
        play_stream = pa.open(
            format=pyaudio.paFloat32,
            channels=2,
            rate=48000,
            output=True,
            output_device_index=int(play_device["index"]),
            frames_per_buffer=960,
        )

        baseline_blocks: list[np.ndarray] = []
        baseline_deadline = time.monotonic() + 1.0
        while time.monotonic() < baseline_deadline:
            raw = mic_stream.read(frames_per_buffer, exception_on_overflow=False)
            block = np.frombuffer(raw, dtype=np.float32)
            if block.size:
                baseline_blocks.append(block.reshape(-1, 2).copy())
        baseline_data = np.concatenate(baseline_blocks) if baseline_blocks else np.zeros((1, 2))
        baseline_rms = float(np.sqrt(np.mean(baseline_data.mean(axis=1) ** 2) + 1e-12))

        def capture_loop() -> None:
            while not stop_flag.is_set():
                raw = mic_stream.read(frames_per_buffer, exception_on_overflow=False)
                block = np.frombuffer(raw, dtype=np.float32)
                if block.size:
                    captured.append(block.reshape(-1, 2).copy())

        capture_thread = threading.Thread(target=capture_loop, daemon=True)
        capture_thread.start()

        tone_rate = 48000
        tone_seconds = 2.0
        t = np.arange(int(tone_rate * tone_seconds), dtype=np.float32) / tone_rate
        tone = (0.24 * np.sin(2.0 * np.pi * 660.0 * t)).astype(np.float32)
        stereo = np.column_stack([tone, tone]).reshape(-1)
        play_stream.write(stereo.tobytes())
        time.sleep(0.5)
        stop_flag.set()
        capture_thread.join(timeout=1.0)

        mic_stream.stop_stream()
        mic_stream.close()
        play_stream.stop_stream()
        play_stream.close()

        if not captured:
            raise RuntimeError("No audio captured from CABLE Output")
        data = np.concatenate(captured)
        mono = data.mean(axis=1)
        during = mono
        during_rms = float(np.sqrt(np.mean(during ** 2) + 1e-12))
        max_peak = float(np.max(np.abs(mono)))

        window = np.hanning(len(during))
        spectrum = np.abs(np.fft.rfft(during * window))
        freqs = np.fft.rfftfreq(len(during), d=1.0 / sample_rate)
        band = (freqs >= 200.0) & (freqs <= 2000.0)
        if np.any(band):
            indices = np.where(band)[0]
            peak_index = int(indices[np.argmax(spectrum[band])])
            dominant_hz = float(freqs[peak_index])
        else:
            dominant_hz = 0.0

        passed = (
            during_rms > 0.002
            and during_rms > baseline_rms * 2.0
            and abs(dominant_hz - 660.0) <= 30.0
        )
        result = {
            "play_device": play_device["name"],
            "virtual_mic_device": mic_device["name"],
            "sample_rate": sample_rate,
            "captured_seconds": round(float(len(mono)) / sample_rate, 2),
            "baseline_rms": round(baseline_rms, 6),
            "during_rms": round(during_rms, 6),
            "peak": round(max_peak, 6),
            "dominant_hz": round(dominant_hz, 2),
            "passed": passed,
        }
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if passed else 1
    finally:
        pa.terminate()


if __name__ == "__main__":
    sys.exit(main())
