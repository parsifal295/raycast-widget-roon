import { environment, Icon, launchCommand, LaunchType, MenuBarExtra } from "@raycast/api";
import { setTimeout as delay } from "node:timers/promises";
import { useState } from "react";
import type { Control } from "./roon";
import { showFailure } from "./run";
import { connect, useRoon } from "./use-roon";
import { shortTitle } from "./view";

const MAX = 40;
const SETTLE = 2500;
const open = (name: string) => launchCommand({ name, type: LaunchType.UserInitiated });

export default function MenuBar() {
  const { zone, isConnected, isLoading, send, empty } = useRoon({
    polite: environment.launchType === LaunchType.Background,
  });
  const track = zone?.now_playing?.three_line;
  const title = track ? shortTitle(track.line1) : "";
  const isPlaying = zone?.state === "playing";
  const [isSending, setIsSending] = useState(false);
  // Raycast stops this command once nothing is loading, so it stays until Roon has reported the new track.
  const run = (command: Control) => async () => {
    setIsSending(true);
    try {
      await send(command)();
      await delay(SETTLE);
    } catch (error) {
      await showFailure(error);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <MenuBarExtra
      isLoading={isLoading || isSending}
      icon={!isConnected && !isLoading ? Icon.WifiDisabled : track && !isPlaying ? Icon.Pause : Icon.Music}
      title={title.length > MAX ? `${title.slice(0, MAX - 1)}…` : title}
      tooltip={title || empty.title}
    >
      {zone && track ? (
        <MenuBarExtra.Section title={zone.display_name}>
          <MenuBarExtra.Item title={title} />
          {track.line2 ? <MenuBarExtra.Item title={track.line2} /> : null}
          {track.line3 ? <MenuBarExtra.Item title={track.line3} /> : null}
        </MenuBarExtra.Section>
      ) : (
        <MenuBarExtra.Item title={empty.title} />
      )}
      {isConnected && zone ? (
        <MenuBarExtra.Section>
          <MenuBarExtra.Item
            title={isPlaying ? "Pause" : "Play"}
            icon={isPlaying ? Icon.Pause : Icon.Play}
            onAction={run("playpause")}
          />
          <MenuBarExtra.Item title="Next Track" icon={Icon.Forward} onAction={run("next")} />
          <MenuBarExtra.Item title="Previous Track" icon={Icon.Rewind} onAction={run("previous")} />
        </MenuBarExtra.Section>
      ) : null}
      <MenuBarExtra.Section>
        {isConnected ? (
          <>
            <MenuBarExtra.Item title="Now Playing" icon={Icon.Music} onAction={() => open("now-playing")} />
            <MenuBarExtra.Item title="Search Roon" icon={Icon.MagnifyingGlass} onAction={() => open("search")} />
            <MenuBarExtra.Item title="Show Queue" icon={Icon.BulletPoints} onAction={() => open("queue")} />
            <MenuBarExtra.Item title="Select Zone" icon={Icon.Speaker} onAction={() => open("select-zone")} />
          </>
        ) : (
          <MenuBarExtra.Item title="Connect to Roon" icon={Icon.Link} onAction={connect} />
        )}
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
