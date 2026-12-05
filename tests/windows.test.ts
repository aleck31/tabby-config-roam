import { LeaderLease, WindowBus, SharedStorage } from '../src/windows'

/** localStorage shared by windows: a write reaches every other window as a `storage` event, as in Tabby. */
class SharedArea {
  private data = new Map<string, string>()
  private windows: { onStorage: (key: string) => void }[] = []

  window(onStorage: (key: string) => void = () => undefined): SharedStorage {
    const self = { onStorage }
    this.windows.push(self)
    const notify = (key: string): void => this.windows.filter(w => w !== self).forEach(w => w.onStorage(key))
    return {
      getItem: k => this.data.get(k) ?? null,
      setItem: (k, v) => { this.data.set(k, v); notify(k) },
      removeItem: k => { this.data.delete(k); notify(k) },
    }
  }
}

describe('LeaderLease', () => {
  let now = 0
  const clock = (): number => now
  const lease = (area: SharedArea, id: string): LeaderLease => new LeaderLease(area.window(), id, () => undefined, clock)

  beforeEach(() => { now = 0 })

  it('lets one window lead and hands over when it closes', () => {
    const area = new SharedArea()
    const a = lease(area, 'a')
    const b = lease(area, 'b')
    a.tick(); b.tick(); now += 3000
    a.tick(); b.tick()
    expect([a.isLeader, b.isLeader]).toEqual([true, false])
    a.release()
    now += 3000; b.tick(); now += 3000; b.tick()
    expect(b.isLeader).toBe(true)
  })

  it('still holds after a long block when no window claimed meanwhile, and not once another did', () => {
    const area = new SharedArea()
    const a = lease(area, 'a')
    const b = lease(area, 'b')
    a.tick(); now += 3000; a.tick()
    expect(a.holds()).toBe(true)
    // A confirm dialog blocks window a for 20 s; nobody else ticks.
    now += 20000
    expect(a.holds()).toBe(true)
    b.tick()
    expect(b.isLeader).toBe(false)
    // Blocked again, and this time window b claims the expired lease.
    now += 20000
    b.tick()
    expect(a.isLeader).toBe(true)
    expect(a.holds()).toBe(false)
  })

  it('does not lead on a claim another window overwrote before it could see it', () => {
    const area = new SharedArea()
    const storage = area.window()
    const a = lease(area, 'a')
    const b = lease(area, 'b')
    const seen: boolean[] = []
    a.tick()
    seen.push(a.isLeader)
    // Windows are separate processes: B's claim, made at the same moment, lands after A's.
    storage.setItem('tabby-config-roam:leader', JSON.stringify({ id: 'b', until: now + 10_000 }))
    for (let i = 0; i < 3; i++) {
      now += 3000; b.tick(); a.tick()
      seen.push(a.isLeader)
    }
    expect(seen.some(Boolean)).toBe(false)
    expect(b.isLeader).toBe(true)
  })

  it('takes over from a window that stopped renewing, which then steps down', () => {
    const area = new SharedArea()
    const a = lease(area, 'a')
    const b = lease(area, 'b')
    a.tick(); now += 3000; a.tick()
    expect(a.isLeader).toBe(true)
    now += 11_000
    b.tick(); now += 3000; b.tick()
    a.tick()
    expect([a.isLeader, b.isLeader]).toEqual([false, true])
  })
})

describe('WindowBus', () => {
  it('runs a request on the leader and returns its outcome, removing the request once read', async () => {
    const area = new SharedArea()
    const handled: string[] = []
    let n = 0
    let leaderBus: WindowBus
    let followerBus: WindowBus
    const leaderStorage = area.window(key => leaderBus.onStorage(key, async r => {
      handled.push(`${r.action}:${r.arg}`)
      if (r.action === 'fail') throw new Error('nope')
    }))
    const followerStorage = area.window(key => followerBus.onStorage(key))
    leaderBus = new WindowBus(leaderStorage, () => `l${n++}`)
    followerBus = new WindowBus(followerStorage, () => `f${n++}`)

    await followerBus.send('unlock', 'secret')
    await expect(followerBus.send('fail')).rejects.toThrow('nope')
    expect(handled).toEqual(['unlock:secret', 'fail:undefined'])
    expect(leaderStorage.getItem('tabby-config-roam:request:f0')).toBeNull()
  })
})
