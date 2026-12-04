import { ConfigProvider } from 'tabby-core'

export class SyncConfigProvider extends ConfigProvider {
  defaults = {
    configRoam: {
      enabled: false,
      /** Storage provider id from providers.ts */
      adapter: 's3',
      syncIntervalSeconds: 30,
      encryptionPassphrase: '',
      /** Author name shown to other devices; empty means the hostname */
      deviceName: '',
      categories: {
        profiles: true,
        vault: true,
        appearance: true,
        ssh: true,
        app: true,
      },
      s3: {
        region: '',
        bucket: '',
        prefix: 'tabby-config-roam/',
        /** 'keys' (access key pair below) or 'profile' (shared AWS config profile) */
        auth: 'keys',
        profile: '',
        accessKeyId: '',
        secretAccessKey: '',
        endpoint: '',
      },
    },
  }
  platformDefaults = {}
}
