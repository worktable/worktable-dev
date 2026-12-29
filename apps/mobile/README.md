# Worktable mobile

The Worktable app for Android, with an iOS project beside it. It connects to
one Worktable over HTTPS with the owner's password. Inbox, Threads, Spaces,
Search and creating things are native, and so are Home and each Space's own
pages. Docs, HTML Docs, Records, Files, Activity, Library and Settings are the
web app's own pages, shown without their header or sidebar.

It is still a trial. The Android app ID is `dev.worktable.mobile.trial`; the
iPhone's is `dev.worktable.mobile`, which can't change once it is on TestFlight.
Sending a message can wake a real agent, so test on a disposable Worktable.

## Run it

Use Node 22.18+ and npm here, and Bun for the tests. The app has its own
lockfile outside the root workspace. Install the root dependencies first,
because it shares the web app's theme, Markdown and thread code.

```sh
npm ci
./provision-fonts.sh   # General Sans, not to be redistributed
npm run typecheck
npm test
npm run android        # or: npm run ios, on a Mac with Xcode and CocoaPods
```

Android needs a JDK, platform 37, build tools 37 and NDK 27.1.12297006, with
`ANDROID_HOME` set. `android`, `ios` and `modules/worktable-device` are
source. Don't regenerate them with Expo prebuild.

For an APK that runs without a development server, signed with your own debug
key:

```sh
cd android
NODE_ENV=production ./gradlew :app:assembleRelease -PworktableTrial=true \
  -PreactNativeArchitectures=arm64-v8a
```

Without `-PworktableTrial=true` the release build is unsigned. Keep signing
keys outside the checkout.

For TestFlight, raise `CURRENT_PROJECT_VERSION`, which Apple takes only once,
and archive on a Mac whose Xcode is signed in to your team:

```sh
cd ios && pod install
NODE_ENV=production xcodebuild -workspace Worktable.xcworkspace \
  -scheme Worktable -configuration Release \
  -destination "generic/platform=iOS" -archivePath build/Worktable.xcarchive \
  -allowProvisioningUpdates DEVELOPMENT_TEAM=<team> archive
```

## How it fits together

Read [DESIGN.md](DESIGN.md) before changing a screen.

- **Requests.** `modules/worktable-device` makes every API request natively,
  from a fixed list of routes, and never gives JavaScript the session cookie.
  A new route has to be added to the list on Android and iOS.
- **Web pages.** `src/WorktableView.tsx` opens a web page and
  `src/WebFrame.ts` talks to it. The page sends its title, actions, open
  overlays and downloads, and the app draws the bar and menu. The web side is
  `apps/web/src/lib/embedded.ts`. A server too old for it still works, with
  its own header hidden.
- **Sending.** A message goes into an outbox on the phone first and is sent
  when the server can be reached, once, even after a restart.
- **Notifications.** The person's own Worktable sends them as standard Web Push
  through Google, encrypted for this phone, with no relay and no Firebase
  project. The app is closed until one arrives. The server decides what is for
  whom (`packages/server/src/thread-alerts.ts`): a message that asks, names or
  answers the person, or is to everyone in a thread they're in, never one
  between others. It also clears a notification once its thread is read
  elsewhere. On the phone, `ThreadAlerts.kt` registers, checks once a day that
  the server can still reach it, and shows what arrives. This needs a server
  with `/api/push` and a phone with Google Play services. iOS has no
  notifications yet.
- **Private Notes** stay on the phone and never reach a Worktable. Uninstalling
  the app deletes them.

## Links

The app opens `https://app.worktable.cloud/linked/open/…` when the link leads
to the Worktable it is connected to, and offers the browser otherwise. Any
other link to that Worktable can be shared to the app.

Android only hands an app the addresses it was built with. To add your own,
build with `-PworktableLinkHost=work.example.org`. Android then needs either
[`/.well-known/assetlinks.json`](https://developer.android.com/training/app-links/configure-assetlinks)
on that host or the address switched on under **Open Links in Worktable**.

## Not supported yet

Signing in through Worktable Cloud, Teams or Worktable Link, more than one
Worktable, self-signed certificates and sharing to the app on iOS.
