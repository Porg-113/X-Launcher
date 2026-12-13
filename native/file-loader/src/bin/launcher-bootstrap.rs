#![cfg_attr(windows, windows_subsystem = "windows")]
#[path = "../prelaunch/mod.rs"]
mod prelaunch;
fn main() {
    if let Err(error) = prelaunch::run() {
        prelaunch::show_error(&error.to_string());
        std::process::exit(1);
    }
}
