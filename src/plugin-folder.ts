import * as fs from 'fs'
import * as path from 'path'

/**
 * Lists every installed plugin in the plugin folder's package.json, and returns how to undo that.
 * Tabby >= 1.0.235 installs with npm's engine, which deletes whatever that file does not list (Eugeny/tabby#11521).
 */
export function recordPlugins(pluginsPath: string, except: string): () => void {
  const file = path.join(pluginsPath, 'package.json')
  const modules = path.join(pluginsPath, 'node_modules')
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  const manifest = before?.trim() ? JSON.parse(before) : {}
  const found: Record<string, string> = {}
  for (const name of fs.existsSync(modules) ? fs.readdirSync(modules) : []) {
    if (name === except || !/^(tabby|terminus)-/.test(name) || manifest.dependencies?.[name]) continue
    try {
      const info = JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8'))
      const isPlugin = info.keywords?.some((k: string) => k === 'tabby-plugin' || k === 'terminus-plugin')
      if (isPlugin && info.version) found[name] = info.version
    } catch {
      // Tabby cannot load a plugin without a readable package.json either.
    }
  }
  if (!Object.keys(found).length) return () => {}
  manifest.dependencies = { ...manifest.dependencies, ...found }
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')
  return () => before === null ? fs.unlinkSync(file) : fs.writeFileSync(file, before)
}
