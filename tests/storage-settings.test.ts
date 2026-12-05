import { StorageSettings, storageChanged } from '../src/storage-settings'

const applied: StorageSettings = {
  adapter: 's3',
  s3: { region: 'ap-southeast-1', bucket: 'transit-sync', prefix: 'Sync/tabby-roam', auth: 'profile', profile: 'transit-ra', accessKeyId: 'AKIA-old', secretAccessKey: 'old', endpoint: '' },
}
const edit = (change: (d: StorageSettings) => void): StorageSettings => {
  const d: StorageSettings = JSON.parse(JSON.stringify(applied))
  change(d)
  return d
}

describe('storageChanged', () => {
  it('ignores switching the provider away and back', () => {
    expect(storageChanged(edit(d => { d.adapter = 's3-compatible'; d.adapter = 's3' }), applied)).toBe(false)
  })

  it('ignores switching credentials to access keys and back to the profile', () => {
    expect(storageChanged(edit(d => { d.s3.auth = 'keys'; d.s3.auth = 'profile' }), applied)).toBe(false)
  })

  it('ignores fields the chosen provider does not use', () => {
    expect(storageChanged(edit(d => { d.s3.endpoint = 'https://r2.example' }), applied)).toBe(false)
    expect(storageChanged(edit(d => { d.s3.accessKeyId = 'AKIA-new' }), applied)).toBe(false)
  })

  it('counts a different provider while it is selected, and edits to used fields', () => {
    expect(storageChanged(edit(d => { d.adapter = 's3-compatible' }), applied)).toBe(true)
    expect(storageChanged(edit(d => { d.s3.prefix = 'Sync/tab' }), applied)).toBe(true)
    expect(storageChanged(edit(d => { d.s3.profile = 'me' }), applied)).toBe(true)
    expect(storageChanged(edit(d => { d.s3.auth = 'keys' }), applied)).toBe(true)
  })
})
