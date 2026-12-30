//! The files that the program can open: the ones that the user gives, and those that the program makes. Nothing here is on a real disk.
use std::{collections::BTreeMap, rc::Rc};

use crate::{
    memory::{Fault, add_moved},
    refusal::{BAD_ARGUMENT, BAD_DESCRIPTOR, NOT_FOUND, Refusal, Result, TOO_MANY_OPEN},
};

/// How many bytes the program can write, which is about how much memory it can have.
const MOST_BYTES: u64 = 200 << 20;
const MOST_DESCRIPTORS: u64 = 1024;
/// How a file is open, as the program says it to `open`.
const ACCESS: u64 = 3;
const ONLY_READS: u64 = 0;
const ONLY_WRITES: u64 = 1;
const READS_AND_WRITES: u64 = 2;
pub const APPENDS: u64 = 0x400;
pub const CLOSES_ON_EXEC: u64 = 0x8_0000;
/// Linux adds it in each program of 64 bits.
const LARGE_FILE: u64 = 0x8000;
/// What stays after `open`: all but what says how to find or make the file.
const KEPT: u64 = !(0x40 | 0x80 | 0x100 | 0x200 | CLOSES_ON_EXEC);
/// What the program can change later: to append, not to wait, and others that change nothing here.
const CHANGEABLE: u64 = APPENDS | 0x800 | 0x2000 | 0x4000 | 0x4_0000;
/// Without it, the time zone is UTC. libc always looks for it, and no caller can see that it is not there.
const TIME_ZONE: &[u8] = b"/etc/localtime";

/// What a descriptor is of. The input and the output are a terminal.
#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Input,
    Output,
    File(u64),
}

/// What `open` makes. All the descriptors that `dup` makes from the first one have it, so they have one position.
#[derive(Clone, Copy)]
pub struct Opened {
    pub kind: Kind,
    pub position: u64,
    pub flags: u64,
}

impl Opened {
    pub fn can_read(&self) -> bool {
        self.flags & ACCESS != ONLY_WRITES
    }

    pub fn can_write(&self) -> bool {
        self.flags & ACCESS != ONLY_READS
    }
}

#[derive(Clone, Copy)]
struct Descriptor {
    opened: u64,
    closes_on_exec: bool,
}

#[derive(Clone)]
struct Name {
    /// As the user or the program wrote it.
    text: Vec<u8>,
    /// None: there is surely no such file.
    file: Option<u64>,
}

#[derive(Clone)]
struct Contents {
    bytes: Rc<Vec<u8>>,
    is_written: bool,
}

#[derive(Clone)]
struct All {
    /// By their paths from `/`. gander knows nothing about any other path.
    names: BTreeMap<Vec<u8>, Name>,
    /// Apart from the names, because a file without a name lives while it is open.
    contents: BTreeMap<u64, Contents>,
    opened: BTreeMap<u64, Opened>,
    /// None: the program closed it. One that is not here can only come from the user, so gander knows nothing about it.
    descriptors: BTreeMap<u64, Option<Descriptor>>,
    /// The last number that `contents` or `opened` got.
    last: u64,
}

/// A copy costs nothing until it changes.
#[derive(Clone)]
pub struct Files(Rc<All>);

impl Default for Files {
    fn default() -> Self {
        let terminal = |kind| Opened { kind, position: 0, flags: READS_AND_WRITES };
        Self(Rc::new(All {
            names: BTreeMap::from([(normal(TIME_ZONE), Name { text: TIME_ZONE.into(), file: None })]),
            contents: BTreeMap::new(),
            opened: BTreeMap::from([(0, terminal(Kind::Input)), (1, terminal(Kind::Output)), (2, terminal(Kind::Output))]),
            descriptors: (0..3).map(|number| (number, Some(Descriptor { opened: number, closes_on_exec: false }))).collect(),
            last: 2,
        }))
    }
}

