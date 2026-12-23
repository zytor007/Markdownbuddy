import { createStore } from 'zustand/vanilla';
import type { Offer, Progress, updateApi } from '../ipc/index.ts';

export const UPDATE_DELAY = 30_000;
export const UPDATE_DAY = 86_400_000;
const AUTO = 'markdownbuddy.updates.auto';
const LAST = 'markdownbuddy.updates.lastAttempt';

const faultCodes = [
  'network', 'timeout', 'proxy', 'manifest', 'signature', 'version', 'downgrade',
  'unsupported', 'architecture', 'missing', 'install', 'cancelled',
] as const;
export type UpdateFault = (typeof faultCodes)[number] | 'offline' | 'restart' | 'notes' | 'unavailable';

type Phase = 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready'
  | 'installing' | 'installed' | 'restarting' | 'error';

export interface UpdateState {
  auto: boolean;
  persistent: boolean;
  last: number;
  phase: Phase;
  offer: Offer | null;
  progress: Progress;
  error: UpdateFault | null;
  banner: boolean;
}

export function canCheck(phase: Phase) {
  return ['idle', 'none', 'error', 'available'].includes(phase);
}

export function lastAttempt(value: string | null, now: number): number {
  const time = Number(value);
  return Number.isSafeInteger(time) && time > 0 && time <= now ? time : 0;
}

