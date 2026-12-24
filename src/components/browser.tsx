import { Action, ActionPanel, Icon, type Keyboard, List, showToast, Toast } from "@raycast/api";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type BrowseApi,
  type BrowseItem,
  type BrowseList,
  BrowseSession,
  filterItems,
  type Hierarchy,
  PAGE,
  playlistCovers,
  itemId,
} from "../browse";
import { findCovers, type LibraryPictures, libraryPictures } from "../covers";
import { ACTION_ICONS, iconFor, isService } from "../icons";
import type { Roon } from "../roon";
import { showFailure } from "../run";
import { useRoon } from "../use-roon";
import { targetZone, type Zone } from "../view";
import { NotConnected } from "./not-connected";

type Shared = {
  api: BrowseApi;
  session: BrowseSession;
  imageUrl: Roon["imageUrl"];
  library: () => Promise<LibraryPictures>;
  zoneName: () => string | undefined;
};
type Connected = { shared: Shared; isOffline: boolean };
type Level = { list?: BrowseList; items: BrowseItem[] };

// Roon's own names for what can be done with music besides playing it now.
const MORE_ACTIONS: { name: string; title: string; done: string; key: Keyboard.KeyEquivalent }[] = [
  { name: "Add Next", title: "Play Next", done: "Plays next", key: "n" },
  { name: "Queue", title: "Add to Queue", done: "Added to the queue", key: "a" },
  { name: "Start Radio", title: "Start Radio", done: "Started radio", key: "r" },
];

type Empty = { title: string; description: string };
type BrowserProps = { hierarchy: Hierarchy; placeholder: string; initialText?: string; empty?: Empty };

export function Browser({ hierarchy, placeholder, initialText, empty }: BrowserProps) {
  const { roon, preferred, isLoading } = useRoon();
  const zone = useRef<Zone | undefined>(undefined);
  zone.current = roon && targetZone(roon.zones, preferred);

  const connected = useRef(false);
  connected.current ||= !!roon;
  const wasConnected = connected.current;

  const shared = useMemo<Shared | undefined>(
    () => {
      if (!roon) return undefined;
      let library: Promise<LibraryPictures> | undefined;
      return {
        api: roon,
        session: new BrowseSession(roon, hierarchy, () => zone.current?.zone_id),
        imageUrl: roon.imageUrl,
        // Loaded once, and only when a list needs it.
        library: () => (library ??= libraryPictures(roon)),
        zoneName: () => zone.current?.display_name,
      };
    },
    // `roon` changes with every zone update, but its functions stay valid, so the browsing position is kept.
    [wasConnected, hierarchy],
  );

  // The list is there before the connection, so that text typed right away is not lost.
  const isOffline = !shared && !isLoading;
  return hierarchy === "search" ? (
    <Search shared={shared} isOffline={isOffline} placeholder={placeholder} initialText={initialText} />
  ) : (
    <LevelView
      shared={shared}
      isOffline={isOffline}
      placeholder={placeholder}
      empty={empty}
      load={({ session }) => session.root()}
    />
  );
}

// Roon takes seconds for each search, so it only gets the text once typing pauses.
const TYPING_PAUSE = 350;

function Search({ initialText = "", ...props }: Omit<BrowserProps, "hierarchy"> & Partial<Connected>) {
  const [text, setText] = useState(initialText);
  const [query, setQuery] = useState(initialText.trim());
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), TYPING_PAUSE);
    return () => clearTimeout(timer);
  }, [text]);

  return (
    <LevelView
      {...props}
      query={query}
      isTyping={text.trim() !== query}
      onQuery={setText}
      load={async ({ session }, isStale) => (query ? session.root(query, isStale) : { items: [] })}
    />
  );
}

