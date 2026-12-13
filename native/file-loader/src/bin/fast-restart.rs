use std::{
    env,
    io,
    path::Path,
    process::{Command, Stdio},
};

fn main() {
    let result = match env::args_os().nth(1).as_deref() {
        Some(argument) if argument == "--launch-supervisor" => launch_supervisor(),
        _ => restart(),
    };
    if let Err(error) = result {
        eprintln!("Could not start the updated X Launcher: {error}");
        std::process::exit(1);
    }
}

fn launch_supervisor() -> io::Result<()> {
    let mut arguments = env::args_os().skip(2);
    let powershell = arguments
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing PowerShell executable"))?;
    let script = arguments
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing supervisor script"))?;
    let journal = arguments
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing update journal"))?;
    let token = arguments
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing update token"))?;
    let mut command = Command::new(powershell);
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(script)
        .env("X_LAUNCHER_UPDATE_JOURNAL", journal)
        .env("X_LAUNCHER_UPDATE_TOKEN", token)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    // Leave any Windows job that would terminate descendants when the GUI
    // launcher exits. PowerShell's own -WindowStyle Hidden keeps the handoff
    // invisible while preserving its normal console-subsystem startup.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        command.creation_flags(CREATE_BREAKAWAY_FROM_JOB);
    }

    // The caller performs the journal and parent-process handshake by waiting
    // for the supervisor's ready marker. Return immediately so this launcher
    // helper can exit before the GUI process does.
    command.spawn().map(|_| ())
}

fn restart() -> io::Result<()> {
    let executable = env::args_os()
        .nth(1)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing launcher executable"))?;
    let executable_path = Path::new(&executable);
    if !executable_path.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!("launcher executable does not exist: {}", executable_path.display()),
        ));
    }

    let mut command = Command::new(executable_path);
    command
        .current_dir(executable_path.parent().unwrap_or_else(|| Path::new(".")))
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    // Return as soon as Windows has created the GUI process. Do not wait for
    // Electron's renderer startup; the launcher's own ready signal confirms it.
    command.spawn().map(|_| ())
}
