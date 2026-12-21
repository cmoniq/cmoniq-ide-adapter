# ide-adapter (`@cmoniq/cmoniq-ide-adapter`)

The interface between the tools of the `simon-workbench` ecosystem and the agentic IDEs: one
shape of events, one shape of actions, one adapter per agentic IDE.

A tool of the ecosystem never sees the payload of an agentic IDE. It sees the events of the
interface, which carry the same fields in every agentic IDE, and it answers with the actions it
wants carried out.

| Agentic IDE | Adapter | Version the adapter is written against |
|---|---|---|
| OpenCode | `createOpenCodeAdapter()` | 2.5.1 |
| Claude Code | `createClaudeCodeAdapter()` | 2.1.340 |
| Antigravity | `createAntigravityAdapter()` | 1.5.27 |
| Codex (CLI and ChatGPT desktop app) | `createCodexAdapter()` | 0.177.4 (the app's 0.178.0-alpha.5 is recorded too) |

`AGENTIC_IDES` is the one list of these IDEs, and `AgenticIde` is derived from it. Every package
of the ecosystem that names the IDEs - in a flag, a help text or a refusal - reads this list, so
a new IDE is added here and in its own code, nowhere else.

## The events

| Kind | When it comes |
|---|---|
| `session.start` | the session of the agent started |
| `prompt` | a prompt reached the session - typed by the developer or sent by a program |
| `tool.before` | the agent is about to call a tool |
| `tool.after` | the agent called a tool and got a result |
| `compaction.before` | the agentic IDE is about to compact the context |
| `compaction.after` | the agentic IDE compacted the context |
| `session.end` | the session of the agent ended |
| `observation` | the agentic IDE reported something the interface only writes down |

Every event carries the agentic IDE (`ide`), the session (`sessionId`) and, when the agentic IDE
names it, the turn (`promptId`). An observational event reaches only the tools that declare
`observational: true`: an observation is written down, it never acts on a session.

A `prompt` carries its origin - `user`, `program` or `unknown` - as the marks of the prompt
name it: Claude Code fires `UserPromptSubmit` for a typed prompt, Codex fires
`UserPromptSubmit` for a typed prompt (`hook:UserPromptSubmit`, `origin: "user"`) and for the
ChatGPT desktop app's app-generated next-message suggestion request
(`prompt:app-generated-suggestion`, `origin: "program"`), Antigravity
leaves `USER_INPUT` as the last entry of its transcript for a typed prompt and a wakeup leaves
another entry, and in OpenCode the TUI plugin of the slot sets `metadata.origin: "user"` on a
typed prompt while a program sets `metadata.origin: "program"` (with
`metadata.sender: { name, sessionId?, traceId? }`) or `metadata.harness`. A prompt whose marks
name no origin, or both, is `unknown`, and the runner writes a WARN line that names the agentic
IDE, the session and the marks. The fields that several agentic IDEs name differently have one
name (`promptId`, `cwd`, `model`, `permissionMode`, `transcriptPath`, `files`, `sender`); every
other value stays in `ideDetails` under the name the agentic IDE gives it, and `sources` names
the field of the payload each value came from.

## The actions

| Kind | What the agentic IDE does |
|---|---|
| `say` | puts the text into the session |
| `attach` | puts the text next to the result of a tool call |
| `refuse` | does not carry out the tool call; the reason is what the agent reads |
| `ask` | asks the developer for the permission of a tool call |
| `withdraw` | takes a text out of the session |
| `inform-compaction` | gives the instruction to the summary of a compaction |

An action the agentic IDE cannot carry is never faked: the tool that asked for it is told the
name of the action and the name of the agentic IDE, and it may answer with the actions it wants
instead.

## Quick start

```ts
import { createClaudeCodeAdapter, runHook } from "@cmoniq/cmoniq-ide-adapter"

const result = await runHook({
  adapter: createClaudeCodeAdapter(),
  tools: [],
  payload: JSON.parse(rawPayload),
})
if (result.stdout) process.stdout.write(result.stdout)
```

`runHook` answers with the text the agentic IDE reads on stdout, the event the payload carried
and the answer the plugin applies to its payload. A payload of an unknown shape drops the event:
the WARN line names the agentic IDE, its version and the field the payload did not carry.

## The tools of the registry

A tool that wants to act on a session registers itself in `~/.config/cmoniq/cmoniq-tools.json`.
The registry is a plain JSON file that any tool reads and writes; ide-adapter reads only the
entries that declare `ideHooks`:

```json
{
  "version": 1,
  "tools": {
    "rizzstructions": {
      "package": "@cmoniq/cmoniq-rizzstructions",
      "ideHooks": [
        {
          "id": "rizzstructions",
          "entry": "/abs/path/to/dist/src/index.js",
          "create": "createRizzstructionsTool"
        }
      ]
    }
  }
}
```

`loadRegisteredIdeTools()` loads every tool of the registry that declares `ideHooks`. A tool
that is not installed, whose module is broken or whose factory is missing is skipped with a WARN
line: an uninstalled tool never breaks a session. `cmoniqToolsPath()` names the file the
registry lives in - `CMONIQ_TOOLS_FILE` wins over `XDG_CONFIG_HOME`.

## The host of a tool

A tool that the registry loads knows no agentic IDE: the registry names a factory, not a
configuration. The interface hands every tool the host of the agentic IDE that runs it, and the
host answers for that agentic IDE:

- `resolveSessionDirectory(sessionId)` — the directory the session works in. A session moves:
  the harness moves it into a worktree after the first prompt, and a tool that guards a write
  has to judge the write in the checkout the session works in.
- `mcp` — the MCP servers of the agentic IDE. The agentic IDE owns the connection to a server; a
  tool that mounts one asks the agentic IDE to carry it.

A tool takes the host through `attach(host)`, which the program of the agentic IDE calls before
the first event. A tool that needs no host leaves `attach` out.

## The plugin slot

`installIdePlugin()` writes the plugin of the interface into the plugin area of every agentic
IDE that is on the machine - the file of OpenCode, the folder of Claude Code and of Antigravity,
the local marketplace of Codex - and writes nothing else: the settings of the IDE
(`opencode.json`, `~/.claude/settings.json`, `~/.codex/config.toml`) stay as they were.

The hook of the plugin is the one exception: the start of a session re-applies the approved
entries that are missing in the settings of Antigravity and of Claude Code. It writes only those
approved entries - the grants of the person and every other setting of the file stay as they
were. The configuration of OpenCode is in the repository, so the start of a session only reports
the drift between the lock and `opencode.json` and writes nothing.

The plugin is named `cmoniq-ide-adapter` in every IDE, and its folder is named after it
(`~/.config/opencode/plugins/cmoniq-ide-adapter.js`, `~/.claude/plugins/cmoniq-ide-adapter/`,
`~/.gemini/config/plugins/cmoniq-ide-adapter/`). The vendor is the scope: the marketplace of
Codex is named `cmoniq`, so the plugin of Codex carries the id `cmoniq-ide-adapter@cmoniq`.

The slot of OpenCode holds a second file: the TUI plugin `plugins/cmoniq-ide-adapter/tui.tsx`,
which marks every prompt the developer types (`markTypedPrompts`). The plugin API of the TUI has
no hook on the submit of a prompt, so the mark wraps `client.session.prompt` of the TUI and fails
loudly when an update of OpenCode takes that call away. The TUI loads it on its next start.

Codex loads a plugin only from a marketplace that `config.toml` names, so its slot
`~/.codex/plugins/cmoniq/` is a marketplace (`.agents/plugins/marketplace.json`) that lists
the plugin of the interface (`plugins/cmoniq-ide-adapter/`). Codex reads it once the marketplace is named:

```toml
[marketplaces.cmoniq]
source_type = "local"
source = "/home/<user>/.codex/plugins/cmoniq"

[plugins."cmoniq-ide-adapter@cmoniq"]
enabled = true
```

Every hook of Codex names itself in its status message (`statusMessage`), so the front end shows
what waits while the hook runs.

Codex runs a hook of a plugin only after the developer trusts it (`/hooks` in the CLI, Settings ›
Hooks in the app), and again after every change of the hook script. `inspectIdePlugins()` reads the machine and changes nothing: it reports which
agentic IDEs carry the slot, whether every file of it is there and whether the build of the
interface it names is on disk.

## The programs

`createOpenCodeProgram(ctx)` registers the hooks of OpenCode: the prompt, the tool call before
and after it ran, the compaction and the events of the bus of OpenCode V2. Every hook is handed
to the runner of the interface, which turns the payload into the event, asks the tools that
answer events and carries their actions into the answer OpenCode takes. The tools are given by
the caller - the plugin of the package wires them, and so does the harness. The program gives
back its teardown: it ends the subscription to the bus of the server and the rotation of the
log of the server.

`writeSessionEnv(sessionId, envFile)` writes the session id of Claude Code into the file its
hooks read, so the tools know the session they act in. `createOpenCodeEventTranslator()` turns
the raw events of the bus of OpenCode into the events of the interface: the fields of the
second version of OpenCode travel in `data`.

## The lifecycle log

`createLifecycleEventsTool()` writes one line per event into the log of the lifecycle
(`lifecycle-events.log` in the folder of the interface inside the state directory of the user),
naming the agentic IDE, the kind of the event and the session. The log is rotated when it passes
1 MB, and the 30 newest files are kept. `rotateServerLog()` and
`startOpenCodeServerLogRotation()` keep the server log of OpenCode bounded in the same way: the
file is copied into an archive and truncated in place, at 10 MB, and 5 archives are kept.

The program of OpenCode holds that log: it reads every event of the bus of the server, turns it
into the event of the interface with `createOpenCodeEventTranslator()` and writes it down. The
bus is global and every location loads the plugin, so an event is written down once - by the
first instance that sees it. An event of a shape the interface does not know is named once in
the log of the server, with the field it did not carry.

## The discipline of the worktree

The rule of the harness: every session that changes files works in a worktree of its own,
because one checkout shares the git index, the bytes of the files and the one approval token of
the checkout.

**The worktree of a session belongs to rattorney.** The lifecycle call of the session creates it
(the recording of a message, `read_request`, and the tool `create_session_worktree` of the MCP
server of rattorney) and names it: the path, the branch and the session that owns it. The
adapter creates no worktree.

What the IDE alone can do the adapter keeps - the setup of the discipline
(`setupSessionWorktree(port)`) asks the IDE for those abilities through a port
(`createOpenCodeSessionWorktreePort(ctx)` is the port of OpenCode):

- it registers the worktree strategy of the harness: a worktree **with a branch of its own**,
  so the landing (`rattorney land`) can land it;
- when the turn of a session ends it moves the session back to the primary checkout and removes
  the worktree whose branch has landed - the landing keeps the worktree of a session alive
  until the turn ends, because the session has to leave the directory before it disappears.

The plumbing of the discipline - the names of the worktree of a session, the git commands, the
strategy, the cleanup, the port and the log - lives in `src/tools/session-worktree/`.

## Agent settings (`SRQ-AIA-020`)

The CLI manages approved agent permission entries across tool proposals (`~/.config/cmoniq/cmoniq-tools.json`)
and Simon's personal settings file (`02_configs/agent-settings/personal.json`, symlinked via
`simon-distrolocs.toml` to `~/.config/cmoniq/agent-settings.json`) for all four agentic IDEs:

