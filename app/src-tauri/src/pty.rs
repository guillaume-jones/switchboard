//! Terminals of `pty` runs for the window: output streams over a channel, input and resizes come as calls.

use crate::App;
use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, mpsc};
use switchboard_core::Pty;
use tauri::{AppHandle, Manager, State};
use tauri::ipc::{Channel, InvokeResponseBody};

enum Frame {
    Input(String),
    Resize(u16, u16),
}

/// A terminal's connection, written by its own thread: a run that stops reading its input must not block the caller.
struct Open {
    pty: Pty,
    frames: mpsc::Sender<Frame>,
}

#[derive(Default)]
pub(crate) struct Ptys {
    open: Mutex<HashMap<u64, Open>>,
    next: AtomicU64,
}

impl Ptys {
    /// Closes every terminal, when the window reloads.
    pub(crate) fn close_all(&self) {
        self.open.lock().unwrap().drain().for_each(|(_, open)| open.pty.close());
    }

    fn send(&self, id: u64, frame: Frame) -> Result<(), String> {
        let open = self.open.lock().unwrap();
        let open = open.get(&id).ok_or("this terminal is closed")?;
        open.frames.send(frame).map_err(|_| "this terminal is closed".into())
    }
}

pub(crate) fn connect(app: &App, run: &str) -> Result<Pty, String> {
    match &*app.engine.read().unwrap() {
        Ok(engine) => engine.pty(run).map_err(|e| format!("{e:#}")),
        Err(e) => Err(e.clone()),
    }
}

/// Sends the terminal's output to `output` as raw bytes, then an empty message once it closes.
#[tauri::command(async)]
pub(crate) fn pty_open(handle: AppHandle, run: String, output: Channel<InvokeResponseBody>) -> Result<u64, String> {
    let app = handle.state::<App>();
    let pty = connect(&app, &run)?;
    let mut reader = pty.try_clone().map_err(|e| e.to_string())?;
    let mut writer = pty.try_clone().map_err(|e| e.to_string())?;
    let (frames, queued) = mpsc::channel();
    std::thread::spawn(move || {
        for frame in queued {
            let written = match frame {
                Frame::Input(data) => writer.input(data.as_bytes()),
                Frame::Resize(cols, rows) => writer.resize(cols, rows),
            };
            if written.is_err() {
                break;
            }
        }
    });
    let id = app.ptys.next.fetch_add(1, Ordering::Relaxed);
    app.ptys.open.lock().unwrap().insert(id, Open { pty, frames });
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 << 10];
        while let Ok(n @ 1..) = reader.read(&mut buf) {
            if output.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_err() {
                break;
            }
        }
        let _ = output.send(InvokeResponseBody::Raw(Vec::new()));
        pty_close(handle.state(), id);
    });
    Ok(id)
}

#[tauri::command]
pub(crate) fn pty_input(app: State<App>, id: u64, data: String) -> Result<(), String> {
    app.ptys.send(id, Frame::Input(data))
}

#[tauri::command]
pub(crate) fn pty_resize(app: State<App>, id: u64, cols: u16, rows: u16) -> Result<(), String> {
    app.ptys.send(id, Frame::Resize(cols, rows))
}

#[tauri::command]
pub(crate) fn pty_close(app: State<App>, id: u64) {
    if let Some(open) = app.ptys.open.lock().unwrap().remove(&id) {
        open.pty.close();
    }
}
