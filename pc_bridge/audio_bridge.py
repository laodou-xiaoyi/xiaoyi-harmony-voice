#!/usr/bin/env python3
"""小逸手机音响电脑端双向音频桥。

手机端通过 HDC 反向端口转发连接本机：
  hdc rport tcp:18080 tcp:18080   # 手机麦克风 -> 电脑
  hdc rport tcp:18081 tcp:18081   # 电脑声音 -> 手机扬声器

运行模式：
  windows  Windows 系统声音回环 -> 手机扬声器；手机麦克风 -> 虚拟麦克风（默认）
  test     手机连上后播放两声提示音，并统计上行麦克风
  echo     把手机麦克风原样回送到手机扬声器
  idle     只监听连接，不处理音频

Windows 模式需要 pyaudiowpatch。虚拟麦克风推荐安装 VB-CABLE；
未安装时仍可先验证“电脑声音 -> 手机扬声器”方向。
"""

from __future__ import annotations

import argparse
import math
import queue
import socket
import sys
import threading
import time
from typing import Any

import numpy as np

try:
    import pyaudiowpatch as pyaudio
except ImportError:  # pragma: no cover - 由运行环境决定
    pyaudio = None


MIC_PORT = 18080
SPK_PORT = 18081
HOST = "127.0.0.1"
PHONE_RATE = 16000
PHONE_CHANNELS = 1
PHONE_BYTES_PER_FRAME = 2
AUDIO_BLOCK_MS = 20


def make_tone(freq: float, seconds: float, amplitude: float = 0.25) -> bytes:
    frames = int(PHONE_RATE * seconds)
    t = np.arange(frames, dtype=np.float32) / PHONE_RATE
    samples = (32767.0 * amplitude * np.sin(2.0 * np.pi * freq * t)).astype(np.int16)
    return samples.astype("<i2").tobytes()


def pcm16_bytes_to_float(data: bytes) -> np.ndarray:
    usable = len(data) - (len(data) % 2)
    if usable <= 0:
        return np.empty(0, dtype=np.float32)
    pcm = np.frombuffer(data[:usable], dtype="<i2")
    return pcm.astype(np.float32) / 32768.0


def float_to_pcm16_bytes(samples: np.ndarray) -> bytes:
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = np.rint(clipped * 32767.0).astype("<i2")
    return pcm.tobytes()


class StreamResampler:
    """小房间友好的流式线性重采样器，跨块保留相位和低通状态。"""

    def __init__(self, src_rate: int, dst_rate: int) -> None:
        self.step = float(src_rate) / float(dst_rate)
        self.pos = 0.0
        self.buf = np.empty(0, dtype=np.float32)
        self.downsampling = self.step > 1.01
        self.lp_tail = np.zeros(4, dtype=np.float32)
        self.lp_kernel = np.array([1.0, 4.0, 6.0, 4.0, 1.0], dtype=np.float32) / 16.0

    def _lowpass_if_needed(self, samples: np.ndarray) -> np.ndarray:
        if not self.downsampling or samples.size == 0:
            return samples
        combined = np.concatenate([self.lp_tail, samples])
        if combined.size < self.lp_kernel.size:
            self.lp_tail = combined[-4:].copy()
            return np.empty(0, dtype=np.float32)
        filtered = np.convolve(combined, self.lp_kernel, mode="valid")
        self.lp_tail = combined[-4:].copy()
        return filtered.astype(np.float32, copy=False)

    def process(self, samples: np.ndarray) -> np.ndarray:
        if samples.size == 0:
            return np.empty(0, dtype=np.float32)
        prepared = self._lowpass_if_needed(
            np.asarray(samples, dtype=np.float32).reshape(-1)
        )
        if prepared.size == 0:
            return prepared
        self.buf = np.concatenate([self.buf, prepared])
        out: list[float] = []
        pos = self.pos
        length = self.buf.size
        while pos + 1.0 < length:
            index = int(math.floor(pos))
            frac = pos - index
            if frac == 0.0:
                out.append(float(self.buf[index]))
            else:
                out.append(
                    float(self.buf[index] * (1.0 - frac) + self.buf[index + 1] * frac)
                )
            pos += self.step
        drop = int(math.floor(pos))
        if drop > 0:
            self.buf = self.buf[drop:].copy()
            pos -= drop
        self.pos = pos
        return np.asarray(out, dtype=np.float32)


