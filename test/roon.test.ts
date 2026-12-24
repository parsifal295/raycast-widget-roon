import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  type BrowseApi,
  type BrowseItem,
  type BrowseList,
  BrowseSession,
  filterItems,
  playAction,
  playlistCovers,
} from "../src/browse.ts";
import type { Holder } from "../src/roon.ts";
import { findCovers, libraryPictures } from "../src/covers.ts";
import {
  applyQueue,
  checkVolume,
  emptyState,
  escapeMarkdown,
  formatTime,
  menuTitle,
  nextRepeat,
  pickZone,
  remaining,
  shortTitle,
  splitTitle,
  targetZone,
  volumeLabel,
  type Zone,
} from "../src/view.ts";

const require = createRequire(import.meta.url);
const zone = (id: string, state: Zone["state"], title?: string): Zone => ({
  zone_id: id,
  display_name: id,
  state,
  now_playing: title ? { three_line: { line1: title, line2: "Artist", line3: "Album" } } : undefined,
});

test("picks the playing zone, and only the named zone when one is set", () => {
  const zones = [zone("Desk", "paused", "a"), zone("Living", "playing", "b")];
  assert.equal(pickZone(zones)?.zone_id, "Living");
  assert.equal(pickZone(zones, " desk ")?.zone_id, "Desk");
  assert.equal(pickZone(zones, "Kitchen"), undefined);
  assert.equal(pickZone([zone("Desk", "stopped")]), undefined);
});

test("drops the repeated work name from classical titles", () => {
  assert.equal(shortTitle("Concerto No. 5: Beethoven: Concerto No. 5: II. Adagio"), "Concerto No. 5: II. Adagio");
  assert.equal(shortTitle("Symphony No. 5: I. Allegro"), "Symphony No. 5: I. Allegro");
  assert.equal(shortTitle("Yesterday"), "Yesterday");
});

test("separates the movement from the work", () => {
  assert.deepEqual(splitTitle("W: Mozart: W: 2. Romance"), ["W", "2. Romance"]);
  assert.deepEqual(splitTitle("Yesterday"), ["Yesterday", undefined]);
});

test("keeps the movement visible in the menu bar", () => {
  assert.equal(menuTitle("Yesterday"), "Yesterday");
  assert.equal(menuTitle("Symphony No. 5: I. Allegro"), "Symphony No. 5: I. Allegro");
  const long = menuTitle('Piano Concerto No. 5 in E Flat Major, Op. 73 "Emperor": I. Allegro');
  assert.equal(long, "Piano Concerto No. 5 in E F…: I. Allegro");
  assert.ok(menuTitle(`${"Work ".repeat(20)}: ${"Movement ".repeat(20)}`).length <= 40);
  assert.equal(menuTitle("a".repeat(50)).length, 40);
});

test("explains an empty card", () => {
  const zones = [zone("Desk", "stopped")];
  assert.equal(emptyState(undefined).title, "Not connected to Roon");
  assert.equal(emptyState(zones, "desk").title, "Nothing playing");
  assert.deepEqual(emptyState(zones, "Dekk"), { title: 'Zone "Dekk" not found', subtitle: "Available: Desk" });
});

test("keeps the last track for five minutes", () => {
  assert.equal(remaining({ zones: [], at: 0 }, 60_000), 240_000);
  assert.equal(remaining({ zones: [], at: 0 }, 400_000), 0);
  assert.equal(remaining(undefined, 0), 0);
});

test("starts music only in a zone that is not a guess", () => {
  const idle = [zone("Desk", "stopped"), zone("Living", "stopped")];
  assert.equal(targetZone(idle), undefined);
  assert.equal(targetZone([idle[0]])?.zone_id, "Desk");
  assert.equal(targetZone([idle[0]], "Kitchen"), undefined);
});

test("applies queue changes in order", () => {
  const item = (id: number) => ({ queue_item_id: id, three_line: { line1: String(id) } });
  const queue = applyQueue([], { items: [item(1), item(2), item(3)] });
  const next = applyQueue(queue, {
    changes: [
      { operation: "remove", index: 0, count: 2 },
      { operation: "insert", index: 1, items: [item(4)] },
    ],
  });
  assert.deepEqual(
    next.map((entry) => entry.queue_item_id),
    [3, 4],
  );
});

