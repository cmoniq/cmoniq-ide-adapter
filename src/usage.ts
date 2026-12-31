/**
 * The usage of the command line of the package.
 *
 * The usage is what a person reads when the command line of the package is asked what it does:
 * `ide-adapter --help` (or `ide-adapter -h`) prints it. Every level of the command line answers
 * the same way, so the flags that ask for help are named in the usage of every level.
 */

/** The usage of `ide-adapter`. */
export const IDE_ADAPTER_USAGE = `Usage: ide-adapter <settings|mcp|tools|quota|doctor> [command] [options]
       ide-adapter --help | -h
       ide-adapter --version | -V

Groups:
  settings   plan | approve | status | adopt     Manage IDE agent permissions
  mcp        plan | wire | unwire | status       Manage opt-in Cmoniq MCP server wiring
  tools      status | enable | disable           Toggle Cmoniq tools globally or per IDE
  quota      wire | unwire | status | ingest     Manage IDE quota statusLine wiring and stream ingest
  doctor     [--json]                            Inspect IDE plugin slots and environment diagnostics

Options:
  --help, -h       Show this usage and exit
  --version, -V    Show the version of the package and exit

Every group answers --help (or -h) with its own usage.
`
