/** A ticket as the dependency rule sees it: queue position plus the paths it touches. */
export type DependencyTicket = {
  key: string;
  queuePriority: number | undefined;
  firstEventId: number | undefined;
  expectedPaths: readonly string[];
  changedPaths: readonly string[];
};

export type Blocker = { blocker: string; sharedPaths: string[] };

const FOLDER_SUFFIX = "/";

const isFolder = (path: string) => path.endsWith(FOLDER_SUFFIX);
const isUsable = (path: string) => path.length > FOLDER_SUFFIX.length || !isFolder(path);

/**
 * Two entries overlap when equal, or when one is a folder (ending in `/`) that
 * contains the other. A bare `/` matches nothing.
 */
export function pathsOverlap(a: string, b: string): boolean {
  if (!isUsable(a) || !isUsable(b)) return false;
  if (a === b) return true;
  return (isFolder(a) && b.startsWith(a)) || (isFolder(b) && a.startsWith(b));
}

// Plan paths come from hand or agent output, so `./src/a.ts` and `/src/a.ts`
// name the same file.
export const normalisePath = (path: string) => path.trim().replace(/^(\.\/|\/)+/, "");

const pathsOf = (t: DependencyTicket) =>
  [...new Set([...t.expectedPaths, ...t.changedPaths].map(normalisePath))].filter(
    (path) => path.length > 0,
  );

// The longer entry is the more specific one when a folder meets a path inside it.
const moreSpecific = (a: string, b: string) => (a.length >= b.length ? a : b);

function sharedPaths(a: readonly string[], b: readonly string[]): string[] {
  const shared = new Set<string>();
  for (const x of a) for (const y of b) if (pathsOverlap(x, y)) shared.add(moreSpecific(x, y));
  return [...shared];
}

// Undefined sorts after every defined value.
const compareDefinedFirst = (a: number | undefined, b: number | undefined) =>
  a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a - b;

function compareQueueOrder(a: DependencyTicket, b: DependencyTicket): number {
  return (
    compareDefinedFirst(a.queuePriority, b.queuePriority) ||
    compareDefinedFirst(a.firstEventId, b.firstEventId) ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
}

/** Whether the operator released `key` for one waiter. Each waiter has its own list. */
export const isReleased = (key: string, released: readonly string[]) => released.includes(key);

/**
 * Older active peers that share paths with `self` and are not released.
 * Ordering is total, so two tickets never block each other.
 */
export function blockersFor(
  self: DependencyTicket,
  peers: readonly DependencyTicket[],
  released: readonly string[],
): Blocker[] {
  const own = pathsOf(self);
  return peers.flatMap((peer) => {
    if (peer.key === self.key || isReleased(peer.key, released)) return [];
    if (compareQueueOrder(peer, self) >= 0) return [];
    const shared = sharedPaths(own, pathsOf(peer));
    return shared.length ? [{ blocker: peer.key, sharedPaths: shared }] : [];
  });
}