test("accepts only volume levels the output supports", () => {
  const output = (volume?: object) => ({ output_id: "1", display_name: "Amp", volume }) as never;
  const db = { type: "db", min: -80, max: 0, hard_limit_max: -10 };
  assert.equal(checkVolume(output(db), "-20"), -20);
  for (const input of ["-5", "-90", "", "loud"]) assert.throws(() => checkVolume(output(db), input), /-80 to -10/);
  assert.throws(() => checkVolume(output({ type: "incremental" }), "5"), /up and down/);
  assert.throws(() => checkVolume(output(), "5"), /fixed volume/);
});

test("cycles repeat and formats times", () => {
  assert.deepEqual((["disabled", "loop", "loop_one"] as const).map(nextRepeat), ["loop", "loop_one", "disabled"]);
  assert.equal(formatTime(65), "1:05");
  assert.equal(formatTime(3725), "1:02:05");
});

// A tree of items behind Roon's server-side stack. Running an action closes the levels opened for it.
function fakeBrowse() {
  type Node = BrowseItem & { children?: Node[] };
  const make = (title: string, hint: string, children?: Node[]): Node => ({ title, hint, item_key: title, children });
  const choices = (name: string) => [make("Play Now", "action"), make(`Queue ${name}`, "action")];
  const album = (name: string) =>
    make(name, "list", [
      make(`Play ${name}`, "action_list", choices(name)),
      make(`${name} track`, "action_list", choices(name)),
    ]);
  const stack: Node[] = [
    make("root", "list", [album("A"), album("B"), make("Empty", "list", []), make("C", "list", [album("C")])]),
  ];
  const played: string[] = [];
  const list = () => ({ title: stack.at(-1)!.title, count: stack.at(-1)!.children!.length, level: stack.length - 1 });
  const api: BrowseApi = {
    browse: async ({ item_key, pop_all, pop_levels }) => {
      if (pop_all) stack.length = 1;
      if (pop_levels) stack.length -= pop_levels;
      if (item_key) {
        const item = stack.at(-1)!.children!.find((child) => child.item_key === item_key);
        if (!item) return { action: "message", is_error: true, message: `No ${item_key} here` };
        if (item.hint === "action") {
          played.push(`${stack.at(-1)!.title} > ${item.title}`);
          stack.pop();
          return { action: "none" };
        }
        stack.push(item);
      }
      return { action: "list", list: list() };
    },
    load: async ({ level }) => ({
      items: stack[level ?? stack.length - 1].children!,
      offset: 0,
      list: list(),
    }),
  };
  return { api, played };
}

test("opens and plays from any level the user went back to", async () => {
  const { api, played } = fakeBrowse();
  const session = new BrowseSession(api, "browse");
  const root = await session.root();
  const a = await session.open(root.items[0], root.list!.level);
  await session.open(a.items[1], a.list!.level);
  const b = await session.open(root.items[1], root.list!.level);
  assert.equal(b.items[0].title, "Play B");
  await session.play(b.items[1], b.list!.level);
  await session.play(b.items[0], b.list!.level);
  await session.play(root.items[0], root.list!.level);
  assert.deepEqual(played, ["B track > Play Now", "Play B > Play Now", "Play A > Play Now"]);
  await assert.rejects(session.play(root.items[2], root.list!.level), /choose what to play/);

  const c = await session.open(root.items[3], root.list!.level);
  assert.equal(c.items[0].title, "Play C");
  assert.equal(await session.play(root.items[3], root.list!.level), "Play Now");
  assert.equal(played.at(-1), "Play C > Play Now");
});

test("gives a playlist the cover of its first track that has one", async () => {
  const track = (title: string, image_key?: string) => ({ title, hint: "action_list", item_key: title, image_key });
  const lists: Record<string, BrowseItem[]> = {
    Jazz: [track("Play Playlist"), track("So What", "blue"), track("Naima", "red")],
    Empty: [],
  };
  const root = Object.keys(lists).map((title) => ({ title, subtitle: "Tracks", hint: "list", item_key: title }));
  let open: string | undefined;
  const list = () => ({ title: open ?? "Playlists", count: (open ? lists[open] : root).length, level: open ? 1 : 0 });
  const api: BrowseApi = {
    browse: async ({ item_key }) => {
      open = item_key;
      return { action: "list", list: list() };
    },
    load: async () => ({ items: open ? lists[open] : root, offset: 0, list: list() }),
  };
  let covers = new Map<string, string>();
  await playlistCovers(
    api,
    (next) => (covers = next),
    () => false,
  );
  assert.deepEqual([...covers], [["Jazz\nTracks", "blue"]]);
});

