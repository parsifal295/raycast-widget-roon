import { Icon, Image } from "@raycast/api";
import type { BrowseItem, BrowseList } from "./browse";

export const ACTION_ICONS: Record<string, Icon> = {
  "Add Next": Icon.ArrowRightCircle,
  Queue: Icon.PlusCircle,
  Shuffle: Icon.Shuffle,
  "Start Radio": Icon.Livestream,
};

// Roon's names for its categories. Each icon stands for the category and for entries in it without a picture.
const CATEGORY_ICONS: Record<string, Icon> = {
  Library: Icon.Headphones,
  Artists: Icon.Microphone,
  Albums: Icon.Cd,
  Tracks: Icon.Music,
  Composers: Icon.Person,
  Compositions: Icon.Book,
  Works: Icon.Book,
  Genres: Icon.Hashtag,
  Tags: Icon.Tag,
  Playlists: Icon.BulletPoints,
  "My Live Radio": Icon.Livestream,
  Qobuz: Icon.Cloud,
  TIDAL: Icon.Cloud,
};
const PEOPLE = ["Artists", "Composers"];

export const cover = (
  source: string,
  fallback: Image.Fallback = Icon.Music,
  mask = Image.Mask.RoundedRectangle,
): Image => ({
  source,
  fallback,
  mask,
});

export function iconFor(
  item: BrowseItem,
  list: BrowseList | undefined,
  imageUrl: (key: string) => string,
): Image.ImageLike {
  const parent = list?.title ?? "";
  const category = CATEGORY_ICONS[parent];
  if (item.image_key) {
    return cover(imageUrl(item.image_key), category, PEOPLE.includes(parent) ? Image.Mask.Circle : undefined);
  }
  if (/^Play (Album|Artist|Composer|Playlist|Genre|Work)$/.test(item.title)) return Icon.Play;
  if (item.hint === "action") return ACTION_ICONS[item.title] ?? category ?? Icon.Play;
  // "Library" lists categories, so there the entry's own name says more.
  if (item.hint === "list")
    return CATEGORY_ICONS[item.title] ?? (parent === "Library" ? undefined : category) ?? Icon.Folder;
  // Roon sends no picture for the tracks of an album, only for the album itself.
  return list?.image_key ? cover(imageUrl(list.image_key)) : Icon.Music;
}
