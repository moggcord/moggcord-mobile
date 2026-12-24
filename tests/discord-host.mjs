// GitHub and Discord for tests of .github/scripts/discord-development.mjs, loaded into it with --import. They keep what
// they know in the JSON file FAKE_STATE names, so the steps of a workflow can run one after the other.
// Discord handles files the way its documentation says: a message lists only those its embeds don't show, and an edit
// that lists attachments deletes all others.
import { readFileSync, writeFileSync } from "node:fs";

const file = process.env.FAKE_STATE;
const state = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(state));
const cdn = "https://cdn.discordapp.com/attachments/111111111111111111/";
const nextId = () => String(200000000000000000n + BigInt(state.ids = (state.ids ?? 0) + 1));

/** What Discord answers for a message */
function answer({ id, embeds, files }) {
    const shown = new Set(embeds.map(embed => embed.image?.url?.startsWith(cdn) ? embed.image.url.slice(cdn.length).split("/")[0] : ""));
    return Response.json({ id, embeds, attachments: files.filter(({ id }) => !shown.has(id)) });
}

async function discord(path, method, body) {
    const id = path.match(/^\/messages\/(\d+)$/)?.[1];
    const old = state.messages.find(message => message.id === id);
    if (id && !old) return new Response("{}", { status: 404 });
    if (method === "GET") return answer(old);
    const form = body instanceof FormData;
    const payload = JSON.parse(form ? body.get("payload_json") : body);
    if (payload.allowed_mentions?.parse?.length !== 0) throw new Error("The message could mention someone.");
    // Without a list, an edit keeps the files there are
    const kept = (old?.files ?? []).filter(({ id }) => !payload.attachments || payload.attachments.some(attachment => attachment.id === id));
    const added = (payload.attachments ?? []).filter(({ id }) => form && body.has("files[" + id + "]"))
        .map(({ id, filename, description }) => ({ id: nextId(), filename, description, size: body.get("files[" + id + "]").size }));
    const files = [...kept, ...added];
    const embeds = payload.embeds.map(({ image, ...embed }) => {
        const named = files.find(({ filename }) => image?.url === "attachment://" + filename);
        const url = named ? cdn + named.id + "/" + named.filename + "?ex=6766&is=6764&hm=0" : image?.url?.startsWith("https://") ? image.url : undefined;
        return { type: "rich", ...embed, ...(url && { image: { url, width: 1431, height: 878 } }) };
    });
    const message = { id: old?.id ?? nextId(), embeds, files };
    state.messages = old ? state.messages.map(item => item === old ? message : item) : [...state.messages, message];
    save();
    return answer(message);
}

function github(path) {
    if (state.githubDown) return new Response("{}", { status: 503 });
    const found = path.startsWith("/releases/tags/") ? state.releases[path.slice("/releases/tags/".length)]
        : path === "/releases/latest" ? Object.values(state.releases).at(-1)
        : path.startsWith("/commits/") ? state.commits[path.slice("/commits/".length)]
        : path.startsWith("/actions/artifacts?") ? { artifacts: state.artifacts.filter(({ name }) => path.includes("name=" + name + "&")) }
        : undefined;
    return found ? Response.json(found) : new Response("{}", { status: 404 });
}

globalThis.fetch = async (url, { method, body } = {}) => {
    const { origin, pathname, search } = new URL(url);
    const webhook = "/api/webhooks/1234/test-webhook";
    if (origin === "https://discord.com" && pathname.startsWith(webhook)) return discord(pathname.slice(webhook.length), method, body);
    const repository = "/repos/moggcord/moggcord-mobile";
    if (origin === "https://api.github.test" && pathname.startsWith(repository)) return github(pathname.slice(repository.length) + search);
    if (url.endsWith("/updates/ios/manifest.json") && state.manifest) return Response.json(state.manifest);
    if (origin === "https://moggcord.cc" && method === "HEAD") return new Response(null, { status: 404 });
    throw new Error("Unexpected request " + method + " " + url);
};
