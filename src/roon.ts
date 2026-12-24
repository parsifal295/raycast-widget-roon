import { randomUUID } from "node:crypto";
import RoonApi, { type Connection } from "node-roon-api";
import RoonApiBrowse from "node-roon-api-browse";
import RoonApiTransport from "node-roon-api-transport";
import type { BrowseApi } from "./browse";
import { applyQueue, type Output, type QueueItem, type Settings, type Zone } from "./view";

export type Control = "playpause" | "previous" | "next" | "play" | "pause";
export type Roon = BrowseApi & {
  zones: Zone[];
  control: (zone: Zone, command: Control) => Promise<void>;
  seekBy: (zone: Zone, seconds: number) => Promise<void>;
  changeSettings: (zone: Zone, settings: Partial<Settings>) => Promise<void>;
  setVolume: (output: Output, value: number) => Promise<void>;
  stepVolume: (output: Output, steps: number) => Promise<void>;
  mute: (output: Output, muted: boolean) => Promise<void>;
  transfer: (from: Zone, to: Zone) => Promise<void>;
  playFromHere: (zone: Zone, item: QueueItem) => Promise<void>;
  watchQueue: (zoneId: string, onChange: (queue: QueueItem[]) => void) => () => void;
  imageUrl: (key: string, size?: number) => string;
};
type Address = { host: string; port: number };
// The library's own state (tokens), plus the server address that worked last.
type State = { address?: Address };
export type Store = { load: () => Promise<State>; save: (state: State) => void };

const done = (send: (callback: (error: string | false) => void) => void) =>
  new Promise<void>((resolve, reject) => send((error) => (error ? reject(new Error(error)) : resolve())));

type Api = Omit<Roon, "zones">;

const imageUrl = ({ host, port }: Address, key: string, size = 128) =>
  `http://${host}:${port}/api/image/${encodeURIComponent(key)}?scale=fit&width=${size}&height=${size}&format=image/jpeg`;

function createApi(transport: RoonApiTransport, browser: RoonApiBrowse): Omit<Api, "imageUrl"> {
  return {
    control: (zone, command) => done((cb) => transport.control(zone.zone_id, command, cb)),
    seekBy: (zone, seconds) => done((cb) => transport.seek(zone.zone_id, "relative", seconds, cb)),
    changeSettings: (zone, settings) => done((cb) => transport.change_settings(zone.zone_id, settings, cb)),
    setVolume: (output, value) => done((cb) => transport.change_volume(output, "absolute", value, cb)),
    stepVolume: (output, steps) => done((cb) => transport.change_volume(output, "relative_step", steps, cb)),
    mute: (output, muted) => done((cb) => transport.mute(output, muted ? "mute" : "unmute", cb)),
    transfer: (from, to) => done((cb) => transport.transfer_zone(from.zone_id, to.zone_id, cb)),
    playFromHere: (zone, item) =>
      done((cb) =>
        transport.play_from_here(zone.zone_id, item.queue_item_id, (message) =>
          cb(message?.name === "Success" ? false : (message?.name ?? "NetworkError")),
        ),
      ),
    watchQueue: (zoneId, onChange) => {
      let queue: QueueItem[] = [];
      let stopped = false;
      const subscription = transport.subscribe_queue(zoneId, QUEUE_LIMIT, (response, data) => {
        if (stopped || (response !== "Subscribed" && response !== "Changed")) return;
        queue = applyQueue(queue, data);
        onChange(queue);
      });
      return () => {
        stopped = true;
        subscription.unsubscribe();
      };
    },
    browse: (options) =>
      new Promise((resolve, reject) =>
        browser.browse(options, (error, body) => (error ? reject(new Error(error)) : resolve(body))),
      ),
    load: (options) =>
      new Promise((resolve, reject) =>
        browser.load(options, (error, body) => (error ? reject(new Error(error)) : resolve(body))),
      ),
  };
}

// Roon keeps one connection per extension and drops the older one, while every Raycast command connects by itself.
// The turn says which command may be connected, so that they do not keep dropping each other.
export type Turn = { holder: () => string | undefined; hold: (id: string) => void; release: (id: string) => void };
export const QUEUE_LIMIT = 100;
export const TURN_TTL = 3000;
const TICK = 500;
// Losing the turn to a quick command such as Next Track is over sooner than this, and is not reported.
const GRACE = 2500;

type Options = {
  store: Store;
  turn: Turn;
  // Waits for its turn instead of taking it. For the widget and background refreshes.
  polite?: boolean;
  onChange: (roon: Roon | undefined) => void;
};

