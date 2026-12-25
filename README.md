# Thread Titles for Orca

With a **local Codex chat** focused, run **Regenerate title** in Orca’s command palette or press **Cmd+Option+Shift+T** on macOS (**Ctrl+Alt+Shift+T** on Linux). It names the current task using recent user and assistant messages. The command deliberately replaces even a custom name. **Undo thread title** restores the previous visible text for the last unchanged rename in this worker. This sets a name explicitly and cannot restore Orca’s automatic naming mode.

## Install from the private branch

Use a current Orca Desktop with its matching CLI (Manifest v2, at least 1.4.248, with `orca chat rename` and Node SQLite support). Both `orca` and `codex` must be on the desktop worker’s PATH. Use the official Codex CLI (protocol tested with 0.180.0) signed in to ChatGPT via `codex login`. Check `codex login status` and your active account before use. No npm install or build is needed.

```sh
git clone --branch feature/thread-titles https://github.com/o101k/orca-thread-titles.git
cd orca-thread-titles
orca plugin validate .
orca plugin dev load .
```

Review the trusted worker grant and run the exact approval command Orca prints, including its fingerprint. Wait for the selected tab to save before invoking the command. Check desktop notifications or `orca plugin logs local.thread-titles` for errors.

* **Update** from the checkout with `git pull --ff-only`, `orca plugin validate .`, then `orca plugin dev reload .`. Review and repeat with the printed approval fingerprint if prompted.
* **Remove** with `orca plugin dev unload .` from that checkout. Existing titles remain.
* **Test** with Node 24 and `node --test test.mjs`. The test uses synthetic SQLite records and mock executables. For a desktop check, use a disposable Codex chat, change topics, regenerate, undo and verify that changing tabs during generation cancels the rename.

## Settings and privacy

In Settings → Plugins → Thread Titles, **same-agent** (default) and **codex** both require Codex on both sides. **off** disables generation. Choose a model or leave blank for Codex’s default. Guidance is a style hint of up to 160 characters. Optional automatic naming is off by default. It requires a matching focused chat completion event, a single user turn in an untruncated read and no user name or tab alias. It skips missed events, busy periods and ambiguous chats. Explicit or plugin-assigned names are protected from automation.

Only use this where policy allows sending the conversation to the current system Codex account. Managed, remote, custom-home, terminal and other agents are unsupported. Orca can’t prove the login inside the same home hasn’t changed. Do not enable automation across mixed accounts. Usage consumes normal plan limits. No fallback, account switching, API keys or plugin backend.

The trusted Node worker has your OS privileges. SDK grants cover workspace and agent context, own settings and notifications. It reads the active profile index, saved tab group and chat metadata (including account path and title provenance) from Orca’s local state read-only. It checks the live local session with `orca agent show`, reads up to 40 entries with `orca agent read` and writes only via `orca chat rename --session`. Tool entries and attachments are excluded. Up to 12 messages of 900 UTF-16 units each, including any secrets in their text, and guidance go to the signed-in Codex app-server over stdio for normal provider inference. Codex handles authentication and its own storage. The plugin keeps undo in memory, adds no telemetry and makes no direct network requests.

The plugin starts an ephemeral Codex thread in a temporary directory, requires explicit tool isolation, supplies no environments or tools and requests structured output. No project files are needed. The model may still suggest a poor or misleading title. Private SQLite layouts and the experimental Codex isolation protocol can change. Saved focus can lag. The worker rechecks focus, title, messages and settings before writing, but Orca offers no atomic conditional rename. Avoid simultaneous edits.

## References

Checked against [Orca source](https://github.com/stablyai/orca/tree/283da4972bddfe168af9fa242e65f95cdd23f684), including the [manifest](https://github.com/stablyai/orca/blob/283da4972bddfe168af9fa242e65f95cdd23f684/docs/reference/plugin-manifest.md) and [CLI](https://github.com/stablyai/orca/tree/283da4972bddfe168af9fa242e65f95cdd23f684/src/cli/agents). [AI Tab Rename](https://github.com/apple-ouyang/orca-ai-tab-rename) informed the saved-focus lookup. T3 Code’s [title prompts](https://github.com/pingdotgg/t3code/blob/19e820cfd864b3a22f0673a49231e010acdff305/packages/provider-core/src/server/textGenerationPrompts.ts) and [Codex adapter](https://github.com/pingdotgg/t3code/blob/5bdf94f4433056b9b895de368cf740b4d282e3b1/apps/server/src/textGeneration/CodexTextGeneration.ts) informed the design. See [T3’s MIT notice](T3-LICENSE) and [project license](LICENSE).
