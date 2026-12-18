/**
 * Single-writer guard for one saved world. Only the page that holds the lock may start
 * the game; any other page of the same origin stays blocked and never touches the save.
 *
 * Web Locks are used when available (secure contexts such as https or localhost). Plain
 * http on a LAN address has no `navigator.locks`, so pages then negotiate over a
 * BroadcastChannel: the current owner answers probes, and simultaneous starters keep
 * the lowest random id. A channel never sees messages posted before it was opened, so a
 * starter answers each newer probe with its own id.
 */

export interface WorldLock {
  readonly acquired: boolean;
  /** Gives the world back. Closing the page releases it as well. */
  release(): void;
}

interface LockRequester {
  request(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<void> | undefined,
  ): Promise<unknown>;
}

export interface WorldLockEnv {
  locks?: LockRequester;
  channel?: (name: string) => BroadcastChannel;
  /** How long a BroadcastChannel starter waits for an owner or a competing starter. */
  probeMs?: number;
}

const APP = 'webcraft-world-lock';
const PROBE_MS = 300;

function browserEnv(): WorldLockEnv {
  const nav = globalThis.navigator as (Navigator & { locks?: LockRequester }) | undefined;
  return {
    locks: nav?.locks,
    channel: typeof BroadcastChannel === 'function' ? name => new BroadcastChannel(name) : undefined,
  };
}

const blocked: WorldLock = { acquired: false, release() {} };

export function worldLockName(worldId: string): string {
  return `webcraft:world:${worldId}`;
}

export function acquireWorldLock(worldId: string, env: WorldLockEnv = browserEnv()): Promise<WorldLock> {
  const name = worldLockName(worldId);
  if (env.locks) return viaLocks(env.locks, name);
  if (env.channel) return viaChannel(env.channel(name), env.probeMs ?? PROBE_MS);
  return Promise.resolve({ acquired: true, release() {} });
}

function viaLocks(locks: LockRequester, name: string): Promise<WorldLock> {
  return new Promise((resolve, reject) => {
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    locks.request(name, { ifAvailable: true }, lock => {
      if (!lock) {
        resolve(blocked);
        return undefined;
      }
      resolve({ acquired: true, release });
      return held;
    }).catch(reject);
  });
}

interface LockMessage {
  app: typeof APP;
  type: 'probe' | 'contend' | 'owner';
  id?: number;
}

function viaChannel(channel: BroadcastChannel, probeMs: number): Promise<WorldLock> {
  const id = Math.random();
  let state: 'probing' | 'owner' | 'blocked' = 'probing';
  let beaten = false;
  const post = (message: Omit<LockMessage, 'app'>) => channel.postMessage({ app: APP, ...message });
  channel.onmessage = ({ data }: MessageEvent<LockMessage>) => {
    if (data?.app !== APP) return;
    if (data.type === 'owner') {
      if (state === 'probing') beaten = true;
    } else if (state === 'owner') {
      if (data.type === 'probe') post({ type: 'owner' });
    } else if (state === 'probing' && typeof data.id === 'number') {
      if (data.id < id) beaten = true;
      else if (data.type === 'probe') post({ type: 'contend', id });
    }
  };
  post({ type: 'probe', id });
  return new Promise(resolve => {
    setTimeout(() => {
      if (beaten) {
        state = 'blocked';
        channel.close();
        resolve(blocked);
        return;
      }
      state = 'owner';
      resolve({ acquired: true, release: () => channel.close() });
    }, probeMs);
  });
}
