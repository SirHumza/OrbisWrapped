#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|listener| listener.local_addr().ok())
        .map(|addr| addr.port())
        .unwrap_or(8765)
}

fn main() {
    let port = free_port();
    let child: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(None));
    let child_setup = child.clone();

    let app = tauri::Builder::default()
        .setup(move |app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir).ok();
            let exe_name = if cfg!(windows) { "orbis-server.exe" } else { "orbis-server" };
            let resource_dir = app.path().resource_dir()?;
            let mut candidates = vec![
                resource_dir.join("resources").join("orbis-server").join(exe_name),
                resource_dir.join("orbis-server").join(exe_name),
            ];
            if let Ok(current) = std::env::current_exe() {
                if let Some(dir) = current.parent() {
                    candidates.push(dir.join("orbis-server").join(exe_name));
                }
            }
            let sidecar_path = candidates.into_iter().find(|path| path.is_file());

            if let Some(sidecar_path) = sidecar_path {
                let mut command = Command::new(&sidecar_path);
                command
                    .args([
                        "--no-browser",
                        "--port",
                        &port.to_string(),
                        "--data-dir",
                        &data_dir.to_string_lossy(),
                        "--parent-pid",
                        &std::process::id().to_string(),
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    command.creation_flags(0x08000000);
                }
                match command.spawn() {
                    Ok(proc) => {
                        *child_setup.lock().unwrap() = Some(proc);
                    }
                    Err(err) => eprintln!("Could not start orbis-server at {:?}: {}", sidecar_path, err),
                }
            } else {
                eprintln!("orbis-server sidecar not found in {:?}", resource_dir);
            }

            for _ in 0..100 {
                if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(60));
            }

            let url: tauri::Url = format!("http://127.0.0.1:{}", port).parse()?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Orbis Wrapped")
                .inner_size(1280.0, 860.0)
                .min_inner_size(900.0, 600.0)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Orbis Wrapped");

    app.run(move |_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            if let Some(mut child) = child.lock().unwrap().take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    });
}
