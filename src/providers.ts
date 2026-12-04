export interface StorageProvider {
  id: string
  label: string
  /** Listed so users can see what is planned; not selectable yet. */
  comingSoon?: boolean
}

export const STORAGE_PROVIDERS: StorageProvider[] = [
  { id: 's3', label: 'Amazon S3' },
  { id: 's3-compatible', label: 'S3-compatible (MinIO, Cloudflare R2, …)' },
  { id: 'gdrive', label: 'Google Drive', comingSoon: true },
  { id: 'onedrive', label: 'OneDrive', comingSoon: true },
  { id: 'dropbox', label: 'Dropbox', comingSoon: true },
  { id: 'webdav', label: 'WebDAV', comingSoon: true },
]
