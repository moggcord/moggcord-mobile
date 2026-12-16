// Copyright (c) 2026 Moggcord contributors
// SPDX-License-Identifier: GPL-3.0-or-later

//! Builds an iOS test IPA from a local Discord IPA and the Moggcord loader.
//! A Rust port of the former build-ipa.py: same checks, same output.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const APP: &str = "Payload/Discord.app/";
const EXECUTABLE: &str = "Payload/Discord.app/Discord";
const INFO_PLIST: &str = "Payload/Discord.app/Info.plist";
const FRAMEWORKS: &str = "Payload/Discord.app/Frameworks/";
const LOADER_NAME: &str = "MoggcordMobile.dylib";
const LOADER: &str = "Payload/Discord.app/Frameworks/MoggcordMobile.dylib";
const REFERENCE_LOADER: &str = "Payload/Discord.app/Frameworks/RainTweak.dylib";
const DYLIB_COMMANDS: [u32; 5] = [0x0C, 0x20, 0x8000_0018, 0x8000_001F, 0x8000_0023];
const LC_LOAD_WEAK_DYLIB: u32 = 0x8000_0018;

type Result<T> = std::result::Result<T, String>;

fn require(condition: bool, message: &str) -> Result<()> {
    if condition { Ok(()) } else { Err(message.to_string()) }
}

fn word(data: &[u8], offset: usize, message: &str) -> Result<u32> {
    data.get(offset..offset + 4).map(|bytes| u32::from_le_bytes(bytes.try_into().unwrap())).ok_or_else(|| message.to_string())
}

/// The load commands of a single ARM64 Mach-O file, and where they end.
fn read_commands(data: &[u8], file_type: u32) -> Result<(Vec<(u32, &[u8])>, usize)> {
    let header = "Expected a single ARM64 Mach-O binary.";
    let (magic, architecture, kind) = (word(data, 0, header)?, word(data, 4, header)?, word(data, 12, header)?);
    let (count, size) = (word(data, 16, header)? as usize, word(data, 20, header)? as usize);
    require((magic, architecture, kind) == (0xFEED_FACF, 0x0100_000C, file_type), header)?;
    let end = 32 + size;
    require(end <= data.len() && count <= size / 8, "Invalid Mach-O header.")?;
    let mut commands = Vec::with_capacity(count);
    let mut offset = 32;
    for _ in 0..count {
        let command = word(data, offset, "Invalid Mach-O load command.")?;
        let length = word(data, offset + 4, "Invalid Mach-O load command.")? as usize;
        require(length >= 8 && length % 8 == 0 && offset + length <= end, "Invalid Mach-O load command.")?;
        commands.push((command, &data[offset..offset + length]));
        offset += length;
    }
    require(offset == end, "Mach-O command size mismatch.")?;
    Ok((commands, end))
}

fn command_path(command: &[u8]) -> Result<&[u8]> {
    let offset = word(command, 8, "Invalid Mach-O path.")? as usize;
    let end = command.get(offset..).and_then(|rest| rest.iter().position(|&byte| byte == 0)).map(|position| offset + position);
    require(end.is_some_and(|end| 12 <= offset && offset < end && end < command.len()), "Invalid Mach-O path.")?;
    Ok(&command[offset..end.unwrap()])
}

/// Adds a weak link to the loader to Discord's executable, in the place of
/// RainTweak's when the base IPA has one.
fn link_loader(data: &[u8], replace_reference: bool) -> Result<Vec<u8>> {
    let (commands, old_end) = read_commands(data, 2)?;
    let encryption: Vec<&[u8]> = commands.iter().filter(|(kind, _)| *kind == 0x2C).map(|(_, raw)| *raw).collect();
    require(encryption.len() == 1 && word(encryption[0], 16, "Invalid Mach-O load command.")? == 0,
        "Choose a compatible Discord IPA with an unencrypted executable.")?;

    let mut first_section = data.len();
    for (kind, segment) in &commands {
        if *kind != 0x19 { continue; }
        let count = word(segment, 64, "Invalid Mach-O segment.")? as usize;
        require(segment.len() == 72 + count * 80, "Invalid Mach-O segment.")?;
        for index in 0..count {
            let section = 72 + index * 80;
            let offset = word(segment, section + 48, "Invalid Mach-O segment.")? as usize;
            let flags = word(segment, section + 64, "Invalid Mach-O segment.")?;
            if offset != 0 && ![1, 0xC, 0x12].contains(&(flags & 0xFF)) { first_section = first_section.min(offset); }
        }
    }
    require(first_section < data.len(), "The executable has no file-backed sections.")?;

    let mut paths = Vec::new();
    for (index, (kind, raw)) in commands.iter().enumerate() {
        if DYLIB_COMMANDS.contains(kind) { paths.push((index, command_path(raw)?)); }
    }
    let reference_links: Vec<usize> = paths.iter().filter(|(_, path)| *path == b"@rpath/RainTweak.dylib").map(|(index, _)| *index).collect();
    require(reference_links.len() == usize::from(replace_reference), "Unexpected RainTweak loader layout.")?;
    require(!paths.iter().any(|(_, path)| path.ends_with(b"/MoggcordMobile.dylib")), "This IPA already links Moggcord Mobile.")?;

    let path = b"@executable_path/Frameworks/MoggcordMobile.dylib";
    let length = (24 + path.len() + 1 + 7) & !7;
    let mut command = Vec::with_capacity(length);
    for value in [LC_LOAD_WEAK_DYLIB, length as u32, 24, 0, 0, 0] { command.extend_from_slice(&value.to_le_bytes()); }
    command.extend_from_slice(path);
    command.resize(length, 0);
    let mut table: Vec<&[u8]> = commands.iter().map(|(_, raw)| *raw).collect();
    if replace_reference {
        // Reuse the dependency's slot to preserve the ordinals of other libraries.
        table[reference_links[0]] = &command;
    } else {
        table.push(&command);
    }
    let table_bytes = table.concat();
    let new_end = 32 + table_bytes.len();
    require(old_end <= new_end && new_end <= first_section && data[old_end..new_end].iter().all(|&byte| byte == 0),
        "The executable header has insufficient space for the loader.")?;
    let mut patched = data.to_vec();
    patched[16..20].copy_from_slice(&(table.len() as u32).to_le_bytes());
    patched[20..24].copy_from_slice(&(table_bytes.len() as u32).to_le_bytes());
    patched[32..new_end].copy_from_slice(&table_bytes);
    Ok(patched)
}

