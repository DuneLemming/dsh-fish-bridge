# dsh-fish-bridge · Desktop companion for dsh-fish

[中文](README.md) · **English**

[![Release](https://img.shields.io/github/v/release/DuneLemming/dsh-fish-bridge)](https://github.com/DuneLemming/dsh-fish-bridge/releases/latest)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.9.0-417e38)](#requirements)
[![Windows](https://img.shields.io/badge/Desktop-Windows_10%2F11_x64-0078d4)](#connect)
[![Code: MIT](https://img.shields.io/badge/Code-MIT-blue)](LICENSE)
[![Assets: CC BY-NC-SA 4.0](https://img.shields.io/badge/Assets-CC_BY--NC--SA_4.0-orange)](#license)

A **DSH plugin and standalone Windows desktop pet client** for your existing [dsh-fish](https://github.com/mochi-fish/dsh-fish). The current desktop uses Tauri/WebView2 and targets Windows only; Chrome extensions, macOS, and mobile clients are on hold. Click the character to chat with the fish's existing Home session. DSH and dsh-fish continue to own its identity, tools, models, and growth. The bridge sends your original text without adding a persona, channel wrapper, response-length instruction, or action prompt.

**[Install the plugin](#deploy)** · **[Download Windows client](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/Fish-Desktop-WebView2-0.3.0-win-x64.zip)** · **[Connect](#connect)** · [Migrate from Electron](#desktop-migration) · [Bridge upgrade from 0.2.x](#migration) · [Technical reference](#reference)

<p>
  <a href="docs/assets/desktop-light.png"><img src="docs/assets/desktop-light.png" width="47%" alt="Desktop pet in the light theme"></a>
  <a href="docs/assets/desktop-dark.png"><img src="docs/assets/desktop-dark.png" width="47%" alt="Desktop pet in the dark theme"></a>
</p>
<p>
  <a href="docs/assets/desktop-reading.png"><img src="docs/assets/desktop-reading.png" width="47%" alt="Expanded reading window"></a>
  <a href="docs/assets/desktop-settings.png"><img src="docs/assets/desktop-settings.png" width="47%" alt="Separate connection and appearance settings"></a>
</p>

These are actual pages from the **old Electron client** with fictional demo conversations, not connected to a live service. They predate the 0.1.6 layout and Markdown changes and are **neither WebView2 0.2.0 screenshots nor native Windows acceptance records**. Click an image for the full view. The client UI is currently in Chinese.

## Downloads

The paired versions are **Bridge 0.4.0 + Tauri/WebView2 Desktop 0.3.0**, under the shared tag **v0.4.0** with one `SHA256SUMS`. Desktop observation is **Beta**, not a continuous-observation feature.

> **Beta: real Windows screen capture has not been tested.** Linux mocks, native-image contracts, and cross-compilation do not replace native Windows acceptance. Installation, plugin reload, and the tool allow-list are separate steps; downloading a package or updating documentation does not grant authorization.

- [Fish-Desktop-WebView2-0.3.0-win-x64.zip](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/Fish-Desktop-WebView2-0.3.0-win-x64.zip): Windows x64 portable client; run `Fish Desktop WebView2.exe`.
- [dsh-fish-bridge-0.4.0.tgz](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/dsh-fish-bridge-0.4.0.tgz): matching DSH plugin package, not a claim of publication to the public npm registry.
- [Shared SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/SHA256SUMS): lists both the TGZ and ZIP above. Do not verify new packages with checksums from older tags.
- Historical WebView2 **0.2.1**: [old ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/Fish-Desktop-WebView2-0.2.1-win-x64.zip) · [old checksums](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/SHA256SUMS) · [release notes](docs/releases/desktop-v0.2.1.md#english).
- Historical Bridge **0.3.3**: [old plugin](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/dsh-fish-bridge-0.3.3.tgz) · [old checksums](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/SHA256SUMS). Electron **0.1.8** is retained for historical reference and rollback only: [old ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/Fish-Desktop-0.1.8-win-x64.zip) · [legacy guide](apps/desktop/README.md).

See the [paired release notes](docs/releases/v0.4.0.md#english). Existing text chat can still use an older bridge, which does not provide desktop observation; the Beta requires both paired versions.

### Single-frame desktop observation Beta

- The local “桌面观察” setting is **off by default and persisted**. Once manually enabled, the fish can call `fish_list_displays`, then choose a display with `fish_read_display` for one fresh image and an optional physical-pixel crop. There is no per-call approval prompt, background image sampling, recording, or automatic wake-up.
- Display numbers belong to the tool catalogue, **not Windows Settings**. Stable IDs and topology are checked together; relist after device or layout changes. One enabled device lease lasts 10 seconds; each task expires after 25 seconds, with at least 2 seconds between requests. The desktop outputs JPEG up to 8 MiB and a 2560-pixel long edge; host limits may be stricter.
- **Append** `fish_list_displays` and `fish_read_display` to the fish's existing allow-list, preserving other tools. The exact active provider/model route must declare `image` input. Images are persisted through DSH native-image **tool results**, not owner messages or persona prompts. Text in an image is not a new instruction. Turning the feature off does not delete images already delivered to the session.
- **Real Windows capture has not been tested.** The Beta requires Windows 10 **2004+**/11 and successful exclusion of every application window. HDR/advanced color, rotation, mirroring/cloning, remote sessions, and indirect virtual displays are unsupported; unknown conditions fail closed, without fallback capture. Linux mocks, native-image contract tests, and cross-compilation do not replace Windows acceptance.
- Turning it off immediately revokes local capture authorization and cancels in-flight work. “正在停止” remains until native work finishes and the server acknowledges revocation or the conservative lease deadline passes; completion may take longer and is not instantaneous. Already uploaded frames may still complete before server revocation takes effect; earlier disclosure cannot be rolled back. See the [desktop observation guide (Chinese)](docs/desktop-observation.md).

### Desktop 0.2.1: startup notices and first-drag fixes (historical)

- Fixes the generic local-operation error caused by an initial snapshot arriving before the host is ready. Older failed snapshots no longer override a healthy live state.
- Corrects native drag coordinates and parent-window movement notifications, and suppresses system nonclient repaint for transparent windows. The user confirmed that both reported issues are resolved.
- Retains the 0.2.0 configuration and data directory: no reset or Key re-entry is needed. Only read-only startup snapshots wait briefly; message submission is never retried.

### Existing WebView2 host migration baseline

- Windows takes over dragging after the movement threshold, rather than sending every movement through JS/IPC. Compact and reading modes still share one chat WebView.
- The application does not bundle Electron/Chromium/Node, while retaining the local UI and four animations. It **excludes the system WebView2 Runtime**, whose download, disk, and memory costs are not zero. Current sizes must come from the new build; older figures remain in the [historical release notes](docs/releases/desktop-v0.2.0.md#english).
- Retains 0.1.8's two-way conversation sync, merged recovery replies, time separators, persistent pet topmost behavior, images/files, unread indicators, Markdown, themes, font sizes, and reading mode. Bridge and attachment proxy requirements remain in the [conversation and attachments guide](docs/conversation-attachments.md#english-summary).

The user has confirmed the Tauri/WebView2 preview. This confirms the preview only, **not complete Windows security, DPAPI, transparent composition, IME, multi-monitor DPI, or SmartScreen acceptance**. The package is unsigned and has no automatic updates. There are no measured Windows FPS/CPU/GPU/memory results and no 60/120fps promise.

### Appearance control

The current fish Home can use `fish_get_appearance` to read a text catalogue and server declaration, and `fish_set_appearance` to choose idle, coding, thinking or automatic presentation. Temporary selections last five minutes by default and at most thirty minutes. Offline takes precedence; real busy state and send locks are unchanged. Add the two tool names to the fish's existing allow-list after installation; permissions are not broadened automatically.

### Desktop 0.1.6 improvements

- At its regular anchor, chat sits **16px closer horizontally** and **8px closer vertically** to the character; it still switches sides or fits within the work area near screen edges.
- The compact window is now **384×500**, adding reading space upward while retaining the separate reading mode.
- A **green status dot** indicates a working connection; it returns to gray when unconfigured or offline, with status text still visible.
- The **settings gear moves into the chat title bar**; character context-menu and tray entries remain available.
- Chat supports a common **safe Markdown subset**, with a default medium-text line height of **1.5**. HTML is not executed, remote images are not loaded, links do not navigate, and content exceeding the parsing budget is preserved in full as text.

These UI capabilities are retained from earlier versions, not new 0.2.0 features. Neither the historical 0.1.6 preview nor confirmation of the WebView2 preview replaces complete native Windows acceptance.

<a id="requirements"></a>

## Requirements and permissions

- **Exact server versions**: Node.js `>=24.9.0`, `@ssamurias/dsh-fish` **1.1.3**, and `@deepseek-ai/dsh` **0.2.2-rc.5**. Other host or fish versions are rejected pending interface verification.
- **Existing fish and Web host**: an initialized Home session, in the same DSH process and Web profile as this plugin. The host must provide `webServer`, `connection`, `pluginPackages`, `dshHomePath`, and the native configuration editor. Server deployment is based on Debian; DSH Desktop hosts and pure headless operation are not supported here.
- **Windows 10/11 x64 + Microsoft Edge WebView2 Evergreen Runtime**: this is the existing chat-client baseline. Desktop observation Beta additionally requires **Windows 10 2004+/11**, a supported local display mode, and successful window exclusion; it does not support capture on every Windows 10 installation. No local Node, DSH, or model SDK is required. Do not assume WebView2 is installed on every Windows machine; obtain it from [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) if missing. Full native Windows acceptance remains outstanding; user preview confirmation, offline tests, and Linux cross-builds do not establish complete security, DPAPI, native transparency, IME, multi-monitor DPI, or SmartScreen verification.
- **Directory and network**: an explicit absolute path to the existing fish data on the DSH host, plus an HTTPS endpoint you deploy. The plugin does not configure DNS, certificates, or Nginx.
- **The Key grants owner-level private-chat access**: it can read recent conversation and send messages, including use of the fish's authorized tools. All clients share one persistent Key that survives restarts. There is no per-device revocation, read-only scope, or QR pairing. Do not share it or reuse a model API key.
- **Scope**: one instance connects one fish data directory to its current Home session. Legacy text routes remain available; full conversation and attachment routes are capability-negotiated, and the desktop supports a safe Markdown subset. The chat API has no CORS support and rejects `Origin`, so it cannot be used directly by a browser extension.

<a id="deploy"></a>

## Install and configure in DSH Web

These steps are for a fresh installation. **Existing 0.2.x users must migrate their state first**, following [the upgrade instructions](#migration). `/absolute/...` and `api.example.com` below are placeholders.

### 1. Add and enable the plugin

In DSH Web, open **Plugins → Add plugin → Install third-party plugin** (`插件 → 添加插件 → 安装第三方插件`). Enter this direct release asset URL in the package/address field:

```text
https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/dsh-fish-bridge-0.4.0.tgz
```

After installation, click **Enable now** (`立即启用`), refresh the page, and sign in as the **owner**. Open **Settings → dsh-fish-bridge**. No source checkout or manual Key generation is required.

On **first enablement**, `ctx.dshHomePath('dsh-fish-bridge')` creates a private `0700` directory under **`DSH_HOME/dsh-fish-bridge`** and a `0600` `api-key` file. Initialization happens only when the directory does not exist. An existing directory with a missing or damaged Key, invalid permissions, or forbidden links fails explicitly; credentials are never silently replaced.

The bundle supplies an explicit unconfigured state. Only the setup page runs; **the chat port stays closed**:

```json
{"fishRoot":null,"publicUrl":null,"port":17323,"timeZone":"Asia/Shanghai"}
```

### 2. Connect the existing fish

Fill all four fields and click **保存连接配置** (Save connection configuration). Example after setup:

```json
{"fishRoot":"/absolute/path/to/fish-data","publicUrl":"https://api.example.com/fish/v1/","port":17323,"timeZone":"Asia/Shanghai"}
```

- `fishRoot`: the existing fish's data root **on the DSH host**, not a Windows path or the nested `home/` directory. The plugin does not create or move fish data.
- `publicUrl`: a complete HTTPS URL ending in `/fish/v1/`, with no credentials, query, or fragment.
- `port`: an integer from `1024` to `65535`; `timeZone`: a valid time zone, such as `Asia/Shanghai`.

The server independently validates the fields, directories, versions, fish process, Home, and session before saving through the host's **`configEditor`**. Message submission also verifies the mounted fish identity. **`ctx.pluginPackages`** resolves installed package paths; no manual `packageDir` is needed. Pending or uncertain bridge requests prevent configuration changes. See [bridge.patch.example.yml](deploy/bridge.patch.example.yml).

### 3. Configure HTTPS

After setup, the bridge listens only on **`127.0.0.1:17323`**, or your configured port. `publicUrl` records the connection address; it does not provision HTTPS.

1. Use [nginx-location.example.conf](deploy/nginx-location.example.conf) to forward `/fish/v1/` unchanged to the loopback port. Do not expose the HTTP listener directly.
2. Define `limit_req_zone $binary_remote_addr zone=fish_bridge:10m rate=5r/s;` once in Nginx's **`http` context**, then place the example location in a TLS-enabled `server`. The zone declaration cannot go inside `server` or `location`.
3. Preserve `Authorization` and `Origin`. Do not retry upstream POSTs or redirect the API to a browser login page. Keep DSH Web's login protection.
4. Store the actual proxy configuration in the system Nginx directory and run `nginx -t` before reloading. The repository contains public examples only; `deploy/` is not included in the plugin bundle.

Production state lives under DSH home, configuration is managed by the DSH profile, and proxy configuration belongs to Nginx. None of these depend on a development checkout. The four configuration fields contain no Key.

<a id="connect"></a>

## Connect the Windows client

1. In **Settings → dsh-fish-bridge**, confirm the bridge is ready and HTTPS is deployed. Click **查看 Key → 复制 Key** (Show Key → Copy Key). It hides after 30 seconds or when the window loses focus.
2. Ensure WebView2 Evergreen Runtime is installed. Existing Electron users must first exit and back up as described in [desktop migration](#desktop-migration). Extract the entire WebView2 ZIP and run `Fish Desktop WebView2.exe`; for a new connection, enter the HTTPS address and dedicated Key in its separate settings window, without `Bearer `, spaces, or newlines.
3. Save the connection. The client encrypts the Key using the current Windows user's DPAPI and does not reveal a saved Key. Avoid screenshots of credentials and clear clipboard history after pasting.
4. Click the character to open chat; dragging only moves the window. Enter sends, Shift+Enter inserts a newline, and IME composition does not submit. Reading mode, light/dark themes, and text sizes are available.

**Example:** discuss a video with the fish in DSH Web, then ask from the desktop, “Which part of that video stayed with you?” The server validates the Key and input, locates the current Home, and submits the original text. Web and desktop share the real conversation. Home rotation is resolved by the server; clients do not choose a session ID. Sending becomes part of the fish's experience; connecting and reading history do not call a model. See the [WebView2 desktop guide](apps/desktop-tauri/README.md).

<a id="desktop-migration"></a>

### Migrate from Electron 0.1.8 and roll back

1. Exit the old Fish Desktop and any WebView2 instances, then **back up the entire** `%APPDATA%\fish-desktop-client\` directory. Preserve the original UUID and `progress.json` for an unknown result and have the owner verify it. Never run old and new clients against copied pending state at the same time.
2. The new application uses `%APPDATA%\fish-desktop-tauri\`. Initial migration reads the old connection, preferences, and progress **without overwriting, renaming, or deleting the old directory**. WebView2 caches use the new application identity, not the Electron profile.
3. If the old Key cannot be decrypted, the application retains the original endpoint and pending UUID and asks you to re-enter the Key for **that same address**. It never falls back to plaintext. DPAPI ciphertext is not a cross-machine/user credential transfer, and the new configuration cannot be read directly by the old Electron client.
4. Unknown submissions are queried by their original UUID, never resent after an upgrade or restart. Before rollback, exit the new client and reconcile pending state on both sides. New cursors and requests do not automatically synchronize back to the old directory; rollback must not bypass an unknown outcome.

See the [new host's migration guide](apps/desktop-tauri/README.md#迁移与回退). This migrates only Windows client state, not fish data or the server ledger. Bridge 0.3.3 does not need reinstalling solely for the desktop host change, but this observation Beta requires Bridge 0.4.0.

## Troubleshooting

- **No chat port after installation**: enable the plugin first. Both connection fields being `null` means setup is still required. Check exact versions, the native editor, the fish root, and the initialized Home if saving fails.
- **Startup or Key errors**: check `0700` / `0600` permissions, the DSH user, and state migration. An existing directory never gets a replacement Key automatically.
- **Connection failure or HTML response**: check the certificate, complete URL, trailing slash, and proxy path. HTTP, redirects, and invalid certificates are rejected.
- **`401` / `403`**: check the dedicated Key. Management routes require DSH owner authentication; a bridge Key cannot replace it. The chat API intentionally rejects `Origin`.
- **`409` / `422 rewrite_blocked`**: busy sessions, rotation, configuration changes, or the native guard can reject submission. No automatic queue is created. Expired event cursors trigger history resynchronization.
- **Timeout, `uncertain`, or `404` for a submitted UUID**: unknown does not mean unsent. Keep the original UUID and query only. **Do not create another UUID, delete `progress.json`, or create a new session to hide an unknown result.** The owner must verify in DSH Web.
- **DPAPI or corrupted configuration**: retain pending UUIDs and exit the client before repair. Encrypted credentials are bound to the Windows user environment; the client does not fall back to plaintext or default connections.

<a id="reference"></a>

## Architecture and adapter boundary

```mermaid
flowchart LR
    Desktop["WindowsDesktop"] -->|HTTPS_Bearer| Proxy["HTTPSProxy"]
    Proxy -->|Loopback| Plugin["dsh_fish_bridge"]
    subgraph DshProcess["DSH_Web_Process"]
        Settings["OwnerSettings_configEditor"] --> Plugin
        Plugin --> Adapter["legacy_fish_1_1_3"]
        Adapter -->|OriginalText| Home["CurrentHomeSession"]
        DshWeb["DSHWeb"] <--> Home
        Home -->|HostEvents| Tracker["RequestReplyTracking"] --> Plugin
    end
    Plugin --> Ledger["PrivateKey_SQLite"]
```

`packages/dsh-plugin/` owns the plugin, settings, HTTP, deduplication, and event correlation. `adapters/` isolates fish internals. `apps/desktop-tauri/` is the current Rust/WebView2 thin client without a model SDK; `apps/desktop/` retains the old Electron implementation and shared UI/assets. The standard bundle loads by package name; production does not watch source or private state for code changes. The desktop host change does not alter the server architecture.

**The legacy adapter still depends on private fish interfaces.** `legacy-fish-1.1.3` uses `home.json`, `instance.json`, `.talk-session.lock`, `lib/{guard,identity,turns}.js`, `home/`, and `fish:identity`, and encapsulates the `dsh-fish/source` and `dsh-fish/busy` conventions. A future upstream original-text submission API should get a new adapter, rather than switching to prompt-wrapped `/say` calls.

`Config` implements Standard Schema validation and the plugin supplies its own settings page. DSH's static Schemastery schema export marks it `unsupported`; this does not prevent configuration saves or runtime loading.

The core also depends on `sessionController`, `sessionQuery`, `agents`, `session/event`, `agent/inbox/claimed`, and session/rpcId/turn correlation. Settings use `webServer`, `connection.admit()`, settings slots, `configEditor`, `dshHomePath`, and `pluginPackages`. Fish upgrades require adapter checks; DSH upgrades also require lifecycle, submission, event, authentication, and client module checks.

## API input and output

Base path: `/fish/v1/`. Every request requires `Authorization: Bearer <Key>`. URL tokens and `Origin` are rejected. Only `events` accepts query parameters. Server validation is independent of client validation.

- `GET status` → 200: protocol version, plugin build, current session, busy state, and event cursor; no model call.
- `POST messages` → 202: exactly `{requestId,text}`. Requires a lowercase UUID v4, nonempty text up to 4000 UTF-16 code units, and valid UTF-8 JSON up to 24 KiB. Compression, invalid controls, extra fields, and native guard matches are rejected.
- `GET messages/<requestId>` → 200: request status and actual reply.
- `GET events?after=0&limit=100` → 200: both parameters required, up to 100 events per page. An expired cursor returns `409 cursor_expired`.
- `GET history` → 200: up to 100 recent human/assistant text messages from the current model-visible session, not a complete archive.

**Example input** after discussing a video. The UUID and `session-example` below are fictional; the server selects the real session.

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","text":"Which part of that video stayed with you?"}
```

**Output:** submission returns 202 with a request record. Once completed, querying it returns 200, for example:

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","status":"completed","sessionId":"session-example","reply":"The question it asked at the end.","error":null}
```

This succeeds because the Key, fields, encoding, native guard, fish identity, session, and availability checks pass. The bridge persists the UUID and text hash, submits original text, and correlates the actual reply through host events. The example is not a scripted response. Only assistant text is returned, not reasoning, tool arguments, or system prompts; the client does not execute HTML; version 0.1.6 supports a safe Markdown subset without remote image loading or link navigation.

**Rejected examples:** text matching the native rewrite guard returns `422 rewrite_blocked` without a model call. Extra `sessionId`, `owner`, or `model` fields return `400 invalid_message`; a wrong Key returns `401 unauthorized`.

States progress through `submitting → accepted → running → completed / failed`, with `uncertain` for an unconfirmed outcome. The same UUID and text return the original record; different text returns `409 request_id_conflict`. **Idempotency is not permission to retry delivery.** Clients persist a UUID before one POST and only query after an unknown result. Restart never resends a message.

## Authentication and credentials

Management reads, Key display, and configuration saves require host trust validation and owner identity. Saves additionally require a same-origin browser request. Anonymous users, members, cross-site requests, and bridge Bearer credentials do not get management access. The Key stays out of configuration, generic descriptors, client bundles, URLs, and logs. Management responses are not cached.

DSH owner login links and signed cookies grant owner access; do not share them. The plugin cannot distinguish people sharing the same owner cookie. Current WebView2 application data lives under `%APPDATA%\fish-desktop-tauri\`; old Electron data remains under `%APPDATA%\fish-desktop-client\`. They do not share writable state. DPAPI protects stored credentials, not against a compromised Windows user session. The client connects only to its configured HTTPS host and never follows redirects.

<a id="migration"></a>

## Upgrade the bridge from 0.2.x and maintain state

**Upgrading from 0.2.x crosses the configuration change introduced in 0.3.x; an upgrade to 0.4.0 still requires migrating the existing ledger before first enablement.** Do not initialize fresh state and discard SQLite. Existing 0.3.x installations retain their four configuration fields, Key, and ledger when upgrading to 0.4.0; the `replyMessages` column was introduced in 0.3.3, not this release. Disable desktop observation and keep a complete backup before upgrading; restore the old-version backup for rollback. See the [upgrade guide](docs/conversation-attachments.md).

1. Ensure the fish and bridge have no running, queued, or uncertain requests. Verify unknown results in DSH Web. Disable the old bridge through plugin management and confirm its listener and SQLite database are closed. If the host requires a restart, wait for all shared DSH sessions to become idle.
2. Back up the complete private state, profile configuration, and proxy configuration with encryption. Retain `api-key`, `bridge.sqlite`, and any `bridge.sqlite-wal` / `bridge.sqlite-shm`; copying only an open SQLite main file is insufficient.
3. Move the complete state to **`DSH_HOME/dsh-fish-bridge`** before enabling 0.4.0. Preserve access for the DSH user, directory mode `0700`, and Key mode `0600`. Do not overwrite an existing target or share this directory between running instances.
4. Replace `adapter.root` with `fishRoot`; keep `publicUrl`, `port`, and `timeZone`; remove `adapter`, `stateDir`, and `keyFile`. Install 0.4.0 with only the [four fields](#deploy), then check the saved settings, original Key, and event cursor.
5. Move any Nginx include out of the source directory into the system configuration directory, update the reference, validate, and reload. **The fish's own data stays in place.**

Backups must retain the complete private state. Losing SQLite loses deduplication and event cursors. Fish identity and full history remain in fish data and DSH home; the bridge ledger is not the authoritative fish history. Restart reconciles outcomes without resending.

## Advanced installation and verification

<details>
<summary>Offline CLI installation, development, and read-only checks</summary>

Download the plugin `.tgz` and shared `SHA256SUMS` from **v0.4.0** into `/absolute/path/to/fish-bridge-release`. Confirm the plugin archive reports `OK`, then install into the intended Web profile. Checksums from older tags do not verify these packages:

```bash
cd /absolute/path/to/fish-bridge-release
sha256sum --check --ignore-missing SHA256SUMS
dsh plugin --profile web add /absolute/path/to/fish-bridge-release/dsh-fish-bridge-0.4.0.tgz --ignore-scripts
```

Checksums cover only downloaded files. An offline host must already have the profile's required dependencies. Follow the Web settings flow afterward; do not generate a Key manually.

For development, use `npm test`, `npm pack --dry-run`, and `npm pack`, then install the resulting `.tgz` in an isolated Web profile. `link:` development installs are not currently supported because their resolution scope may not find the profile's fish package. Tests use temporary state and mock host services, without sending messages to a real fish. Plugin packaging does not build Windows; see the [WebView2 desktop guide](apps/desktop-tauri/README.md) for current builds and native checks, or the [historical Electron build reference](apps/desktop/README.md#build).

For read-only and rejection-path checks, extract the plugin and run:

```bash
node /absolute/path/to/fish-bridge-release/package/packages/dsh-plugin/smoke.mjs https://api.example.com/fish/v1/ /absolute/path/to/dsh-home/dsh-fish-bridge/api-key
```

This prints no Key or conversation text, sends no valid chat, and makes no model call. A real chat test is an owner action and becomes part of the fish's experience.

</details>

Key rotation is explicit maintenance: disable the bridge, back up the complete state, archive and remove the old `api-key`, then run the bundled `packages/dsh-plugin/generate-key.mjs` against the same private directory. Reload and update all clients. Do not overwrite a live Key or delete SQLite. Pending requests permit Key updates only for the same API address.

To uninstall, use `dsh plugin --profile web remove dsh-fish-bridge`, remove the corresponding profile entry and dedicated Nginx include, and retain private state and fish data. Publish only source, public examples, and release artifacts. Redact credentials, real conversations, and local configuration before opening [GitHub Issues](https://github.com/DuneLemming/dsh-fish-bridge/issues).

## Current scope and further validation

- **Windows first**: the host is now Tauri/WebView2. Chrome extensions, macOS, and mobile clients are on hold; no Linux desktop package is provided either.
- **Native validation has limits**: transparent animations, native dragging, IME, DPAPI migration, multi-monitor DPI, attachments, and unknown-result recovery still need broader native checks. Preview confirmation does not mean the entire checklist passed.
- **Measure performance separately**: the lightweight host is no longer a future proposal, but a small download does not establish CPU/GPU, power, memory, or frame-rate gains. Account for WebView2 Runtime costs separately.

<a id="license"></a>

## License and credits

**Code is [MIT](LICENSE); character assets are not.** The character, four animations, derived icon, and character-containing screenshots are [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/): attribution, noncommercial use, and share alike. The Windows package cannot be commercially distributed as an entirely MIT product. The plugin `.tgz` contains no character assets.

- Animation/upstream project author: **PC2005-cloud**, [dsh-pet](https://github.com/PC2005-cloud/dsh-pet). The four original animations are unchanged assets from `dsh-pet@0.4.9`; the added thinking asset has a pinned source commit and checksum in the [appearance guide](docs/appearance.md).
- Character “溟月”: [上善无形](https://space.bilibili.com/4456176); DeepSeek maid whale-girl design: [ZipZipPipe](https://space.bilibili.com/4168597).
- [Original permission statement](https://www.bilibili.com/opus/1247156596114456581). This is community fan art, **not an official DeepSeek character**.

This project does not reuse dsh-pet's host/chat/persona/standalone code. Cropping, format conversion, or embedding assets in a UI does not change their license. Preserve attribution and upstream links; see the [desktop license](apps/desktop/LICENSE).
