/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's durable files (src/main/utils/durableFile.ts there), as far as the phone's file module allows: it has no
 * rename or fsync, so a file the app is killed in the middle of writing can be left half written. Every storage keeps a
 * last good copy beside it (.bak), written now and then after a write that completed, and a file that doesn't read as
 * JSON is kept aside (.damaged) and replaced by that copy instead of by an empty storage.
 *
 * A file that can't be read at all may be fine the next time: it's left as it is, and changes stay in memory for this
 * session. Only when it can't be read at a later start either does it count as damaged, so that it can't keep a storage
 * from ever being saved again.
 */

/** How often a storage's last good copy is brought up to date: what a damaged file can lose at most */
export const BACKUP_EVERY = 30_000;

export interface DurableFile {
    /** The text of the file with this suffix ("" for the file itself), or undefined when there's no such file */
    read(suffix: string): Promise<string | undefined>;
    write(suffix: string, text: string): Promise<void>;
}

const lastBackup = new Map<string, number>();
/** Storages whose file couldn't be read this session: nothing is written over them */
const unreadable = new Set<string>();
/** When a file last couldn't be read is kept beside it; one from longer ago was some other trouble */
const UNREADABLE = ".unreadable";
const SAME_TROUBLE = 30 * 24 * 60 * 60 * 1000;

/** The suffixes of what's kept beside a storage's file */
export const COPIES = [".bak", ".damaged", UNREADABLE];

/** Writes a storage, and now and then the same text as its last good copy */
export async function writeDurably(file: DurableFile, key: string, text: string, now = Date.now()) {
    if (unreadable.has(key)) return;
    await file.write("", text);
    if (now - (lastBackup.get(key) ?? -Infinity) < BACKUP_EVERY) return;
    lastBackup.set(key, now);
    try {
        await file.write(".bak", text);
    } catch (e) {
        console.warn(`[Moggcord] The last good copy of ${key} couldn't be saved`, e);
    }
}

/**
 * A storage's contents: the file's, or when it's damaged its last good copy's, which is then written back. Undefined
 * when there's no file at all, or neither reads; a missing file is never brought back from its copy, since that's how
 * a storage that was deleted looks.
 */
export async function readDurably<T = unknown>(file: DurableFile, key: string): Promise<{ value: T; recovered: boolean; } | undefined> {
    unreadable.delete(key);
    let main: string | undefined;
    try {
        main = await file.read("");
    } catch {
        // Once more, for a moment when the file was busy
        try {
            main = await file.read("");
        } catch (e) {
            console.warn(`[Moggcord] ${key} couldn't be read`, e);
            const before = Number(await file.read(UNREADABLE).catch(() => undefined));
            const again = before > 0 && Math.abs(Date.now() - before) < SAME_TROUBLE;
            if (!again) unreadable.add(key);
            await file.write(UNREADABLE, again ? "0" : String(Date.now())).catch(() => { });
            main = "";
        }
    }
    if (main === undefined) return undefined;
    try {
        return { value: JSON.parse(main) as T, recovered: false };
    } catch { }

    // Kept for whoever wants to look into it, before anything replaces it. An empty file, or one that couldn't be read,
    // has nothing to keep, and shouldn't replace a damaged copy kept before
    if (main.trim()) await file.write(".damaged", main).catch(() => { });
    let backup: string | undefined;
    try {
        backup = await file.read(".bak");
    } catch {
        backup = undefined;
    }
    if (backup !== undefined) {
        try {
            const value = JSON.parse(backup) as T;
            if (unreadable.has(key)) return { value, recovered: true };
            await file.write("", backup).catch(() => { });
            console.warn(`[Moggcord] ${key} was damaged and was restored from its last good copy`);
            return { value, recovered: true };
        } catch { }
    }
    if (unreadable.has(key)) return undefined;
    console.error(`[Moggcord] ${key} was damaged and has no good copy; it starts over, and the damaged file is kept as .damaged`);
    return undefined;
}
