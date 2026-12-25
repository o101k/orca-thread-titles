# Thread Titles for Orca

Regenerate short titles for your local Orca chats using the **provider and model already enabled in Orca**.

With any local chat focused, run **Regenerate title** from the command palette, press **⌘⌃⇧R** (macOS) / **Super+Ctrl+Shift+R** (Linux), or click **Regenerate title** in the **Thread Titles** right-sidebar panel. **Undo thread title** restores the previous title for the last rename.

## Rename history

Open **Thread Titles → Rename history** in the sidebar to see the previous title, new title, and local time for each change, newest first. The plugin keeps the latest 50 successful renames and undos across workspaces in the active Orca profile. It starts recording when you install this version. Manual edits outside the plugin do not appear.

History survives restarts in `thread-titles-history.db` in the local Orca profile directory. It contains titles, timestamps, and action types only. Undo still applies only to the last unchanged rename in the current plugin session.

## Setup

Open the **Thread Titles** panel in Orca's right sidebar and pick:

1. **Provider** — populated automatically from the agents enabled in Orca (`orca agent installed`), or **Auto** to follow your enabled Orca provider.
2. **Model** — populated directly from each provider's actual Orca model catalog (`orca agent models --agent <provider>`), or **Default**.

## Providers

- **Codex** — uses the installed `codex` CLI in an isolated, ephemeral read-only thread (no tools), reusing Orca's active `CODEX_HOME` when set.
- **Claude** — uses the installed `claude` CLI in print mode (`-p`) with `--tools ""`, `--disable-slash-commands`, `--no-session-persistence`, and `--max-turns 1`, reusing Orca's active `CLAUDE_CONFIG_DIR` managed account when present.
- **Grok** — uses the installed `grok` CLI (`--output-format plain`, read-only tool filter, `GROK_STORAGE_MODE=local`), reusing Orca's active `GROK_HOME` when present.

## Install and update

Requires Orca Desktop (`>=1.4.248`) on macOS or Linux with Node SQLite and matching `orca` CLI commands (`agent installed`, `agent models`, `agent show`, `agent read`, `chat rename`).

```sh
orca plugin install https://github.com/o101k/orca-thread-titles.git --ref master
```

Update with `orca plugin update o101k.thread-titles`, or remove with `orca plugin uninstall o101k.thread-titles`.

## Tests

Run `node --test test.mjs`.

Adapted under [T3’s MIT license](T3-LICENSE) from T3 Code's text generation adapters and prompts. See [LICENSE](LICENSE).
