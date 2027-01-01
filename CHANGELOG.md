# Changelog

All notable changes to `@cmoniq/cmoniq-ide-adapter` are documented in this file.

## 0.20.1 - 2027-01-01

### Fixed

- `ide-adapter tools disable` now requires `--all` to switch off every Cmoniq tool across every IDE, preventing accidental global disables when no tool or IDE flag is passed.
- `ide-adapter mcp unwire` now preserves user-configured MCP servers and leaves only Cmoniq-managed entries removed.
- `ide-adapter tools status` and related commands now name retired registry entries clearly and refuse unknown tool names instead of ignoring them.

### Documentation

- Documented `ide-adapter tools disable --all` and added documented user workflows (`WORKFLOWS.md`).

## 0.20.0 - 2026-12-31

### Added

- In Antigravity, a text that a tool gives at a tool call now reaches the agent before the next call of the model. Before, Antigravity never showed it, because its hooks take no text at a tool call. The report to the tool names this way `next-model-call`.
- New command group `ide-adapter quota` for the usage limits of Claude Code: `wire` adds a status line to `~/.claude/settings.json` and keeps a status line of your own, `unwire` removes it, `status` shows the current state, and `ingest` reads the limits from the status line or from `stream-json` output and passes them to `quotapus`. `ingest` needs `quotapus` 0.10.0 or newer, unless you use `--stdout` or `--dry-run`.
- `executedCommandsOf` and `commandsRunBy` tell which commands a shell line really runs, without wrappers, program paths and global options. `git -C <path> commit` is read as `git commit`.
- `runIdeAdapterCliAsync` runs the command line from your own code, including `quota ingest`.

### Fixed

- A tool that is loaded through the Cmoniq tools registry now gets the report about its delivered texts (`onHandoff`). Before, the report was lost, so the tool could send the same text again.

## 0.19.0 - 2026-12-31

### Added

- Propagate `parentSessionId` on session start, prompt, and session end events for Antigravity and OpenCode subagent sessions.

## 0.18.0 - 2026-12-31

### added

- add 3-class read/write/uncertain shell command classification (SRQ-RAT-075)

### fixed

- use Map for devops read-verb tables to satisfy leak scan (SRQ-RAT-075)

## 0.17.0 - 2026-12-30

### Breaking

- Remove `interactiveActivityPath()` and the option `activityPath`. The adapter no longer writes the activity file, because nothing reads it.

### Added

- Find the live IDE sessions on this computer, bring the window of a session to the front, and send a message to a session: `inspectLocalLiveSessions`, `focusLocalLiveSession` and `sendLocalLiveMessage`.
- Report for every tool what happened to its actions: `runHook` and `dispatchEvent` return `outcomes` (`emitted`, `replaced`, `uncarried`, `unconfirmed` or `failed`), and a tool can receive its own outcome through the optional callback `onHandoff`. `reportsHandoff` on the event context tells a tool whether the host supports this.

### Changed

- Require `@cmoniq/cmoniq-logging` `^0.8.0`.

### Documentation

- Describe what each handoff outcome proves, and in which order to update the adapter, the installed IDE plugins and the tools.

## 0.16.1 - 2026-12-30

### Fixed

