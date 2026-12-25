# Thread Titles for Orca

With a **local Codex, Claude Team or Grok Build chat** focused, run **Regenerate title** in Orca’s command palette or press **⌘⌃⇧R** (Command+Control+Shift+R) on macOS or **Super+Ctrl+Shift+R** on Linux. It names the current task using recent user and assistant messages. The command deliberately replaces even a custom name. **Undo thread title** restores the previous visible text for the last unchanged rename in this worker. This sets a name explicitly and cannot restore Orca’s automatic naming mode.

Open **Thread Titles** in the right sidebar. If already open, the confirmation appears there automatically. Check the chat name and choose **Regenerate**. **Cancel** is focused by default. Escape in the dialog or a 45-second timeout cancels. No conversation read or model call starts until you confirm. Automatic Codex first-turn naming remains a separate opt-in.

Orca’s [worker API](https://github.com/stablyai/orca/blob/ca1241115e9bdd3b9109ec956e5dae906a39b91a/docs/reference/plugin-host-api.md) cannot raise a window-wide dialog or open a hidden sidebar panel. The plugin uses an in-panel dialog with [Orca theme colors](https://github.com/stablyai/orca/blob/ca1241115e9bdd3b9109ec956e5dae906a39b91a/src/cli/skills/guides/orca-plugin-authoring/references/host-api.md). If the panel is closed, a desktop notification directs you there. Keep the chat selected. Use the palette if your desktop intercepts the chord. Like [T3’s shortcut handler](https://github.com/pingdotgg/t3code/blob/75f84b6b791981458f52f587693f48b2098b6101/apps/web/src/components/chat/useThreadLifecycle.tsx), the worker ignores overlapping regeneration requests.

## Install and update

Use current Orca Desktop on macOS or Linux. The manifest floor is 1.4.248. The build must also provide Node SQLite, host API 1.3 or newer, and matching CLI commands `agent show`, `agent read` and `chat rename`. For this preview run

```sh
orca plugin install https://github.com/o101k/orca-thread-titles.git --ref fix/desktop-focus
```

Review the trusted-worker grant and repeat with the fingerprint Orca prints. Run `orca plugin update o101k.thread-titles` for the installed ref or `orca plugin uninstall o101k.thread-titles` to remove it. After merge use `--ref master` for ongoing updates. A release tag pins a version when available. The manifest uses semantic versions. Recheck provider compatibility before approving an update.

Updating follows the original Git ref. If you installed a previous preview, record your settings, uninstall that copy and install the desired ref. Check `orca plugin list` for **0.2.1** and ensure only one copy is enabled. A stale version can still report “Orca worktree show failed.”

### Shortcut troubleshooting

Open a local native chat, wait for the tab selection to save and press the shortcut. Cancel in Thread Titles to check selection without sending content. If the CLI or runtime is unavailable, restart the desktop app and check `orca --version` and `orca agent show --help` inside Orca. Avoid sharing runtime metadata, raw command output or account details.

The [worker](https://github.com/stablyai/orca/blob/5d961cca2ef953c8648db6b8c0e4aaad11491214/src/main/plugins/workers/parent-process/plugin-worker-env.ts) supplies the profile through `ORCA_USER_DATA_PATH`. On macOS the plugin prefers the running app’s [bundled launcher](https://github.com/stablyai/orca/blob/5d961cca2ef953c8648db6b8c0e4aaad11491214/resources/darwin/bin/orca), which selects the runtime and sets Electron Node mode when needed. The plugin explicitly targets the local host. Opaque workspace identities are matched to exactly one [workspace.list row](https://github.com/stablyai/orca/blob/5d961cca2ef953c8648db6b8c0e4aaad11491214/src/main/plugins/workers/host-api/plugin-host-workspace-list.ts#L201). The project ID and unmodified path identify the saved tab group. Standalone folders keep their folder ID. No branch, current-directory or most-recent-chat guesses.

For local development clone the same branch, run `orca plugin validate .`, then `orca plugin dev load .`. After pulling updates run `orca plugin dev reload .`. Remove the development copy with `orca plugin dev unload .` before installing from Git. Existing titles remain. No build step is required. Grok’s optional SDK lives outside the plugin.

## Choose the matching account

Under Settings → Plugins → Thread Titles, **same-agent** selects only the chat’s provider. Selecting a specific provider further restricts eligible chats. **off** disables generation. There is no cross-provider fallback. Leave the new account settings blank to keep Claude and Grok disabled. Check your organization’s data and automation policy before enabling either.

Only local native chats in standard account homes qualify. Remote, terminal, managed-profile, provider-switched and custom-home sessions are excluded. **Confirm the exact account and organization for every Claude and Grok request.** Orca records a [home directory](https://github.com/stablyai/orca/blob/21486ed6cf99d3cd518d191660ccb5684c8cf954/src/main/acp/launch/acp-launch-registry.ts), but its [Grok launch metadata](https://github.com/stablyai/orca/blob/21486ed6cf99d3cd518d191660ccb5684c8cf954/src/main/acp/session/start/acp-launch-account-proof.ts) cannot prove who signed in. Do not confirm if unsure, if logins have changed, or if work and personal contexts overlap.

### Codex

Use the installed `codex` CLI with your approved ChatGPT login under `~/.codex`. Check `codex login status`. Keep the Codex model blank to prefer an advertised lightweight model, then the CLI default. The worker requires tool isolation and uses a temporary, ephemeral thread. Only Codex supports optional first-turn naming, off by default. It skips manual titles, aliases, ambiguous chats and truncated reads. This option authorizes automatic processing across eligible local Codex chats.

### Claude Team · conditional

Use the unmodified Claude Code 2.1.358 executable on the worker PATH. Sign in directly with Anthropic under `~/.claude`. Set the email and organization ID from `claude auth status --json`. Only first-party Claude Team sessions matching both values qualify. The worker calls Haiku in print mode with empty tools, no user/project setting sources, strict MCP, safe mode, no slash commands, no artifact publishing and no session persistence. It never handles OAuth tokens. This uses the [commercial CLI provision](https://code.claude.com/docs/en/legal-and-compliance#can-customers-offer-claude-code-in-their-products), not Agent SDK subscription credentials.

**IT verification is required before the worker starts Claude.** [Safe mode](https://code.claude.com/docs/en/cli-reference) retains managed plugin hooks and [managed hooks cannot be disabled by a user](https://code.claude.com/docs/en/hooks). The CLI has no verified complete pre-launch inventory. This plugin therefore relies on a separate administrator attestation. Without one, Claude stays blocked.

IT must verify the machine and organization have no effective managed hooks, executable helpers, tool-enabling plugins, endpoint overrides or MCP servers for this invocation, including server policy and MDM. If verified, IT can provision a root-owned directory `/etc/orca-thread-titles` and root-owned `claude.json` inside it, neither writable by group or others. Example structure with placeholders

```json
{"orgId":"TEAM_ORG_ID","version":"2.1.358","noManagedExecution":true,"expires":"UTC_ISO_TIMESTAMP"}
```

This is a plugin-specific assertion of IT’s review, not an Anthropic setting or an automatic policy scan. Use a short validity period and revoke before any policy change. The plugin checks it twice and refuses a managed MCP file. Never disable required controls. Other CLI versions require review and a plugin update.

### Grok Build · optional SDK

Use the native Grok Build chat in Orca with standard `~/.grok` and an approved numeric team ID. Install Node 24 on Orca’s PATH. In an approved environment with no custom endpoint or alternate key variables, install the pinned SDK separately

```sh
mkdir -p "$HOME/.local/share/orca-thread-titles"
cd "$HOME/.local/share/orca-thread-titles"
npm install --save-exact @cursor/sdk@1.7.0
node -e 'require("@cursor/sdk").Cursor.auth.status().then(s=>console.log(s.status))'
```

If signed out, **only with approval**, the following optional user-run login opens the official browser flow and creates a personal key with `cli:session` and `agent:*` scopes. The SDK stores it under `~/.cursor/sdk`. The plugin never starts login or reads the key file. Skip login if already authenticated. Check identity before proceeding.

```sh
node -e 'require("@cursor/sdk").Cursor.auth.login().then(()=>console.log("Signed in"))'
node -e 'require("@cursor/sdk").Cursor.me().then(u=>console.log(u.userId,u.userEmail))'
```

Set Grok SDK user ID and team ID in plugin settings. Confirm the team with your administrator. No ambient team fallback. The worker checks SDK sign-in and user ID, passes the team ID to the SDK and uses Composer 2.5 with no tools, MCP servers or settings sources. The local sandbox is mandatory. No unsandboxed retry. The SDK’s temporary store is removed after the run. Remove plugin settings to opt out. SDK logout alone does not revoke keys. Revoke unwanted keys from the provider dashboard.

Eligible [legacy plans](https://docs.grok.com/build/agents-window/account/pricing/legacy-cursor-plans) share [SDK pricing and request pools](https://docs.grok.com/build/agents-window/sdk/typescript#usage-and-billing) with the IDE. A separate credential does not necessarily mean another subscription. Check team permissions, quota and potential on-demand charges.

### Antigravity

[Google permits official runtime integrations](https://antigravity.google/terms). T3 checks [global hooks and MCP](https://github.com/pingdotgg/t3code/blob/f35022f4300a7f2c57d0e38b624279c9142f3397/apps/server/src/provider/acp/AntigravityConfig.ts#L96) and [denies ACP client requests](https://github.com/pingdotgg/t3code/blob/f35022f4300a7f2c57d0e38b624279c9142f3397/apps/server/src/textGeneration/AntigravityTextGeneration.ts#L104). These checks do not prove [internal tools](https://antigravity.google/docs/cli/permissions/) cannot execute before a tool notification. Antigravity stays disabled pending a verified no-tools interface.

## Privacy, tests and provenance

The trusted Node worker runs with OS user privileges. SDK grants cover workspace and agent context, plugin settings and notifications. It reads local Orca profile, focus and session metadata read-only. Account IDs and email are ordinary plugin settings. It uses `orca agent show`, reads up to 40 entries via `orca agent read`, then sends up to 12 recent user/assistant messages of 900 UTF-16 units each plus style guidance to the selected provider. Text may include secrets. No tool entries, attachments, plugin telemetry or custom backend. Provider charges, retention and normal authentication traffic may apply. Only `orca chat rename` writes titles. Focus can lag and Orca has no atomic conditional rename. Undo lives in worker memory.

Run `node --test test.mjs` on Node 24. Tests use synthetic chats, mock providers and simulated administrator verification. Signed-out CLI probes and SDK loading do not establish live authentication, sandbox compatibility or plan eligibility. Test with a disposable non-sensitive chat before using work data.

Adapted under [T3’s MIT license](T3-LICENSE) from [Claude generation](https://github.com/pingdotgg/t3code/blob/f35022f4300a7f2c57d0e38b624279c9142f3397/apps/server/src/textGeneration/ClaudeTextGeneration.ts#L338) and [Grok Build generation](https://github.com/pingdotgg/t3code/blob/f35022f4300a7f2c57d0e38b624279c9142f3397/packages/provider-cursor/src/server/textGeneration.ts#L52). See also [T3 naming prompts](https://github.com/pingdotgg/t3code/blob/f35022f4300a7f2c57d0e38b624279c9142f3397/packages/provider-core/src/server/textGenerationPrompts.ts), [Codex adapter](https://github.com/pingdotgg/t3code/blob/f35022f4300a7f2c57d0e38b624279c9142f3397/apps/server/src/textGeneration/CodexTextGeneration.ts), [AI Tab Rename](https://github.com/apple-ouyang/orca-ai-tab-rename) for saved-focus lookup, and [project license](LICENSE).

For an optional Linux integration test, set `ORCA_TEST_CLI` to an absolute path to a trusted source-built Orca CLI JavaScript entry point and `ORCA_TEST_LAUNCHER` to the matching `resources/darwin/bin/orca`, then run `node --test test.mjs`. The fixture uses a temporary profile and Unix socket with Node substituting for Electron.