export async function connectRoon({ store, turn, polite, onChange }: Options): Promise<() => void> {
  const id: string = randomUUID();
  let closed = false;
  let closeSession: (() => void) | undefined;
  let api: Omit<Api, "imageUrl"> | undefined;
  let lost: NodeJS.Timeout | undefined;
  const waiting = new Set<() => void>();
  const watchers = new Map<object, { start: () => void; stop?: () => void }>();

  const ready = async () => {
    if (!api) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          clearTimeout(timer);
          waiting.delete(wake);
          resolve();
        };
        const timer = setTimeout(() => {
          waiting.delete(wake);
          reject(new Error("Not connected to Roon"));
        }, 5000);
        waiting.add(wake);
      });
    }
    return api!;
  };
  // Stays valid when the connection is replaced, so open lists keep working.
  const stable: Api = {
    control: async (...args) => (await ready()).control(...args),
    seekBy: async (...args) => (await ready()).seekBy(...args),
    changeSettings: async (...args) => (await ready()).changeSettings(...args),
    setVolume: async (...args) => (await ready()).setVolume(...args),
    stepVolume: async (...args) => (await ready()).stepVolume(...args),
    mute: async (...args) => (await ready()).mute(...args),
    transfer: async (...args) => (await ready()).transfer(...args),
    playFromHere: async (...args) => (await ready()).playFromHere(...args),
    browse: async (...args) => (await ready()).browse(...args),
    load: async (...args) => (await ready()).load(...args),
    watchQueue: (...args) => {
      const key = {};
      const watcher: { start: () => void; stop?: () => void } = {
        start: () => (watcher.stop = api?.watchQueue(...args)),
      };
      watchers.set(key, watcher);
      watcher.start();
      return () => {
        watchers.delete(key);
        if (api) watcher.stop?.();
      };
    },
    imageUrl: (...args) => imageUrl(address!, ...args),
  };
  let address: Address | undefined;

  const leave = () => {
    closeSession?.();
    closeSession = undefined;
    if (api && !closed) lost ??= setTimeout(report, GRACE);
    api = undefined;
  };
  // While another command is connected, Roon is reachable, so the last state stays up until that command ends.
  const report = () => {
    if (isTaken()) lost = setTimeout(report, GRACE);
    else onChange(undefined);
  };
  const isTaken = () => ![undefined, id].includes(turn.holder());

  const enter = async () => {
    turn.hold(id);
    // The library reads its state synchronously, so it is loaded up front.
    const state = await store.load();
    if (closed || isTaken()) return;
    const session = openSession(state, store, {
      isTaken,
      onPaired: (next, nextAddress) => {
        api = next;
        address = nextAddress;
        for (const wake of [...waiting]) wake();
        for (const watcher of watchers.values()) watcher.start();
      },
      onZones: (zones) => {
        clearTimeout(lost);
        lost = undefined;
        onChange({ ...stable, zones });
      },
      // The next tick connects again, if it is still this command's turn.
      // Deferred, because the library is still going through its open requests at this point.
      onLost: () => setImmediate(() => closeSession === session && leave()),
    });
    closeSession = session;
  };

  let entering = false;
  const tick = async (force = false) => {
    if (closed || entering) return;
    if (isTaken() && !force) return leave();
    if (closeSession) return turn.hold(id);
    entering = true;
    await enter().finally(() => (entering = false));
  };
  const timer = setInterval(() => tick().catch(() => undefined), TICK);
  await tick(!polite);

  return () => {
    closed = true;
    clearInterval(timer);
    clearTimeout(lost);
    leave();
    turn.release(id);
  };
}

type SessionEvents = {
  isTaken: () => boolean;
  onPaired: (api: Omit<Api, "imageUrl">, address: Address) => void;
  onZones: (zones: Zone[]) => void;
  onLost: () => void;
};

function openSession(state: State, store: Store, { isTaken, onPaired, onZones, onLost }: SessionEvents): () => void {
  let closed = false;
  const zones = new Map<string, Zone>();

  const roon = new RoonApi({
    extension_id: "com.github.parsifal295.raycast-roon",
    display_name: "Raycast",
    display_version: "1.0.0",
    publisher: "parsifal295",
    email: "noreply@example.com",
    log_level: "none",
    get_persisted_state: () => state,
    set_persisted_state: (next: State) => {
      state = next;
      store.save(next);
    },
    core_paired: (core) => {
      clearTimeout(fallback);
      const { host, port } = core.moo.transport;
      if (state.address?.host !== host || state.address?.port !== port) {
        state = { ...state, address: { host, port } };
        store.save(state);
      }
      // Keyed by the class name, which the bundler may change, so the names are not written out here.
      if (closed) return;
      const transport = core.services[RoonApiTransport.name] as RoonApiTransport;
      onPaired(createApi(transport, core.services[RoonApiBrowse.name] as RoonApiBrowse), { host, port });
      transport.subscribe_zones((response, data) => {
        if (closed || (response !== "Subscribed" && response !== "Changed")) return;
        if (response === "Subscribed") zones.clear();
        for (const id of data.zones_removed ?? []) zones.delete(id);
        for (const zone of [...(data.zones ?? []), ...(data.zones_added ?? []), ...(data.zones_changed ?? [])]) {
          zones.set(zone.zone_id, zone);
        }
        // Seek-only updates arrive every second and change nothing that is shown.
        if (response === "Changed" && !data.zones_removed && !data.zones_added && !data.zones_changed) return;
        onZones([...zones.values()]);
      });
    },
    core_unpaired: () => {
      if (!closed) onLost();
    },
  });
  roon.init_services({ required_services: [RoonApiTransport, RoonApiBrowse] });

  // Discovery relies on a UDP packet that can get lost, with a retry only after 10 seconds,
  // so the last address is tried first.
  let direct: Connection | undefined;
  let fallback: NodeJS.Timeout | undefined;
  const discover = () => {
    if (closed || !direct) return;
    clearTimeout(fallback);
    // Another command took over, so reconnecting now would only drop that one.
    if (isTaken()) return onLost();
    const { transport } = direct;
    direct = undefined;
    transport.close();
    roon.start_discovery();
  };
  if (state.address) {
    direct = roon.ws_connect({ ...state.address, onclose: discover, onerror: discover });
    fallback = setTimeout(discover, 1500);
  } else {
    roon.start_discovery();
  }

  return () => {
    closed = true;
    clearTimeout(fallback);
    direct?.transport.close();
    roon.stop_discovery();
    roon.disconnect_all();
  };
}
