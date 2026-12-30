//! Which paths are the same file. This is the only place that knows it.

#[derive(Clone, Copy)]
pub enum Paths {
    Linux,
    Windows,
}

impl Paths {
    /// The path from the first folder, which is also the folder of the program, without a `/` at its start.
    pub fn normal(self, path: &[u8]) -> Vec<u8> {
        match self {
            Self::Linux => without_dots(path),
            Self::Windows => without_dots(&without_drive(path)),
        }
    }
}

/// `./a.txt` and `/b//../a.txt` are the same.
fn without_dots(path: &[u8]) -> Vec<u8> {
    let mut parts: Vec<&[u8]> = vec![];
    for part in path.split(|byte| *byte == b'/') {
        match part {
            b"" | b"." => {}
            b".." => drop(parts.pop()),
            _ => parts.push(part),
        }
    }
    parts.join(&b'/')
}

/// `C:\Data\A.TXT`, `\\?\c:\data\a.txt` and `data/a.txt` are the same. The other drives and the other computers keep their names, which no file can have.
fn without_drive(path: &[u8]) -> Vec<u8> {
    let path: Vec<u8> = path.iter().map(|byte| if *byte == b'\\' { b'/' } else { byte.to_ascii_lowercase() }).collect();
    let path = path.strip_prefix(b"//?/").unwrap_or(&path);
    if let Some(rest) = path.strip_prefix(b"unc/").or_else(|| path.strip_prefix(b"//")) {
        return [b"unc:/", rest].concat();
    }
    path.strip_prefix(b"c:").unwrap_or(path).to_vec()
}
