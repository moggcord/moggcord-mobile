// Copyright (c) 2026 Moggcord contributors
// SPDX-License-Identifier: GPL-3.0-or-later

use super::*;
use zip::write::SimpleFileOptions;

fn words(values: &[u32]) -> Vec<u8> { values.iter().flat_map(|value| value.to_le_bytes()).collect() }

fn path_command(kind: u32, path: &str) -> Vec<u8> {
    let length = (24 + path.len() + 1 + 7) & !7;
    let mut command = words(&[kind, length as u32, 24, 0, 0, 0]);
    command.extend_from_slice(path.as_bytes());
    command.resize(length, 0);
    command
}

/// A minimal ARM64 Mach-O: one segment with one section at `0x1000`.
fn macho(file_type: u32, mut commands: Vec<Vec<u8>>, encrypted: bool) -> Vec<u8> {
    if file_type == 2 {
        let mut segment = words(&[0x19, 72 + 80]);
        segment.resize(64, 0);
        segment.extend_from_slice(&words(&[1, 0]));
        let mut section = vec![0u8; 80];
        section[48..52].copy_from_slice(&0x1000u32.to_le_bytes());
        segment.extend_from_slice(&section);
        commands.insert(0, segment);
        commands.push(words(&[0x2C, 24, 0x1000, 0x100, u32::from(encrypted), 0]));
    }
    let table = commands.concat();
    let mut data = words(&[0xFEED_FACF, 0x0100_000C, 0, file_type, commands.len() as u32, table.len() as u32, 0, 0]);
    data.extend_from_slice(&table);
    data.resize(0x1000, 0);
    data.extend_from_slice(b"code RCTHost\0 instance:didInitializeRuntime:\0");
    data
}

fn info(version: &str) -> Vec<u8> {
    let mut dictionary = plist::Dictionary::new();
    dictionary.insert("CFBundleIdentifier".into(), "com.hammerandchisel.discord".into());
    dictionary.insert("CFBundleExecutable".into(), "Discord".into());
    dictionary.insert("CFBundleVersion".into(), version.into());
    dictionary.insert("CFBundleDisplayName".into(), "Discord".into());
    let mut bytes = Vec::new();
    plist::to_writer_xml(&mut bytes, &plist::Value::Dictionary(dictionary)).unwrap();
    bytes
}

