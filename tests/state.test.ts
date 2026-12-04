import { LocalStorageState } from '../src/state'

const memory = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) },
})

describe('LocalStorageState', () => {
  it('forgets the base when the device roams with another storage, even after switching back', () => {
    const work = new LocalStorageState('aws|bucket|work/')
    work.save({ etag: '"1"', base: { language: 'x' }, encrypted: false, docId: 'd1' })
    expect(work.load()?.etag).toBe('"1"')
    const home = new LocalStorageState('aws|bucket|home/')
    expect(home.load()).toBeNull()
    home.save({ etag: '"9"', base: {}, encrypted: false, docId: 'd2' })
    expect(new LocalStorageState('aws|bucket|work/').load()).toBeNull()
  })
})
