# Changelog

## v0.5.6 — 2026-12-25

### Changed

- The license is now AGPL-3.0-or-later; versions up to 0.5.5 stay under MIT

### Fixed

- A lost network shows as Offline, with one plain log line per outage, instead of a red error on every check; failed lookups reported by a credential helper such as aws_signing_helper count too
- Checks pause while the OS reports no network, and run again as soon as the network or the Tabby window comes back
- **Clear Log** leaves a "Log cleared" entry, so the log shows when it was cleared
- Turning a category on or off, or changing the check interval, is logged
- **Update** in Maintenance no longer removes other plugins that an older Tabby installed
- A failed plugin update from **Maintenance** is logged with its reason
- The Categories tab says which settings stay on each device instead of listing the default profile and local shell profiles as per operating system

## v0.5.5 — 2026-12-06

### Fixed

- Profiles reach other devices exactly as Tabby saved them: a jump host saved with "Save as profile" keeps its user there, so WinSCP through it works on every device
- Local shell and serial profiles, their defaults (global and per group), the default profile for new tabs and saved layouts holding a local shell or serial tab stay on the device that set them, instead of reaching other machines where their paths, user names or ports don't exist; saved layouts of SSH or Telnet tabs still roam everywhere
- Profiles that stay on a device keep their place in its profile list when a change arrives from the cloud
- The log says when another device's edit brought back a profile this device had removed
- Profiles that stay on a device move to Ungrouped when another device deletes their group, instead of showing the group's id
- A check abandoned after timing out no longer logs anything if it resumes later
- SSH profile defaults that equal Tabby's own, such as "Disable dynamic tab title", reach other devices instead of being dropped there
- A newly opened Tabby window shows the current roaming status on the Config Roam page instead of "Idle" until the next check

## v0.5.4 — 2026-12-05

### Fixed

- Once Tabby's SSH default settings had been saved, devices running 0.5.3 dropped the type of SSH profiles they received or changed, so those profiles showed as "Unknown" and could not be opened or edited; the type is now kept, and devices running 0.5.4 get it back from the cloud or from any device that still has it

## v0.5.3 — 2026-12-05

### Fixed