fn ipa(path: &Path, entries: &[(&str, Vec<u8>)]) {
    let mut zip = ZipWriter::new(File::create(path).unwrap());
    zip.add_directory("Payload/", SimpleFileOptions::default()).unwrap();
    for (name, bytes) in entries {
        zip.start_file(*name, SimpleFileOptions::default().unix_permissions(0o644)).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap();
}

fn loader(folder: &Path) -> PathBuf {
    let path = folder.join(LOADER_NAME);
    fs::write(&path, macho(6, vec![path_command(0x0D, "@rpath/MoggcordMobile.dylib")], false)).unwrap();
    path
}

fn base(extra: Vec<Vec<u8>>, version: &str, encrypted: bool) -> Vec<(&'static str, Vec<u8>)> {
    let mut commands = vec![path_command(0x0C, "/usr/lib/libSystem.B.dylib")];
    commands.extend(extra);
    vec![
        (EXECUTABLE, macho(2, commands, encrypted)),
        (INFO_PLIST, info(version)),
        ("Payload/Discord.app/main.jsbundle", b"bundle".to_vec()),
    ]
}

fn dylib_paths(executable: &[u8]) -> Vec<(u32, Vec<u8>)> {
    let (commands, _) = read_commands(executable, 2).unwrap();
    commands.iter().filter(|(kind, _)| DYLIB_COMMANDS.contains(kind)).map(|(kind, raw)| (*kind, command_path(raw).unwrap().to_vec())).collect()
}

#[test]
fn builds_an_ipa_that_weakly_links_the_loader() {
    let folder = tempfile::tempdir().unwrap();
    let (source, output) = (folder.path().join("Discord.ipa"), folder.path().join("Moggcord-Mobile.ipa"));
    ipa(&source, &base(vec![], "110861", false));
    build(&source, &loader(folder.path()), &output).unwrap();

    let mut result = ZipArchive::new(File::open(&output).unwrap()).unwrap();
    let executable = read_entry(&mut result, EXECUTABLE).unwrap();
    let paths = dylib_paths(&executable);
    assert_eq!(paths.last().unwrap(), &(LC_LOAD_WEAK_DYLIB, b"@executable_path/Frameworks/MoggcordMobile.dylib".to_vec()));
    assert_eq!(paths.len(), 2);
    let info: plist::Value = plist::from_bytes(&read_entry(&mut result, INFO_PLIST).unwrap()).unwrap();
    assert_eq!(info.as_dictionary().unwrap().get("CFBundleDisplayName").unwrap().as_string(), Some("Moggcord"));
    assert_eq!(read_entry(&mut result, LOADER).unwrap(), fs::read(folder.path().join(LOADER_NAME)).unwrap());
    assert_eq!(result.by_name(LOADER).unwrap().unix_mode().unwrap() & 0o777, 0o755);
    assert_eq!(read_entry(&mut result, "Payload/Discord.app/main.jsbundle").unwrap(), b"bundle");
    assert!(folder.path().read_dir().unwrap().all(|entry| !entry.unwrap().file_name().to_string_lossy().ends_with(".part")));

    assert_eq!(build(&source, &loader(folder.path()), &output).unwrap_err(), format!("Output already exists: {}", output.display()));
    fs::remove_file(&output).unwrap();
    ipa(&source, &[(EXECUTABLE, executable), (INFO_PLIST, info_bytes("110861"))]);
    assert_eq!(build(&source, &loader(folder.path()), &output).unwrap_err(), "This IPA already links Moggcord Mobile.");
}

fn info_bytes(version: &str) -> Vec<u8> { info(version) }

#[test]
fn takes_the_place_of_raintweak() {
    let folder = tempfile::tempdir().unwrap();
    let (source, output) = (folder.path().join("Discord.ipa"), folder.path().join("out.ipa"));
    let mut entries = base(vec![path_command(LC_LOAD_WEAK_DYLIB, "@rpath/RainTweak.dylib"), path_command(0x0C, "/usr/lib/libz.dylib")], "110861", false);
    entries.push((REFERENCE_LOADER, b"rain".to_vec()));
    ipa(&source, &entries);
    build(&source, &loader(folder.path()), &output).unwrap();
    let mut result = ZipArchive::new(File::open(&output).unwrap()).unwrap();
    let paths = dylib_paths(&read_entry(&mut result, EXECUTABLE).unwrap());
    assert_eq!(paths[1].1, b"@executable_path/Frameworks/MoggcordMobile.dylib");
    assert_eq!(paths[2].1, b"/usr/lib/libz.dylib");
    assert!(result.by_name(REFERENCE_LOADER).is_err());
}

#[test]
fn refuses_unsuitable_bases() {
    let folder = tempfile::tempdir().unwrap();
    let source = folder.path().join("Discord.ipa");
    let output = folder.path().join("out.ipa");
    let attempt = |entries: Vec<(&str, Vec<u8>)>| { ipa(&source, &entries); build(&source, &loader(folder.path()), &output).unwrap_err() };
    // Other Discord builds are fine as long as they have the React Native host
    ipa(&source, &base(vec![], "120000", false));
    build(&source, &loader(folder.path()), &output).unwrap();
    fs::remove_file(&output).unwrap();
    assert_eq!(attempt(base(vec![], "110861", true)), "Choose a compatible Discord IPA with an unencrypted executable.");
    let mut injected = base(vec![], "110861", false);
    injected.push(("Payload/Discord.app/Frameworks/Other.dylib", vec![1]));
    assert_eq!(attempt(injected), "Choose a base without other injected libraries.");
    let mut escaping = base(vec![], "110861", false);
    escaping.push(("Payload/Discord.app/../evil", vec![1]));
    assert_eq!(attempt(escaping), "Unsupported IPA file layout.");
    ipa(&source, &base(vec![], "110861", false));
    assert_eq!(build(&source, &source, &output).unwrap_err(), "Expected a single ARM64 Mach-O binary.");
    assert_eq!(build(&source, &loader(folder.path()), &source).unwrap_err(), "Choose a different output path.");
    assert!(!output.exists());
}