class PhoneAudioBridge:
    def __init__(
        self,
        mode: str,
        verbose: bool = False,
        mic_output_match: str = "CABLE Input",
        loopback_match: str = "",
        disable_virtual_mic: bool = False,
    ) -> None:
        self.mode = mode
        self.verbose = verbose
        self.mic_output_match = mic_output_match
        self.loopback_match = loopback_match
        self.disable_virtual_mic = disable_virtual_mic
        self.stop_event = threading.Event()
        self.speaker_clients: list[socket.socket] = []
        self.speaker_lock = threading.Lock()
        self.speaker_send_lock = threading.Lock()
        self.last_speaker_send = 0.0
        self.echo_queue: queue.Queue[bytes] = queue.Queue(maxsize=80)
        self.mic_queue: queue.Queue[bytes] = queue.Queue(maxsize=80)
        self.servers: list[socket.socket] = []
        self.mic_bytes = 0
        self.mic_frames = 0
        self.mic_square_sum = 0
        self.speaker_bytes = 0
        self.speaker_peak = 0
        self.last_report = time.monotonic()
        self.audio_engine: WindowsAudioEngine | None = None

    def log(self, message: str) -> None:
        print(f"[bridge] {message}", flush=True)

    def listen(self, port: int, handler: Any) -> None:
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server.bind((HOST, port))
        server.listen(4)
        server.settimeout(0.5)
        self.servers.append(server)
        self.log(f"listening {HOST}:{port}")

        def accept_loop() -> None:
            while not self.stop_event.is_set():
                try:
                    conn, addr = server.accept()
                except socket.timeout:
                    continue
                except OSError:
                    break
                self.log(f"client connected on {port} from {addr}")
                threading.Thread(
                    target=handler, args=(conn,), daemon=True
                ).start()

        threading.Thread(target=accept_loop, daemon=True).start()

    def handle_mic(self, conn: socket.socket) -> None:
        conn.settimeout(1.0)
        try:
            while not self.stop_event.is_set():
                try:
                    data = conn.recv(4096)
                except socket.timeout:
                    continue
                if not data:
                    break
                self.mic_bytes += len(data)
                usable = len(data) - (len(data) % 2)
                if usable:
                    samples = np.frombuffer(data[:usable], dtype="<i2")
                    self.mic_frames += int(samples.size)
                    self.mic_square_sum += int(
                        np.sum(samples.astype(np.int64) ** 2)
                    )
                if self.mode == "echo":
                    self._put_latest(self.echo_queue, data)
                elif self.mode == "windows":
                    self._put_latest(self.mic_queue, data)
        finally:
            try:
                conn.close()
            except OSError:
                pass
            self.log("mic client disconnected")

    @staticmethod
    def _put_latest(q: queue.Queue[bytes], data: bytes) -> None:
        try:
            q.put_nowait(data)
        except queue.Full:
            try:
                q.get_nowait()
            except queue.Empty:
                pass
            try:
                q.put_nowait(data)
            except queue.Full:
                pass

    def send_to_phone(self, data: bytes) -> None:
        if not data:
            return
        with self.speaker_send_lock:
            with self.speaker_lock:
                clients = list(self.speaker_clients)
            if not clients:
                return
            sent = False
            for conn in clients:
                try:
                    conn.sendall(data)
                    sent = True
                except OSError:
                    with self.speaker_lock:
                        if conn in self.speaker_clients:
                            self.speaker_clients.remove(conn)
                    try:
                        conn.close()
                    except OSError:
                        pass
                    self.log("speaker client disconnected")
            if sent:
                self.last_speaker_send = time.monotonic()
                self.speaker_bytes += len(data)
                usable = len(data) - (len(data) % 2)
                if usable:
                    samples = np.frombuffer(data[:usable], dtype="<i2")
                    if samples.size:
                        peak = int(np.max(np.abs(samples.astype(np.int32))))
                        if peak > self.speaker_peak:
                            self.speaker_peak = peak

    def handle_speaker(self, conn: socket.socket) -> None:
        conn.settimeout(1.0)
        with self.speaker_lock:
            self.speaker_clients.append(conn)
        if self.mode == "test":
            threading.Thread(
                target=self.play_test_tone, args=(conn,), daemon=True
            ).start()
        try:
            while not self.stop_event.is_set():
                with self.speaker_lock:
                    still_connected = conn in self.speaker_clients
                if not still_connected:
                    break
                time.sleep(0.2)
        finally:
            with self.speaker_lock:
                if conn in self.speaker_clients:
                    self.speaker_clients.remove(conn)
            try:
                conn.close()
            except OSError:
                pass
            self.log("speaker client disconnected")

    def play_test_tone(self, conn: socket.socket) -> None:
        try:
            conn.sendall(make_tone(660.0, 0.25))
            conn.sendall(b"\x00\x00" * int(PHONE_RATE * 0.18))
            conn.sendall(make_tone(880.0, 0.25))
            self.log("test tone sent to phone speaker")
        except OSError as exc:
            self.log(f"test tone failed: {exc}")

    def echo_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                data = self.echo_queue.get(timeout=0.5)
            except queue.Empty:
                continue
            self.send_to_phone(data)

    def report_loop(self) -> None:
        while not self.stop_event.wait(1.0):
            now = time.monotonic()
            elapsed = max(0.001, now - self.last_report)
            frames = self.mic_frames
            square_sum = self.mic_square_sum
            rms = math.sqrt(square_sum / frames) if frames else 0.0
            mic_rate = self.mic_bytes / elapsed
            spk_rate = self.speaker_bytes / elapsed
            peak = self.speaker_peak
            with self.speaker_lock:
                client_count = len(self.speaker_clients)
            self.log(
                f"mic rate={mic_rate:.0f} B/s rms={rms:.0f} "
                f"speaker rate={spk_rate:.0f} B/s peak={peak} "
                f"clients={client_count}"
            )
            self.mic_bytes = 0
            self.mic_frames = 0
            self.mic_square_sum = 0
            self.speaker_bytes = 0
            self.speaker_peak = 0
            self.last_report = now

    def heartbeat_loop(self) -> None:
        """静音心跳：让手机能区分“电脑桥在线但暂时没声音”和“电脑桥已退出”。"""
        silence = b"\x00\x00" * int(PHONE_RATE * AUDIO_BLOCK_MS / 1000)
        while not self.stop_event.wait(0.8):
            with self.speaker_lock:
                has_client = bool(self.speaker_clients)
            if has_client and time.monotonic() - self.last_speaker_send >= 0.8:
                self.send_to_phone(silence)

    def run(self) -> None:
        self.listen(MIC_PORT, self.handle_mic)
        self.listen(SPK_PORT, self.handle_speaker)
        threading.Thread(target=self.report_loop, daemon=True).start()
        threading.Thread(target=self.heartbeat_loop, daemon=True).start()
        if self.mode == "echo":
            threading.Thread(target=self.echo_loop, daemon=True).start()
        elif self.mode == "windows":
            self.audio_engine = WindowsAudioEngine(
                self,
                mic_output_match=self.mic_output_match,
                loopback_match=self.loopback_match,
                disable_virtual_mic=self.disable_virtual_mic,
            )
            self.audio_engine.start()
        try:
            while not self.stop_event.wait(0.5):
                pass
        except KeyboardInterrupt:
            self.log("stopping")
        finally:
            self.stop_event.set()
            if self.audio_engine:
                self.audio_engine.close()
            for server in self.servers:
                try:
                    server.close()
                except OSError:
                    pass
            with self.speaker_lock:
                for conn in self.speaker_clients:
                    try:
                        conn.close()
                    except OSError:
                        pass


