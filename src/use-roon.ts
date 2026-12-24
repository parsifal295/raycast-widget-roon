import { launchCommand, LaunchType } from "@raycast/api";
import { useEffect, useState } from "react";
import { connectRoon, type Control, type Roon } from "./roon";
import { loadLast, loadZone, saveLast, store, turn } from "./store";
import { emptyState, type LastSeen, pickZone, remaining } from "./view";

export const connect = () => launchCommand({ name: "connect", type: LaunchType.UserInitiated });

export function useRoon({ polite = false } = {}) {
  const [preferred, setPreferred] = useState<string>();
  const [roon, setRoon] = useState<Roon>();
  const [last, setLast] = useState<LastSeen>();
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let disconnect: (() => void) | undefined;
    let unmounted = false;
    let seen: LastSeen | undefined;
    const lost = (value: LastSeen | undefined) => {
      setLast(value);
      setRoon(undefined);
      setIsLoading(false);
    };
    // Raycast fails a run that is still loading after 30 seconds.
    const timeout = setTimeout(async () => {
      const saved = await loadLast();
      if (!seen && !unmounted) lost(saved);
    }, 8000);
    const start = async () => {
      setPreferred(await loadZone());
      return connectRoon({ store, turn, polite, onChange });
    };
    const onChange = (next: Roon | undefined) => {
      clearTimeout(timeout);
      if (!next) {
        seen = seen && { ...seen, at: Date.now() };
        if (seen) saveLast(seen);
        return lost(seen);
      }
      seen = { zones: next.zones, at: Date.now() };
      saveLast(seen);
      setRoon(next);
      setIsLoading(false);
    };
    start().then((stop) => (unmounted ? stop() : (disconnect = stop)));
    return () => {
      unmounted = true;
      clearTimeout(timeout);
      disconnect?.();
    };
  }, []);

  useEffect(() => {
    if (roon || !last) return;
    const timer = setTimeout(() => setLast(undefined), remaining(last, Date.now()));
    return () => clearTimeout(timer);
  }, [roon, last]);

  const zones = roon?.zones ?? (remaining(last, Date.now()) ? last?.zones : undefined);
  const zone = zones && pickZone(zones, preferred);
  const send = (command: Control) => () => roon!.control(zone!, command);

  return {
    roon,
    preferred,
    setPreferred,
    isConnected: !!roon,
    zone,
    isLoading,
    send,
    empty: emptyState(roon?.zones, preferred),
  };
}
