# tabby-config-roam

[![npm](https://img.shields.io/npm/v/tabby-config-roam)](https://www.npmjs.com/package/tabby-config-roam) [![license](https://img.shields.io/npm/l/tabby-config-roam)](LICENSE)

Roam your [Tabby](https://github.com/Eugeny/tabby) config across devices via cloud storage.

## Features

- **Cloud is the source of truth** — every device reads its config from your bucket and writes each change back within seconds; other devices pick it up on their next check (default every 30 s, configurable)
- **Automatic merge** — changes are merged per setting (profiles by id); a setting changed on two devices at once keeps the cloud value and is logged. No Push/Pull choices
- **Safe concurrent writes** — compare-and-swap on the object ETag, so two devices never overwrite each other blindly
- **AES-256-GCM encryption** — optional passphrase, PBKDF2-SHA256 key derivation (600,000 iterations)
- **Per-device categories** — choose what roams on each device: profiles, vault, appearance, SSH, app settings
- **Storage providers** — Amazon S3 and S3-compatible stores (MinIO, Cloudflare R2, …); Google Drive, OneDrive, Dropbox and WebDAV are planned

## Roamed Categories

| Category | Data |
|----------|------|
| **Profiles** | SSH and Telnet connections, groups, saved layouts, profile defaults |
| **Vault** | Private keys, saved passwords (Tabby's encrypted vault blob) |
| **Appearance** | Theme, font, hotkeys, accessibility, language |
| **SSH** | Known hosts |
| **App** | Update settings, welcome tab, command/provider lists, tray behavior |

A category turned off on a device stays local there: it is neither taken from nor sent to the cloud, and other devices keep roaming it. Electron flags, hacks, disabled plugins and this plugin's own settings never roam; plugins are installed per device.

**Vault** roams as Tabby's encrypted vault, so every device needs the same vault master passphrase. It is unavailable while Tabby's **Encrypt config file** option is on, and a device that already has its own, different vault keeps it instead of taking the cloud one.

Hotkeys, the terminal font and the SSH agent settings are kept **per operating system**: they roam between your Macs, between your Windows machines and between your Linux machines, but a Mac's ⌘ shortcuts never reach Windows.

Local shell and serial profiles, their defaults (global and per group), the default profile for new tabs, saved layouts holding a local shell or serial tab, the X11 display, the WinSCP path and the dock screen stay **on the device** that set them; saved layouts of SSH or Telnet tabs roam everywhere.

Settings whose Tabby default differs by operating system — right click, paste on middle-click, copy on select — roam like any other setting, so a choice made on Windows also applies on your Mac.

**SSH keys:** with Vault roaming, add private keys with **Add a private key → Vault**. The key is stored inside Tabby's encrypted vault and roams with the Vault category, so one entry works on every device — unlike key file paths, which differ per machine. Without the vault, list each machine's key file in the profile: Tabby skips paths that do not exist on the current machine (printing a "Could not load private key" warning for each) and uses the one that does.

## Cloud File Structure

```
<prefix>/
├── roam-config.json   ← the roamed config (encrypted when a passphrase is set)
└── README.txt         ← what this folder is; written once when the cloud config is created
```

## Install

### From Tabby Plugin Manager

Search for `tabby-config-roam` in Settings → Plugins → Available.

### Manual Install

1. Build the plugin:

```bash
git clone https://github.com/aleck31/tabby-config-roam.git
cd tabby-config-roam
npm install
npm run build
```

2. Install the checkout from Tabby's plugin folder:

| OS | Plugin folder |
|----|------|
| Windows | `%APPDATA%\tabby\plugins` |
| macOS | `~/Library/Application Support/tabby/plugins` |
| Linux | `~/.config/tabby/plugins` |

```bash
cd "<plugin folder>"
npm init -y          # only if the folder has no package.json
npm install /path/to/tabby-config-roam
```

npm links the checkout instead of copying it, so keep it in place; after a rebuild, restarting Tabby is enough. Like Tabby's own installer, npm removes any plugin that `package.json` in that folder does not list: check it first if you installed plugins with Tabby older than 1.0.235.

3. Restart Tabby.

## Configuration

### First device

1. Open Tabby → Settings → **Config Roam**
2. Choose the **Storage Provider** and fill in its settings (Bucket, Prefix, Region, credentials; Endpoint for S3-compatible). **Test Connection** checks them; **Apply** puts them to use — until then roaming keeps the previous settings, and **Discard** drops the edits
3. Optionally set a passphrase under **Encryption** → **Save Passphrase**, so the cloud copy is encrypted from the first upload
4. Tick **Enable Roaming** — this device's config is uploaded as the cloud config

### Credentials

Amazon S3 takes either; S3-compatible stores use access keys.

- **Access keys** — an access key ID and secret stored in this device's Tabby config
- **AWS profile** — a profile from `~/.aws/config` / `~/.aws/credentials`, resolved by the AWS SDK: IAM Identity Center (SSO; run `aws sso login --profile <name>` first), `credential_process` such as [IAM Roles Anywhere](https://docs.aws.amazon.com/rolesanywhere/latest/userguide/credential-helper.html)'s `aws_signing_helper`, assume-role or static keys. Temporary credentials refresh automatically. Use an absolute path in `credential_process`: Tabby may not see your shell `PATH`. An empty Region takes the profile's region

The identity needs object access under the prefix and `s3:ListBucket` on the bucket — without it S3 answers 403 instead of 404 for a cloud config that does not exist yet:

```json
[
  { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], "Resource": "arn:aws:s3:::<bucket>/<prefix>*" },
  { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::<bucket>" }
]
```

**Test Connection** runs the operations roaming uses — read the cloud config, create and delete a temporary object, check conditional writes — and names the missing permission when one fails. It leaves no files behind.

### Another device

- **Import**: on the first device use **MAINTENANCE** → **Export Config**, then **Import Config** on the new one; roaming starts right away
- **Manual**: fill in the *same* bucket and prefix and this device's credentials, tick **Enable Roaming**, and if the cloud config is encrypted enter its passphrase and click **Unlock**

Joining takes the cloud value for every setting both sides have; settings only on the new device are added to the cloud.

### Upgrading from 0.4

0.5 stores the cloud config in a new format (`roam-config.json`) and cannot roam alongside 0.4 devices on the same prefix: upgrade every device. The first upgraded device seeds `roam-config.json` from its local config; the others join it. **Clear Cloud Data** also removes the old 0.4 files.

### Maintenance

- **Export / Import Config** — move plugin settings (S3 settings and credentials or profile name, passphrase, categories) between devices; a profile must exist on the importing device
- **Clear Cloud Data** — delete this plugin's files under the prefix and turn roaming off on this device
- **Check for Update** — compare with the latest version on npm; **Update** installs it through Tabby's plugin installer, then **Restart Tabby** loads it

## How It Works

The cloud holds one document, `roam-config.json`. Each device remembers the last state it agreed on with the cloud (per-setting hashes and the object ETag) and reconciles on start, on every local change, on every check and on **Sync Now**:

- A setting changed only locally is uploaded; one changed only in the cloud is applied locally (Tabby reloads its config and shows a notice)
- A setting changed on both sides keeps the cloud value; the log names it
- Uploads use `If-Match` on the ETag the merge was based on; if another device wrote first, the merge is redone
- Offline, changes wait and are uploaded on the next successful check; checks pause while the OS reports no network and run again as soon as it is back

## Security

- With a passphrase, the whole document is encrypted with AES-256-GCM using a key derived by PBKDF2-SHA256 (600,000 iterations, random salt stored in the document)
- **Change Passphrase** and **Remove Encryption** rewrite the cloud document at once; other devices then ask for the new passphrase, or, after a removal, ask you to **Accept** the unencrypted cloud
- A device never takes a cloud config that turned from encrypted to plaintext on its own: without the passphrase, planting a plaintext document is the only way someone with write access to the storage could inject settings. Choose **Accept** if you removed encryption elsewhere, or **Re-encrypt** to overwrite it with this device's settings
- The passphrase never leaves your device; it is stored in this device's Tabby config
- Works alongside Tabby's vault encryption (secrets are encrypted twice)
- Plugin settings (`configRoam`) never roam

## S3-Compatible Services

Choose **S3-compatible** as the Storage Provider and set the **Endpoint**:

| Service | Endpoint |
|---------|----------|
| MinIO | `http://localhost:9000` |
| Cloudflare R2 | `https://<account-id>.r2.cloudflarestorage.com` |

Stores without conditional writes (e.g. Backblaze B2, DigitalOcean Spaces) still work, but simultaneous edits on two devices fall back to last-writer-wins; the log says so.

## Development

```bash
npm install
npm run build        # production build
npm run dev          # watch mode
npm test             # run unit tests

# Test in Tabby with debug mode
TABBY_PLUGINS=/path/to/tabby-config-roam tabby --debug
```

## Roadmap

- [ ] Google Drive adapter

## License

[GNU Affero General Public License v3.0 or later](./LICENSE) (`AGPL-3.0-or-later`), Copyright (c) 2026 iX. Versions up to 0.5.5 were released under MIT.

The bundled AWS SDK and js-yaml keep [their own licenses](./THIRD_PARTY_LICENSES.txt).
