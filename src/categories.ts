export interface SyncCategory {
  id: string
  name: string
  label: string
  fields: string[]
}

export const SYNC_CATEGORIES: SyncCategory[] = [
  {
    id: 'profiles',
    name: 'Profiles',
    label: 'SSH, Local Shell connections, groups and saved layouts',
    fields: ['profiles', 'groups', 'profileDefaults', 'profileBlacklist', 'defaultQuickConnectProvider'],
  },
  {
    id: 'vault',
    name: 'Vault',
    label: 'Private keys, passwords',
    fields: ['vault'],
  },
  {
    id: 'appearance',
    name: 'Appearance',
    label: 'Theme, font, hotkeys, language',
    fields: ['appearance', 'terminal', 'hotkeys', 'accessibility', 'globalHotkey', 'language'],
  },
  {
    id: 'ssh',
    name: 'SSH',
    label: 'Known hosts',
    fields: ['ssh'],
  },
  {
    id: 'app',
    name: 'App',
    label: 'Updates, welcome tab, command and provider lists',
    fields: ['recoverTabs', 'enableAnalytics', 'enableWelcomeTab', 'enableAutomaticUpdates', 'hideTray', 'enableExperimentalFeatures', 'commandBlacklist', 'providerBlacklist'],
  },
]

/** Machine-specific or plugin-internal fields; never read from nor written to the cloud. Plugins are installed per device, and a roamed blacklist could disable this plugin everywhere. */
export const DEVICE_ONLY_FIELDS = ['version', 'configSync', 'configRoam', 'electronFlags', 'hacks', 'encrypted', 'pluginBlacklist']

/** Shared fields roamed by a device with the given category switches. */
export function roamedFields(enabled: Record<string, boolean>): string[] {
  return SYNC_CATEGORIES
    .filter(c => enabled[c.id])
    .flatMap(c => c.fields)
    .filter(f => !DEVICE_ONLY_FIELDS.includes(f))
}