impl Files {
    /// The file that a path has. Unknown: only the user knows if there is one.
    pub fn find(&self, path: &[u8]) -> Result<u64> {
        self.0.names.get(&normal(path)).ok_or(Refusal::Unknown)?.file.ok_or(NOT_FOUND)
    }

    /// Puts a file of the user at a path.
    pub fn give(&mut self, path: &[u8], bytes: Vec<u8>) {
        self.add(path, Contents { bytes: Rc::new(bytes), is_written: false });
    }

    /// The program makes an empty file.
    pub fn make(&mut self, path: &[u8]) -> u64 {
        self.add(path, Contents { bytes: Rc::default(), is_written: true })
    }

    fn add(&mut self, path: &[u8], contents: Contents) -> u64 {
        let all = Rc::make_mut(&mut self.0);
        all.last += 1;
        all.contents.insert(all.last, contents);
        all.names.insert(normal(path), Name { text: path.into(), file: Some(all.last) });
        all.last
    }

    /// What is open there keeps its file.
    pub fn remove(&mut self, path: &[u8]) {
        let all = Rc::make_mut(&mut self.0);
        all.names.insert(normal(path), Name { text: path.into(), file: None });
        all.forget_unused();
    }

    pub fn rename(&mut self, from: &[u8], to: &[u8]) -> Result<()> {
        let file = self.find(from)?;
        if normal(from) != normal(to) {
            let all = Rc::make_mut(&mut self.0);
            all.names.insert(normal(to), Name { text: to.into(), file: Some(file) });
            all.contents.get_mut(&file).expect("the name has a file").is_written = true;
            self.remove(from);
        }
        Ok(())
    }

    /// Gives the lowest descriptor that is free.
    pub fn open(&mut self, file: u64, flags: u64) -> Result<u64> {
        let number = self.free_descriptor(0)?;
        let all = Rc::make_mut(&mut self.0);
        all.last += 1;
        all.opened.insert(all.last, Opened { kind: Kind::File(file), position: 0, flags: flags & KEPT | LARGE_FILE });
        all.descriptors.insert(number, Some(Descriptor { opened: all.last, closes_on_exec: flags & CLOSES_ON_EXEC != 0 }));
        Ok(number)
    }

    fn free_descriptor(&self, least: u64) -> Result<u64> {
        (least..MOST_DESCRIPTORS).find(|number| !matches!(self.0.descriptors.get(number), Some(Some(_)))).ok_or(TOO_MANY_OPEN)
    }

    fn descriptor(&self, number: u64) -> Result<Descriptor> {
        match self.0.descriptors.get(&number) {
            Some(descriptor) => descriptor.ok_or(BAD_DESCRIPTOR),
            None if (number as i32) < 0 => Err(BAD_DESCRIPTOR),
            None => Err(Refusal::Unknown),
        }
    }

    pub fn opened(&self, number: u64) -> Result<Opened> {
        Ok(self.0.opened[&self.descriptor(number)?.opened])
    }

    fn change_opened(&mut self, number: u64, change: impl FnOnce(&mut Opened)) -> Result<()> {
        let descriptor = self.descriptor(number)?;
        change(Rc::make_mut(&mut self.0).opened.get_mut(&descriptor.opened).expect("the descriptor is open"));
        Ok(())
    }

    pub fn move_to(&mut self, number: u64, position: u64) -> Result<()> {
        self.change_opened(number, |opened| opened.position = position)
    }

    pub fn set_flags(&mut self, number: u64, flags: u64) -> Result<()> {
        self.change_opened(number, |opened| opened.flags = opened.flags & !CHANGEABLE | flags & CHANGEABLE)
    }

    pub fn closes_on_exec(&self, number: u64) -> Result<bool> {
        Ok(self.descriptor(number)?.closes_on_exec)
    }

    pub fn set_closes_on_exec(&mut self, number: u64, closes_on_exec: bool) -> Result<()> {
        let descriptor = Descriptor { closes_on_exec, ..self.descriptor(number)? };
        Rc::make_mut(&mut self.0).descriptors.insert(number, Some(descriptor));
        Ok(())
    }