test("finds pictures for composers and works, and stops once the user opens something", async () => {
  const row = (title: string, subtitle: string | null, image_key: string | null = null, hint = "list") => ({
    title,
    subtitle,
    image_key,
    hint,
    item_key: title,
  });
  const tree: Record<string, BrowseItem[]> = {
    browse: [row("Library", null)],
    Library: [row("Artists", null), row("Albums", null)],
    Artists: [row("Bolling", "1 Album", "face")],
    Albums: [row("Suite", "Ma", "sleeve")],
    search: [row("Bolling", "2 Compositions"), row("Artists", "1 Result")],
    Bolling: [row("Play Composer", null, null, "action_list"), row("Trio", "Bolling"), row("Waltz", "Bolling")],
    Trio: [row("Play Work", null, null, "action_list"), row("On Suite by Ma", "Ma", null, "action_list")],
    Waltz: [row("On Suite by Ma", "Ma", null, "action_list")],
  };
  const paths = new Map<string, string[]>();
  const listAt = (path: string[], level = path.length - 1) => {
    const title = path[level];
    const subtitle = title === "Bolling" ? "2 Compositions" : null;
    return { title: title === "search" ? "Search" : title, subtitle, level, count: tree[title].length };
  };
  const api: BrowseApi = {
    browse: async ({ hierarchy, multi_session_key, pop_all, pop_levels, item_key }) => {
      const id = hierarchy + multi_session_key;
      let path = pop_all ? [hierarchy] : paths.get(id)!;
      if (pop_levels) path = path.slice(0, -pop_levels);
      if (item_key) path = [...path, item_key];
      paths.set(id, path);
      return { action: "list", list: listAt(path) };
    },
    load: async ({ hierarchy, multi_session_key, level }) => {
      const list = listAt(paths.get(hierarchy + multi_session_key)!, level);
      return { items: tree[list.title === "Search" ? "search" : list.title], offset: 0, list };
    },
  };
  const library = () => libraryPictures(api);
  const session = new BrowseSession(api, "search");
  const find = async (level: { list?: BrowseList; items: BrowseItem[] }) => {
    let covers = new Map<string, string>();
    await findCovers(
      api,
      session,
      { list: level.list!, items: level.items },
      library,
      (next) => (covers = next),
      () => false,
    );
    return [...covers];
  };
  const found = await session.root("bolling");
  assert.deepEqual(await find(found), [["Bolling\n2 Compositions", "face"]]);
  const works = await session.open(found.items[0], 0);
  assert.deepEqual(await find(works), [
    ["Trio\nBolling", "sleeve"],
    ["Waltz\nBolling", "sleeve"],
  ]);
  const recordings = await session.open(works.items[1], 1);
  assert.deepEqual(await find(recordings), [["On Suite by Ma\nMa", "sleeve"]]);

  await session.open(found.items[0], 0);
  const interrupted = find(works);
  const opened = session.open(works.items[1], 1);
  assert.deepEqual(await interrupted, []);
  assert.equal((await opened).list?.title, "Trio");
});

test("shows names instead of Roon's link codes", async () => {
  const items = [
    { title: "[[12|Bitches Brew]]", subtitle: "[[319098|Miles Davis]] / [[7|Gil Evans]]", hint: "list", item_key: "1" },
    { title: "Live [[Mono]]", subtitle: null, hint: "list", item_key: "2" },
  ];
  const list = { title: "Albums", count: 2, level: 0 };
  const session = new BrowseSession(
    { browse: async () => ({ action: "list", list }), load: async () => ({ items, offset: 0, list }) },
    "search",
  );
  assert.deepEqual(
    (await session.root("miles")).items.map(({ title, subtitle }) => [title, subtitle]),
    [
      ["Bitches Brew", "Miles Davis / Gil Evans"],
      ["Live [[Mono]]", null],
    ],
  );
});

test("filters a long list in full, not only its first page", async () => {
  const titles = Array.from({ length: 2428 }, (_, i) => (i === 2240 ? "LiSA" : `Artist ${i}`));
  const all = titles.map((title) => ({ title, hint: "list", item_key: title }));
  const list = { title: "Artists", count: all.length, level: 0 };
  const session = new BrowseSession(
    {
      browse: async () => ({ action: "list", list }),
      load: async ({ offset, count }) => ({ items: all.slice(offset, offset + count), offset, list }),
    },
    "browse",
  );
  const { items } = await session.root();
  assert.equal(filterItems(items, "lisa").length, 0);
  const complete = [...items, ...(await session.rest(list, items.length))];
  assert.deepEqual(complete, all);
  assert.equal(filterItems(complete, "lisa")[0].title, "LiSA");
});

