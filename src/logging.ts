import { createLogger, type Logger, type WritableLike } from "@cmoniq/cmoniq-logging"

export type { Logger }

/** The options of the logger of the interface. */
export interface InterfaceLoggerOptions {
  /** The name of the program the archive belongs to. */
  readonly name?: string
  /** The folder the archive goes into. */
  readonly dir?: string
  /** The environment the correlation keys are read from. */
  readonly env?: NodeJS.ProcessEnv
  /** Whether the console sink writes the lines - off in the tests. */
  readonly console?: boolean
  /** The stream the console sink writes to - the error stream of the process by default. */
  readonly consoleStream?: WritableLike
}

/**
 * The logger of the interface.
 *
 * The lines go to the archive and to stderr, never to stdout: the stdout of a hook is the
 * answer of the agentic IDE.
 */
export function createInterfaceLogger(options: InterfaceLoggerOptions = {}): Logger {
  return createLogger({
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.dir === undefined ? {} : { dir: options.dir }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.console === undefined ? {} : { console: options.console }),
    ...(options.consoleStream === undefined ? {} : { consoleStream: options.consoleStream }),
  })
}