fn absolute(path: &Path) -> PathBuf {
    let path = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let path = match (path.parent().and_then(|parent| parent.canonicalize().ok()), path.file_name()) {
        (Some(parent), Some(name)) => parent.join(name),
        _ => path,
    };
    // Windows' canonical paths start with \\?\, which nobody wants to read.
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) { Some(text) => PathBuf::from(text), None => path }
}

fn read_entry<R: Read + io::Seek>(archive: &mut ZipArchive<R>, name: &str) -> Result<Vec<u8>> {
    let mut entry = archive.by_name(name).map_err(|error| error.to_string())?;
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    Ok(bytes)
}

fn options_like(method: CompressionMethod, modified: Option<zip::DateTime>, mode: Option<u32>) -> SimpleFileOptions {
    let mut options = SimpleFileOptions::default().compression_method(method).large_file(true)
        .compression_level(if method == CompressionMethod::Stored { None } else { Some(4) });
    if let Some(modified) = modified { options = options.last_modified_time(modified); }
    if let Some(mode) = mode { options = options.unix_permissions(mode); }
    options
}

pub fn build(source: &Path, loader: &Path, destination: &Path) -> Result<()> {
    let text = |error: &dyn std::fmt::Display| error.to_string();
    require(absolute(source) != absolute(destination), "Choose a different output path.")?;
    require(!destination.exists(), &format!("Output already exists: {}", destination.display()))?;
    let library = fs::read(loader).map_err(|error| format!("{}: {error}", loader.display()))?;
    let (commands, _) = read_commands(&library, 6)?;
    let identities: Vec<&[u8]> = commands.iter().filter(|(kind, _)| *kind == 0x0D).map(|(_, raw)| command_path(raw)).collect::<Result<_>>()?;
    require(identities == [b"@rpath/MoggcordMobile.dylib".as_slice()], "Choose the MoggcordMobile.dylib from this kit.")?;

    let mut original = ZipArchive::new(File::open(source).map_err(|error| format!("{}: {error}", source.display()))?).map_err(|error| text(&error))?;
    let mut names = Vec::with_capacity(original.len());
    for index in 0..original.len() {
        let entry = original.by_index_raw(index).map_err(|error| text(&error))?;
        names.push((entry.name().to_string(), entry.unix_mode()));
    }
    let unique: std::collections::HashSet<&str> = names.iter().map(|(name, _)| name.as_str()).collect();
    require(unique.len() == names.len() && unique.contains(EXECUTABLE) && unique.contains(INFO_PLIST), "Expected a single Payload/Discord.app bundle.")?;
    for (name, mode) in &names {
        let symlink = mode.is_some_and(|mode| mode & 0o170000 == 0o120000);
        require((name == "Payload/" || name.starts_with(APP)) && !name.contains('\\') && !name.split('/').any(|part| part == "..") && !symlink,
            "Unsupported IPA file layout.")?;
        require(!name.starts_with(FRAMEWORKS) || !name.ends_with(".dylib") || name == REFERENCE_LOADER, "Choose a base without other injected libraries.")?;
    }

    let mut info: plist::Value = plist::from_bytes(&read_entry(&mut original, INFO_PLIST)?).map_err(|error| text(&error))?;
    let dictionary = info.as_dictionary_mut().ok_or("Choose an iOS Discord IPA.")?;
    let field = |key: &str| dictionary.get(key).and_then(plist::Value::as_string).map(str::to_owned);
    // Any Discord build works whose React Native host the loader can attach to, which the check below looks for
    require(field("CFBundleIdentifier").as_deref() == Some("com.hammerandchisel.discord") && field("CFBundleExecutable").as_deref() == Some("Discord"),
        "Choose an iOS Discord IPA.")?;
    let executable = read_entry(&mut original, EXECUTABLE)?;
    let contains = |needle: &[u8]| executable.windows(needle.len()).any(|window| window == needle);
    require(contains(b"RCTHost\0") && contains(b"instance:didInitializeRuntime:\0"), "The Discord build is missing the compatible React Native host.")?;
    dictionary.insert("CFBundleDisplayName".into(), plist::Value::String("Moggcord".into()));
    let mut info_bytes = Vec::new();
    plist::to_writer_binary(&mut info_bytes, &info).map_err(|error| text(&error))?;
    let patched = link_loader(&executable, unique.contains(REFERENCE_LOADER))?;

    let folder = destination.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let (stage, file) = (0..100).find_map(|attempt| {
        let path = folder.join(format!(".moggcord-{}-{attempt}.part", std::process::id()));
        File::options().write(true).create_new(true).open(&path).ok().map(|file| (path, file))
    }).ok_or("Could not create a temporary file next to the output.")?;
    let result = (|| -> Result<()> {
        let mut ipa = ZipWriter::new(file);
        let mut executable_options = None;
        for index in 0..original.len() {
            let entry = original.by_index_raw(index).map_err(|error| text(&error))?;
            let name = entry.name().to_string();
            if name == REFERENCE_LOADER { continue; }
            let options = options_like(entry.compression(), entry.last_modified(), entry.unix_mode());
            let edit = match name.as_str() { EXECUTABLE => Some(&patched), INFO_PLIST => Some(&info_bytes), _ => None };
            if name == EXECUTABLE { executable_options = Some(options_like(entry.compression(), entry.last_modified(), Some(0o100755))); }
            match edit {
                Some(bytes) => {
                    drop(entry);
                    ipa.start_file(name.as_str(), options).map_err(|error| text(&error))?;
                    ipa.write_all(bytes).map_err(|error| text(&error))?;
                }
                None => ipa.raw_copy_file(entry).map_err(|error| text(&error))?,
            }
        }
        ipa.start_file(LOADER, executable_options.ok_or("Expected a single Payload/Discord.app bundle.")?).map_err(|error| text(&error))?;
        ipa.write_all(&library).map_err(|error| text(&error))?;
        ipa.finish().map_err(|error| text(&error))?.sync_all().map_err(|error| text(&error))?;

        let integrity = "The completed IPA failed its integrity check.";
        let mut check = ZipArchive::new(File::open(&stage).map_err(|error| text(&error))?).map_err(|_| integrity.to_string())?;
        for index in 0..check.len() {
            let mut entry = check.by_index(index).map_err(|_| integrity.to_string())?;
            io::copy(&mut entry, &mut io::sink()).map_err(|_| integrity.to_string())?;
        }
        // Create the final name without overwriting a concurrently created file.
        fs::hard_link(&stage, destination).map_err(|error| format!("{}: {error}", destination.display()))
    })();
    let _ = fs::remove_file(&stage);
    result
}

