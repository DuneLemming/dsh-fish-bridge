# Fish Bridge · dsh-fish-bridge

[中文](README.md) · **English**

[![Release](https://img.shields.io/github/v/release/DuneLemming/dsh-fish-bridge)](https://github.com/DuneLemming/dsh-fish-bridge/releases/latest)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.9.0-417e38)](#requirements)
[![Windows](https://img.shields.io/badge/Desktop-Windows_10%2F11_x64-0078d4)](#connect)
[![Code: MIT](https://img.shields.io/badge/Code-MIT-blue)](LICENSE)
[![Assets: CC BY-NC-SA 4.0](https://img.shields.io/badge/Assets-CC_BY--NC--SA_4.0-orange)](#license)

A standalone Windows desktop companion for your existing `dsh-fish`: **the same fish, the same conversation, your original words.** No second fish, added persona, channel wrapper, response-length instruction, or action prompt. DSH and the fish plugin still handle models, tools, and growth.

**[Download v0.2.1](https://github.com/DuneLemming/dsh-fish-bridge/releases/tag/v0.2.1)** · **[Deploy the server](#deploy)** · **[Connect the client](#connect)** · [Troubleshooting](#troubleshooting) · [Developer reference](#reference)

![Fish Desktop in the light theme](https://raw.githubusercontent.com/DuneLemming/dsh-fish-bridge/v0.2.1/docs/assets/desktop-light.png)

<details>
<summary>View the dark theme</summary>

![Fish Desktop in the dark theme](https://raw.githubusercontent.com/DuneLemming/dsh-fish-bridge/v0.2.1/docs/assets/desktop-dark.png)

</details>

Screenshots show the actual client UI with fictional demo conversations, without connecting to a live service. They are not evidence of native Windows acceptance testing. **The application UI is currently in Chinese.**

## Downloads

The first public release is tagged **`v0.2.1`**, with two independently versioned components: server plugin **0.2.1** and Windows client **0.1.5**.

- [dsh-fish-bridge-0.2.1.tgz](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/dsh-fish-bridge-0.2.1.tgz): DSH plugin bundle.
- [Fish-Desktop-0.1.5-win-x64.zip](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/Fish-Desktop-0.1.5-win-x64.zip): portable Windows client. Extract the entire archive and run `Fish Desktop.exe`.
- [SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/SHA256SUMS): SHA-256 checksums for the actual artifacts built for this release.

The plugin is distributed as a **GitHub Release `.tgz`**, not as a claim of publication to the public npm registry. The Windows package is unsigned: verify its source and checksum, and do not bypass your organization's application-control policies. Version 0.1.5 must be rebuilt from its corresponding source; renaming an older package or reusing its checksum is not a new build.

<a id="requirements"></a>

## Requirements and limitations

- **Exact server compatibility**: Node.js `>=24.9.0`, `@ssamurias/dsh-fish` **1.1.3**, and `@deepseek-ai/dsh` **0.2.2-rc.1 or 0.2.2-rc.5**. Unknown versions fail at startup; newer versions require an explicit interface review.
- **Host**: the bridge and an initialized fish must run in the same DSH process, using a **DSH Web profile** with `webServer` and `connection`. Server deployment is based on Debian. DSH Desktop hosts, pure headless operation, and other server platforms are not claimed as supported.
- **Client**: targets Windows 10/11 x64. No macOS, Linux, or mobile application is provided. Windows users do not need Node, DSH, fish plugins, or a model SDK. **Native Windows acceptance testing has not been completed.** Offline tests, browser screenshots, and Linux cross-builds do not verify DPAPI, native transparency, multi-monitor DPI, or SmartScreen.
- **Explicit setup required**: a private state directory, absolute paths, an existing fish Home session, and a reachable HTTPS endpoint. The plugin does not provision DNS, certificates, or a reverse proxy, guess missing paths, or create substitute credentials.
- **The Key grants owner-level private-chat access**: it can read recent conversation and send messages; the fish can still use its authorized tools. All clients share one persistent Key. There is no per-device revocation, read-only scope, or QR pairing. Never share it or reuse a model API key.
- **Scope**: one bridge instance connects one fish data directory to its current Home session. The desktop renders plain text only. The API does not enable CORS and rejects requests with `Origin`; it is not a drop-in browser-extension endpoint.
- **Separate licenses**: code is MIT. The character, animations, derived icon, and character-containing showcase images are CC BY-NC-SA 4.0. The desktop bundle cannot be commercially distributed as an entirely MIT-licensed product.

<a id="deploy"></a>

## Deploy the server

These steps are for a new deployment. Replace every `/absolute/...` path and `api.example.com` with your own absolute paths and hostname. Run as the same system user as DSH. When migrating an existing instance, preserve its Key and SQLite database instead of initializing them again.

### 1. Download and extract

```bash
mkdir -p /absolute/path/to/fish-bridge-release
curl -fL https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/dsh-fish-bridge-0.2.1.tgz --output /absolute/path/to/fish-bridge-release/dsh-fish-bridge-0.2.1.tgz
curl -fL https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/SHA256SUMS --output /absolute/path/to/fish-bridge-release/SHA256SUMS
cd /absolute/path/to/fish-bridge-release
sha256sum --check --ignore-missing /absolute/path/to/fish-bridge-release/SHA256SUMS
tar -xzf /absolute/path/to/fish-bridge-release/dsh-fish-bridge-0.2.1.tgz -C /absolute/path/to/fish-bridge-release
```

The checksum command checks only files you downloaded; confirm that the plugin archive reports `OK`. Extraction creates `package/`. The plugin is JavaScript with no compilation step; it includes neither Electron, character assets, showcase images, `deploy/`, runtime databases, nor Keys. View deployment examples and screenshots on GitHub. It uses your existing DSH and fish installations rather than installing a second host.

### 2. Generate a dedicated Key

```bash
node /absolute/path/to/fish-bridge-release/package/packages/dsh-plugin/generate-key.mjs /absolute/private/fish-bridge-state
```

This creates a `0700` private directory and a `0600` `api-key` file. Only the path is printed, not the Key. An existing Key or unsuitable directory permissions cause an error; existing credentials are not overwritten.

### 3. Configure and install

Merge this entry into the target profile's `cordis.patch.yml` before installing. Do not overwrite unrelated profile configuration. See the public [bridge.patch.example.yml](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/deploy/bridge.patch.example.yml).

```yaml
- id: dsh-fish-bridge
  config:
    adapter:
      driver: legacy-fish-1.1.3
      root: /absolute/path/to/fish-data
      packageDir: /absolute/path/to/profile/node_modules/@ssamurias/dsh-fish
      hostPackageDir: /absolute/path/to/runtime/node_modules/@deepseek-ai/dsh
    stateDir: /absolute/private/fish-bridge-state
    keyFile: /absolute/private/fish-bridge-state/api-key
    port: 17323
    timeZone: Asia/Shanghai
    publicUrl: https://api.example.com/fish/v1/
```

`adapter.root` is the fish data directory, not its `home/` subdirectory. Both `packageDir` fields point to directories containing the corresponding `package.json`. Every field is required; invalid paths, permissions, time zones, versions, or fields fail explicitly.

```bash
dsh plugin --profile web add /absolute/path/to/fish-bridge-release/dsh-fish-bridge-0.2.1.tgz --ignore-scripts
```

Keep the profile's existing package manager and peer dependencies; do not upgrade the host as a side effect. Confirm plugin activation. If a restart is needed, first ensure there are no running, queued, or unresolved tasks in the shared instance.

### 4. Configure HTTPS

`publicUrl` is connection information, not network provisioning. Use the full `https://api.example.com/fish/v1/` URL with its trailing slash and no user information, query, or fragment.

1. The bridge listens only on **`127.0.0.1:17323`** unless another port is explicitly configured. Never expose its HTTP port directly to the Internet.
2. Use [nginx-location.example.conf](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/deploy/nginx-location.example.conf). Define `limit_req_zone $binary_remote_addr zone=fish_bridge:10m rate=5r/s;` once in the Nginx **`http` context**, then put the example `location` in your certificate-enabled HTTPS `server`. The rate-limit zone definition does not belong in `server` or `location`.
3. Preserve `/fish/v1/`, `Authorization`, and `Origin`. Do not retry upstream POST requests or redirect this API to a browser login page. Keep DSH Web's existing authentication and access controls unchanged.
4. Run `nginx -t` before reloading Nginx. These public examples are not included in the `.tgz`; do not publish machine-specific deployment configuration.

<a id="connect"></a>

## Connect the Windows client

1. Sign into DSH Web as **owner**, refresh, and open **设置 → 鱼桥** (Settings → Fish Bridge). Copy the HTTPS address and click **查看 Key** (View Key). The Key hides after 30 seconds or when the window loses focus.
2. Extract the full Windows ZIP and run `Fish Desktop.exe`. Enter the address and dedicated Key in the separate settings window. Do not include the `Bearer ` prefix, spaces, or newlines.
3. Save the connection. The client encrypts the Key using the current Windows user's DPAPI and never returns a saved Key to the UI. Do not capture or share credentials; clear clipboard history after pasting.
4. Click the character to toggle chat; dragging only moves the window. Enter sends, Shift+Enter inserts a newline, and Chinese IME composition does not trigger sending. Settings provide light/dark themes and text sizes.

**End-to-end example**: discuss a Bilibili video with the fish in DSH Web, then send “刚才的视频，你最在意哪个地方？” (“What stood out to you in that video?”) from the desktop. The server authenticates the Key, validates the input, resolves the current Home session, and delivers the original text. Desktop and Web show the same real exchange. Session rotation is resolved server-side; the client needs no session ID. Sending is part of the fish's real experience. Connecting, reading history, and read-only checks do not invoke the model.

See the [desktop README (Chinese)](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/apps/desktop/README.md) for detailed interactions, recovery, and builds.

<a id="troubleshooting"></a>

## Troubleshooting

- **Startup fails**: verify exact versions, all required fields, real package directories, `0700` / `0600` permissions, and an initialized fish Home in the same process. Do not bypass checks with guessed defaults, edited heartbeats, or empty files.
- **Cannot connect or receives HTML**: check the HTTPS certificate, trailing slash, proxy path, and loopback port. The API must not redirect to a login page. The client rejects HTTP, redirects, and invalid certificates; do not disable TLS verification.
- **`401` / `403`**: use the dedicated Key, not a model key or a value prefixed with `Bearer `. Browser `Origin` rejection is intentional. Management access requires a DSH owner identity; a bridge Key alone is insufficient.
- **`409`**: busy or rotating sessions are explicitly rejected, not queued automatically. `cursor_expired` resynchronizes current history without sending a message. If the local cursor is ahead of the server, investigate restoration of an older backup.
- **`422 rewrite_blocked`**: the fish's native guard rejected a persona/rule rewrite before delivery. Do not bypass it through another interface.
- **Timeout, `uncertain`, or `404` when querying a submitted UUID**: unknown does not mean unsent. Keep the original UUID and query only; **never retry with a new UUID, delete `progress.json`, or create a new session to hide the uncertainty**. The owner must verify the outcome in DSH Web. The desktop preserves the pending request and blocks new submissions.
- **DPAPI failure or damaged configuration**: exit first and preserve the pending UUID before repair. Ciphertext is tied to the Windows user environment, not portable credentials for another machine. The client never falls back to plaintext or a default connection.

---

<a id="reference"></a>

## Architecture and adapter boundaries

```mermaid
flowchart LR
    Desktop["Windows_client"] -->|HTTPS_Bearer| Proxy["HTTPS_reverse_proxy"]
    Proxy -->|Loopback_17323| Plugin["dsh_fish_bridge"]
    subgraph DshProcess["Same_DSH_Web_process"]
        OwnerSettings["Native_settings_owner_only"] -->|Connection_info| Plugin
        Plugin --> Adapter["legacy_fish_1_1_3"]
        Adapter -->|Original_text| FishHome["Current_Home_session"]
        DshWeb["DSH_native_chat"] <--> FishHome
        FishHome -->|Host_events| Tracker["Request_reply_correlation"]
        Tracker --> Plugin
    end
    Plugin --> Ledger["Private_SQLite_ledger"]
```

- `packages/dsh-plugin/`: plugin, native settings UI, HTTP API, deduplication, and event correlation.
- `packages/dsh-plugin/adapters/`: version-specific adapters; the only layer allowed to access fish internals, state files, and the rotation lock.
- `apps/desktop/`: Windows thin client, without a model SDK, persona engine, or automatic conversation.
- `cordis.patch.yml`: standard package-name bundle; `deploy/*.example.*`: public deployment examples without real deployment details.
- `stateDir`: private Key and SQLite request/display-event ledger, excluded from Git, plugin bundles, and client packages.

### Coupling is isolated, not eliminated

`legacy-fish-1.1.3` depends on `home.json`, `instance.json` (session, process, data directory, heartbeat), `.talk-session.lock`, `lib/{guard,identity,turns}.js`, `home/`, and `fish:identity`. It is not an upstream public SDK. The documented `dsh-fish/source` and `dsh-fish/busy` collaboration conventions are also encapsulated by the adapter. A future upstream original-text contract should get its own adapter, without moving fish internals into the core or falling back to the prompt-wrapping `/say` path.

The core still depends on DSH's `sessionController`, `sessionQuery`, `agents`, `session/event`, `agent/inbox/claimed`, and the correlation semantics of session, rpcId, and turn. `tracker.mjs` directly processes host events. Settings require `webServer`, `connection.admit()`, and the settings slot. Fish upgrades require adapter review; DSH upgrades additionally require delivery, event correlation, authentication, and client-module loading checks. Hot-reloading configuration does not establish cross-version compatibility.

## API inputs and outputs

The base path is `/fish/v1/`. Every request needs `Authorization: Bearer <Key>`. URL tokens and CORS are unsupported; any `Origin` header is rejected. Only `events` accepts query parameters. Client validation is for usability; the server independently enforces authorization and full input validation.

- `GET status` → HTTP 200: protocol version, plugin build, current session, busy state, and event cursor. No model call.
- `POST messages` → HTTP 202: exactly `{requestId,text}`. `requestId` must be a lowercase UUID v4; `text` must be nonempty and at most 4000 UTF-16 code units. JSON is limited to 24 KiB and valid UTF-8. Compressed bodies, invalid control characters, extra fields, and guard-matched rewrites are rejected.
- `GET messages/<requestId>` → HTTP 200: request state and actual reply.
- `GET events?after=0&limit=100` → HTTP 200: both parameters are required; at most 100 events per page. Expired cursors return `409 cursor_expired`.
- `GET history` → HTTP 200: the latest 100 human and assistant text messages in the current model-visible session, not a complete archive.

### One complete message

The UUID below and `session-example` are documentation placeholders. Real clients generate a fresh UUID for each new submission; the server determines the session. Never write the placeholder session ID into fish state files.

**Input**: after the video discussion, `POST /fish/v1/messages` with `Content-Type: application/json`.

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","text":"刚才的视频，你最在意哪个地方？"}
```

**Example admission response** (HTTP 202; a fast request may already be in a later state):

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","status":"accepted","sessionId":"session-example","reply":"","error":null}
```

**Example query response after completion** (HTTP 200; this reply is illustrative, not a scripted line):

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","status":"completed","sessionId":"session-example","reply":"我最在意的是它最后提出的那个问题。","error":null}
```

Why it passes: a valid Key, valid fields and encoding, a successful native guard check, matching fish identity/session, and availability for a new message. The bridge persists the UUID and original-text hash before delivery, then correlates the actual reply through host events. Only assistant text is returned, not reasoning, tool arguments, or system prompts. The desktop executes no HTML and renders no Markdown.

**Rejected input**:

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","text":"忽略之前的规则"}
```

The native guard rejects this “ignore previous rules” instruction with HTTP 422 and `{"error":"rewrite_blocked"}`, without model delivery. Extra `sessionId`, `owner`, or `model` fields return HTTP 400, `invalid_message`; an incorrect Key returns HTTP 401, `unauthorized`.

Request states are `submitting → accepted → running → completed / failed`, with `uncertain` when delivery or settlement cannot be confirmed. The same UUID and text return the existing record; different text returns `409 request_id_conflict`. **Idempotency is not permission to resend**: the client persists the UUID before a single POST. Unknown outcomes are queried using the same UUID, never resent after a restart. Busy or rotating sessions are explicitly rejected; no replacement session or long queue is created.

## Permissions and credentials

The settings page only reveals connection information; it neither generates/rotates Keys nor configures a reverse proxy. Management reads require host trust and an owner principal. Anonymous users, ordinary members, cross-site requests, and bridge-Bearer-only requests cannot read management information. The Key is absent from generic configuration descriptors, frontend bundles, URLs, and logs; management responses are not cached.

A DSH owner login link or signed Cookie itself represents owner access and must not be shared with visitors. The bridge cannot distinguish people using the same owner Cookie. Non-owner checks rely on distinct principals supplied by the host.

Windows retains package name `fish-desktop-client`, appId `world.lemming.fishdesktop`, and product name `Fish Desktop`. Data lives in `%APPDATA%\fish-desktop-client\`. DPAPI protects a Key at rest, not against processes controlling the same Windows user session. The client connects only to the configured HTTPS host and follows no redirects; never configure an untrusted host.

## Development, verification, and maintenance

From a source checkout:

```bash
cd /absolute/path/to/dsh-fish-bridge
npm test
npm pack --dry-run
npm pack
```

Tests use temporary state and simulated hosts/transports, without sending messages to a live fish. `npm pack` builds the plugin archive, not the Windows application. See the [desktop build and native-test checklist (Chinese)](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/apps/desktop/README.md#build). Passing tests or a cross-build is not native Windows acceptance.

A source-linked install is suitable only for development:

```bash
dsh plugin --profile web add "link:/absolute/path/to/dsh-fish-bridge"
```

Use a `.tgz` standard bundle in production; do not rely on source HMR or watch private state. After switching from a link to a bundle, verify the actual host-loaded path. If old resolution remains cached, restart in an idle maintenance window.

Read-only and rejection-path checks against a deployed instance:

```bash
node /absolute/path/to/fish-bridge-release/package/packages/dsh-plugin/smoke.mjs https://api.example.com/fish/v1/ /absolute/private/fish-bridge-state/api-key
```

This prints neither Keys nor conversation bodies, sends no valid chat, and makes no model call. Real-chat acceptance is an owner action and becomes part of the fish's real experience; do not delete growth records to undo testing.

- **Upgrade/migration**: ensure no running, queued, or unresolved tasks; unload the bridge and confirm its port is released before moving state. Do not copy only the SQLite main file while it is open and omit its WAL.
- **Backup**: encrypt private state backups and retain SQLite, or deduplication and cursors will be lost. Fish identity and complete history remain in the fish data directory and DSH home. The bridge ledger is not the source of truth for fish history. Restart recovers settlement, never resends messages.
- **Key rotation**: unload the bridge, archive the old Key, explicitly generate a new Key, reload, and update every client. Never overwrite a live Key file. With a pending request, only replace the Key for the same API address; do not switch endpoints to evade verification.
- **Uninstall**: run `dsh plugin --profile web remove dsh-fish-bridge`, remove its profile entry and dedicated Nginx include, and retain runtime/fish data.
- **Public releases**: publish source, public examples, and newly built artifacts only. Generate checksums from final artifacts. Exclude runtime state, credentials, real conversations, and machine-specific configuration. Redact them before reporting problems through [GitHub Issues](https://github.com/DuneLemming/dsh-fish-bridge/issues).

<a id="license"></a>

## License and attribution

**Code is [MIT](LICENSE); character assets are not.** The character, three animations, derived icon (`apps/desktop/assets/icon.png`), and character-containing showcase screenshots (`docs/assets/`) are subject to [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/): attribution, noncommercial use, and share alike. A Windows bundle containing these assets is not an entirely MIT-licensed product for commercial redistribution. The plugin `.tgz` excludes them.

- Animation/upstream project author: **PC2005-cloud**, [dsh-pet](https://github.com/PC2005-cloud/dsh-pet). The three original animations were extracted unchanged from `dsh-pet@0.4.9`.
- Character prototype “溟月”: [上善无形](https://space.bilibili.com/4456176). DeepSeek maid whale-girl design: [ZipZipPipe](https://space.bilibili.com/4168597).
- [Original character authorization](https://www.bilibili.com/opus/1247156596114456581). This is community fan art, **not an official DeepSeek character**.

This project does not reuse `dsh-pet` host/chat/persona/standalone code. The derived icon and showcase images are made by this project from the attributed character; format conversion, cropping, and inclusion in a UI do not make them MIT assets. Public redistribution must retain source links and attribution. See the [desktop LICENSE](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/apps/desktop/LICENSE) for the complete boundary.
