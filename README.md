# Chalk

A desktop app for recording your screen while you talk and draw on it.

## Windows

Requires Windows 11 on a 64-bit Intel or AMD PC. Download `Chalk-<version>-windows-x64.zip` from [GitHub Releases](https://github.com/acwints/chalk/releases/latest), extract the whole ZIP, and open `Chalk.exe` inside `Chalk-win32-x64`. The Chalk icon appears in the system tray. Windows may show a SmartScreen warning because the executable is unsigned.

- Use **Start recording** or `Alt+Shift+A` to record the display under the pointer. The tray menu has microphone and webcam toggles.
- Use **Draw on screen** or `Alt+Shift+D` while recording, then click and drag to draw. Use the same shortcut to return to the normal pointer. Undo and clear are in the tray menu.
- When you stop, Chalk saves the video in `Videos/Chalk` and copies the file to your clipboard. Choose **Copy Last Audio** to paste the separate mic track as an attachment in apps that accept pasted files. Use **Open Recordings Folder** to find both files.
- Recordings stay on your PC. Chalk saves MP4 video and M4A audio when those encoders are available, with WebM as a fallback. Live captions, transcripts, and webcam effects are macOS features.

### Build from source on Windows

Install Node.js 22 or later, then run these commands from the repository root.

```sh
npm --prefix windows ci
npm --prefix windows start
npm --prefix windows test
npm --prefix windows run smoke
npm --prefix windows run package
```

The portable build is in `dist/Chalk-win32-x64`. Release builds are unsigned.

## macOS

- Screen and microphone recording to `.mp4`
- Webcam bubble in the bottom-right corner, with optional studio light, black background and logo
- Draw on screen while recording by holding `⇧` and moving the pointer
- Live captions, transcribed on your Mac
- When you stop, the video is copied to the clipboard: `⌘V` attaches it in Slack, Messages, Mail, GitHub and anywhere else that takes files

### Requirements

- macOS 15 or later on an Apple Silicon Mac
- Captions use Apple's on-device speech recognition; on macOS 26 they are faster and more accurate

### Install

1. Download the macOS ZIP from [GitHub Releases](https://github.com/acwints/chalk/releases/latest) and double-click it to unzip. The macOS 0.2.0 download is signed and notarized by Apple.
2. Drag `Chalk.app` into your `Applications` folder.
3. Open Chalk from `Applications`, then look for the chalk-stroke icon in the menu bar.

### First recording

Press `⌥⇧A`. macOS asks for each permission the first time:

1. **Screen Recording.** Allow it in System Settings, then quit Chalk from its menu bar icon and open it again. macOS only applies this permission after a relaunch.
2. **Microphone**, then **Camera**. Click Allow.
3. On macOS 15, **Speech Recognition** for captions. Click Allow.

Press `⌥⇧A` again to start recording. **Settings… → Permissions** shows which permissions are granted, with buttons to open the right System Settings page.

To start Chalk when you log in, choose **Open at Login** from its menu.

### Update

Quit Chalk, replace `Chalk.app` in `Applications` with the new version, and reopen it. If macOS asks for Screen Recording permission after you upgrade from an older build, grant it and reopen Chalk.

### Uninstall

Quit Chalk, delete `/Applications/Chalk.app`, and delete `~/Library/Application Support/Chalk` to remove recordings and settings. Remove Chalk from **System Settings → Privacy & Security** under Screen Recording, Microphone and Camera.

## Shortcuts

| Shortcut | Action |
|---|---|
| `⌥⇧A` | Start or stop recording |
| `⌃⇧A` or `esc` | Stop recording |
| `⇧` + move pointer | Draw while recording |
| `⌥⇧D` | Draw by clicking and dragging; press again to return to the normal pointer |

`esc` is taken over only while a recording is running. The recording controls at the top of the screen (undo, clear, stop, discard) are left out of the video. If macOS ends the screen capture itself, for example when you stop sharing from the menu bar, Chalk saves what was recorded so far.

The menu bar icon also has **Copy Last Transcript** and **Open Recordings Folder**.

## Permissions

| Permission | Used for |
|---|---|
| Screen Recording | Recording the screen; required |
| Microphone | Recording your voice and captions |
| Speech Recognition | Captions on macOS 15 |
| Camera | The webcam bubble |

Chalk does not need Accessibility or Input Monitoring.

## Privacy

Everything stays on your Mac. Recording, transcription and the webcam effects all run locally, and Chalk makes no network requests. Transcription uses only on-device speech recognition; if your language has no on-device model, there are no captions. macOS may download its speech model the first time.

## Recordings

Each recording is saved to `~/Library/Application Support/Chalk/Recordings/<yyyyMMdd-HHmmss>/`:

| File | Contents |
|---|---|
| `recording.mp4` | The video |
| `transcript.txt` | What you said |
| `contact-sheet.jpg` | Up to 6 keyframes in one image |
| `recording.json` | `createdAt`, `durationSeconds`, `sourceApp`, `sourceBundleID`, `sourceWindowTitle`, `transcript` |

The 20 most recent recordings are kept. `recording.json` is written last, so other apps can treat a folder as complete once it exists.

## Settings

Menu bar → **Settings…**. **Camera → Preset → Use WON.ai** turns on the black background with the WON.ai logo in one click; **Logo → Choose…** uses your own image instead.

Settings are stored in `~/Library/Application Support/Chalk/config.json`:

| Key | Default | Effect |
|---|---|---|
| `camera` | `true` | Show the webcam bubble |
| `studioLight` | `true` | Brighten you and dim the room behind you |
| `blackBackground` | `false` | Replace the room behind you with black |
| `logoPath` | none | Image drawn near the top of the bubble (a light logo on a transparent background works best); `preset:won-ai` is the bundled WON.ai logo |
| `liveCaptions` | `true` | Show captions on screen while recording, which also puts them in the video |

## Build from source

Requires Xcode 16 or later; Xcode 26 to build the macOS 26 caption path.

```sh
git clone https://github.com/acwints/chalk.git
cd chalk
./build.sh                 # builds, signs, installs to ~/Applications/Chalk.app
open ~/Applications/Chalk.app
```

`build.sh` signs with your Apple Development certificate if you have one, otherwise ad-hoc. With ad-hoc signing macOS may ask for Screen Recording permission again after each build.

```sh
swift test                           # unit tests
scripts/release.sh 0.2.0             # dist/Chalk-0.2.0.zip; see the script for Developer ID signing and notarization
swift scripts/generate-icon.swift    # regenerates Resources/Chalk.icns
```

Pushing a tag such as `v0.2.0` runs the release workflow, which tests and packages both apps before publishing their ZIPs in one GitHub release. CI builds the Mac ZIP with an ad-hoc signature. Publish the notarized Mac ZIP and its updated checksum using `scripts/release.sh` with `DEVELOPER_ID` and `NOTARY_PROFILE`.

## License

MIT; see [LICENSE](./LICENSE). Includes code adapted from [Scrawl](https://github.com/kitlangton/scrawl) (MIT). The bundled WON.ai logo is a trademark and is not covered by the MIT License. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
