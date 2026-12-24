# Roon Widget for Raycast

**English** | [한국어](README.ko.md)

A widget that shows **what Roon is playing** on the Raycast root search, and lets you control it.

It is designed for classical music, where titles and artists are long. There is no cover art or progress bar, so the text gets the whole card.

![The Roon widget on the Raycast root search, paused, showing title, artists and album on three lines](media/widget.png)

## What it does

### Display

| Line | Content |
|---|---|
| 1 | Play/pause icon, work or track title, and the movement in gray |
| 2 | Artists (performers, orchestra, composer), in gray |
| 3 | Album, in gray |

- Text wider than the card is cut off with `…`.
- A title that repeats the work name, such as `Work: Composer: Work: Movement`, is shortened to the work and the movement, so the movement stays visible.
- The card follows track changes. While Raycast is closed, it refreshes every minute.
- If the connection drops, the last track stays for up to 5 minutes with a disconnected icon. After that it shows `Not connected to Roon`.
- It shows `Nothing playing` when nothing is playing.

### Controls

| Action | How |
|---|---|
| Play/pause | Click the card or press `Enter` |
| Previous track | `⌥←` |
| Next track | `⌥→` |

### Which zone is shown

With the `Zone` setting empty, the widget picks a zone that is playing, or else the first zone with a track loaded.
With a name in `Zone`, only that zone is shown. It never falls back to another zone, so you cannot control music in another room by mistake.
If the name matches no zone, the card says so and lists the available zones.

## Installation

Requirements:

- macOS and a Raycast version with widget support (tested on 2.18.1)
- A Roon Server running on the same network
- Node.js 22 or later

```sh
npm install
npm run dev
```

`npm run dev` adds the extension to Raycast. It stays there after you stop the command.

## First run: authorize in Roon

After installing, authorize the widget once so it can control your Roon Server.

1. Run the `Connect to Roon` command in Raycast. A `Waiting for Roon` message appears, and it waits for 3 minutes.
2. Meanwhile, in Roon, open **the gear icon (Settings) > Extensions**.
3. Under **Discovered Roon extensions**, click **Enable** next to `Raycast Roon Widget`.

   ![The Extensions page in Roon settings, with an Enable button next to Raycast Roon Widget](media/roon-enable.png)

4. When Raycast shows `Connected to Roon`, you are done.
5. Add the `Roon` widget in Raycast's `Manage Widgets` and make it as wide as it goes.

### If it is not listed

- `No extensions discovered` means `Connect to Roon` is not running. Run it again and check.
- The Mac running Raycast and the Roon Server must be on the same network.
- To revoke the authorization, remove it under **Authorizations > View** on the same page.

Raycast stops a widget a few seconds after it closes, so a separate command stays connected while you switch to Roon to approve it.
The authorization token is saved in Raycast's LocalStorage.

## Structure

| File | Role |
|---|---|
| `src/widgets/now-playing.tsx` | Widget view and shortcuts |
| `src/connect.tsx` | Command for the first authorization |
| `src/use-roon.ts` | Connection state for the widget |
| `src/roon.ts` | Server discovery, connection, zone subscription, playback control |
| `src/view.ts` | Zone selection and title shortening |
| `src/store.ts` | Saves the authorization token |

Communication with Roon uses Roon Labs' [node-roon-api](https://github.com/RoonLabs/node-roon-api) and
[node-roon-api-transport](https://github.com/RoonLabs/node-roon-api-transport).

## Development

```sh
npm test       # type check and tests
npm run build  # build
```

The tests run a fake Roon Server to check authorization, track changes and playback control. No real Roon Server is needed.

## Limitations

- Raycast widgets use fixed templates, so fonts, line count and icon size cannot be changed.
- The template with large cover art limits text to 40% of the card width, so it is not used.
- The next track is not shown. Roon can report a multi-movement work as a single queue entry, which hides the next movement.
