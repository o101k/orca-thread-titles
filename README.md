# Thread Titles for Orca

Regenerate short titles for your local Orca chats using the **provider and model already enabled in Orca**.

With any local chat focused, run **Regenerate title** from the command palette, press **⌘⌃⇧R** (macOS) / **Super+Ctrl+Shift+R** (Linux), or click **Regenerate title** in the **Thread Titles** right-sidebar panel. **Undo thread title** restores the previous title for the last rename or restore in this session.

## Rename history

Open **Thread Titles → Rename history** with a local chat focused. **This chat** lists each rename, undo, and restore, newest first. Choose **Restore** beside either title to use it again, even after restarting Orca or switching title generation off. Each restore adds a new entry, so you can still go back to the title it replaced. Use **Show older changes** to see more than 50 entries.

**All chats** shows changes across workspaces in the active profile. To restore a different chat's title, open that chat and click **Refresh**. Entries saved before the plugin tracked chat identity appear as **Unknown chat**. Choose **Use…** and confirm the destination and title to apply one to the focused chat.

History stays in `thread-titles-history.db` in the local Orca profile directory. It stores titles, timestamps, actions, and a hashed chat identifier with no automatic expiry. Manual edits outside the plugin do not create entries. Previously discarded entries cannot be recovered.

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
