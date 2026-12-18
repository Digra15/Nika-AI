use std::ffi::c_void;
use std::io::{self, Read, Write};
use std::ptr::{copy_nonoverlapping, null, null_mut};
use std::thread;
use std::time::Duration;

type Handle = *mut c_void;
type Bool = i32;

const SYNCHRONIZE: u32 = 0x0010_0000;
const EVENT_MODIFY_STATE: u32 = 0x0002;
const FILE_MAP_WRITE: u32 = 0x0002;
const INFINITE: u32 = 0xFFFF_FFFF;
const WAIT_OBJECT_0: u32 = 0x0000_0000;

const FORMAT_UINT8: i32 = 0;
const RESIZEMODE_LINEAR: i32 = 1;
const MIRRORMODE_DISABLED: i32 = 0;

#[repr(C)]
struct SharedMemHeader {
    max_size: u32,
    width: i32,
    height: i32,
    stride: i32,
    format: i32,
    resizemode: i32,
    mirrormode: i32,
    timeout: i32,
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenMutexA(desired_access: u32, inherit_handle: Bool, name: *const u8) -> Handle;
    fn CreateEventA(
        security_attributes: *const c_void,
        manual_reset: Bool,
        initial_state: Bool,
        name: *const u8,
    ) -> Handle;
    fn OpenEventA(desired_access: u32, inherit_handle: Bool, name: *const u8) -> Handle;
    fn OpenFileMappingA(desired_access: u32, inherit_handle: Bool, name: *const u8) -> Handle;
    fn MapViewOfFile(
        file_mapping_object: Handle,
        desired_access: u32,
        file_offset_high: u32,
        file_offset_low: u32,
        number_of_bytes_to_map: usize,
    ) -> *mut c_void;
    fn UnmapViewOfFile(base_address: *const c_void) -> Bool;
    fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
    fn ReleaseMutex(mutex: Handle) -> Bool;
    fn SetEvent(event: Handle) -> Bool;
    fn CloseHandle(object: Handle) -> Bool;
}

struct UnityCaptureSender {
    h_mutex: Handle,
    h_want: Handle,
    h_sent: Handle,
    h_file: Handle,
    mapped: *mut SharedMemHeader,
}

impl UnityCaptureSender {
    fn try_open() -> Option<Self> {
        unsafe {
            let h_mutex = OpenMutexA(SYNCHRONIZE, 0, b"UnityCapture_Mutx\0".as_ptr());
            if h_mutex.is_null() {
                return None;
            }

            WaitForSingleObject(h_mutex, INFINITE);

            let h_want = CreateEventA(null(), 0, 0, b"UnityCapture_Want\0".as_ptr());
            let h_sent = OpenEventA(EVENT_MODIFY_STATE, 0, b"UnityCapture_Sent\0".as_ptr());
            let h_file = OpenFileMappingA(FILE_MAP_WRITE, 0, b"UnityCapture_Data\0".as_ptr());

            if h_want.is_null() || h_sent.is_null() || h_file.is_null() {
                ReleaseMutex(h_mutex);
                if !h_want.is_null() {
                    CloseHandle(h_want);
                }
                if !h_sent.is_null() {
                    CloseHandle(h_sent);
                }
                if !h_file.is_null() {
                    CloseHandle(h_file);
                }
                CloseHandle(h_mutex);
                return None;
            }

            let mapped = MapViewOfFile(h_file, FILE_MAP_WRITE, 0, 0, 0) as *mut SharedMemHeader;
            ReleaseMutex(h_mutex);

            if mapped.is_null() {
                CloseHandle(h_want);
                CloseHandle(h_sent);
                CloseHandle(h_file);
                CloseHandle(h_mutex);
                return None;
            }

            Some(Self {
                h_mutex,
                h_want,
                h_sent,
                h_file,
                mapped,
            })
        }
    }

    fn send_rgba_flipped(&self, width: u32, height: u32, rgba: &[u8]) -> Result<(), &'static str> {
        let data_size = (width as usize) * (height as usize) * 4;
        if rgba.len() < data_size {
            return Err("short frame buffer");
        }
        unsafe {
            let max_size = (*self.mapped).max_size as usize;
            if max_size < data_size {
                return Err("frame exceeds UnityCapture MAX_SHARED_IMAGE_SIZE");
            }

            WaitForSingleObject(self.h_mutex, INFINITE);
            let hdr = &mut *self.mapped;
            hdr.width = width as i32;
            hdr.height = height as i32;
            hdr.stride = width as i32;
            hdr.format = FORMAT_UINT8;
            hdr.resizemode = RESIZEMODE_LINEAR;
            hdr.mirrormode = MIRRORMODE_DISABLED;
            hdr.timeout = 5000;

            let data_ptr = (self.mapped as *mut u8).add(std::mem::size_of::<SharedMemHeader>());
            let row_bytes = (width as usize) * 4;
            // Canvas 2D is top-down while UnityCapture expects bottom-up RGBA
            for y in 0..(height as usize) {
                let src_row = rgba.as_ptr().add((height as usize - 1 - y) * row_bytes);
                let dst_row = data_ptr.add(y * row_bytes);
                copy_nonoverlapping(src_row, dst_row, row_bytes);
            }
            ReleaseMutex(self.h_mutex);

            SetEvent(self.h_sent);
            let _ = WaitForSingleObject(self.h_want, 0) == WAIT_OBJECT_0;
        }
        Ok(())
    }
}

impl Drop for UnityCaptureSender {
    fn drop(&mut self) {
        unsafe {
            if !self.mapped.is_null() {
                UnmapViewOfFile(self.mapped as *const c_void);
                self.mapped = null_mut();
            }
            if !self.h_mutex.is_null() {
                CloseHandle(self.h_mutex);
            }
            if !self.h_want.is_null() {
                CloseHandle(self.h_want);
            }
            if !self.h_sent.is_null() {
                CloseHandle(self.h_sent);
            }
            if !self.h_file.is_null() {
                CloseHandle(self.h_file);
            }
        }
    }
}

fn emit_status(connected: bool, note: &str) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{{\"connected\":{},\"note\":\"{}\"}}", connected, note);
    let _ = out.flush();
}

fn main() {
    let mut stdin = io::stdin().lock();
    let mut header_buf = [0u8; 8];
    let mut frame_buf: Vec<u8> = Vec::new();
    let mut sender: Option<UnityCaptureSender> = None;
    let mut announced_waiting = false;

    emit_status(false, "waiting_for_receiver");

    while stdin.read_exact(&mut header_buf).is_ok() {
        let width = u32::from_le_bytes([header_buf[0], header_buf[1], header_buf[2], header_buf[3]]);
        let height = u32::from_le_bytes([header_buf[4], header_buf[5], header_buf[6], header_buf[7]]);
        if width == 0 || height == 0 || width > 3840 || height > 2160 {
            continue;
        }
        let needed = (width as usize) * (height as usize) * 4;
        frame_buf.resize(needed, 0);
        if stdin.read_exact(&mut frame_buf).is_err() {
            break;
        }

        if sender.is_none() {
            sender = UnityCaptureSender::try_open();
            if sender.is_some() {
                announced_waiting = false;
                emit_status(true, "streaming_to_unity_capture");
            } else if !announced_waiting {
                announced_waiting = true;
                emit_status(false, "open_unity_capture_in_tiktok_studio");
                thread::sleep(Duration::from_millis(5));
            }
        }

        if let Some(ref s) = sender {
            if let Err(err) = s.send_rgba_flipped(width, height, &frame_buf) {
                emit_status(false, err);
                sender = None;
            }
        }
    }
}