    /// `dup`. `least`: the first number that it can give.
    pub fn duplicate(&mut self, number: u64, least: u64, closes_on_exec: bool) -> Result<u64> {
        self.descriptor(number)?;
        if least >= MOST_DESCRIPTORS {
            return Err(BAD_ARGUMENT);
        }
        let to = self.free_descriptor(least)?;
        self.duplicate_to(number, to, closes_on_exec)
    }

    /// `dup2`, for two that are not the same. What `to` was before is closed.
    pub fn duplicate_to(&mut self, number: u64, to: u64, closes_on_exec: bool) -> Result<u64> {
        let descriptor = Descriptor { closes_on_exec, ..self.descriptor(number)? };
        if to >= MOST_DESCRIPTORS {
            return Err(BAD_DESCRIPTOR);
        }
        let all = Rc::make_mut(&mut self.0);
        all.descriptors.insert(to, Some(descriptor));
        all.forget_unused();
        Ok(to)
    }

    pub fn close(&mut self, number: u64) -> Result<()> {
        self.descriptor(number)?;
        let all = Rc::make_mut(&mut self.0);
        all.descriptors.insert(number, None);
        all.forget_unused();
        Ok(())
    }

    pub fn bytes(&self, file: u64) -> Rc<Vec<u8>> {
        self.0.contents[&file].bytes.clone()
    }

    /// How many paths it has: none after `unlink`.
    pub fn count_names(&self, file: u64) -> u64 {
        self.0.names.values().filter(|name| name.file == Some(file)).count() as u64
    }

    /// Writes over what is there, and makes the file longer when it needs it.
    pub fn write(&mut self, file: u64, at: u64, bytes: &[u8]) -> Result<()> {
        let end = at.saturating_add(bytes.len() as u64);
        if end > self.bytes(file).len() as u64 {
            self.resize(file, end)?;
        }
        self.change(file)[at as usize..end as usize].copy_from_slice(bytes);
        Ok(())
    }

    /// The new bytes are zeros.
    pub fn resize(&mut self, file: u64, size: u64) -> Result<()> {
        let now = self.bytes(file).len() as u64;
        let all: u64 = self.0.contents.values().filter(|contents| contents.is_written).map(|contents| contents.bytes.len() as u64).sum();
        if size > now && size - now > MOST_BYTES.saturating_sub(all) {
            return Err(Fault::TooMuch.into());
        }
        add_moved(size.saturating_sub(now));
        self.change(file).resize(size as usize, 0);
        Ok(())
    }

    fn change(&mut self, file: u64) -> &mut Vec<u8> {
        let contents = Rc::make_mut(&mut self.0).contents.get_mut(&file).expect("somebody uses the file");
        contents.is_written = true;
        Rc::make_mut(&mut contents.bytes)
    }

    /// What the program made or changed and did not remove, by the paths that the user knows.
    pub fn written(&self) -> impl Iterator<Item = (&[u8], &[u8])> {
        let files = self.0.names.values().filter_map(|name| Some((&name.text[..], &self.0.contents[&name.file?])));
        files.filter(|(_, contents)| contents.is_written).map(|(text, contents)| (text, &contents.bytes[..]))
    }
}

impl All {
    /// What has no descriptor is closed, and what is closed and has no name is gone.
    fn forget_unused(&mut self) {
        let Self { names, contents, opened, descriptors, .. } = self;
        opened.retain(|number, _| descriptors.values().flatten().any(|descriptor| descriptor.opened == *number));
        contents.retain(|file, _| names.values().any(|name| name.file == Some(*file)) || opened.values().any(|opened| opened.kind == Kind::File(*file)));
    }
}

/// The path from `/`, which is also the folder of the program, without its first `/`. So `./a.txt` and `/b//../a.txt` are the same.
fn normal(path: &[u8]) -> Vec<u8> {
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
