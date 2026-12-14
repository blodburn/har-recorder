# HAR Recorder for Chrome v0.2.0

Windows, macOS, Linux / Chrome 118+ / Manifest V3.

## Install
1. Extract the ZIP to a permanent directory.
2. Open `chrome://extensions` in Chrome.
3. Enable Developer mode and click Load unpacked. Select the directory containing `manifest.json`.
4. Pin HAR Recorder using the Extensions menu.

## Record
Open an authorized HTTP(S) page in your normal Chrome profile. Click HAR Recorder > Start recording. Reproduce the issue in the same tab or a popup opened by it (enable the popup checkbox before starting). Click the extension again > Stop and save HAR. Chrome saves the file using its configured download settings. A Chrome debugger notification appears while recording. Do not close it or open DevTools during recording; either may detach the debugger. An interrupted capture can be exported if the extension saved the session.

No proxy change, certificate installation, separate Chrome profile, or external upload. Corporate access and extension policies still apply. This is a sanitized metadata HAR, not a full body capture: allowlisted headers only, query values replaced, no request or response bodies or cookies. URL paths and other metadata can still contain private data. Inspect before sharing. The selected tab and up to 11 related popup/new tabs are recorded when the option is enabled. The initial popup navigation may be missed because debugger attachment is asynchronous. Cross-process frames and service-worker requests may not be captured. Unrelated tabs are not selected. Limit: 1,000 entries per session. Timing is approximate; unfinished requests are marked. The active session is periodically checkpointed to browser session storage; after an interruption the latest checkpoint may be exported. Chrome exit clears session storage. Storage limits or abrupt termination may lose recent requests.