fn usage() -> ! {
    eprintln!("Usage: moggcord-ipa <Discord.ipa> [--loader MoggcordMobile.dylib] [-o Moggcord-Mobile.ipa]");
    eprintln!("Builds an IPA from a local Discord IPA and the Moggcord loader.");
    std::process::exit(2);
}

fn main() {
    let mut arguments = std::env::args_os().skip(1);
    let (mut source, mut loader, mut output) = (None, None, PathBuf::from("Moggcord-Mobile.ipa"));
    while let Some(argument) = arguments.next() {
        match argument.to_str() {
            Some("-h" | "--help") => usage(),
            Some("--loader") => loader = Some(PathBuf::from(arguments.next().unwrap_or_else(|| usage()))),
            Some("-o" | "--output") => output = PathBuf::from(arguments.next().unwrap_or_else(|| usage())),
            _ if source.is_none() => source = Some(PathBuf::from(argument)),
            _ => usage(),
        }
    }
    let Some(source) = source else { usage() };
    let loader = loader.unwrap_or_else(|| {
        let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|folder| folder.join(LOADER_NAME)));
        beside.filter(|path| path.is_file()).unwrap_or_else(|| Path::new("dist").join("ios").join(LOADER_NAME))
    });
    if let Err(error) = build(&source, &loader, &output) {
        eprintln!("Could not build IPA: {error}");
        std::process::exit(1);
    }
    println!("Created {}", absolute(&output).display());
    println!("Open the IPA in your sideloading tool to sign and install it.");
}

#[cfg(test)]
mod tests;
