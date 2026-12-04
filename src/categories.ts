export interface SyncCategory {
  id: string
  label: string
  fields: string[]
}

export const SYNC_CATEGORIES: SyncCategory[] = [
  {
    id: 'profiles',
    label: 'SSH, Serial, Local Shell connections and groups',
    fields: ['profiles', 'groups', 'profileDefaults', 'profileBlacklist', 'defaultQuickConnectProvider'],
  },
  {
    id: 'vault',
    label: 'Private keys, passwords',
    fields: ['vault', 'encrypted'],
  },
  {
    id: 'appearance',
    label: 'Theme, font, hotkeys, language',
    fields: ['appearance', 'terminal', 'hotkeys', 'accessibility', 'globalHotkey', 'language'],
  },
  {
    id: 'ssh',
    label: 'Known hosts',
    fields: ['ssh'],
  },
  {
    id: 'app',
    label: 'Updates, welcome tab, plugin and provider lists',
    fields: ['recoverTabs', 'enableAnalytics', 'enableWelcomeTab', 'enableAutomaticUpdates', 'hideTray', 'enableExperimentalFeatures', 'pluginBlacklist', 'commandBlacklist', 'providerBlacklist'],
  },
]

/** Machine-specific or plugin-internal fields; never read from nor written to the cloud. */
export const DEVICE_ONLY_FIELDS = ['version', 'configSync', 'configRoam', 'electronFlags', 'hacks']

/** Shared fields roamed by a device with the given category switches. */
export function roamedFields(enabled: Record<string, boolean>): string[] {
  return SYNC_CATEGORIES
    .filter(c => enabled[c.id])
    .flatMap(c => c.fields)
    .filter(f => !DEVICE_ONLY_FIELDS.includes(f))
}
