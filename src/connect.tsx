import { showHUD, showToast, Toast } from "@raycast/api";
import { connectRoon } from "./roon";
import { store, turn } from "./store";

// Roon only lists an extension for approval while it is connected. A widget is stopped seconds after
// Raycast hides, so this command stays connected while you switch to Roon and enable it.
export default async function Connect() {
  const toast = await showToast({
    style: Toast.Style.Animated,
    title: "Waiting for Roon",
    message: "Roon Settings > Extensions > Enable",
  });
  const connected = await new Promise<boolean>((resolve) => {
    let disconnect: (() => void) | undefined;
    const finish = (result: boolean) => {
      clearTimeout(timeout);
      // Let the token reach LocalStorage before the command exits.
      setTimeout(() => {
        disconnect?.();
        resolve(result);
      }, 500);
    };
    const timeout = setTimeout(() => finish(false), 180_000);
    connectRoon({ store, turn, onChange: (roon) => roon && finish(true) }).then((stop) => (disconnect = stop));
  });
  await toast.hide();
  await showHUD(connected ? "Connected to Roon" : "Roon did not respond. Run Connect to Roon again.");
}