test("hides the whole library that Roon lists for an artist without albums", async () => {
  const open = async (subtitle: string) => {
    const list = { title: "LISA", subtitle, count: 458, level: 1 };
    const items = [
      { title: "Play Artist", hint: "action_list", item_key: "1" },
      { title: "Blonde", hint: "list", item_key: "2" },
    ];
    const session = new BrowseSession(
      { browse: async () => ({ action: "list", list }), load: async () => ({ items, offset: 0, list }) },
      "search",
    );
    return session.open({ title: "LISA", item_key: "0" }, 0);
  };
  const none = await open("0 Albums");
  assert.deepEqual([none.items.map((item) => item.title), none.list?.count], [["Play Artist"], 1]);
  assert.equal((await open("4 Albums")).items.length, 2);
});

test("leaves out Roon's settings and its entry for an empty list", async () => {
  const answer = (items: BrowseItem[]): BrowseApi => {
    const list = { title: "List", count: items.length, level: 0 };
    return { browse: async () => ({ action: "list", list }), load: async () => ({ items, offset: 0, list }) };
  };
  const menu = answer([
    { title: "Library", hint: "list", item_key: "1" },
    { title: "Settings", hint: "list", item_key: "2" },
  ]);
  const root = await new BrowseSession(menu, "browse").root();
  assert.deepEqual([root.items.map((item) => item.title), "list" in root && root.list?.count], [["Library"], 1]);
  // Elsewhere it is an ordinary title.
  assert.equal((await new BrowseSession(menu, "playlists").root()).items.length, 2);

  const nothing = answer([{ title: "No Results", hint: null, item_key: "1" }]);
  assert.deepEqual((await new BrowseSession(nothing, "internet_radio").root()).items, []);
  const track = answer([{ title: "No Results", hint: "action_list", item_key: "1" }]);
  assert.equal((await new BrowseSession(track, "search").root("no results")).items.length, 1);
});

test("filters by words, ignoring accents, with title starts first", () => {
  const items = ["Elisabeth", "Dvořák", "Lisa Batiashvili", "조성진"].map((title) => ({ title }));
  const find = (text: string) => filterItems(items, text).map((item) => item.title);
  assert.deepEqual(find("lisa"), ["Lisa Batiashvili", "Elisabeth"]);
  assert.deepEqual(find("dvorak"), ["Dvořák"]);
  assert.deepEqual(find("batia lisa"), ["Lisa Batiashvili"]);
  assert.deepEqual(find("조성"), ["조성진"]);
  assert.equal(find(" ").length, 4);
});

test("shows titles as plain text and volume with its unit", () => {
  assert.equal(escapeMarkdown("1. *Largo* [Live] #2"), "1\\. \\*Largo\\* \\[Live\\] \\#2");
  const label = (volume?: object) => volumeLabel({ output_id: "1", display_name: "Amp", volume } as never);
  assert.equal(label({ type: "db", value: -20 }), "-20 dB");
  assert.equal(label({ type: "number", value: 28 }), "28");
  assert.equal(label({ type: "number", value: 28, is_muted: true }), "Muted");
  assert.equal(label(), "Fixed");
});

test("skips searches that were replaced while waiting", async () => {
  const sent: unknown[] = [];
  const list = { title: "Search", count: 0, level: 0 };
  const session = new BrowseSession(
    {
      browse: async ({ input }) => {
        sent.push(input);
        return { action: "list", list };
      },
      load: async () => ({ items: [], offset: 0, list }),
    },
    "search",
  );
  let current = "li";
  const search = (text: string) => session.root((current = text), () => current !== text);
  await Promise.all([search("li"), search("lis"), search("lisa")]);
  assert.deepEqual(sent, ["lisa"]);
});

test("runs exactly the action asked for, and nothing else when it is missing", async () => {
  const { api, played } = fakeBrowse();
  const session = new BrowseSession(api, "browse");
  const root = await session.root();
  assert.equal(await session.play(root.items[0], 0, "Queue A"), "Queue A");
  assert.deepEqual(played, ["Play A > Queue A"]);
  await assert.rejects(session.play(root.items[1], 0, "Start Radio"), /does not offer "Start Radio"/);
  assert.equal(played.length, 1);
  // The position is still known after the refusal.
  assert.equal(await session.play(root.items[1], 0), "Play Now");
});

