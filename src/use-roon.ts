import { getPreferenceValues, launchCommand, LaunchType } from "@raycast/api";
import { useEffect, useState } from "react";
import { connectRoon, type Control, type Snapshot } from "./roon";
import { loadLast, saveLast, store } from "./store";
import { emptyState, type LastSeen, pickZone, remaining } from "./view";

export const connect = () => launchCommand({ name: "connect", type: LaunchType.UserInitiated });

export function useRoon() {
  const { zone: preferred } = getPreferenceValues<{ zone?: string }>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [last, setLast] = useState<LastSeen>();
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let disconnect: (() => void) | undefined;
    let unmounted = false;
    let seen: LastSeen | undefined;
    const lost = (value: LastSeen | undefined) => {
      setLast(value);
      setSnapshot(undefined);
      setIsLoading(false);
    };
    // Raycast fails a run that is still loading after 30 seconds.
    const timeout = setTimeout(async () => {
      const saved = await loadLast();
      if (!seen && !unmounted) lost(saved);
    }, 8000);
    connectRoon(store, (next) => {
      clearTimeout(timeout);
      if (!next) {
        seen = seen && { ...seen, at: Date.now() };
        if (seen) saveLast(seen);
        return lost(seen);
      }
      seen = { zones: next.zones, at: Date.now() };
      saveLast(seen);
      setSnapshot(next);
      setIsLoading(false);
    }).then((stop) => (unmounted ? stop() : (disconnect = stop)));
    return () => {
      unmounted = true;
      clearTimeout(timeout);
      disconnect?.();
    };
  }, []);

  useEffect(() => {
    if (snapshot || !last) return;
    const timer = setTimeout(() => setLast(undefined), remaining(last, Date.now()));
    return () => clearTimeout(timer);
  }, [snapshot, last]);

  const zones = snapshot?.zones ?? (remaining(last, Date.now()) ? last?.zones : undefined);
  const zone = zones && pickZone(zones, preferred);
  const send = (command: Control) => () => snapshot!.control(zone!, command);

  return { isConnected: !!snapshot, zone, isLoading, send, empty: emptyState(snapshot?.zones, preferred) };
}
