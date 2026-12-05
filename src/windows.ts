/**
 * Coordination between the Tabby windows of one device. Every window loads the plugin, so without it each would run
 * its own engine against the same config and state. Built on the localStorage the windows share, whose writes reach
 * the other windows as `storage` events.
 */

export interface SharedStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const LEASE_KEY = 'tabby-config-roam:leader'
const REQUEST_PREFIX = 'tabby-config-roam:request:'
const RESPONSE_PREFIX = 'tabby-config-roam:response:'
export const VIEW_KEY = 'tabby-config-roam:view'
export const BEAT_MS = 3_000
const LEASE_MS = 10_000
const REQUEST_TIMEOUT_MS = 120_000

interface Lease {
  id: string
  until: number
}

/**
 * Elects the one window that runs roaming. The leader renews a lease every beat; another window claims a lease that is
 * missing or expired, and leads only once its claim has survived a whole beat, so windows claiming at the same moment
 * settle on one of them.
 */
export class LeaderLease {
  isLeader = false
  private claimed = false

  constructor(
    private storage: SharedStorage,
    readonly id: string,
    private onChange: (leader: boolean) => void,
    private now: () => number = Date.now,
  ) {}

  /** Call every beat. */
  tick(): void {
    const lease = this.read()
    const mine = lease?.id === this.id
    if (mine || !lease || lease.until < this.now()) {
      this.storage.setItem(LEASE_KEY, JSON.stringify({ id: this.id, until: this.now() + LEASE_MS }))
      if (mine && this.claimed && !this.isLeader) this.set(true)
      this.claimed = true
    } else {
      this.claimed = false
      if (this.isLeader) this.set(false)
    }
  }

  /**
   * Whether this window may still write as the leader right now. A window blocked for longer than the lease (a confirm
   * dialog) has not ticked: it still leads unless another window has claimed the lease meanwhile, and renews it if so.
   */
  holds(): boolean {
    const lease = this.read()
    if (!this.isLeader || lease?.id !== this.id) return false
    if (lease.until < this.now()) this.storage.setItem(LEASE_KEY, JSON.stringify({ id: this.id, until: this.now() + LEASE_MS }))
    return true
  }

  /** Hands the lease over at once, e.g. when the window closes. */
  release(): void {
    if (this.read()?.id === this.id) this.storage.removeItem(LEASE_KEY)
    this.claimed = false
    if (this.isLeader) this.set(false)
  }

  private read(): Lease | null {
    try {
      return JSON.parse(this.storage.getItem(LEASE_KEY) ?? 'null')
    } catch {
      return null
    }
  }

  private set(leader: boolean): void {
    this.isLeader = leader
    this.onChange(leader)
  }
}

export interface WindowRequest {
  id: string
  action: string
  arg?: string
}

/** Requests from other windows to the leader, and its answers. Each lives under its own key until read. */
export class WindowBus {
  private waiting = new Map<string, { resolve: () => void; reject: (e: Error) => void; timer: any }>()

  constructor(private storage: SharedStorage, private newId: () => string) {}

  /** From a window that does not lead: asks the leader to run `action` and settles with its outcome. */
  send(action: string, arg?: string): Promise<void> {
    const id = this.newId()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        this.storage.removeItem(REQUEST_PREFIX + id)
        reject(new Error('The Tabby window that roams did not answer; try again in a few seconds.'))
      }, REQUEST_TIMEOUT_MS)
      this.waiting.set(id, { resolve, reject, timer })
      this.storage.setItem(REQUEST_PREFIX + id, JSON.stringify({ id, action, arg }))
    })
  }

  /** Feed every `storage` event here. The leader passes `handle`; requests are removed as soon as they are read, since they can carry a passphrase. */
  onStorage(key: string | null, handle?: (request: WindowRequest) => Promise<void>): void {
    if (!key) return
    if (handle && key.startsWith(REQUEST_PREFIX)) {
      const raw = this.storage.getItem(key)
      if (!raw) return
      this.storage.removeItem(key)
      const request: WindowRequest = JSON.parse(raw)
      handle(request).then(
        () => this.answer(request.id, null),
        (e: any) => this.answer(request.id, e?.message || String(e)),
      )
    } else if (key.startsWith(RESPONSE_PREFIX)) {
      const id = key.slice(RESPONSE_PREFIX.length)
      const entry = this.waiting.get(id)
      const raw = this.storage.getItem(key)
      if (!entry || !raw) return
      this.storage.removeItem(key)
      this.waiting.delete(id)
      clearTimeout(entry.timer)
      const { error } = JSON.parse(raw)
      if (error) entry.reject(new Error(error))
      else entry.resolve()
    }
  }

  private answer(id: string, error: string | null): void {
    this.storage.setItem(RESPONSE_PREFIX + id, JSON.stringify({ error }))
  }
}