test("never picks an unrelated item to play", () => {
  const item = (title: string, hint: string) => ({ title, hint, item_key: title });
  assert.equal(playAction([item("Shuffle", "action"), item("Play Now", "action")])?.title, "Play Now");
  assert.equal(playAction([item("Shuffle", "action"), item("Start Radio", "action")])?.title, "Shuffle");
  assert.equal(playAction([item("Some Song", "action_list"), item("Play That Song", "action_list")]), undefined);
});

function bundleIcons() {
  const [stub, bundle] = ["raycast", "icons"].map((name) => join(tmpdir(), `${name}-${process.pid}.cjs`));
  // Raycast's icons only exist inside Raycast, so each one stands for its own name here.
  writeFileSync(stub, "exports.Icon = new Proxy({}, { get: (_, name) => name }); exports.Image = { Mask: {} };");
  execFileSync("node_modules/.bin/esbuild", [
    "src/icons.ts",
    "--bundle",
    "--platform=node",
    "--log-level=error",
    `--alias:@raycast/api=${stub}`,
    `--outfile=${bundle}`,
  ]);
  return require(bundle);
}

test("gives every streaming service and its menus an icon", () => {
  const { iconFor, isService } = bundleIcons();
  const entry = (title: string, image_key?: string) => ({ title, hint: "list", item_key: "1", image_key });
  const icon = (title: string, parent: string, inService = false) =>
    iconFor(entry(title), { title: parent, count: 1, level: 0 }, String, inService);
  for (const name of ["Qobuz", "TIDAL", "Tidal", "KKBOX"]) {
    assert.equal(icon(name, "Explore"), "Cloud");
    assert.ok(isService(entry(name)));
  }
  assert.equal(isService(entry("Tidal", "cover")), false);
  assert.equal(icon("New Releases", "Discover", true), "Cloud");
  assert.equal(icon("Playlists", "Discover", true), "BulletPoints");
  assert.equal(icon("Dropbox", "Explore"), "Folder");
  assert.equal(icon("constructor", "Explore"), "Folder");
});

function bundleRoon() {
  const [stub, bundle] = ["dgram", "roon"].map((name) => join(tmpdir(), `${name}-${process.pid}.cjs`));
  // Discovery would find a real Roon Core on the network, so its packets go nowhere here.
  writeFileSync(
    stub,
    `exports.createSocket = () => {
      const socket = new (require("node:events"))();
      const nothing = () => {};
      for (const name of ["send", "setBroadcast", "setMulticastTTL", "addMembership"]) socket[name] = nothing;
      socket.bind = (options, ready) => setImmediate(ready);
      socket.close = () => socket.emit("close");
      return socket;
    };`,
  );
  execFileSync("node_modules/.bin/esbuild", [
    "src/roon.ts",
    "--bundle",
    "--platform=node",
    "--log-level=error",
    `--alias:dgram=${stub}`,
    `--outfile=${bundle}`,
  ]);
  return require(bundle);
}

function makeTurn() {
  let current: Holder | undefined;
  return {
    holder: () => current,
    hold: (holder: Holder) => (current = holder),
    release: (id: string) => current?.id === id && (current = undefined),
  };
}