class WindowsAudioEngine:
    """Windows 系统声音回环 -> 手机；手机麦克风 -> 虚拟麦克风。"""

    def __init__(
        self,
        bridge: PhoneAudioBridge,
        mic_output_match: str = "cable input",
        loopback_match: str = "",
        disable_virtual_mic: bool = False,
    ) -> None:
        if pyaudio is None:
            raise RuntimeError(
                "缺少 pyaudiowpatch。请运行：python -m pip install pyaudiowpatch numpy"
            )
        self.bridge = bridge
        self.mic_output_match = mic_output_match.strip().casefold()
        self.loopback_match = loopback_match.strip().casefold()
        self.disable_virtual_mic = disable_virtual_mic
        self.pa = pyaudio.PyAudio()
        self.loopback_pa: Any = None
        self.wasapi_host_index = int(
            self.pa.get_host_api_info_by_type(pyaudio.paWASAPI)["index"]
        )
        self.stop_event = bridge.stop_event
        self.mic_stream: Any = None
        self.loopback_stream: Any = None
        self.threads: list[threading.Thread] = []

    def _wasapi_devices(self) -> list[dict[str, Any]]:
        devices: list[dict[str, Any]] = []
        for index in range(self.pa.get_device_count()):
            info = self.pa.get_device_info_by_index(index)
            if int(info.get("hostApi", -1)) == self.wasapi_host_index:
                devices.append(info)
        return devices

    def _find_mic_output(self) -> dict[str, Any] | None:
        if not self.mic_output_match:
            return None
        for info in self._wasapi_devices():
            name = str(info.get("name", ""))
            if (
                int(info.get("maxOutputChannels", 0)) > 0
                and self.mic_output_match in name.casefold()
            ):
                return info
        return None

    def _find_loopback(self, pa: Any = None) -> dict[str, Any] | None:
        p = pa or self.pa
        loopbacks = list(p.get_loopback_device_info_generator())
        if self.loopback_match:
            for info in loopbacks:
                if self.loopback_match in str(info.get("name", "")).casefold():
                    return info
            self.bridge.log(f"未找到指定回环设备：{self.loopback_match}，改用系统默认播放设备")
        try:
            return p.get_default_wasapi_loopback()
        except Exception as exc:
            self.bridge.log(f"无法获取默认 WASAPI 回环设备：{exc}")
            return loopbacks[0] if loopbacks else None

    def start(self) -> None:
        loopback = self._find_loopback()
        mic_output = None if self.disable_virtual_mic else self._find_mic_output()

        if loopback is None:
            self.bridge.log("未找到 Windows 声音回环设备，电脑声音无法送到手机")
        else:
            loop_name = str(loopback.get("name", ""))
            self.bridge.log(f"电脑声音来源：{loop_name}")
            if (
                mic_output is not None
                and self.mic_output_match
                and self.mic_output_match in loop_name.casefold()
            ):
                self.bridge.log(
                    "默认播放设备与虚拟麦克风输入相同，会产生回环；"
                    "已暂停虚拟麦克风注入。请把物理扬声器设为默认播放设备。"
                )
                mic_output = None
            try:
                self._start_loopback(loopback)
            except Exception as exc:
                self.bridge.log(f"启动电脑声音回环失败：{exc}")

        if self.disable_virtual_mic:
            self.bridge.log("虚拟麦克风注入已禁用")
        elif mic_output is None:
            self.bridge.log(
                f"未找到虚拟麦克风播放设备（匹配：{self.mic_output_match}）。"
                "安装 VB-CABLE 后重启桥程序即可启用手机麦克风。"
            )
        else:
            out_name = str(mic_output.get("name", ""))
            self.bridge.log(f"手机麦克风输出设备：{out_name}")
            try:
                self._start_phone_mic_output(mic_output)
            except Exception as exc:
                self.bridge.log(f"启动虚拟麦克风输出失败：{exc}")

        for thread in self.threads:
            thread.start()

    def _open_loopback(self, pa: Any, info: dict[str, Any]) -> tuple[Any, int, int, int]:
        rate = int(round(float(info.get("defaultSampleRate", 48000.0))))
        channels = max(1, min(2, int(info.get("maxInputChannels", 2))))
        frames = max(160, int(rate * AUDIO_BLOCK_MS / 1000))
        stream = pa.open(format=pyaudio.paFloat32, channels=channels, rate=rate, input=True, input_device_index=int(info["index"]), frames_per_buffer=frames)
        return stream, rate, channels, frames

    def _start_loopback(self, info: dict[str, Any]) -> None:
        stream, rate, channels, frames = self._open_loopback(self.pa, info)
        self.loopback_stream = stream
        self.threads.append(threading.Thread(target=self._loopback_worker, args=(stream, rate, channels, frames), daemon=True))

    def _start_phone_mic_output(self, info: dict[str, Any]) -> None:
        rate = int(round(float(info.get("defaultSampleRate", 48000.0))))
        channels = max(1, min(2, int(info.get("maxOutputChannels", 2))))
        frames = max(160, int(rate * AUDIO_BLOCK_MS / 1000))
        stream = self.pa.open(
            format=pyaudio.paFloat32,
            channels=channels,
            rate=rate,
            output=True,
            output_device_index=int(info["index"]),
            frames_per_buffer=frames,
        )
        self.mic_stream = stream
        self.threads.append(
            threading.Thread(
                target=self._phone_mic_worker,
                args=(stream, rate, channels, frames),
                daemon=True,
            )
        )

    def _loopback_worker(self, stream: Any, rate: int, channels: int, frames: int) -> None:
        while not self.stop_event.is_set():
            resampler = StreamResampler(rate, PHONE_RATE)
            target_frames = max(1, int(round(frames * PHONE_RATE / float(rate))))
            pending = np.empty(0, dtype=np.float32)
            try:
                while not self.stop_event.is_set():
                    raw = stream.read(frames, exception_on_overflow=False)
                    block = np.frombuffer(raw, dtype=np.float32)
                    if block.size == 0: continue
                    if channels > 1: block = block.reshape(-1, channels).mean(axis=1)
                    resampled = resampler.process(block)
                    if resampled.size == 0: continue
                    pending = np.concatenate([pending, resampled])
                    while pending.size >= target_frames:
                        chunk = pending[:target_frames]; pending = pending[target_frames:]
                        self.bridge.send_to_phone(float_to_pcm16_bytes(chunk))
            except Exception as exc:
                if not self.stop_event.is_set():
                    self.bridge.log(f"电脑声音回环线程停止：{exc}，正在重连")
            try: stream.stop_stream(); stream.close()
            except Exception: pass
            if self.stop_event.wait(1.0): break
            while not self.stop_event.is_set():
                pa = None
                try:
                    pa = pyaudio.PyAudio()
                    info = self._find_loopback(pa)
                    if info is None: raise RuntimeError("没有可用的回环设备")
                    stream, rate, channels, frames = self._open_loopback(pa, info)
                    if self.loopback_pa is not None:
                        try: self.loopback_pa.terminate()
                        except Exception: pass
                    self.loopback_pa = pa
                    self.loopback_stream = stream
                    self.bridge.log(f"电脑声音来源：{info.get('name', '')}")
                    break
                except Exception as exc:
                    if pa is not None:
                        try: pa.terminate()
                        except Exception: pass
                    self.bridge.log(f"重新打开电脑声音回环失败：{exc}")
                    if self.stop_event.wait(1.0): return

    def _phone_mic_worker(
        self, stream: Any, rate: int, channels: int, frames: int
    ) -> None:
        resampler = StreamResampler(PHONE_RATE, rate)
        input_frames = max(
            1, int(round(frames * PHONE_RATE / float(rate)))
        )
        input_bytes = input_frames * PHONE_BYTES_PER_FRAME
        byte_buffer = bytearray()
        started = time.monotonic()
        last_verbose_log = started
        try:
            while not self.stop_event.is_set():
                deadline = time.monotonic() + 0.025
                while len(byte_buffer) < input_bytes and time.monotonic() < deadline:
                    try:
                        chunk = self.bridge.mic_queue.get(timeout=0.01)
                        byte_buffer.extend(chunk)
                    except queue.Empty:
                        continue
                if len(byte_buffer) >= input_bytes:
                    phone_raw = bytes(byte_buffer[:input_bytes])
                    del byte_buffer[:input_bytes]
                    mono = pcm16_bytes_to_float(phone_raw)
                else:
                    mono = np.zeros(input_frames, dtype=np.float32)
                upsampled = resampler.process(mono)
                if upsampled.size < frames:
                    upsampled = np.pad(upsampled, (0, frames - upsampled.size))
                elif upsampled.size > frames:
                    upsampled = upsampled[:frames]
                if channels == 1:
                    out = upsampled
                else:
                    out = np.repeat(upsampled[:, np.newaxis], channels, axis=1).reshape(-1)
                stream.write(out.astype(np.float32, copy=False).tobytes())
                now = time.monotonic()
                if self.bridge.verbose and now - last_verbose_log >= 5.0:
                    last_verbose_log = now
                    self.bridge.log(
                        f"virtual mic feeding {rate} Hz / {channels} ch"
                    )
        except Exception as exc:
            if not self.stop_event.is_set():
                self.bridge.log(f"虚拟麦克风输出线程停止：{exc}")

    def close(self) -> None:
        for stream in (self.mic_stream, self.loopback_stream):
            if stream is None: continue
            try: stream.stop_stream(); stream.close()
            except Exception: pass
        for pa in (self.pa, self.loopback_pa):
            if pa is not None:
                try: pa.terminate()
                except Exception: pass


