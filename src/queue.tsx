import { Action, ActionPanel, Icon, List } from "@raycast/api";
import { useEffect, useState } from "react";
import { NotConnected } from "./components/not-connected";
import { showFailure } from "./run";
import { useRoon } from "./use-roon";
import { formatTime, type QueueItem } from "./view";

export default function Queue() {
  const { roon, zone, isConnected, isLoading, empty } = useRoon();
  const [queue, setQueue] = useState<QueueItem[]>();
  const zoneId = zone?.zone_id;

  useEffect(() => {
    setQueue(undefined);
    if (roon && zoneId) return roon.watchQueue(zoneId, setQueue);
  }, [isConnected, zoneId]);

  return (
    <List isLoading={isLoading || (!!roon && !!zone && !queue)} navigationTitle={zone?.display_name}>
      {!roon && !isLoading ? <NotConnected /> : <List.EmptyView icon={Icon.Music} title={empty.title} />}
      {roon &&
        zone &&
        queue?.map((item, index) => (
          <List.Item
            key={item.queue_item_id}
            title={item.three_line.line1}
            subtitle={item.three_line.line2}
            icon={item.image_key ? roon.imageUrl(item.image_key) : Icon.Music}
            accessories={[
              ...(index === 0 ? [{ icon: Icon.SpeakerOn, tooltip: "Current" }] : []),
              ...(item.length ? [{ text: formatTime(item.length) }] : []),
            ]}
            actions={
              <ActionPanel>
                <Action
                  title="Play from Here"
                  icon={Icon.Play}
                  onAction={() => roon.playFromHere(zone, item).catch(showFailure)}
                />
              </ActionPanel>
            }
          />
        ))}
    </List>
  );
}