// A stand-in Roon Core: enough of the wire protocol to drive the real client library. Like the real one,
// it ends the older connection with an empty message when the extension registers again.
function fakeCore(port = 0) {
  const { WebSocketServer } = require("ws");
  const server = new WebSocketServer({ port });
  const core = {
    server,
    controls: [] as string[],
    searches: [] as string[],
    registrations: 0,
    // How long the next connections take before they can register.
    delays: [] as number[],
    drop: () => registered.terminate(),
    close: () => {
      for (const client of server.clients) client.terminate();
      server.close();
    },
    push: (_: object) => {},
    address: { host: "127.0.0.1", port: server.address().port },
  };
  let registered: any;
  server.on("connection", (socket: any) => {
    socket.on("message", (data: Buffer) => {
      const [head, payload] = data.toString().split("\n\n");
      const [first, id] = head.split("\n");
      const name = first.split(" ")[2];
      const reply = (verb: string, status: string, body: object) => {
        const json = JSON.stringify(body);
        const headers = `${id}\nContent-Length: ${Buffer.byteLength(json)}\nContent-Type: application/json`;
        socket.send(Buffer.from(`MOO/1 ${verb} ${status}\n${headers}\n\n${json}`));
      };
      if (name.endsWith("/info")) {
        setTimeout(() => reply("COMPLETE", "Success", { core_id: "core" }), core.delays.shift() ?? 0);
      }
      if (name.endsWith("/register")) {
        core.registrations++;
        if (registered && registered !== socket) registered.send(Buffer.alloc(0));
        registered = socket;
        reply("CONTINUE", "Registered", {
          core_id: "core",
          token: "secret",
          provided_services: ["com.roonlabs.transport:2", "com.roonlabs.browse:1"],
        });
      }
      if (name.endsWith("/subscribe_zones")) {
        core.push = (body) => reply("CONTINUE", "Changed", body);
        reply("CONTINUE", "Subscribed", { zones: [zone("Desk", "playing", "first")] });
      }
      if (name.endsWith("/browse")) {
        const { input } = JSON.parse(payload);
        core.searches.push(input);
        const list = { title: "Search", subtitle: input, level: 0, count: 1 };
        setTimeout(() => socket.readyState === 1 && reply("COMPLETE", "Success", { action: "list", list }), 200);
      }
      if (name.endsWith("/load")) {
        reply("COMPLETE", "Success", { items: [{ title: core.searches.at(-1), hint: "list" }], offset: 0, list: {} });
      }
      if (name.endsWith("/control")) {
        core.controls.push(JSON.parse(payload).control);
        reply("COMPLETE", "Success", {});
      }
    });
  });
  return core;
}

