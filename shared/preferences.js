import { normalizeEntry } from "./community.js";
import { normalizePluginIds } from "./plugins.js";

// The moggcord.cc look: near-black surfaces, a periwinkle accent and lavender controls with dark labels
export const palettes = Object.freeze({
  midnight: { name: "Midnight", background: "#030407", panel: "#0c0e17", raised: "#151826", accent: "#83a3ff", primary: "#bcbbfb",
    primaryLight: "#e6edff", onPrimary: "#15192d", glow: "#8ea4ff", border: "#232738", line: "#ffffff14", lineBright: "#8eaaff61",
    muted: "#9aa2b6", faint: "#666f87", text: "#f5f7fb" },
  cobalt: { name: "Cobalt", background: "#02050c", panel: "#0a1120", raised: "#111b2f", accent: "#6f9bff", primary: "#8fb2ff",
    primaryLight: "#dfe9ff", onPrimary: "#0b1630", glow: "#5c8cff", border: "#1c2840", line: "#ffffff14", lineBright: "#6f9bff6b",
    muted: "#a3b1cc", faint: "#5f6f8f", text: "#f2f7ff" },
  dusk: { name: "Dusk", background: "#060409", panel: "#120d1b", raised: "#1b1427", accent: "#c3a2ff", primary: "#d4b1ff",
    primaryLight: "#f6ebff", onPrimary: "#1f1430", glow: "#be96ff", border: "#2a2038", line: "#ffffff14", lineBright: "#c3a2ff66",
    muted: "#b8a9c9", faint: "#75668a", text: "#fbf4ff" }
});
const storageKey = "cc.moggcord.mobile.preferences.v1";
const maxBackupLength = 65536;
const maxSavedEntries = 48;

export function normalizePreferences(input) {
  const palette = typeof input?.palette === "string" && Object.prototype.hasOwnProperty.call(palettes, input.palette) ? input.palette : "midnight";
  const saved = [];
  const seen = new Set();
  if (Array.isArray(input?.saved)) {
    for (const value of input.saved.slice(0, maxSavedEntries)) {
      const entry = normalizeEntry(value);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      saved.push(entry);
    }
  }
  return { schema: 1, palette, saved, enabledPlugins: normalizePluginIds(input?.enabledPlugins),
    // Set once the user opened the support server invite or chose "Not now", so Home stops offering it
    supportCardDismissed: input?.supportCardDismissed === true };
}

export function readBackup(text) {
  if (typeof text !== "string" || text.length > maxBackupLength) throw new Error("The backup is too large");
  const input = JSON.parse(text);
  if (input?.schema !== 1 || typeof input.palette !== "string" || !Array.isArray(input.saved)
    || !Object.prototype.hasOwnProperty.call(palettes, input.palette)) throw new Error("Choose a Moggcord Mobile backup");
  return normalizePreferences(input);
}

export function findNativeStorage(RN) {
  for (const name of ["NativeCacheModule", "MMKVManager"]) {
    try {
      const storage = RN?.TurboModuleRegistry?.get?.(name) ?? RN?.NativeModules?.[name];
      if (typeof storage?.getItem === "function" && typeof storage.setItem === "function") return storage;
    } catch {
      // Optional Discord storage modules vary between builds.
    }
  }
  return null;
}

export function createPreferenceStore(findStorage) {
  let stored = normalizePreferences();
  let pending;
  let writes = Promise.resolve();
  let persistence = false;
  return {
    get persistent() { return persistence; },
    async load() {
      pending ??= (async () => {
        const storage = findStorage();
        if (!storage) return stored;
        persistence = true;
        const data = await storage.getItem(storageKey);
        if (typeof data === "string" && data.length <= maxBackupLength) {
          try { stored = readBackup(data); }
          catch { stored = normalizePreferences(); }
        }
        return stored;
      })();
      await pending;
      return stored;
    },
    save(input) {
      const next = normalizePreferences(input);
      stored = next;
      const operation = writes.then(async () => {
        const storage = findStorage();
        if (!storage) {
          persistence = false;
          return;
        }
        await storage.setItem(storageKey, JSON.stringify(next));
        persistence = true;
      });
      writes = operation.catch(() => { persistence = false; });
      return operation;
    }
  };
}

export function toggleSaved(preferences, entry) {
  const saved = preferences.saved.some(item => item.id === entry.id)
    ? preferences.saved.filter(item => item.id !== entry.id)
    : [entry, ...preferences.saved];
  return normalizePreferences({ ...preferences, saved });
}