| Agentic IDE | Target file(s) | How `approve` applies the lock |
|---|---|---|
| **Antigravity** | `~/.gemini/antigravity-cli/settings.json`, `~/.gemini/config/config.json` | Merges `command(...)` / `mcp(...)` rules into `allow`/`deny`/`ask`, preserving unmanaged keys and manual grants |
| **Claude Code** | `~/.claude/settings.json` | Merges `Bash(...)` and `mcp__<server>__<tool>` into `permissions.{allow,deny,ask}` (strict JSON), preserving unmanaged keys |
| **Codex** (CLI + Desktop) | `~/.codex/rules/cmoniq.rules`, `~/.codex/config.toml` | Writes `prefix_rule(...)` entries into `cmoniq.rules` (leaving `default.rules` untouched) and merges top-level `approval_policy` and `sandbox_mode = "danger-full-access"` (when `command(*)` allow is approved) into `config.toml` without touching `[tables]` |
| **OpenCode V2** | `~/.config/opencode/opencode.json` | Never mutated by `approve` (git-managed in `simon-workbench`); `status` reports drift against `shell` rules |

```bash
ide-adapter settings plan     # show tool and personal proposals with per-IDE translations
ide-adapter settings approve  # write the approved lock and merge it into Antigravity, Claude Code and Codex
ide-adapter settings status   # report pending proposals and per-IDE drift
ide-adapter settings adopt    # remove the grants of Antigravity that an approved rule already covers
```

