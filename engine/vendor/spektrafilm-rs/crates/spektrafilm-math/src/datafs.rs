//! Data-file access that also works where there is no filesystem.
//!
//! Added for Pocket Darkroom (not in upstream spektrafilm-rs). Callers
//! register file contents with `put`; anything not registered falls back to
//! `std::fs`, so native builds behave exactly as before.
use std::collections::HashMap;
use std::io::{self, Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

fn store() -> &'static Mutex<HashMap<PathBuf, Vec<u8>>> {
    static S: OnceLock<Mutex<HashMap<PathBuf, Vec<u8>>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

/// Register in-memory contents for `path`.
pub fn put(path: impl AsRef<Path>, bytes: Vec<u8>) {
    store().lock().unwrap().insert(path.as_ref().into(), bytes);
}

/// Drop registered contents (frees the memory once calibration is done).
pub fn remove(path: impl AsRef<Path>) {
    store().lock().unwrap().remove(path.as_ref());
}

pub fn open(path: impl AsRef<Path>) -> io::Result<Box<dyn Read>> {
    if let Some(b) = store().lock().unwrap().get(path.as_ref()) {
        return Ok(Box::new(Cursor::new(b.clone())));
    }
    Ok(Box::new(std::fs::File::open(path)?))
}

pub fn read_to_string(path: impl AsRef<Path>) -> io::Result<String> {
    let mut s = String::new();
    open(path)?.read_to_string(&mut s)?;
    Ok(s)
}
