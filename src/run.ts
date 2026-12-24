import { launchCommand, LaunchType, showHUD, showToast, Toast } from "@raycast/api";
import { connectRoon, type Roon } from "./roon";
import { loadZone, store, turn } from "./store";
import { pickZone, type Zone } from "./view";

export async function withRoon<T>(task: (roon: Roon) => Promise<T>): Promise<T> {
  let disconnect: (() => void) | undefined;
  let timeout: NodeJS.Timeout | undefined;
  try {
    const roon = await new Promise<Roon>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Not connected. Run Connect to Roon first.")), 8000);
      connectRoon({ store, turn, onChange: (next) => next && resolve(next) }).then(
        (stop) => (disconnect = stop),
        reject,
      );
    });
    return await task(roon);
  } finally {
    clearTimeout(timeout);
    disconnect?.();
  }
}

// Shows a change in the menu bar at once. Raycast refuses this while the menu bar player is turned off, which is fine.
export const refreshMenuBar = () =>
  launchCommand({ name: "menu-bar", type: LaunchType.Background }).catch(() => undefined);

// Runs a command on the current zone and reports the result it returns.
export async function runOnZone(task: (roon: Roon, zone: Zone) => Promise<string>) {
  try {
    const message = await withRoon(async (roon) => {
      const name = await loadZone();
      const zone = pickZone(roon.zones, name);
      if (!zone) throw new Error(name ? `Zone "${name}" not found` : "Nothing is playing");
      return task(roon, zone);
    });
    await showHUD(message);
    await refreshMenuBar();
  } catch (error) {
    await showFailure(error);
  }
}

export const showFailure = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return showToast({
    style: Toast.Style.Failure,
    title: "Roon",
    message,
    primaryAction: message.startsWith("Not connected")
      ? {
          title: "Connect to Roon",
          onAction: () => launchCommand({ name: "connect", type: LaunchType.UserInitiated }),
        }
      : undefined,
  });
};