function LevelView(props: {
  shared?: Shared;
  isOffline?: boolean;
  isTyping?: boolean;
  placeholder?: string;
  title?: string;
  inService?: boolean;
  empty?: Empty;
  query?: string;
  onQuery?: (text: string) => void;
  load: (shared: Shared, isStale: () => boolean) => Promise<Level>;
}) {
  const { shared, isOffline, isTyping, placeholder = "Filter", title, inService, empty, query, onQuery, load } = props;
  const [level, setLevel] = useState<Level>({ items: [] });
  const [isLoading, setIsLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [visible, setVisible] = useState(PAGE);
  const failedFilter = useRef<string>(undefined);

  useEffect(() => {
    if (!shared) return;
    let stale = false;
    setIsLoading(true);
    load(shared, () => stale)
      .then(
        (next) => {
          if (!stale) setLevel(next);
        },
        (error) => {
          if (!stale) showFailure(error);
        },
      )
      .finally(() => {
        if (!stale) setIsLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [shared, query]);

  const { list, items } = level;
  const [covers, setCovers] = useState(new Map<string, string>());
  const hasPlaylists = !inService && list?.title.toLowerCase() === "playlists";
  useEffect(() => {
    if (!shared || !hasPlaylists) return;
    let stale = false;
    // Without covers the list still works, so a failure is not reported.
    playlistCovers(
      shared.api,
      (next) => {
        if (!stale) setCovers(next);
      },
      () => stale,
    ).catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [shared, hasPlaylists]);
  // Goes up when the user comes back to this list, to look for the covers still missing.
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    if (!shared || !list || hasPlaylists) return;
    let stale = false;
    findCovers(
      shared.api,
      shared.session,
      { list, items: items.filter((item) => !covers.has(itemId(item))) },
      shared.library,
      (next) => {
        if (!stale) setCovers((current) => new Map([...current, ...next]));
      },
      () => stale,
    ).catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [shared, items, hasPlaylists, returns]);
  const isComplete = !list || items.length >= list.count;
  const extend = async (fetch: (list: BrowseList) => Promise<BrowseItem[]>) => {
    if (!list || isComplete || isLoading) return;
    setIsLoading(true);
    try {
      const more = await fetch(list);
      setLevel((current) => (current.list === list ? { list, items: [...current.items, ...more] } : current));
    } catch (error) {
      failedFilter.current = filter;
      await showFailure(error);
    } finally {
      setIsLoading(false);
    }
  };

  // A filter over the loaded part alone would miss everything further down, so filtering loads the whole list.
  useEffect(() => {
    // After a failure, the next change of the text tries again.
    if (filter.trim() && filter !== failedFilter.current)
      extend((current) => shared!.session.rest(current, items.length));
  }, [filter, isLoading]);

  const loadMore = () => {
    setVisible(visible + PAGE);
    if (!filter.trim()) extend((current) => shared!.session.more(current.level, items.length));
  };

  const play = async (item: BrowseItem, wanted?: string, done?: string) => {
    const zoneName = shared!.zoneName();
    if (!zoneName) return showFailure("Choose a zone with Select Zone first");
    const toast = await showToast({ style: Toast.Style.Animated, title: item.title });
    try {
      const action = await shared!.session.play(item, list!.level, wanted);
      toast.style = Toast.Style.Success;
      toast.message = `${done ?? action} in ${zoneName}`;
    } catch (error) {
      await showFailure(error);
    }
  };

  const actionsFor = (item: BrowseItem) => {
    const isAction = item.hint === "action";
    const playNow = (
      <Action key="play" title={isAction ? item.title : "Play Now"} icon={Icon.Play} onAction={() => play(item)} />
    );
    const open = (
      <Action.Push
        key="open"
        title={item.hint === "action_list" ? "Show Options" : "Open"}
        icon={item.hint === "action_list" ? Icon.CircleEllipsis : Icon.ArrowRight}
        onPop={() => setReturns((count) => count + 1)}
        target={
          <LevelView
            shared={shared}
            title={item.title}
            inService={inService || isService(item)}
            load={({ session }) => session.open(item, list!.level)}
          />
        }
      />
    );
    if (isAction) return playNow;
    // Categories such as Albums have no picture and nothing to queue.
    const more =
      item.hint === "action_list" || item.image_key ? (
        <ActionPanel.Section key="more">
          {MORE_ACTIONS.map(({ name, title, done, key }) => (
            <Action
              key={name}
              title={title}
              icon={ACTION_ICONS[name]}
              shortcut={{ modifiers: ["cmd", "shift"], key }}
              onAction={() => play(item, name, done)}
            />
          ))}
        </ActionPanel.Section>
      ) : null;
    return item.hint === "action_list" ? [playNow, open, more] : [open, playNow, more];
  };

  // Search has its own command, so entries that ask for text are left out.
  const found = filterItems(
    items.filter((item) => item.item_key && item.hint !== "header" && !item.input_prompt),
    filter,
  );
  const shown = found.slice(0, visible);
  const isEmpty = !!list && !items.length && !isLoading;
  const hasNoAlbums = list?.subtitle === "0 Albums";
  return (
    <List
      isLoading={!isOffline && (isLoading || isTyping)}
      navigationTitle={title}
      searchBarPlaceholder={placeholder}
      filtering={false}
      onSearchTextChange={
        onQuery ??
        ((text) => {
          setFilter(text);
          setVisible(PAGE);
        })
      }
      throttle={!!onQuery}
      pagination={{
        pageSize: PAGE,
        hasMore: visible < found.length || (!filter.trim() && !isComplete),
        onLoadMore: loadMore,
      }}
    >
      {shown.map((item, index) => (
        <List.Item
          key={`${item.item_key}-${index}`}
          title={item.title}
          subtitle={item.subtitle ?? undefined}
          accessories={hasNoAlbums ? [{ text: "No albums in your library" }] : undefined}
          icon={iconFor(
            { ...item, image_key: item.image_key ?? covers.get(itemId(item)) },
            list,
            shared!.imageUrl,
            inService,
          )}
          actions={item.item_key ? <ActionPanel>{actionsFor(item)}</ActionPanel> : undefined}
        />
      ))}
      {isOffline ? (
        <NotConnected />
      ) : (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title={
            onQuery && !query && !isTyping
              ? "Search Roon"
              : isLoading || isTyping
                ? onQuery
                  ? "Searching"
                  : "Loading"
                : isEmpty && empty
                  ? empty.title
                  : "Nothing Found"
          }
          description={isEmpty ? empty?.description : undefined}
        />
      )}
    </List>
  );
}
