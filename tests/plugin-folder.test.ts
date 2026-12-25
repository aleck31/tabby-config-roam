import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { recordPlugins } from '../src/plugin-folder'

describe('recordPlugins', () => {
  let dir: string
  const file = () => path.join(dir, 'package.json')
  const install = (name: string, version: string, keyword: string) => {
    fs.mkdirSync(path.join(dir, 'node_modules', name), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, keywords: [keyword] }))
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roam-plugins-'))
    install('tabby-old', '1.2.3', 'tabby-plugin')
    install('tabby-core', '1.0.0', 'tabby-builtin-plugin')
    install('tabby-config-roam', '0.5.1', 'tabby-plugin')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true }))

  it('adds unlisted plugins, keeps listed ones, and restores the file on undo', () => {
    install('tabby-listed', '2.0.1', 'tabby-plugin')
    const before = '{"dependencies":{"tabby-listed":"^2.0.0"}}'
    fs.writeFileSync(file(), before)
    const undo = recordPlugins(dir, 'tabby-config-roam')
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).dependencies).toEqual({ 'tabby-listed': '^2.0.0', 'tabby-old': '1.2.3' })
    undo()
    expect(fs.readFileSync(file(), 'utf8')).toBe(before)
  })

  it('creates the file when missing and removes it on undo', () => {
    const undo = recordPlugins(dir, 'tabby-config-roam')
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).dependencies).toEqual({ 'tabby-old': '1.2.3' })
    undo()
    expect(fs.existsSync(file())).toBe(false)
  })
})
