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
            Self::Windows => from_drive(path),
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

/// `C:\Data\A.TXT`, `\\?\c:\data\a.txt` and `data/a.txt` are the same. The other drives, and the folders of other computers, stay before the path, and `..` does not go out of them.
fn from_drive(path: &[u8]) -> Vec<u8> {
    let path: Vec<u8> = path.iter().map(|byte| if *byte == b'\\' { b'/' } else { byte.to_ascii_lowercase() }).collect();
    let whole = path.strip_prefix(b"//?/");
    let path = whole.unwrap_or(&path);
    let shared = if whole.is_some() { path.strip_prefix(b"unc/") } else { path.strip_prefix(b"//") };
    let (root, rest) = if let Some(shared) = shared {
        // The names of the computer and of its folder.
        let end = shared.iter().enumerate().filter(|(_, byte)| **byte == b'/').nth(1).map_or(shared.len(), |(at, _)| at);
        ([b"unc:/", &shared[..end]].concat(), &shared[end..])
    } else if let [drive, b':', rest @ ..] = path {
        (if *drive == b'c' { vec![] } else { vec![*drive, b':'] }, rest)
    } else {
        (vec![], path)
    };
    if root.is_empty() { without_dots(rest) } else { [root, without_dots(rest)].join(&b'/') }
}
