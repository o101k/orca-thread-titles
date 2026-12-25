# Thread Titles for Orca

Generate and regenerate short titles for your local Orca chats using the **provider and model already enabled in Orca**—no extra account IDs, policy files, or manual setup.

With any local chat focused, run **Regenerate title** from the command palette, press **⌘⌃⇧R** (macOS) / **Super+Ctrl+Shift+R** (Linux), or click **Regenerate title** in the **Thread Titles** right-sidebar panel. **Undo thread title** restores the previous title for the last rename.

## Setup

Open the **Thread Titles** panel in Orca's right sidebar and pick:

1. **Provider** — populated automatically from the agents enabled in Orca (`orca agent installed`), or **Auto** to follow your enabled Orca provider.
2. **Model** — populated automatically from Orca's model catalog (`orca agent models --agent <provider>`), or **Default (fast model)**.
3. **Auto-name new chats** (optional) — automatically names untitled local chats after their first completed turn.

The same three settings (**Provider**, **Model**, **Auto-name new chats**) are also available under **Settings → Plugins → Thread Titles**.

## Providers

- **Codex** — uses the installed `codex` CLI in an isolated, ephemeral read-only thread (no tools). Blank model prefers a lightweight model (`gpt-6-luna`, `gpt-5.4-mini`, `gpt-5.1-codex-mini`) or the CLI default.
- **Claude** — uses the installed `claude` CLI in print mode (`-p`) with `--tools ""`, `--disable-slash-commands`, `--no-session-persistence`, and `--max-turns 1`. Blank model defaults to `haiku`.
- **Grok** — uses `@cursor/sdk` installed under `~/.local/share/orca-thread-titles` with tools and MCP disabled. Blank model defaults to `composer-2.5`.

## Install and update

Requires Orca Desktop (`>=1.4.248`) on macOS or Linux with Node SQLite and matching `orca` CLI commands (`agent installed`, `agent models`, `agent show`, `agent read`, `chat rename`).

```sh
orca plugin install https://github.com/o101k/orca-thread-titles.git --ref master
```

Update with `orca plugin update o101k.thread-titles`, or remove with `orca plugin uninstall o101k.thread-titles`.

For local development:

```sh
orca plugin validate .
orca plugin dev load .
```

## Tests

Run `node --test test.mjs`.

Adapted under [T3’s MIT license](T3-LICENSE) from T3 Code's text generation adapters and prompts. See [LICENSE](LICENSE).