- Prune idle focus state files, unlink cleared focus state cleanly, and rotate the session-worktree log.
- Ignore `models-dev.refreshed` and other known non-session OpenCode bus events, and accept an empty Antigravity `lastUserInput` field.
- Report only files from commits made by the current tool call when `HEAD` moves concurrently (for example from a merge, rebase, reset, or another session's landing), so unrelated files do not trigger instructions.

### Documentation

- Document that files belonging to concurrent commits from other sessions are excluded from reported commit edits.

## 0.16.0 - 2026-12-29

### Added

- Each IDE plugin description names the step that activates the plugin in a running session (`activationStep`).
- When a tool replaces the shared IDE plugin with an older version of ide-adapter, a warning names both versions and the folder of the newer one. The plugin is still installed.
- Add `isIdeEnabledInRegistry` and `detectEnabledIdes` so Cmoniq tools skip IDEs disabled in `cmoniq-tools.json`.

### Changed

- Require `@cmoniq/cmoniq-config` `^0.10.0`.

### Fixed

- Read-only commands inside `wsl bash -ic` and `wsl bash -lc` no longer count as writes.
- An agent that approves permissions through another Cmoniq tool, for example with `rizzstructions ide settings approve`, or with a `wotter` plan that has `--approve-settings`, now needs your answer. Until now, only `ide-adapter settings approve` asked.
- An agent that changes `~/.config/cmoniq/agent-settings.lock.json`, the file with the approved permissions, is now refused however it spells the folder, for example with `~`, with `$HOME`, or after `cd`. Until now, only the full path was refused.
- Start IDE plugin registration commands safely on Windows through `@cmoniq/cmoniq-config`'s `.cmd`/`.bat` spawn helpers.
- Hint exact ability names and empty-profile options when a requested focus profile is unknown.

## 0.15.0 - 2026-12-28

### Added

- A configurable guard that refuses `git push` to the remote hosts or repository folders you name, and tells the agent what to do instead. It has no built-in hosts or folders.
- The active project handbooks of a session are stored in one place, so every IDE keeps them when the focus of the work changes.

### Changed

- In Antigravity, a rule that allows or denies the `browser` subagent now also covers the browser tools of the desktop app.
- When an ability is passed as a focus profile, the refusal names the call that works.

### Fixed

- Messages and idle notices from other Claude Code sessions count as program messages and no longer as prompts of the developer. The same holds for system and wake-up messages in Antigravity.

## 0.14.0 - 2026-12-28

### Added

- Add multi-IDE `createHookToolHost` and `configuredMcpServers` support, along with compaction-trigger and Codex coverage.
- Wire the Claude Code `Stop` observational hook.

### Fixed

- Export `RATTORNEY_PROGRAM` in the Claude Code hand-off, forward IDE environment keys through the hook daemon, and omit `agenticIde` for headless invocations while covering cross-IDE session resolution.
- Enforce a singleton lock and inode-checked socket unlink in the hook daemon to prevent stale cleanup races.
- Preserve active target handbooks across `focus_work` updates and surface them in focus menus.
- Omit profile guidance in `focusWorkDescription` when the ability catalog defines no focus profiles.

### Documentation

- Document `createHookToolHost`, `configuredMcpServers`, Claude Code `RATTORNEY_PROGRAM` hand-off and hook-daemon environment forwarding, headless `agenticIde` omission, handbook preservation, profile-less schemas, and `shellCommandWrites` `isExempt` semantics.

## 0.13.1 - 2026-12-26

### Fixed

- Distinguish an authoritative empty `changedPaths` array (`[]`) on zero-diff tool calls inside a dedicated session worktree from `undefined` in shared checkouts (via `diffWorktreeOfToolCall` in `runHook`), forward hook `env` into worktree snapshot tracking, and skip already-dirty files whose on-disk bytes did not change during `git commit` while still catching files modified and committed in a single call.

### Documentation

- Document empty worktree `changedPaths` and `git commit` diff semantics in the README event table.

## 0.13.0 - 2026-12-26

### added

- translate subagent permissions to Antigravity block-subagents hook (SRQ-AIA-020)

## 0.12.0 - 2026-12-26

### Added

- Hand over a command that the developer runs with the `!` prefix in Claude Code: the tool calls that follow it carry it as `shellCommandPrompt`.

## 0.11.0 - 2026-12-26

### Added

- Add `allowToolPermissions`, `withdrawToolPermissions` and `hasToolPermissions`, so a tool that sets itself up handles its own permissions and no others.
- Let `focus_work` change the current requests by their ids alone and keep the abilities of the focus.

### Fixed

- Count a command as a write when the text of `env -S` writes, or when a `git -c` setting or a git setting in the environment runs an unknown program.
- Find the settings of Claude Code, Codex and Antigravity when `HOME` is not set, as usual on Windows.

## 0.10.0 - 2026-12-26

### Added

- Add `trigger-compaction` action support for OpenCode sessions.
- Add shared shell-command inspection so hooks and guards judge shell commands by the paths they read and write.

### Changed

- Show command-group usage directly for `settings` and clarify `--help` usage in CLI help text and README.
- Include project handbooks in `focus_work` descriptions and focus documentation.

### Fixed

- Include the MCP server prefix in OpenCode tool names to match all other supported IDEs.
- Handle explicit `none` focus cleanly when no ability catalog is present, scope fallback delivery to the active IDE, and show a concrete recovery message when refusing unknown abilities with an empty catalog.

## 0.9.0 - 2026-12-24

### Added

- Add `focusWorkOwner` to keep `focus_work` offered by a single MCP server (`rattorney` when enabled, otherwise `rizzstructions`) and add native IDE skill fallback resolution in the ability catalog.
- Add Antigravity environment detection (`detectAgenticIde`), worktree session disambiguation, and consistent unknown-session recovery guidance (`formatUnknownSessionInstruction`).

### Fixed

- Resolve hoisted workspace dependencies cleanly when packing the Claude Code plugin runtime.

## 0.8.0 - 2026-12-23

### Added

- Add local telemetry-usage bookkeeping and the `pr_create` pre-idle check-in helper across IDE hook events (`tool.before`, `tool.after`, `session.end`).
- Support named profile resolution, explicit `none`, and dynamic catalog menus in work-focus helpers.
- Support Claude Code `alwaysLoad` MCP server overrides and add a `doctor` warning when `ENABLE_TOOL_SEARCH` is missing for deferred MCP servers.

### Changed

- Require `@cmoniq/cmoniq-config` `^0.5.0` and `@cmoniq/cmoniq-logging` `^0.7.0`.

### Fixed

- Resolve loopback `squirrelevant` upstreams correctly during the `ToolSearch` environment check.

### Documentation

- Document the write-time focus gate, profile and `none` options, `read_request` focus, local telemetry-usage bookkeeping, `pr_create` pre-idle check-ins, and the `doctor` `ToolSearch` environment check.

## 0.7.3 - 2026-12-23

### Fixed

- Omit undefined optional fields from normalized OpenCode events and log unexpected event-bus errors cleanly.
- Include the session working directory on post-tool events from the OpenCode event bus.

## 0.7.2 - 2026-12-22

### Added

- Add project brand artwork (`icon.svg`, light/dark lockups, and social preview card) and updated `README.md` header with npm and CI badges.

### Changed

- Include tool-call arguments on post-tool events across all supported IDEs and populate the session working directory on OpenCode tool-call events.
- Update `@cmoniq/cmoniq-logging` dependency range to `^0.6.0`.

### Fixed

- Start the detached warm hook daemon with `os.tmpdir()` as its working directory so it never keeps a removed session worktree directory open.

### Documentation

- Document tool-call event argument and working-directory fields in `README.md` and align session-worktree terminology in `docs/session-interface.md`.

## 0.7.1 - 2026-12-22

### Fixed

- Return an empty changed-paths list instead of failing when a session's tracked git worktree has already been removed or is no longer a valid worktree.

### Documentation

- Document `ToolEventContext` (`canSay` and `supportsContextMarks`) and per-event capability forwarding in `dispatchEvent` in `README.md` and inline API comments.

## 0.7.0 - 2026-12-22

### Added

- Add `ide-adapter mcp` and `ide-adapter tools` CLI subcommands and library entry points for syncing declarative MCP servers and inspecting registered Cmoniq tools across supported IDEs.
- Export `uninstallIdePlugin` to cleanly remove IDE plugin slots during tool uninstall, and export `runIdeCli` for flagship `ide` subcommand delegation.

### Changed

- Relicense `@cmoniq/cmoniq-ide-adapter` from FSL-1.1-ALv2 to Apache-2.0, update package `homepage` to `https://cmoniq.eu/#tools`, add thin GitHub Actions CI workflow and live npm/CI badges, and require `@cmoniq/cmoniq-config` `^0.4.0`.

### Documentation

- Document the `mcp` and `tools` CLI commands and `uninstallIdePlugin` in `README.md` and `llms.txt`.

## 0.6.0 - 2026-12-22

### Added

- Export live mtime-cached runtime toggle helpers (`isRuntimeToggleEnabled`, `readCachedCmoniqToolsRegistry`, `clearRuntimeToggleCache`, and `RuntimeToggleOptions`) backed by `@cmoniq/cmoniq-config` (`CMONIQ_DISABLED=1` and `cmoniq-tools.json`), failing open on malformed manifests so IDE sessions never break.
- Enforce global, per-IDE, and per-tool runtime toggles across subprocess hook runners, warm hook-daemon requests, OpenCode plugin dispatch, and built-in `session-worktree` hooks without modifying IDE settings files.

### Changed

- Require `@cmoniq/cmoniq-config` `^0.3.0`.
- Include `toolName` metadata when registering manifest hooks so per-tool runtime toggles apply uniformly across all hook sources.

### Documentation

- Document runtime off-switch and per-IDE hook toggles in `README.md` and `llms.txt`.
## 0.5.0 - 2026-12-22

### added

- export agent session environment variable helpers (SRQ-AIA-009)
- add warm Unix-socket hook daemon for subprocess IDE slots (SRQ-AIA-001, SRQ-AIA-002, SRQ-AIA-007, SRQ-AIA-009, SRQ-AIA-010)

### changed

- unify session-worktree landed mark cleanup on refs/landed (SRQ-HRN-059)

### fixed

- detect Antigravity on first run before plugins directory exists (SRQ-AIA-009)
- report waited command and way out on registration timeout (SRQ-AIA-009)

### quality

- update SRQ-AIA-009 verification cell with registration and description tests (SRQ-AIA-009)

### Documentation

- document warm hook daemon exports and opt-out in README (SRQ-AIA-001, SRQ-AIA-009)

## 0.4.1 - 2026-12-22

### Fixed

- Register the plugin in Codex during `installIdePlugin` and expose pending registration/trust steps (`codexRegistrationCommands`, `slot.pending`, `installed.failures`, and `registerWithIde`) so status checks detect unregistered Codex installations.
- Install the Claude Code plugin slot where Claude Code loads plugins (`~/.claude/skills`) and locate the adapter entrypoint alongside installed Cmoniq CLIs with clear guidance when none is found.

## 0.4.0 - 2026-12-22

### Added

- Pass per-event host capabilities (`canSay` and `supportsContextMarks`) to registered hook tools across OpenCode, Claude Code, Codex, and Antigravity.

### Changed

- Align declared `engines.node` requirement to `>=22.0.0` (matching `@cmoniq/cmoniq-logging`) and normalize package `bin` path.

### Fixed

- Scope `cmon_session` per IDE session inside `runHook` so concurrent IDE sessions keep isolated log correlation IDs.
- Resolve the symlink of the npm bin in the direct-invocation guard so the `ide-adapter` command runs when it is called through the bin of the package.

## 0.3.0 - 2026-12-22

### Added

- Stably sort registered tools by optional `Tool.order` across plugin manifests and the hook dispatcher (`orderTools`).

### Fixed

- Classify automated OpenCode sessions and Claude Code task notifications as `program` prompt origin.
- Return an empty `changedPaths` list instead of failing when a session worktree directory has already been removed.
- Stage TypeScript build output and swap compiled files into `dist/` atomically during rebuilds so running IDE hooks never encounter missing modules.
- Replace fixed startup sleeps in packaging tests with explicit readiness handshakes.

### Documentation

- Document `Tool.order`, `orderTools`, and program-origin prompt markers in the README.

## 0.2.0 - 2026-12-21

### Added

- Canonical hook event and action adapters across OpenCode, Claude Code, Codex (CLI and desktop), and Antigravity (`AGENTIC_IDES`).
- Plugin-slot installer and inspector (`cmoniq-ide-adapter`) across all four agentic IDEs without mutating existing IDE settings.
- Worktree-attributed `changedPaths` tracking on `tool.after` events and IDE host worktree port integration.
- Multi-IDE `ide-adapter settings` CLI (`plan`, `approve`, `status`, `adopt`) with session-start re-apply and lock protection.
- Public Tier 3 library kit (`README.md`, `llms.txt`, and `assets/cmoniq-wordmark.svg`).

### Changed

- Unified configuration and state root resolution through `@cmoniq/cmoniq-config`.
- Unsupported IDE actions are never silently faked; the adapter reports the action name and IDE back to the requesting tool.
- Session worktree creation is delegated to the host port rather than performed directly by the adapter.

### Fixed

- Safe `--help` exit-0 handling on `ide-adapter` CLI without side effects.
- Classified Codex desktop app-generated suggestion prompts with `origin: "program"`.
- Normalized Antigravity MCP tool calls and WSL/Windows paths, and logged fail-open hook failures cleanly.