const until = async (check: () => unknown) => {
  while (!check()) await new Promise((resolve) => setTimeout(resolve, 10));
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("pairs, saves the token, follows zone changes and sends controls", { timeout: 10_000 }, async () => {
  const { connectRoon } = bundleRoon();
  const core = fakeCore();
  let saved: any = {};
  let roon: any;
  const store = { load: async () => ({ address: core.address }), save: (state: object) => (saved = state) };
  const stop = await connectRoon({ store, turn: makeTurn(), onChange: (next: any) => (roon = next) });

  await until(() => roon);
  assert.equal(roon.zones[0].now_playing.three_line.line1, "first");
  assert.equal(saved.tokens.core, "secret");
  await roon.control(roon.zones[0], "next");
  assert.deepEqual(core.controls, ["next"]);

  core.push({ zones_changed: [zone("Desk", "paused", "second")] });
  await until(() => roon.zones[0].now_playing.three_line.line1 === "second");

  stop();
  core.server.close();
});

test("commands take turns on the single connection Roon allows", { timeout: 15_000 }, async () => {
  const { connectRoon } = bundleRoon();
  const core = fakeCore();
  const turn = makeTurn();
  const start = async (polite = false) => {
    const command = { events: [] as boolean[], roon: undefined as any, stop: () => {} };
    const store = { load: async () => ({ address: core.address }), save: () => {} };
    const onChange = (next: any) => {
      command.roon = next ?? command.roon;
      command.events.push(!!next);
    };
    command.stop = await connectRoon({ store, turn, polite, onChange });
    return command;
  };

  const list = await start();
  await until(() => list.roon);

  // A background refresh waits and leaves the open list alone.
  const background = await start(true);
  await pause(1200);
  assert.equal(core.registrations, 1);
  assert.equal(background.roon, undefined);
  background.stop();

  // Another command takes over, even for a while, then the list gets its connection back without reporting a loss.
  const quick = await start();
  await until(() => quick.roon);
  await quick.roon.control(quick.roon.zones[0], "next");
  await pause(3000);
  assert.equal(core.registrations, 2);
  quick.stop();
  await list.roon.control(list.roon.zones[0], "pause");
  assert.deepEqual(core.controls, ["next", "pause"]);
  assert.equal(core.registrations, 3);
  assert.ok(list.events.every(Boolean));

  list.stop();
  assert.equal(turn.holder(), undefined);
  core.server.close();
});

function start(core: ReturnType<typeof fakeCore>, turn: ReturnType<typeof makeTurn>, polite = false) {
  const { connectRoon } = bundleRoon();
  const command = { events: [] as boolean[], elsewhere: 0, roon: undefined as any, stop: () => {} };
  const store = { load: async () => ({ address: core.address }), save: () => {} };
  const onChange = (next: any) => {
    command.roon = next ?? command.roon;
    command.events.push(!!next);
  };
  const started = connectRoon({ store, turn, polite, onChange, onElsewhere: () => command.elsewhere++ });
  return started.then((stop: () => void) => Object.assign(command, { stop })) as Promise<typeof command>;
}

test(
  "a refresh learns that another command is connected instead of taking Roon for lost",
  { timeout: 10_000 },
  async () => {
    const [core, turn] = [fakeCore(), makeTurn()];
    const list = await start(core, turn);
    await until(() => list.roon);
    const refresh = await start(core, turn, true);
    await pause(1200);
    assert.ok(refresh.elsewhere > 0);
    assert.deepEqual(refresh.events, []);
    // Once the other command ends, the refresh connects by itself.
    list.stop();
    await until(() => refresh.roon);
    refresh.stop();
    core.close();
  },
);

test("a refresh that is slow to connect does not drop the command opened after it", { timeout: 10_000 }, async () => {
  const [core, turn] = [fakeCore(), makeTurn()];
  core.delays = [400];
  const refresh = await start(core, turn, true);
  await pause(50);
  const list = await start(core, turn);
  await until(() => list.roon);
  await pause(1000);
  assert.equal(core.registrations, 1);
  assert.deepEqual(refresh.events, []);
  refresh.stop();
  list.stop();
  core.close();
});

test("a command overtaken while connecting still runs when a view stays open", { timeout: 10_000 }, async () => {
  const [core, turn] = [fakeCore(), makeTurn()];
  core.delays = [400];
  const next = await start(core, turn);
  await pause(50);
  const view = await start(core, turn);
  await until(() => next.roon);
  await next.roon.control(next.roon.zones[0], "next");
  next.stop();
  await view.roon.control(view.roon.zones[0], "pause");
  assert.deepEqual(core.controls, ["next", "pause"]);
  assert.ok(view.events.every(Boolean));
  view.stop();
  core.close();
});

test("searches survive a connection that is replaced under them", { timeout: 10_000 }, async () => {
  const [core, turn] = [fakeCore(), makeTurn()];
  const list = await start(core, turn);
  await until(() => list.roon);
  const session = new BrowseSession(list.roon, "search");
  const found = Promise.all([session.root("first"), session.root("second")]);
  await until(() => core.searches.length);
  core.drop();
  assert.deepEqual(
    (await found).map(({ items }) => items[0].title),
    ["first", "second"],
  );
  assert.deepEqual(core.searches, ["first", "first", "second"]);
  assert.ok(list.events.every(Boolean));
  list.stop();
  core.close();
});

test("connects again soon after Roon has been restarted", { timeout: 15_000 }, async () => {
  const [core, turn] = [fakeCore(), makeTurn()];
  const list = await start(core, turn);
  await until(() => list.roon);
  core.close();
  await pause(1500);
  const restarted = fakeCore(core.address.port);
  await until(() => restarted.registrations);
  await until(() => list.events.at(-1));
  await list.roon.control(list.roon.zones[0], "next");
  assert.deepEqual(restarted.controls, ["next"]);
  list.stop();
  restarted.close();
});

test("repeats what was lost on the way to an action, but never the action", async () => {
  const { api, played } = fakeBrowse();
  const session = new BrowseSession(api, "browse");
  const root = await session.root();
  const { browse } = api;
  let lose = 1;
  api.browse = async (options) => {
    if (lose-- === 1) throw new Error("NetworkError");
    return browse(options);
  };
  assert.equal(await session.play(root.items[0], 0), "Play Now");
  assert.equal(played.length, 1);

  api.browse = async (options) => {
    const result = await browse(options);
    if (played.length === 2) throw new Error("NetworkError");
    return result;
  };
  await assert.rejects(session.play(root.items[0], 0), /NetworkError/);
  assert.equal(played.length, 2);
});

test("keeps a list usable after an answer that came too late", async () => {
  const { api } = fakeBrowse();
  const session = new BrowseSession(api, "browse");
  const root = await session.root();
  const { browse } = api;
  api.browse = async (options) => {
    await browse(options);
    throw new Error("Roon did not answer");
  };
  await assert.rejects(session.open(root.items[0], 0), /did not answer/);
  api.browse = browse;
  assert.equal((await session.open(root.items[1], 0)).items[0].title, "Play B");
});