// One controller per application, independent of settings and language changes.
export function createUpdater(api: typeof updateApi, blocked: () => boolean) {
  const state = createStore<UpdateState>(() => ({
    auto: true, persistent: true, last: 0, phase: 'idle', offer: null,
    progress: { bytes: 0, total: null }, error: null, banner: false,
  }));
  const { getState: get, setState: set } = state;
  let timer: number | undefined;
  let startAt = 0;
  let active = false;
  let generation = 0;
  let downloaded: number | null = null;

  function release(id?: number | null) {
    if (id != null) void api.close(id).catch(() => {});
  }

  function readPreferences() {
    try {
      set({ auto: localStorage.getItem(AUTO) !== '0', last: lastAttempt(localStorage.getItem(LAST), Date.now()) });
    } catch {
      set({ persistent: false, auto: false });
    }
  }

  function persist(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
      set({ persistent: true });
      return true;
    } catch {
      // Never start an automatic request without a durable cooldown.
      set({ persistent: false, auto: false });
      return false;
    }
  }

  function due() {
    const { last } = get();
    return Math.max(startAt, last ? last + UPDATE_DAY : 0);
  }

  function schedule() {
    window.clearTimeout(timer);
    const { auto, persistent, phase } = get();
    if (!active || !auto || !persistent || !canCheck(phase)) return;
    const delay = due() - Date.now();
    if (delay <= 0 && !navigator.onLine) {
      if (!get().offer) set({ phase: 'error', error: 'offline' });
      return; // online wakes this schedule, without spending a request.
    }
    timer = window.setTimeout(() => void check(true), Math.min(UPDATE_DAY, Math.max(0, delay)));
  }

  function setAuto(auto: boolean) {
    if (persist(AUTO, auto ? '1' : '0')) set({ auto });
    schedule();
  }

  function start() {
    active = true;
    startAt = Date.now() + UPDATE_DELAY;
    readPreferences();
    schedule();
    const refresh = (event: StorageEvent) => {
      if (event.key === AUTO || event.key === LAST || event.key === null) {
        readPreferences();
        schedule();
      }
    };
    window.addEventListener('storage', refresh);
    window.addEventListener('online', schedule);
    return () => {
      active = false;
      generation++;
      window.clearTimeout(timer);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('online', schedule);
      release(downloaded);
      if (!['installing', 'installed', 'restarting'].includes(get().phase)) release(get().offer?.rid);
      downloaded = null;
      set({ phase: 'idle', offer: null, banner: false, error: null });
    };
  }

  function failed(reason: unknown, fallback: 'network' | 'install') {
    const error = faultCodes.find(code => code === reason) ?? fallback;
    set({ phase: 'error', offer: null, banner: false, error: !navigator.onLine && error === 'network' ? 'offline' : error });
    schedule();
  }

  async function check(automatic = false) {
    if (!active) {
      if (!automatic) set({ phase: 'error', error: 'unavailable' });
      return;
    }
    // Claim a slot before awaiting IPC. Web Locks serialise the read/write
    // across other windows sharing this WebView profile, when supported.
    function claim() {
      if (!active || !canCheck(get().phase)) return false;
      if (automatic) {
        readPreferences();
        if (!get().auto || !get().persistent || due() > Date.now()) {
          schedule();
          return false;
        }
      }
      if (!navigator.onLine) {
        set({ error: 'offline', phase: get().offer ? 'available' : 'error' });
        schedule();
        return false;
      }
      const last = Date.now();
      if (!persist(LAST, String(last)) && automatic) return false;
      window.clearTimeout(timer);
      release(get().offer?.rid);
      set({ last, phase: 'checking', offer: null, error: null, banner: false });
      return true;
    }
    const token = generation;
    if (automatic && navigator.locks) {
      if (!await navigator.locks.request(LAST, claim).catch(() => {
        set({ auto: false, persistent: false });
        return false;
      })) return;
    } else if (!claim()) return;
    if (token !== generation) return;
    try {
      const offer = await api.check();
      if (token !== generation || (automatic && !get().auto)) {
        release(offer?.rid);
        if (token === generation) set({ phase: 'idle' });
      } else {
        set({ phase: offer ? 'available' : 'none', offer, banner: !!offer });
      }
    } catch (reason) {
      if (token === generation) {
        if (automatic && !get().auto) set({ phase: 'idle' });
        else failed(reason, 'network');
      }
    }
    schedule();
  }

  async function download() {
    const { offer, phase } = get();
    if (!offer || phase !== 'available' || blocked()) return;
    if (!navigator.onLine) return set({ error: 'offline' });
    const token = generation;
    set({ phase: 'downloading', progress: { bytes: 0, total: null }, error: null, banner: true });
    window.clearTimeout(timer);
    try {
      const id = await api.download(offer.rid, progress => {
        if (token === generation && get().phase === 'downloading') set({ progress });
      });
      if (token !== generation) return release(id);
      downloaded = id;
      set({ phase: 'ready' });
    } catch (reason) {
      if (token === generation) {
        release(offer.rid);
        failed(reason, 'network');
      }
    }
  }

  function cancel() {
    if (get().phase !== 'ready') return;
    release(downloaded);
    downloaded = null;
    set({ phase: 'available', error: 'cancelled', banner: false });
    schedule();
  }

  async function install() {
    const { phase, offer } = get();
    if (phase !== 'ready' || !offer || downloaded === null || blocked()) return;
    const id = downloaded;
    downloaded = null; // Native install consumes this handle, even on failure.
    const token = generation;
    set({ phase: 'installing', error: null, banner: true });
    try {
      await api.install(id);
      if (token === generation) set({ phase: 'installed' });
    } catch (reason) {
      if (token === generation) failed(reason, 'install');
    } finally {
      release(offer.rid);
    }
  }

  async function restart() {
    if (get().phase !== 'installed' || blocked()) return;
    const token = generation;
    set({ phase: 'restarting', error: null });
    try {
      await api.restart();
    } catch {
      if (token === generation) set({ phase: 'installed', error: 'restart' });
    }
  }

  async function notes() {
    const { offer } = get();
    if (!offer) return;
    try {
      await api.notes(offer.version);
    } catch {
      if (get().offer === offer) set({ error: 'notes' });
    }
  }

  return { state, start, check, setAuto, download, cancel, install, restart, notes, dismiss: () => set({ banner: false }) };
}
