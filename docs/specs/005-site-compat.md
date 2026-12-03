# 005 Site compatibility: user agent, PDF, media permissions

Owner: developer "compat". Branch `feat/compat`. Selftest marker `[selftest:compat]`.

## Goal
Make real sites behave: sites such as Google refuse sign-in or serve a degraded page to browsers that look embedded (an `Electron/x` and app name in the user agent, odd client hints).

## Design
- **User agent**: build a Chrome-shaped UA from the real Chromium version (`process.versions.chrome`) and platform, with no `Electron/` and no app token; set it with `session.setUserAgent` for every page session (and `webContents.setUserAgent` if needed). Make `Sec-CH-UA`, `Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform` consistent (brands "Chromium" and "Google Chrome" with the same major, not "Electron"). Keep the existing `Sec-CH-Prefers-Color-Scheme` hook. Pure function `buildUserAgent({ chrome, platform, arch })` and `clientHints(...)` in `src/main/compat.js`, unit-tested. Setting `user_agent` (string, default "" = automatic; validated: printable ASCII, 20..300 chars) for the person to override.
- **PDF**: confirm a local PDF opens in a tab with the built-in viewer (Electron ships Chromium's PDF viewer); if it does not, fix it. Test with a tiny synthetic PDF served locally.
- **Camera/microphone/screen**: confirm the permission prompt path (`permissions.js`) is reached for `getUserMedia` from a local test page and that the macOS `Info.plist` usage strings exist in the packaged build (`package.json` `mac.extendInfo`); report what could not be verified without hardware.
- **Research notes** (write into `docs/ARCHITECTURE.md`, honestly): DRM/Widevine is not available in stock Electron (needs a vendor fork); WebAuthn/passkeys status in this build; Safe Browsing absent. No code for these.
- **Cannot be verified here**: real Google sign-in. Say so; do not claim it works.

## Files
New `src/main/compat.js`; touch `main.js` (apply to sessions), `url.js` (setting), `package.json` (`extendInfo` if missing), `locales`, docs.

## Acceptance
Unit tests for the UA/hints builders (no `Electron`, correct major, platform strings for mac/win/linux). Selftest at the marker: a local server echoes `User-Agent` and `Sec-CH-UA*` on a page navigation and `navigator.userAgent`/`userAgentData.brands` in the page agree and contain no `Electron`; local PDF loads without error; `getUserMedia` request reaches the permission handler.
