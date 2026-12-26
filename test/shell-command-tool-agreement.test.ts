import assert from "node:assert/strict"
import { test } from "node:test"

/**
 * The two tools that gate writes ask the one reader of ide-adapter.
 *
 * rattorney and rizzstructions must give the same answer for the same shell command, because
 * they ask the same reader. The only difference is the command a tool exempts: the tool that
 * records its own work may not be blocked by its own gate.
 */

/** The workspace of a published package of the workspace. */
const WORKSPACES: Record<string, string> = {
  "@cmoniq/cmoniq-rattorney": "08_devOps_projects/rattorney",
  "@cmoniq/cmoniq-rizzstructions": "08_devOps_projects/rizzstructions",
}

/** The answer of the tool that gates writes. */
interface WriteAnswer {
  /** Whether the tool answers that the command writes. */
  readonly writes: (command: string) => boolean
}

/**
 * Load the answer of a tool from its published package.
 *
 * The package has to be built: the tool answers with the code it ships.
 */
async function loadTool(pkg: string): Promise<WriteAnswer> {
  const url = import.meta.resolve(pkg)
  let module: Record<string, unknown>
  try {
    module = (await import(url)) as Record<string, unknown>
  } catch (cause) {
    const workspace = WORKSPACES[pkg] ?? pkg
    throw new Error(
      `the package ${pkg} is not built, so its answer cannot be read: ${(cause as Error).message}\n` +
        `Build it first: npm --workspace ${workspace} run build`,
    )
  }
  const rattorney = module.commandChangesSomething
  const rizzstructions = module.callWritesFile
  if (typeof rattorney === "function") {
    return { writes: (command: string) => (rattorney as (command: string) => boolean)(command) }
  }
  if (typeof rizzstructions === "function") {
    return { writes: (command: string) => (rizzstructions as (tool: string, command: string) => boolean)("bash", command) }
  }
  throw new Error(`the package ${pkg} answers no question about a shell command.`)
}

/** One command of the corpus, with the answer each tool owes it. */
interface CorpusCommand {
  /** The command, as a tool receives it. */
  readonly command: string
  /** Whether the command writes, as every tool but the one that exempts it sees it. */
  readonly writes: boolean
  /** The tool that exempts the command, when one does. */
  readonly exempt?: "rattorney" | "rizzstructions"
}

/** The commands of the corpus: the reads, the writes, and the commands a tool exempts. */
const CORPUS: readonly CorpusCommand[] = [
  { command: "ls -la", writes: false },
  { command: "cat README.md", writes: false },
  { command: "git status --short", writes: false },
  { command: "grep -rn 'SRQ-AIA' .", writes: false },
  { command: 'grep "a > b" notes.txt', writes: false },
  { command: "ls > /dev/null 2>&1", writes: false },
  { command: "echo done>status.txt", writes: true },
  { command: "rm -rf build", writes: true },
  { command: "touch marker", writes: true },
  { command: "mkdir -p out", writes: true },
  { command: "git commit -m 'the change'", writes: true },
  { command: "npm ci", writes: true },
  { command: "unknown-program", writes: true },
  { command: 'echo "a', writes: true },
  { command: 'echo "$(rm x)"', writes: true },
  { command: "cat <<E\n$(rm x)\nE", writes: true },
  { command: 'env -S "rm x"', writes: true },
  { command: "git -c core.fsmonitor=myhook status", writes: true },
  // The commands a tool exempts: the tool that records its own work may not block itself.
  { command: "rattorney request status", writes: false, exempt: "rattorney" },
  { command: "rattorney request validation --verdict completed", writes: true, exempt: "rattorney" },
  { command: "rizzstructions focus --session s1", writes: true, exempt: "rizzstructions" },
]

test("rattorney and rizzstructions give the same answer for the same shell command", async () => {
  const rattorney = await loadTool("@cmoniq/cmoniq-rattorney")
  const rizzstructions = await loadTool("@cmoniq/cmoniq-rizzstructions")
  for (const row of CORPUS) {
    const answer = (tool: "rattorney" | "rizzstructions") => (tool === "rattorney" ? rattorney : rizzstructions)
    const exempts = (tool: "rattorney" | "rizzstructions") => row.exempt === tool
    for (const tool of ["rattorney", "rizzstructions"] as const) {
      assert.equal(answer(tool).writes(row.command), exempts(tool) ? false : row.writes, `${tool}: ${row.command}`)
    }
    if (row.exempt === undefined) {
      assert.equal(rattorney.writes(row.command), rizzstructions.writes(row.command), `the tools differ: ${row.command}`)
    }
  }
})
