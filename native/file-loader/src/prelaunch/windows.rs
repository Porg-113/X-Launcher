use super::*;
use std::{
    mem::{size_of, zeroed},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    Storage::FileSystem::*,
    System::{
        Diagnostics::ToolHelp::*, JobObjects::*, LibraryLoader::GetModuleHandleW, Threading::*,
    },
    UI::WindowsAndMessaging::*,
};
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}
fn path_wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}
pub struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
pub fn job(child: &Child) -> Result<Handle> {
    use std::os::windows::io::AsRawHandle;
    unsafe {
        let handle = CreateJobObjectW(null(), null());
        if handle.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let guard = Handle(handle);
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            size_of_val(&info) as u32,
        ) == 0
            || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(guard)
    }
}
pub fn disarm_job(job: &Handle) -> Result<()> {
    unsafe {
        let info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        if SetInformationJobObject(
            job.0,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            size_of_val(&info) as u32,
        ) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    Ok(())
}
pub fn terminate_job(job: &Handle) {
    unsafe {
        TerminateJobObject(job.0, 1);
    }
}
pub fn acquire(root: &Path) -> Result<Option<Handle>> {
    let key = Sha512::digest(root.to_string_lossy().to_lowercase().as_bytes());
    let name = wide(&format!("Local\\XLauncherPrelaunch-{:x}", key));
    unsafe {
        let handle = CreateMutexW(null(), 0, name.as_ptr());
        if handle.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let guard = Handle(handle);
        match WaitForSingleObject(handle, 0) {
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Some(guard)),
            WAIT_TIMEOUT => Ok(None),
            _ => Err(std::io::Error::last_os_error().into()),
        }
    }
}
pub fn replace(from: &Path, to: &Path) -> Result<()> {
    unsafe {
        if MoveFileExW(
            path_wide(from).as_ptr(),
            path_wide(to).as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        ) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    Ok(())
}
pub fn app_running(root: &Path) -> Result<bool> {
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error().into());
        }
        let _snapshot = Handle(snapshot);
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Process32FirstW(snapshot, &mut entry);
        while found != 0 {
            let name = String::from_utf16_lossy(
                &entry.szExeFile[..entry
                    .szExeFile
                    .iter()
                    .position(|c| *c == 0)
                    .unwrap_or(entry.szExeFile.len())],
            );
            if name.eq_ignore_ascii_case("X Launcher App.exe") {
                let process =
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
                if process.is_null() {
                    return Err("Ein Launcher-Prozess konnte nicht geprüft werden. Bitte schließe alle Launcher-Fenster.".into());
                }
                let _process = Handle(process);
                let mut buffer = vec![0u16; 32768];
                let mut length = buffer.len() as u32;
                if QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut length) == 0 {
                    return Err(std::io::Error::last_os_error().into());
                }
                let path = PathBuf::from(String::from_utf16_lossy(&buffer[..length as usize]));
                if path.to_string_lossy().to_lowercase().starts_with(&format!(
                    "{}\\",
                    root.to_string_lossy().trim_end_matches('\\').to_lowercase()
                )) {
                    EnumWindows(Some(focus), entry.th32ProcessID as isize);
                    return Ok(true);
                }
            }
            found = Process32NextW(snapshot, &mut entry);
        }
    }
    Ok(false)
}
pub fn error(message: &str) {
    unsafe {
        MessageBoxW(
            null_mut(),
            wide(message).as_ptr(),
            wide("X Launcher – Update").as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}
unsafe extern "system" fn focus(hwnd: HWND, pid: LPARAM) -> i32 {
    unsafe {
        let mut owner = 0;
        GetWindowThreadProcessId(hwnd, &mut owner);
        if owner == pid as u32 && IsWindowVisible(hwnd) != 0 {
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            }
            SetForegroundWindow(hwnd);
            return 0;
        }
    }
    1
}
unsafe extern "system" fn procedure(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        if message == WM_CLOSE {
            return 0;
        }
        if message == WM_NCHITTEST {
            return HTCAPTION as isize;
        }
        if message == WM_ERASEBKGND {
            return 1;
        }
        if message == WM_PAINT {
            let shared = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Shared;
            let mut paint: PAINTSTRUCT = zeroed();
            let dc = BeginPaint(hwnd, &mut paint);
            if !shared.is_null() {
                let state = (*shared).lock().unwrap();
                let memory = CreateCompatibleDC(dc);
                let bitmap = CreateCompatibleBitmap(dc, 280, 280);
                let old_bitmap = SelectObject(memory, bitmap);
                let black = CreateSolidBrush(0x000000);
                let rect = RECT {
                    left: 0,
                    top: 0,
                    right: 280,
                    bottom: 280,
                };
                FillRect(memory, &rect, black);
                DeleteObject(black);
                // Match the rounded window region with a continuous 4 px white border.
                let frame = CreatePen(PS_SOLID, 4, 0x00ffffff);
                let previous_pen = SelectObject(memory, frame);
                let previous_brush = SelectObject(memory, GetStockObject(NULL_BRUSH));
                RoundRect(memory, 2, 2, 278, 278, 32, 32);
                SelectObject(memory, previous_brush);
                SelectObject(memory, previous_pen);
                DeleteObject(frame);
                // Smooth round-capped ring, drawn as small overlapping discs.
                let track = CreateSolidBrush(0x242020);
                let accent = CreateSolidBrush(0x00edd48b);
                let old_pen = SelectObject(memory, GetStockObject(NULL_PEN));
                for step in 0..720 {
                    let angle =
                        step as f64 * std::f64::consts::TAU / 720.0 - std::f64::consts::FRAC_PI_2;
                    let x = 140.0 + 82.0 * angle.cos();
                    let y = 122.0 + 82.0 * angle.sin();
                    SelectObject(
                        memory,
                        if step * 100 < state.percent * 720 {
                            accent
                        } else {
                            track
                        },
                    );
                    Ellipse(
                        memory,
                        (x - 3.0) as i32,
                        (y - 3.0) as i32,
                        (x + 4.0) as i32,
                        (y + 4.0) as i32,
                    );
                }
                SelectObject(memory, GetStockObject(NULL_BRUSH));
                SelectObject(memory, old_pen);
                DeleteObject(track);
                DeleteObject(accent);
                SetBkMode(memory, TRANSPARENT as i32);
                label(memory, &format!("{}%", state.percent), 92, 50, 36, 0xffffff);
                label(memory, "X Launcher", 216, 22, 16, 0xffffff);
                label(memory, &state.stage, 243, 22, 13, 0xafa9a3);
                BitBlt(dc, 0, 0, 280, 280, memory, 0, 0, SRCCOPY);
                SelectObject(memory, old_bitmap);
                DeleteObject(bitmap);
                DeleteDC(memory);
            }
            EndPaint(hwnd, &paint);
            return 0;
        }
        DefWindowProcW(hwnd, message, w, l)
    }
}
unsafe fn label(dc: HDC, text: &str, top: i32, height: i32, size: i32, color: u32) {
    unsafe {
        let font = CreateFontW(
            -size,
            0,
            0,
            0,
            500,
            0,
            0,
            0,
            DEFAULT_CHARSET as u32,
            0,
            0,
            CLEARTYPE_QUALITY as u32,
            0,
            wide("Segoe UI").as_ptr(),
        );
        let previous = SelectObject(dc, font);
        SetTextColor(dc, color);
        let mut rectangle = RECT {
            left: 10,
            top,
            right: 270,
            bottom: top + height,
        };
        DrawTextW(
            dc,
            wide(text).as_ptr(),
            -1,
            &mut rectangle,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE,
        );
        SelectObject(dc, previous);
        DeleteObject(font);
    }
}
pub fn window(shared: &Shared, ready: std::sync::mpsc::Sender<()>) -> Result<()> {
    unsafe {
        let class = wide("XLauncherRustUpdate");
        let instance = GetModuleHandleW(null());
        let mut window_class: WNDCLASSW = zeroed();
        window_class.lpfnWndProc = Some(procedure);
        window_class.hInstance = instance;
        window_class.hIcon = LoadIconW(instance, 1usize as *const u16);
        window_class.lpszClassName = class.as_ptr();
        window_class.hCursor = LoadCursorW(null_mut(), IDC_ARROW);
        RegisterClassW(&window_class);
        let mut work: RECT = zeroed();
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut work as *mut _ as *mut _, 0);
        let hwnd = CreateWindowExW(
            WS_EX_APPWINDOW,
            class.as_ptr(),
            wide("X Launcher Update").as_ptr(),
            WS_POPUP,
            work.left + (work.right - work.left - 280) / 2,
            work.top + (work.bottom - work.top - 280) / 2,
            280,
            280,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if hwnd.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, shared as *const Shared as isize);
        SetWindowRgn(hwnd, CreateRoundRectRgn(0, 0, 281, 281, 36, 36), 1);
        ShowWindow(hwnd, SW_SHOW);
        UpdateWindow(hwnd);
        if ready.send(()).is_err() {
            DestroyWindow(hwnd);
            return Err("Update-Prozess konnte nicht gestartet werden".into());
        }
        while !shared.lock().unwrap().done {
            let mut message: MSG = zeroed();
            while PeekMessageW(&mut message, null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            InvalidateRect(hwnd, null(), 0);
            std::thread::sleep(Duration::from_millis(16));
        }
        DestroyWindow(hwnd);
    }
    Ok(())
}
