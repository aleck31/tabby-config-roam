import { RoamState, StateStore } from './engine'

const STATE_KEY = 'tabby-config-roam:state'

/**
 * Agreement state for the storage this device last roamed with, kept out of config.yaml so saving it never fires
 * config.changed$. Another scope reads as no state, so a base never carries over from one cloud to another.
 */
export class LocalStorageState implements StateStore {
  constructor(private scope: string) {}

  load(): RoamState | null {
    try {
      const stored = JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null')
      return stored?.scope === this.scope ? stored.state : null
    } catch {
      return null
    }
  }

  save(state: RoamState | null): void {
    if (state) localStorage.setItem(STATE_KEY, JSON.stringify({ scope: this.scope, state }))
    else localStorage.removeItem(STATE_KEY)
  }
}
