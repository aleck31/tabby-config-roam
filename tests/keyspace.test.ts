import { explode, hashAll, osDependentKeys } from '../src/keyspace'

describe('keyspace', () => {
  it('hashes values independently of object key order', () => {
    const a = explode({ profiles: [{ id: 'p1', name: 'x', options: { host: 'h', port: 22 } }] }, ['profiles'])
    const b = explode({ profiles: [{ options: { port: 22, host: 'h' }, name: 'x', id: 'p1' }] }, ['profiles'])
    expect(hashAll(a)).toEqual(hashAll(b))
  })

  it('keeps the vault blob as one key', () => {
    const keys = explode({ vault: { contents: 'c', iv: 'i' }, hotkeys: { copy: [], paste: [] } }, ['vault', 'hotkeys'])
    expect([...keys.keys()]).toEqual(['vault', 'hotkeys.copy', 'hotkeys.paste'])
  })

  it('lists shared keys whose default differs by OS, leaving per-OS keys to their slot and ignoring Web', () => {
    // Shaped like Tabby's providers: keyed by its Platform values.
    const keys = osDependentKeys([
      { Windows: { terminal: { font: 'Consolas', rightClick: 'clipboard', pasteOnMiddleClick: false } }, macOS: { terminal: { font: 'Menlo' } } },
      { macOS: { terminal: { profile: 'local:default' }, hotkeys: { settings: ['⌘-,'] } }, Windows: { terminal: { identification: 'wt' } }, Web: { enableAnalytics: false, terminal: { recoverTabs: false } } },
      {},
    ])
    expect([...keys].sort()).toEqual(['terminal.identification', 'terminal.pasteOnMiddleClick', 'terminal.rightClick'])
  })
})
