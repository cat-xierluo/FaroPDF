//! Pollable OCR subprocess lifetime. No provider-specific logic here.
use std::{
    io::{self, Read},
    process::{Child, Command, Output, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

use crate::ocr_dispatch::OcrDispatchError;

const POLL_INTERVAL: Duration = Duration::from_millis(50);
const MAX_STDERR_BYTES: usize = 64 * 1024;

pub(crate) fn configure_cancellable_command(command: &mut Command) {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    // Local OCR forks Tesseract/Ghostscript. Start in a dedicated group so
    // cancellation does not merely terminate the Python wrapper.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
}

pub(crate) fn ensure_not_cancelled(cancelled: &dyn Fn() -> bool) -> Result<(), OcrDispatchError> {
    if cancelled() {
        Err(OcrDispatchError::Cancelled)
    } else {
        Ok(())
    }
}

pub(crate) fn wait_cancellable_child(
    mut child: Child,
    cancelled: &dyn Fn() -> bool,
) -> Result<Output, OcrDispatchError> {
    // Drain stderr concurrently so a noisy child cannot block waiting for
    // its pipe while the parent is polling for cancellation.
    let (sender, receiver) = mpsc::sync_channel(1);
    let stderr = child.stderr.take();
    thread::spawn(move || {
        let result = match stderr {
            Some(mut stream) => drain_stderr(&mut stream),
            None => Ok(Vec::new()),
        };
        let _ = sender.send(result);
    });

    let status = loop {
        if cancelled() {
            terminate_and_reap(&mut child)?;
            return Err(OcrDispatchError::Cancelled);
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => thread::sleep(POLL_INTERVAL),
            Err(error) => {
                let _ = terminate_and_reap(&mut child);
                return Err(wait_failed(error));
            }
        }
    };
    // Usually stderr reaches EOF with the child exit. Keep cancellation
    // responsive even if a descendant is still holding the pipe open.
    let stderr = loop {
        ensure_not_cancelled(cancelled)?;
        match receiver.recv_timeout(POLL_INTERVAL) {
            Ok(value) => break value.map_err(wait_failed)?,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(OcrDispatchError::WaitFailed {
                    message: "无法读取 OCR 子进程错误输出。".into(),
                });
            }
        }
    };
    Ok(Output {
        status,
        stdout: Vec::new(),
        stderr,
    })
}

fn wait_failed(error: io::Error) -> OcrDispatchError {
    OcrDispatchError::WaitFailed {
        message: error.to_string(),
    }
}

fn drain_stderr(reader: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut retained = Vec::new();
    let mut buffer = [0; 4096];
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            return Ok(retained);
        }
        let room = MAX_STDERR_BYTES.saturating_sub(retained.len());
        retained.extend_from_slice(&buffer[..count.min(room)]);
        // Drain the rest even after reaching the diagnostic cap.
    }
}

fn terminate_and_reap(child: &mut Child) -> Result<(), OcrDispatchError> {
    #[cfg(unix)]
    {
        let group = child.id() as libc::pid_t;
        // SAFETY: configure_cancellable_command created this child's own
        // process group (PGID == child PID). The Child has not been reaped,
        // so the PID cannot have been reused for an unrelated process.
        let killed = unsafe { libc::kill(-group, libc::SIGKILL) } == 0;
        if !killed && child.try_wait().map_err(wait_failed)?.is_none() {
            child.kill().map_err(wait_failed)?;
        }
    }
    #[cfg(windows)]
    {
        // taskkill /T targets this child and any subprocesses it started.
        // If the tool is unavailable, still stop the direct process.
        let killed = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !killed && child.try_wait().map_err(wait_failed)?.is_none() {
            child.kill().map_err(wait_failed)?;
        }
    }
    #[cfg(not(any(unix, windows)))]
    if child.try_wait().map_err(wait_failed)?.is_none() {
        child.kill().map_err(wait_failed)?;
    }
    child.wait().map_err(wait_failed)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[test]
    fn stderr_is_drained_beyond_the_diagnostic_cap() {
        let mut input = io::Cursor::new(vec![b'x'; MAX_STDERR_BYTES * 2]);
        let retained = drain_stderr(&mut input).unwrap();
        assert_eq!(retained.len(), MAX_STDERR_BYTES);
        assert_eq!(input.position() as usize, MAX_STDERR_BYTES * 2);
    }

    #[cfg(unix)]
    #[test]
    fn audit_cancel_kills_local_wrapper_and_descendant() {
        let directory = tempfile::tempdir().unwrap();
        let ready = directory.path().join("ready");
        let marker = directory.path().join("late-output");
        let mut command = Command::new("sh");
        // The child shell would create a marker after the wrapper is cancelled
        // unless the entire process group, not just the wrapper, is stopped.
        command
            .args([
                "-c",
                "(sleep 1; touch \"$2\") & touch \"$1\"; wait",
                "mock-ocr",
            ])
            .arg(&ready)
            .arg(&marker);
        configure_cancellable_command(&mut command);
        let child = command.spawn().unwrap();
        let start = std::time::Instant::now();
        let cancelled = AtomicBool::new(false);
        let result = wait_cancellable_child(child, &|| {
            if ready.exists() || start.elapsed() > Duration::from_secs(3) {
                cancelled.store(true, Ordering::SeqCst);
            }
            cancelled.load(Ordering::SeqCst)
        });
        assert!(ready.exists(), "mock wrapper did not launch");
        assert!(matches!(result, Err(OcrDispatchError::Cancelled)));
        thread::sleep(Duration::from_millis(1200));
        assert!(!marker.exists(), "descendant survived OCR cancellation");
    }
}