- A check that hangs, for example on an AWS credential prompt, is abandoned after 2 minutes instead of leaving roaming stuck on "syncing" and blocking Sync Now and Clear Cloud Data; it writes nothing if it resumes later
- If another Tabby window saved or reloaded its config at the moment a change from the cloud was applied, the next check could push the old value back to every device; the change is now applied again instead
- The log says when a change removed something, including a profile another device deleted while this one was editing it, instead of only "kept the cloud value"
- SSH known hosts, custom color schemes and the command and provider blacklists merge entry by entry: entries added on two devices at once are all kept, instead of one device's being dropped
- The SSH X11 display, the WinSCP path and the screen the window docks to are kept on each device instead of roaming
- With several Tabby windows open, a window left waiting on a confirmation dialog could keep syncing after another window had taken over and push an outdated config; it now writes nothing and asks you to try the action again
- A storage service that accepts conditional writes but ignores them is now detected before the first write, and roaming warns once instead of silently losing one device's edit when two devices save at the same moment
- Clear Cloud Data could be undone by a device that polled mid-clear and re-adopted the old 0.5.0 `config.json`, reverting every device to it; the old file is now deleted first
- Taking over a 0.5.0 `config.json` gives the copy a new identity, so a device still on 0.5.0 joins it on upgrade instead of having its recent edits reverted
- When two devices of the same OS joined at once, the slower one could lose its local shell profiles and other per-OS settings
- Connecting to a profile or opening the profile selector no longer uploads the defaults Tabby fills into the stored profile, which could undo another device's edit to that profile. Values Tabby filled in before its defaults changed (a Tabby upgrade, a new global profile default) still count as settings
- Disabled plugins no longer roam: disabling a plugin, including Config Roam itself, on one device no longer disables it on every device
- A device no longer deletes another device's setting from the cloud when that value happens to be its own default, for example after Tabby changed a default between versions
- Changing a terminal setting on one OS no longer resets right click, paste on middle-click or copy on select on another OS (for example, turning on middle-click paste on Windows switched the Mac's right click back to the context menu); these settings now roam their actual value; update every device, since a device on an older version can still reset them
- Installing the plugin no longer pulls a second copy of Angular, tabby-core and their dependencies (about 100 packages) into Tabby's plugin folder; the next install through Tabby removes the ones already there

## v0.5.2 — 2026-12-05

### Changed

- A cloud config that turns from encrypted to plaintext is no longer taken silently: choose **Accept** if you removed encryption on another device, or **Re-encrypt** to overwrite it with this device's settings
- New passphrases need at least 8 characters (existing ones keep working)
- The log names this device when roaming starts and records device renames

### Fixed

- The Encryption section points out when Tabby encrypts the config file on this device but the cloud copy is plaintext
- Importing settings whose AWS profile is not on this device says so and leaves roaming off until you pick one
- Settings left at Tabby's defaults (such as the built-in debug hotkeys) no longer upload again after every restart; only values you changed roam

## v0.5.1 — 2026-12-05

### Added

- **Update to vX** in the Maintenance tab installs a newer version through Tabby's plugin installer, with **Restart Tabby** to load it and a link to the release notes

### Changed

- Storage settings take effect only when you click **Apply** (with **Discard** to drop edits); browsing providers or typing no longer pauses roaming, and roaming never pauses on its own
- After three failed checks in a row, roaming retries every 5 minutes until one succeeds; **Sync Now** always tries at once

### Fixed

- Turning roaming off is always logged
- Profiles that share an id no longer make a joining device lose its own profiles; they merge one by one, and the log suggests re-creating one of them

## v0.5.0 — 2026-12-05

**Upgrade every device.** The cloud data format changed: 0.4.x and 0.5 cannot roam on the same prefix. The first device on 0.5 creates `config.json` from its local config and the others join it. Files left by 0.4 (`manifest.json`, `*.enc`, `master.key`) are no longer used; delete them once every device runs 0.5.

### Changed

- The cloud is the source of truth: one `config.json` holds the roamed config, local changes are written back within seconds and other devices pick them up on their next check (every 30 s by default, configurable). Push/Pull are replaced by automatic merging and a **Sync Now** button
- Changes merge per setting (profiles by id); a setting changed on two devices at once keeps the cloud value and the log names it
- Writes use S3 conditional writes, so two devices never overwrite each other blindly
- Encryption covers the whole document with AES-256-GCM and PBKDF2-SHA256 (600,000 iterations); a new device unlocks an encrypted cloud from the Encryption section; Change Passphrase and Remove Encryption apply at once
- Hotkeys, terminal font, default profile, local shell profiles and SSH agent settings roam only between devices on the same OS
- Electron flags, hacks and Tabby's "Encrypt config file" setting no longer roam
- Editing storage settings while roaming pauses it until you click **Sync Now**, so half-typed values never reach the cloud
- With Tabby's "Encrypt config file" on, roaming waits while the vault is locked instead of prompting from the background

### Added

- **AWS profile** credentials: IAM Identity Center (SSO), `credential_process` such as IAM Roles Anywhere, assume-role
- **Storage Provider** choice: Amazon S3 or S3-compatible (MinIO, Cloudflare R2, …)
- **Test Connection** checks read, write, delete and conditional-write support step by step and leaves no files
- **Device name**, shown to other devices as the author of a change
- Activity log kept across restarts, with **Clear Log**
- `README.txt` in the cloud folder, written once when the cloud config is created

### Fixed

- Two devices no longer sync endlessly with each other
- Several Tabby windows no longer roam at once: one window runs roaming, the others show its status and pass actions to it
- Setting a passphrase on an unencrypted cloud no longer leaves it half-encrypted or locked
- A second device can join an encrypted cloud from the UI
- Storage credential changes apply without restarting Tabby
- Local changes are no longer lost after a restart
- Vault roaming no longer loses secrets: it is unavailable while "Encrypt config file" is on, and a device keeps its own vault when it differs from the cloud one
- Clear Cloud Data removes every file the plugin wrote and turns roaming off on this device
- Inputs are readable in dark themes; show/hide icons sit inside their fields
- The documented IAM permissions include the required `s3:ListBucket`
- Installing the plugin no longer downloads unused copies of the AWS SDK and js-yaml; the bundled js-yaml has the merge-key DoS fix
