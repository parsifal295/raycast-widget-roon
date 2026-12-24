export type Zone = {
  zone_id: string;
  display_name: string;
  state: "playing" | "paused" | "loading" | "stopped";
  now_playing?: {
    three_line: { line1: string; line2?: string; line3?: string };
  };
};

// A named zone is never swapped for another one, so controls cannot land in the wrong room.
export function pickZone(zones: Zone[], preferred?: string): Zone | undefined {
  const name = preferred?.trim().toLowerCase();
  if (name) return zones.find((zone) => zone.display_name.toLowerCase() === name);
  const active = zones.filter((zone) => zone.now_playing);
  return active.find((zone) => zone.state === "playing" || zone.state === "loading") ?? active[0];
}

// Classical titles often read "Work: Composer: Work: Movement", which pushes the movement off the card.
export function shortTitle(title: string): string {
  const parts = title.split(": ");
  const repeat = parts.map((part) => part.toLowerCase()).lastIndexOf(parts[0].toLowerCase());
  return parts.slice(repeat).join(": ");
}

// "Work: Movement" becomes two parts, so the card can tell them apart.
export function splitTitle(title: string): [string, string | undefined] {
  const [work, ...movement] = shortTitle(title).split(": ");
  return [work, movement.join(": ") || undefined];
}

export function emptyState(zones: Zone[] | undefined, preferred?: string): { title: string; subtitle?: string } {
  if (!zones) return { title: "Not connected to Roon", subtitle: "Press Enter to connect" };
  const name = preferred?.trim();
  if (name && !pickZone(zones, name)) {
    const names = zones.map((zone) => zone.display_name).join(", ");
    return { title: `Zone "${name}" not found`, subtitle: names ? `Available: ${names}` : "Roon has no zones right now" };
  }
  return { title: "Nothing playing", subtitle: name };
}

export type LastSeen = { zones: Zone[]; at: number };

const KEEP_MS = 5 * 60_000;

// How much longer the last known track may stand in for a lost connection.
export const remaining = (last: LastSeen | undefined, now: number) => (last ? Math.max(0, last.at + KEEP_MS - now) : 0);
