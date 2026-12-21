# The task that switches the harness onto the plugin of ide-adapter

Decision (b), 2026-12-13: the OpenCode harness moves onto the one plugin of ide-adapter
(`08_devOps_projects/ide-adapter/programs/opencode/plugin.js`), like Claude Code and Antigravity.

The task that prepared the plugin changed nothing under `02_configs/opencode/`: the plugin
carries the behaviour now, the harness still runs its own copy. This note says what the switch
task has to delete, what it has to update and in which order.

## What the plugin of ide-adapter carries in place of the harness copy

| The copy of the harness | The copy in ide-adapter |
|---|---|
| `plugins/session-worktree.ts` + `plugins/session-worktree/{impl,git,strategy,cleanup,log}.ts` | `src/tools/session-worktree.ts` + `src/tools/session-worktree/{git,strategy,cleanup,log,port}.ts` |
| `plugins/lifecycle-events-logging.ts` + `plugins/lifecycle-events-logging/impl.ts` | `src/programs/opencode.ts` (the program holds the log) + `src/tools/lifecycle-events-logging.ts` |
| `lib/event-scope.ts` (the claim of an event of the bus) | `src/event-claim.ts` |

The behaviour of the discipline of the worktree is the same: the strategy that creates the
worktree with a branch of its own, the worktree of the session on its first prompt, the move
of the session into it, the cleanup of the worktree whose branch has landed, the log of the
discipline. The log of the lifecycle events holds the same lines: the program of OpenCode
reads every event of the bus, turns it into the event of the interface with the translator of
the interface and writes it down once - the bus is global and every location loads the plugin.

## The files that become unused and are deleted

```
02_configs/opencode/simon-harness/.opencode/plugins/session-worktree.ts
02_configs/opencode/simon-harness/.opencode/plugins/session-worktree/impl.ts
02_configs/opencode/simon-harness/.opencode/plugins/session-worktree/git.ts
02_configs/opencode/simon-harness/.opencode/plugins/session-worktree/strategy.ts
02_configs/opencode/simon-harness/.opencode/plugins/session-worktree/cleanup.ts
02_configs/opencode/simon-harness/.opencode/plugins/session-worktree/log.ts
02_configs/opencode/simon-harness/.opencode/plugins/lifecycle-events-logging.ts
02_configs/opencode/simon-harness/.opencode/plugins/lifecycle-events-logging/impl.ts
02_configs/opencode/simon-harness/.opencode/plugins/__tests__/worktree.cjs
02_configs/opencode/simon-harness/.opencode/plugins/__tests__/worktree-base.cjs
02_configs/opencode/simon-harness/.opencode/plugins/__tests__/worktree-cleanup.cjs
02_configs/opencode/simon-harness/.opencode/lib/event-scope.ts
```

`lib/event-scope.ts` is the one file that goes with them: only the two plugins used its claim
of an event, and the plugin of ide-adapter carries the claim now (`src/event-claim.ts`, under
the same symbol, so the two never claim the same event twice while both of them are live).

## The files that are updated, not deleted

| File | What changes |
|---|---|
| `plugins/__tests__/main.cjs` | the exercise of the session-worktree plugin goes (`exerciseSessionWorktree`) |
| `plugins/__tests__/git-cleaners.cjs` | the entry that names `plugins/session-worktree/git.ts` goes or names the copy of ide-adapter |
| `plugins/__smoke__/main.cjs` | the entry of the plugin `lifecycle-events-logging` goes |
| `plugins/__smoke__/lifecycle.cjs` | the exercise of the lifecycle log goes; the exercise of the reminders of the rizzstructions stays |
| `.reqcoon/projects/simon-workbench.json` | the lists of the implementation of SRQ-HRN-059, SRQ-HRN-041 and SRQ-HRN-070 name the files of the harness - they name the files of ide-adapter |
| `05_documentation/02_harness/plugins/session-worktree.md` | the page of the plugin moves to the project of ide-adapter |
| `05_documentation/02_harness/plugins/lifecycle-events-logging.md` | the page of the plugin moves to the project of ide-adapter |

## The order of the switch

The install of the plugin writes into the live configuration: `installIdePlugin()` puts the slot
of OpenCode into `~/.config/opencode/plugins/ide-adapter.js`, and `~/.config/opencode` is a
symlink into the folder of the harness. The install therefore goes live for every OpenCode
session at once - including the session that does the switch.

**The two copies must never be live at the same time.** The discipline of the worktree creates
the worktree of a session on its first prompt: with two copies, two worktrees are created for
one session (`<project>.<slug>` and `<project>.<slug>-2`) and the session is moved into one of
them. So the switch is one change:

1. delete the two plugins of the harness (and the files that go with them);
2. install the slot of ide-adapter into the plugin area of OpenCode;
3. reload the configuration of the running server (`opencode api location.reload`) or restart
   the server.

The claim of an event keeps the log of the lifecycle events free of duplicates in the meantime:
the plugin of ide-adapter and the plugin of the harness claim the same event under the same
owner, so only one of them writes it down.

## What the switch task has to prove

- the log of the lifecycle events holds one line per event of the bus, with the same kinds and
  the same fields as before the switch (`kind=session.start`, `kind=tool.before`,
  `kind=tool.after`, `kind=session.end reason=deleted`, ...);
- a session that changes files gets a worktree with a branch of its own, and the session is
  moved into it;
- the worktree of a session whose branch has landed is removed when the turn of the session
  ends.
