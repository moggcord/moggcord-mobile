import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

const plain = value => JSON.parse(JSON.stringify(value));

async function readAllPlugin() {
  const state = { guildActions: [], toolbox: [], commands: [], toasts: [], botMessages: [], dispatched: [] };
  const unread = new Set(["11", "13", "21"]);
  const stores = {
    GuildStore: { getGuilds: () => ({ 1: { id: "1" }, 2: { id: "2" } }) },
    GuildChannelStore: {
      getChannels: id => id === "1"
        ? { SELECTABLE: [{ channel: { id: "11" } }, { channel: { id: "12" } }], VOCAL: [{ channel: { id: "13" } }] }
        : { SELECTABLE: [], VOCAL: [] }
    },
    ActiveJoinedThreadsStore: { getActiveJoinedThreadsForGuild: id => id === "2" ? { parent: { a: { channel: { id: "21" } } } } : {} },
    ReadStateStore: { hasUnread: id => unread.has(id), lastMessageId: id => `m${id}` }
  };
  const notify = await nativeModule("runtime/src/plugins/shared/notify.ts", {
    "@core/i18n": { t: text => text },
    "../hooks": { getChannel() { }, getGuild() { } },
    "@metro/common": { FluxDispatcher: { dispatch(action) { state.dispatched.push(plain(action)); for (const c of action.channels) unread.delete(c.channelId); } } },
    "../common": { getStore: name => stores[name] }
  });
  const { default: plugin } = await nativeModule("runtime/src/plugins/readAllNotificationsButton/index.ts", {
    "@core/i18n": { t: (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]), tx: text => text },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: (text, icon) => state.toasts.push([text, icon]) },
    "../api": { definePlugin: definition => definition },
    "../common": { addToolboxAction: (key, action) => { state.toolbox.push({ key, ...action }); return () => state.toolbox.splice(0); } },
    "../hooks": {
      botMessage: (channelId, text) => state.botMessages.push([channelId, text]),
      command: definition => { state.commands.push(definition); return () => state.commands.splice(0); }
    },
    "../sheetActions": { addGuildAction: action => { state.guildActions.push(action); return () => state.guildActions.splice(0); } },
    "../shared/notify": notify
  });
  const cleanups = [];
  plugin.start({ cleanup: (...callbacks) => cleanups.push(...callbacks) });
  return { plugin, state, stop: () => cleanups.forEach(cleanup => cleanup()) };
}

test("Read all is in the server menu, the toolbox and /readall, and marks every unread channel and thread read", async () => {
  const { state, stop } = await readAllPlugin();
  assert.equal(state.guildActions.length, 1);
  assert.equal(state.guildActions[0].label(), "Read all servers");
  assert.equal(state.toolbox[0].label(), "Read all servers");
  assert.equal(state.commands[0].name, "readall");

  state.guildActions[0].onPress({ id: "1" });
  assert.deepEqual(state.dispatched, [{
    type: "BULK_ACK", context: "APP", channels: [
      { channelId: "11", messageId: "m11", readStateType: 0 },
      { channelId: "13", messageId: "m13", readStateType: 0 },
      { channelId: "21", messageId: "m21", readStateType: 0 }
    ]
  }], "every server, voice channels and joined threads included, like on PC");
  assert.deepEqual(state.toasts, [["Marked 3 channels as read.", "CheckmarkLargeIcon"]]);

  state.toolbox[0].run();
  assert.equal(state.dispatched.length, 1, "nothing left to send");
  assert.deepEqual(state.toasts.at(-1), ["Everything is already read.", "CheckmarkLargeIcon"]);

  state.commands[0].run([], { channel: { id: "99" } });
  assert.deepEqual(state.botMessages, [["99", "Everything is already read."]]);

  stop();
  assert.equal(state.guildActions.length + state.toolbox.length + state.commands.length, 0);
});
