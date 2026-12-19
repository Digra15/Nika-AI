from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import json
import mmap
import struct
import sys
import time

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

SYNCHRONIZE = 0x00100000
EVENT_MODIFY_STATE = 0x0002
INFINITE = 0xFFFFFFFF
WAIT_OBJECT_0 = 0x00000000

FORMAT_UINT8 = 0
RESIZEMODE_LINEAR = 1
MIRRORMODE_DISABLED = 0

kernel32.OpenMutexA.argtypes = [wt.DWORD, wt.BOOL, wt.LPCSTR]
kernel32.OpenMutexA.restype = wt.HANDLE
kernel32.CreateEventA.argtypes = [ctypes.c_void_p, wt.BOOL, wt.BOOL, wt.LPCSTR]
kernel32.CreateEventA.restype = wt.HANDLE
kernel32.OpenEventA.argtypes = [wt.DWORD, wt.BOOL, wt.LPCSTR]
kernel32.OpenEventA.restype = wt.HANDLE
kernel32.WaitForSingleObject.argtypes = [wt.HANDLE, wt.DWORD]
kernel32.WaitForSingleObject.restype = wt.DWORD
kernel32.ReleaseMutex.argtypes = [wt.HANDLE]
kernel32.ReleaseMutex.restype = wt.BOOL
kernel32.SetEvent.argtypes = [wt.HANDLE]
kernel32.SetEvent.restype = wt.BOOL
kernel32.CloseHandle.argtypes = [wt.HANDLE]
kernel32.CloseHandle.restype = wt.BOOL


class SharedMemHeader(ctypes.Structure):
    _fields_ = [
        ("max_size", wt.DWORD),
        ("width", ctypes.c_int32),
        ("height", ctypes.c_int32),
        ("stride", ctypes.c_int32),
        ("format", ctypes.c_int32),
        ("resizemode", ctypes.c_int32),
        ("mirrormode", ctypes.c_int32),
        ("timeout", ctypes.c_int32),
    ]


HEADER_SIZE = ctypes.sizeof(SharedMemHeader)


class UnityCaptureSender:
    def __init__(self) -> None:
        self.h_mutex = kernel32.OpenMutexA(SYNCHRONIZE, False, b"UnityCapture_Mutx")
        if not self.h_mutex:
            raise RuntimeError("UnityCapture_Mutx not open")
        kernel32.WaitForSingleObject(self.h_mutex, INFINITE)
        try:
            self.h_want = kernel32.CreateEventA(None, False, False, b"UnityCapture_Want")
            self.h_sent = kernel32.OpenEventA(EVENT_MODIFY_STATE, False, b"UnityCapture_Sent")
            if not self.h_want or not self.h_sent:
                raise RuntimeError("UnityCapture events unavailable")
            self.shm = mmap.mmap(-1, HEADER_SIZE + (3840 * 2160 * 4 * 2), tagname="UnityCapture_Data")
        except Exception:
            kernel32.ReleaseMutex(self.h_mutex)
            raise
        kernel32.ReleaseMutex(self.h_mutex)

    def send_rgba_flipped(self, width: int, height: int, rgba: bytes) -> None:
        data_size = width * height * 4
        hdr = SharedMemHeader.from_buffer(self.shm)
        if hdr.max_size < data_size:
            raise RuntimeError("Frame exceeds UnityCapture maxSize")
        kernel32.WaitForSingleObject(self.h_mutex, INFINITE)
        try:
            hdr.width = width
            hdr.height = height
            hdr.stride = width
            hdr.format = FORMAT_UINT8
            hdr.resizemode = RESIZEMODE_LINEAR
            hdr.mirrormode = MIRRORMODE_DISABLED
            hdr.timeout = 30000

            row_bytes = width * 4
            buf = memoryview(self.shm)[HEADER_SIZE : HEADER_SIZE + data_size]
            try:
                import numpy as np

                arr = np.frombuffer(rgba, dtype=np.uint8, count=data_size).reshape((height, row_bytes))
                buf[:] = arr[::-1].tobytes()
            except Exception:
                src = memoryview(rgba)
                for y in range(height):
                    src_off = (height - 1 - y) * row_bytes
                    dst_off = y * row_bytes
                    buf[dst_off : dst_off + row_bytes] = src[src_off : src_off + row_bytes]
        finally:
            kernel32.ReleaseMutex(self.h_mutex)

        kernel32.SetEvent(self.h_sent)
        kernel32.WaitForSingleObject(self.h_want, 0)

    def close(self) -> None:
        for attr in ("shm",):
            obj = getattr(self, attr, None)
            if obj is not None:
                try:
                    obj.close()
                except Exception:
                    pass
        for h_attr in ("h_want", "h_sent", "h_mutex"):
            h = getattr(self, h_attr, None)
            if h:
                kernel32.CloseHandle(h)


def emit(connected: bool, note: str) -> None:
    sys.stdout.write(json.dumps({"connected": connected, "note": note}) + "\n")
    sys.stdout.flush()


def main() -> None:
    stdin = sys.stdin.buffer
    sender: UnityCaptureSender | None = None
    announced_wait = False
    emit(False, "waiting_for_receiver")

    while True:
        hdr = stdin.read(8)
        if len(hdr) < 8:
            break
        width, height = struct.unpack("<II", hdr)
        if width == 0 or height == 0 or width > 3840 or height > 2160:
            continue
        needed = width * height * 4
        frame = stdin.read(needed)
        if len(frame) < needed:
            break

        if sender is None:
            try:
                sender = UnityCaptureSender()
                announced_wait = False
                emit(True, "streaming_to_unity_capture")
            except Exception as exc:
                sender = None
                if not announced_wait:
                    announced_wait = True
                    emit(False, f"open_unity_capture_in_tiktok_studio ({exc})")
                time.sleep(0.005)
                continue

        try:
            sender.send_rgba_flipped(width, height, frame)
        except Exception as exc:
            emit(False, str(exc))
            sender.close()
            sender = None

    if sender is not None:
        sender.close()


if __name__ == "__main__":
    main()
