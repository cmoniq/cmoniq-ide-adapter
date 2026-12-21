/**
 * The claim of an event of the bus of the server.
 *
 * The bus of the server is global and every location loads its own instance of the plugin of
 * the interface, so an event that every instance sees is handled once: the first instance
 * that sees it claims it and the others leave it alone.
 *
 * The claim lives on the global object of the process, where all the instances find it. The
 * claim carries the owner, because two parts of the interface may claim the same event for
 * two different purposes - the log of the lifecycle events and the discipline of the worktree
 * are not the same work.
 *
 * An event without an id cannot be claimed - the id is what tells the instances that they
 * see the same event - and is handled by every instance.
 */

// The key of the claimed events on the global object of the process. The symbol is
// registered, so every instance of the plugin finds the same set. The name is the one of
// the harness, so the two never claim the same event twice while both of them are live.
const CLAIMED_EVENTS_KEY = Symbol.for("simon-harness.claimed-events.v1")

// The bound of the claimed events: the set of the ids must not grow without a bound, the
// oldest claim is dropped when the set passes it.
const MAX_CLAIMED_EVENTS = 5000

/**
 * Claims the event for this process, so that it is handled once and not once per location.
 *
 * The claim is the work of a part of the interface that serves the server as a whole - the
 * log of the lifecycle events and the discipline of the worktree are two of them.
 */
export function claimEventOnce(owner: string, event: unknown): boolean {
  const id = (event as { id?: unknown } | undefined)?.id
  if (typeof id !== "string" || !id) return true
  const claim = `${owner}:${id}`

  const g = globalThis as Record<symbol, unknown>
  let claimed = g[CLAIMED_EVENTS_KEY]
  if (!(claimed instanceof Set)) {
    claimed = new Set<string>()
    g[CLAIMED_EVENTS_KEY] = claimed
  }
  const ids = claimed as Set<string>
  if (ids.has(claim)) return false
  ids.add(claim)
  if (ids.size > MAX_CLAIMED_EVENTS) {
    const oldest = ids.values().next().value
    if (oldest !== undefined) ids.delete(oldest)
  }
  return true
}
