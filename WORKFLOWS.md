# ide-adapter — Workflows

The jobs of an operator with ide-adapter: decide what agents may do, and switch a Cmoniq tool off and on again.

---

## `WF-AIA-01` — Approve what agents may do

- **Kind:** `ops`
- **Traces to:** `SRQ-AIA-020`, `SRQ-AIA-024`, `SRQ-AIA-025`
- **Actor & surfaces:** Developer, or agent with a confirmation of the developer · `ide-adapter` CLI, settings of the IDEs
- **Trigger:** A session announces permission entries that wait for an approval
- **Interaction budget:** `4` commands, `1` decision
- **Success criterion:** `settings status` names no waiting and no retired entry
- **Proof:** `test/settings-all-ides.test.ts` (`WF-AIA-01`), `test/settings-approval.test.ts` (`WF-AIA-01`)

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 | CLI | Run `ide-adapter settings status` | Waiting entries as a number, retired entries by name, drift by IDE | Step 2 |
| 2 | CLI | Run `ide-adapter settings plan` | `[proposed]` marks each new entry; retired entries stand at the end | Step 3 |
| 3 | Reply | The developer confirms the new and the retired entries | A decision about the whole list | Step 4 |
| 4 | CLI | Run `ide-adapter settings approve` | Entries written for Antigravity, Claude Code and Codex | Step 5 |
| 5 | CLI | Run `ide-adapter settings status` again | No waiting and no retired entry | Done |

- **Recovery & edge branches:**
  - **An entry is not wanted:** `approve` takes the whole list → remove the entry at its source, then rejoin Step 2.
  - **An agent runs Step 4:** the IDE asks the developer; Codex cannot ask and refuses → the developer runs it, then rejoin Step 5.
  - **OpenCode drift:** its file is only reported → edit it in the repository, then rejoin Step 5.
  - **An agent edits the lock:** refused → rejoin Step 2.

---

## `WF-AIA-02` — Switch one tool off and on again

- **Kind:** `ops`
- **Traces to:** `SRQ-AIA-030`, `SRQ-CFG-005`
- **Actor & surfaces:** Developer or agent · `ide-adapter` CLI, tools registry
- **Trigger:** A Cmoniq tool disturbs the work, or has to be ruled out as the cause
- **Interaction budget:** `4` commands
- **Success criterion:** `tools status` shows the tool `on` again in every intended IDE
- **Proof:** `test/tools-cli.test.ts` (`WF-AIA-02`)

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 | CLI | Run `ide-adapter tools status <tool>` | State of the tool in each IDE; note it for Step 4 | Step 2 |
| 2 | CLI | Run `ide-adapter tools disable <tool>`, with `--ide <id>` for one IDE | The changed scope, such as `tool:<tool>` | Step 3 |
| 3 | CLI | Run `ide-adapter tools status <tool>` and repeat the work | `off` where intended; the disturbance stays or is gone | Step 4 |
| 4 | CLI | Run `ide-adapter tools enable` with the same tool and IDE | The state of Step 1 is back | Done |

- **Recovery & edge branches:**
  - **The tool name is missing:** exit `2` lists the registered tools, and nothing changes → add the name, then rejoin Step 2.
  - **Unknown tool:** exit `1` lists the registered tools → correct the name, then rejoin Step 1.
  - **Unknown IDE:** exit `2` lists the valid IDEs, and nothing changes → rejoin Step 2.
