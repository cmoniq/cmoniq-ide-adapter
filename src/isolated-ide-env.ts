/**
 * The environment of a machine of its own, for the tests of the tools that work with the IDEs.
 *
 * ide-adapter resolves where every IDE keeps its files from the environment, and the variables
 * differ per IDE: OpenCode reads `OPENCODE_CONFIG_DIR` before `XDG_CONFIG_HOME`, the other IDEs
 * read `HOME`. A test that builds its own environment would have to know that list; one that
 * misses a variable writes into the IDEs of the real machine. The list lives here, next to the
 * code that reads it, so that a caller never names an IDE.
 */
import { join } from "node:path"

/**
 * The variables that put every file ide-adapter resolves inside `root`.
 *
 * Spread over the environment of a test: `{ ...process.env, ...isolatedIdeEnv(root) }`. Every
 * variable ide-adapter reads to locate a file is set, so none of the real machine shines through.
 */
export function isolatedIdeEnv(root: string): Record<string, string> {
  const home = join(root, "home")
  const config = join(home, ".config")
  return {
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    OPENCODE_CONFIG_DIR: join(config, "opencode"),
  }
}
