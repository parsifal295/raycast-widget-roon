import RoonApi from "node-roon-api";
import RoonApiTransport from "node-roon-api-transport";
import type { Zone } from "./view";

export type Control = "playpause" | "previous" | "next";
export type Snapshot = {
  zones: Zone[];
  control: (zone: Zone, command: Control) => Promise<void>;
};
type Address = { host: string; port: number };
// The library's own state (tokens), plus the server address that worked last.
type State = { address?: Address };
export type Store = { load: () => Promise<State>; save: (state: State) => void };

export async function connectRoon(
  store: Store,
  onChange: (snapshot: Snapshot | undefined) => void,
): Promise<() => void> {
  // The library reads its state synchronously, so it is loaded up front.
  let state = await store.load();
  let closed = false;
  const zones = new Map<string, Zone>();

  const roon = new RoonApi({
    extension_id: "local.raycast.roon-widget",
    display_name: "Raycast Roon Widget",
    display_version: "1.0.0",
    publisher: "local",
    email: "noreply@example.com",
    log_level: "none",
    get_persisted_state: () => state,
    set_persisted_state: (next: State) => {
      state = next;
      store.save(next);
    },
    core_paired: (core: any) => {
      clearTimeout(fallback);
      const { host, port } = core.moo.transport;
      if (state.address?.host !== host || state.address?.port !== port) {
        state = { ...state, address: { host, port } };
        store.save(state);
      }
      // Keyed by the class name, which the bundler may change, so it is not written out here.
      const transport = core.services[RoonApiTransport.name];
      const control = (zone: Zone, command: Control) =>
        new Promise<void>((resolve, reject) =>
          transport.control(zone.zone_id, command, (error: string | false) =>
            error ? reject(new Error(error)) : resolve(),
          ),
        );
      transport.subscribe_zones((response: string, data: any) => {
        if (closed || (response !== "Subscribed" && response !== "Changed")) return;
        if (response === "Subscribed") zones.clear();
        for (const id of data.zones_removed ?? []) zones.delete(id);
        for (const zone of [...(data.zones ?? []), ...(data.zones_added ?? []), ...(data.zones_changed ?? [])]) {
          zones.set(zone.zone_id, zone);
        }
        // Seek-only updates arrive every second and change nothing on the card.
        if (response === "Changed" && !data.zones_removed && !data.zones_added && !data.zones_changed) return;
        onChange({ zones: [...zones.values()], control });
      });
    },
    core_unpaired: () => {
      if (!closed) onChange(undefined);
    },
  });
  roon.init_services({ required_services: [RoonApiTransport] });

  // Discovery relies on a UDP packet that can get lost, with a retry only after 10 seconds,
  // so the last address is tried first.
  let direct: any;
  let fallback: NodeJS.Timeout | undefined;
  const discover = () => {
    if (closed || !direct) return;
    clearTimeout(fallback);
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
