export const S3_FIELDS = ['region', 'bucket', 'prefix', 'auth', 'profile', 'accessKeyId', 'secretAccessKey', 'endpoint'] as const

/** Where and how to reach the cloud; edited as a draft and applied as a whole. */
export interface StorageSettings {
  adapter: string
  s3: Record<typeof S3_FIELDS[number], string>
}

/** The fields the chosen provider actually uses; values left in hidden fields do not count. */
function relevant(st: StorageSettings): string {
  const { region, bucket, prefix, auth, profile, accessKeyId, secretAccessKey, endpoint } = st.s3
  if (st.adapter === 's3-compatible') return JSON.stringify([st.adapter, endpoint, region, bucket, prefix, accessKeyId, secretAccessKey])
  if (st.adapter === 's3') return JSON.stringify([st.adapter, region, bucket, prefix, auth, ...auth === 'profile' ? [profile] : [accessKeyId, secretAccessKey]])
  return JSON.stringify([st.adapter])
}

/** Whether applying `draft` would change how roaming reaches the cloud. */
export function storageChanged(draft: StorageSettings, applied: StorageSettings): boolean {
  return relevant(draft) !== relevant(applied)
}