The lock holds the decision of the developer, so an agent does not touch it: the hook of the
plugin asks the developer - with the diff of the approval - when an agent runs
`ide-adapter settings approve`, and refuses the call when an agent edits the lock. An agentic IDE
that cannot carry the question gets the refusal of the tool that names the agentic IDE. The start
of a session re-applies the approved entries that are missing in the settings of Antigravity and
of Claude Code, reports the drift of `opencode.json` - the file is in the repository, so the
adapter never writes it - and says one line when proposals wait for an approval.

## Build, test and pack

```bash
npm run build             # the build of the package in dist/
npm run typecheck         # tsc --noEmit
npm test                  # the build and the tests of the package
npm run pack:claude-code  # the plugin of Claude Code with its runtime
npm run pack:antigravity  # the plugin of Antigravity with its runtime
```

The pack replaces the runtime of the plugin with a new one in one step, so a hook that starts
during the pack finds a complete runtime. It places the skills of the plugin the same way: the
folder of the skills stays where it is and every file of a skill is moved onto the file it
replaces, so a reader of a skill that starts during the pack finds a complete skill. The runtime
of the plugin holds the packages it needs and nothing else - no personal skills, no tools of the
ecosystem.

## The dead code sweep

`knip.json` names the three entry points of the plugin, which knip cannot find on its own: the
program of OpenCode and the hook of every agentic IDE are loaded by the agentic IDE, not by a
module of the package.

```bash
npx knip
```

## License

`FSL-1.1-ALv2`

## The changed paths of a tool call

Git says what changed in a checkout, never who changed it. The attribution of a change to a
session therefore rests on the worktree of the session: the branch of that worktree carries the
name of the session (`session/<slug>`), and only that worktree is snapshotted.

`src/changed-paths/` holds the mechanism. `session-worktree.ts` answers the worktree of a
session, `worktree-state.ts` snapshots a worktree (the paths git reports as changed, with a
fingerprint of the content behind every path) and `changed-paths-tracker.ts` compares the
snapshot before a tool call with the snapshot after it. The runner puts the difference into the
`changedPaths` field of the `tool.after` event, and every tool reads it.

A session without a worktree of its own gets no changed path: a change in a checkout that other
sessions share belongs to no session.
