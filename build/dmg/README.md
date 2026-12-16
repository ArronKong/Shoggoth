# macOS installer

Open the DMG and double-click the Shoggoth icon. Finder displays a one-line
hint below the wordmark and the installer name below the icon. The primary
macOS language selects Simplified or Traditional Chinese, with English for
other languages even when Chinese is a secondary preference.

The hint is the localized name of a `.localized` folder with a transparent
custom icon. Preserve its Finder attributes and resource fork when packaging.
Opening that folder reveals a relative shortcut to the same signed
`Install Shoggoth.app`. The installer is the only executable at the volume
root. There is no direct shortcut to the embedded desktop app.

The installer icon is centered at (320, 264) in a 640 × 400 point content area.
`InstallerBackground.swift` draws only the gradient and Shoggoth wordmark at
1× and 2×. The pinned dmgbuild tool combines them into a TIFF. The volume
name includes the version and architecture so Finder can distinguish the
backgrounds of concurrently mounted versions. The window height includes
31 points for the Finder title bar.

`scripts/create-macos-dmg.mjs` verifies the prebuilt app and release marker.
`scripts/macos-dmg-installer.cjs` compiles the matching native installer with
Xcode, places the signed app at `Contents/Helpers/Shoggoth.app` and signs
the wrapper separately. This keeps the payload inside the bundle if macOS
translocates the installer. The official pipeline still validates the app's
stapled ticket, notarizes and staples the DMG, and checks both apps on each
native architecture. ZIP-based in-app updates are independent.

The installer only targets `/Applications/Shoggoth.app`. Before staging a new
copy it checks free space on the destination volume against the uncompressed
file sizes plus a 64 MiB reserve. If space is short it reports the deficit
and leaves any running copy untouched. The installer stages and verifies
the incoming version before closing an older copy. The desktop
receives a normal quit request. The installer disables and unloads the
matching per-user LaunchAgent without checking active tasks. Running tasks
can be interrupted. After confirming shutdown it exchanges the two bundles
on the same volume and opens the installed app. A failed launch triggers
rollback when the previous bundle can be restored safely. A first install
uses an exclusive rename. An equal version opens the installed app and a
newer installed version blocks a downgrade.

Run `node --test scripts/macos-dmg-layout-unit.cjs scripts/macos-dmg-installer-unit.cjs`
on macOS. The transaction tests use signed temporary apps and a simulated
LaunchAgent. They never launch a shipped installer or modify /Applications.

## Previous drag-and-drop layout

The original Figma exports are retained for reference.

- `background.png`: node `466:320`, 640 × 400 pixels.
- `background@2x.png`: node `466:363`, 1280 × 800 pixels.
