# Flash

Press and hold a file on your phone, carry it off the edge, and it lands on your computer.
Drop a file on Flash in Finder, and it lands on your phone.
Both devices need to be on the same Wi‑Fi. Nothing goes through the internet.

## Install

**Mac** (Apple Silicon, macOS 13 or newer): open `dist/Flash-0.4.0-mac-arm64.dmg` and drag Flash to Applications.
**Android** (10 or newer): copy `dist/Flash-0.4.0-android.apk` to the phone, open it, and allow installing from that source.

The first time, macOS stops Flash because Apple hasn't checked it: System Settings > Privacy & Security > Open Anyway.
Then a welcome window goes through the folder, the Wi‑Fi, Bluetooth, the icon in Finder and the first phone, one click each.
macOS is never made to ask anything before that click (`desktop/src/setup.js`). The phone has a welcome screen that does the same.
Neither shows up where Flash was used before.

## Use

1. Open Flash on both. The phone shows "Hold your phone next to" and your Mac's name.
2. Press and hold the white circle, then click **Allow** on the Mac. You only do this once.

**Phone to Mac:** tap **+** to add photos, videos or files. Press and hold one, carry it past any edge, and let go.
Pull it back to cancel. Or tap **•••** under a file and choose **Send**.

**Mac to phone:** in Flash on the Mac, click **Add to Finder**. The Flash icon appears next to AirDrop at the top of
every Finder window; drag files or folders onto it. You can also drop them on the menu bar icon or in Flash's window,
or right-click a file and choose Open With > Flash. Photos arrive in Pictures/Flash on the phone, videos in
Movies/Flash, everything else in Download/Flash. Folders arrive as a zip.

If **Add to Finder** doesn't work, hold ⌘ and drag Flash from Applications onto the top of a Finder window.

**Cancel a file on its way:** on the Mac, click **Cancel** in the small panel at the top right, or in the menu bar menu.
On the phone, tap the **✕** in the ring, or **•••** > **Cancel**. The original stays where it is.

Files arrive even while Flash is closed on the phone. Turn that off under **•••** > **Receive in the background**.

## Big files

If a file would take longer than about 45 seconds more on your Wi‑Fi, Flash offers a **direct link**: the phone opens a
Wi‑Fi of its own, the Mac joins it, the file goes straight across, and the Mac returns to your usual Wi‑Fi.
Your router is no longer in the middle, where every byte has to cross the air twice.

- The Mac has **no internet** while the direct link is in use. The first time, it asks. After a yes it does this by itself;
  turn it off in Flash's window under **Wi‑Fi** > **Direct link for big files**.
- The phone needs Android 13 or newer and may ask to *find nearby devices*. Keep the two close together.
- If the direct link can't be made, the file simply carries on over the usual Wi‑Fi.

When the connection breaks, a file carries on where it stopped, as long as both are back within 90 seconds.
Both devices need Flash 0.3.1 for this.

If the direct link fails, `~/Library/Application Support/Flash/direct.log` on the Mac says how far it got.

## If something doesn't work

**Phone can't find the Mac?** On the Mac click **Show code**; on the phone tap **Enter code**.
If that fails too, the Wi‑Fi is keeping devices apart (common on campus, hotel and office
networks). Turn on the phone's hotspot and connect the Mac to it.

## How it works

- The phone looks for the Mac in four ways at once: it asks everyone on the Wi‑Fi (UDP 48621), knocks at the addresses
  next to its own, listens for the Mac saying "here I am", and hears its Bluetooth beacon. The first one that works wins.
- Files go straight between the two over TLS 1.3 (TCP 48620).
- A file from the phone starts travelling the moment you pick it up and only appears once you let go.
- The phone remembers the Mac's certificate from the first pairing and refuses anything else.
- The direct link is a Wi‑Fi Direct group with a new name and password each time, sent to the Mac over the encrypted
  connection. `desktop/native/helper.swift` joins it and always brings the Mac back, even if Flash quits.
- The Mac's animation only runs while something on screen is moving.

## Build

`npm run dist` ships a shrunken copy of `src/` without comments or readable names (`desktop/scripts/pack.js`).
The public page lives in `github/`, a repository of its own with only the finished apps. This code is not published anywhere.

```
cd desktop && npm install && npm test && npm run dist          # Mac app, into dist/ (needs Xcode's Command Line Tools)
cd android && ./gradlew testDebugUnitTest assembleRelease      # APK, in app/build/outputs/apk/release
cd desktop && npx electron test/welcome.js <folder>                    # the welcome steps, with pictures of each
cd desktop && npm run icon                                     # icons, from design/icon.html
cd desktop && npx electron test/smooth.js                      # how smooth and how light the animation is
```
