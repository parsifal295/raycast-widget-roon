import { runOnZone } from "./run";
import type { Zone } from "./view";

export function adjustable(zone: Zone) {
  const outputs = (zone.outputs ?? []).filter((output) => output.volume);
  if (!outputs.length) throw new Error(`${zone.display_name} has a fixed volume`);
  return outputs;
}

export const stepVolume = (steps: number, message: string) =>
  runOnZone(async (roon, zone) => {
    await Promise.all(adjustable(zone).map((output) => roon.stepVolume(output, steps)));
    return message;
  });
