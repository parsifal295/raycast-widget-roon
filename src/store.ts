import { LocalStorage } from "@raycast/api";
import type { Store } from "./roon";
import type { LastSeen } from "./view";

const KEY = "roon-state";
const LAST_KEY = "last-seen";

const read = async (key: string) => JSON.parse((await LocalStorage.getItem<string>(key)) ?? "null");

export const store: Store = {
  load: async () => (await read(KEY)) ?? {},
  save: (state) => void LocalStorage.setItem(KEY, JSON.stringify(state)),
};

export const loadLast = async (): Promise<LastSeen | undefined> => (await read(LAST_KEY)) ?? undefined;
export const saveLast = (last: LastSeen) => void LocalStorage.setItem(LAST_KEY, JSON.stringify(last));
