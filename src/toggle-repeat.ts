import { runOnZone } from "./run";
import { nextRepeat } from "./view";

const LABELS = { disabled: "Repeat Off", loop: "Repeat Queue", loop_one: "Repeat Track" };

export default () =>
  runOnZone(async (roon, zone) => {
    const loop = nextRepeat(zone.settings?.loop ?? "disabled");
    await roon.changeSettings(zone, { loop });
    return LABELS[loop];
  });
