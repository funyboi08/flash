# How Flash works, and how to build it

For setting up and using Flash, see the [README](../README.md).

- `desktop/`: the Mac app. `src/main.js` starts everything, `src/server.js` receives and sends files, `src/setup.js` is the
  welcome window, `src/direct.js` and `native/helper.swift` are the direct link, `src/overlay/` is the landing animation.
- `android/`: the phone app. `FlashModel.kt` holds the connection and the transfers, `Net.kt` the encryption and finding
  the Mac, `DirectLink.kt` the phone's half of the direct link.
- `desktop/native/glass.mm` and `desktop/src/glass.js` put macOS's own Liquid Glass under the Mac windows, `Glass.kt` draws
  the glass on the phone.
- `design/`: the icon.

A new Mac or phone gets a welcome window that explains each permission. macOS is never made to ask anything before the
person has clicked. Neither shows up where Flash was used before.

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
- The icon in Finder's toolbar is a tiny app of its own (`desktop/native/button.swift`), because macOS puts a tile around the
  icon of Flash itself. It hands on to Flash whatever is dropped on it and ends. `native/helper.swift` puts it together in
  `~/Library/Application Support/Flash/Finder` and gives it its picture, `finder.icns`, which holds one for light and one for
  dark windows.
- Finder saves a toolbar icon as the app's number on the disk. The button keeps its number through updates. Up to 0.5 the icon
  was Flash itself, which has a new number after each update, so at its start Flash looks for such an icon (`status` says
  `lost`) and puts the button in its place. Finder reads this only when it starts, so Flash asks before restarting it.
  `test/finder.test.js` goes through it with scratch settings.
- Files shared to Flash from another app on the phone can only be read while Flash's screen exists. That's why Back leaves the
  screen open, and why such files are gone from the shelf after Flash was closed for good.
- The glass on the Mac is `NSGlassEffectView`, which came with macOS 26. macOS 13 to 15 get a blur (`FLASH_BLUR=1` shows
  it on a newer Mac). Without the add-on the windows are plain dark.
- The glass on the phone is a blurred copy of what is behind it, bent at the edges by a shader. Android 12 only gets the
  blur, Android 10 and 11 a dark sheet.

## Build

The Mac app that `npm run dist` makes carries a smaller copy of `src/`, made by `desktop/scripts/pack.js`.
It is not notarized by Apple, and the APK is signed with the debug key of the computer that builds it. An APK you build
yourself therefore can't update a Flash from the releases page: uninstall that one first.

```
cd desktop && npm install && npm test && npm run dist          # Mac app, into dist/ (needs Xcode's Command Line Tools)
cd android && ./gradlew testDebugUnitTest assembleRelease      # APK, in app/build/outputs/apk/release
cd desktop && npx electron test/welcome.js <folder>             # the welcome steps, with pictures of each
cd desktop && npx electron test/look.js <folder>                # every window, with a picture of each
cd desktop && npm run icon                                     # icons, from design/
cd desktop && npx electron test/smooth.js                      # how smooth and how light the animation is
```

macOS draws the glass, so it isn't part of the page. Put `FLASH_BACK=colour`, `white` or `dark` in front of the `look.js`
and `welcome.js` commands to photograph the real window over a background of that kind (`test/stage.js`).
