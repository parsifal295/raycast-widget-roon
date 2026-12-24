import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { emptyState, pickZone, remaining, shortTitle, splitTitle, type Zone } from "../src/view.ts";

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

// A stand-in Roon Core: enough of the wire protocol to drive the real client library.
test("pairs, saves the token, follows zone changes and sends controls", { timeout: 10_000 }, async () => {
  const bundle = join(tmpdir(), `roon-${process.pid}.cjs`);
  execFileSync("node_modules/.bin/esbuild", [
    "src/roon.ts",
    "--bundle",
    "--platform=node",
    "--log-level=error",
    `--outfile=${bundle}`,
  ]);
  const { connectRoon } = require(bundle);
  const { WebSocketServer } = require("ws");

  const server = new WebSocketServer({ port: 0 });
  const controls: string[] = [];
  let push: (body: object) => void;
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
      if (name.endsWith("/info")) reply("COMPLETE", "Success", { core_id: "core" });
      if (name.endsWith("/register"))
        reply("CONTINUE", "Registered", {
          core_id: "core",
          token: "secret",
          provided_services: ["com.roonlabs.transport:2"],
        });
      if (name.endsWith("/subscribe_zones")) {
        push = (body) => reply("CONTINUE", "Changed", body);
        reply("CONTINUE", "Subscribed", { zones: [zone("Desk", "playing", "first")] });
      }
      if (name.endsWith("/control")) {
        controls.push(JSON.parse(payload).control);
        reply("COMPLETE", "Success", {});
      }
    });
  });

  let saved: any = {};
  let wake: (value: any) => void;
  const next = () => new Promise<any>((resolve) => (wake = resolve));
  let update = next();
  const stop = await connectRoon(
    {
      load: async () => ({ address: { host: "127.0.0.1", port: server.address().port } }),
      save: (state: object) => (saved = state),
    },
    (snapshot: unknown) => wake(snapshot),
  );

  let snapshot = await update;
  assert.equal(snapshot.zones[0].now_playing.three_line.line1, "first");
  assert.equal(saved.tokens.core, "secret");
  await snapshot.control(snapshot.zones[0], "next");
  assert.deepEqual(controls, ["next"]);

  update = next();
  push!({ zones_changed: [zone("Desk", "paused", "second")] });
  snapshot = await update;
  assert.equal(snapshot.zones[0].now_playing.three_line.line1, "second");

  stop();
  server.close();
});