def list_audio_devices() -> None:
    if pyaudio is None:
        print("缺少 pyaudiowpatch，请先安装依赖。")
        return
    pa = pyaudio.PyAudio()
    try:
        wasapi_host_index = int(
            pa.get_host_api_info_by_type(pyaudio.paWASAPI)["index"]
        )
        print("WASAPI 设备：")
        for index in range(pa.get_device_count()):
            info = pa.get_device_info_by_index(index)
            if int(info.get("hostApi", -1)) != wasapi_host_index:
                continue
            print(
                f"  [{index}] {info['name']} | "
                f"in={info['maxInputChannels']} out={info['maxOutputChannels']} "
                f"rate={info['defaultSampleRate']}"
            )
        print("\nWASAPI 回环设备：")
        for info in pa.get_loopback_device_info_generator():
            print(
                f"  [{info['index']}] {info['name']} | "
                f"rate={info['defaultSampleRate']}"
            )
    finally:
        pa.terminate()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="小逸手机音响双向音频桥")
    parser.add_argument(
        "--mode",
        choices=("windows", "test", "echo", "idle"),
        default="windows",
        help="windows=正式双向音频桥；test/echo/idle=调试模式",
    )
    parser.add_argument(
        "--mic-output-match",
        default="CABLE Input",
        help="手机麦克风写入的 Windows 播放设备名称片段，默认 CABLE Input",
    )
    parser.add_argument(
        "--loopback-match",
        default="",
        help="电脑声音回环设备名称片段，留空使用系统默认播放设备",
    )
    parser.add_argument(
        "--disable-virtual-mic",
        action="store_true",
        help="只转发电脑声音到手机，不把手机麦克风写入虚拟麦克风",
    )
    parser.add_argument("--list-devices", action="store_true", help="列出音频设备后退出")
    parser.add_argument("--verbose", action="store_true")
    return parser.parse_args()


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    args = parse_args()
    if args.list_devices:
        list_audio_devices()
        return
    if args.mode == "windows" and pyaudio is None:
        print(
            "缺少 pyaudiowpatch。请先在 pc_bridge 目录运行："
            "python -m pip install -r requirements.txt",
            file=sys.stderr,
        )
        raise SystemExit(2)

    bridge = PhoneAudioBridge(
        mode=args.mode,
        verbose=args.verbose,
        mic_output_match=args.mic_output_match,
        loopback_match=args.loopback_match,
        disable_virtual_mic=args.disable_virtual_mic,
    )
    bridge.run()


if __name__ == "__main__":
    main()
