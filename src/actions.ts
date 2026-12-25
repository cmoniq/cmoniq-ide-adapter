/**
 * The actions of the interface — what a tool asks the agentic IDE to do.
 *
 * A tool that answers an event with no action only observes it.
 */

/** The text the agentic IDE puts into the session. */
export interface SayAction {
  readonly kind: "say"
  readonly text: string
}

/** The text the agentic IDE puts next to the result of a tool call. */
export interface AttachAction {
  readonly kind: "attach"
  readonly text: string
}

/** The tool call the agentic IDE does not carry out. */
export interface RefuseAction {
  readonly kind: "refuse"
  /** The reason the agent reads. */
  readonly reason: string
}

/** The permission of the developer for a tool call. */
export interface AskAction {
  readonly kind: "ask"
  /** The reason the developer reads. */
  readonly reason: string
  /** The name of the action the developer decides about. */
  readonly action?: string
  /** The places the call would touch. */
  readonly resources?: readonly string[]
  /**
   * The question is put to the developer even when a rule of the IDE would carry the call out.
   *
   * Antigravity answers such a question with `force_ask`: the permissions the IDE holds do not
   * carry the call out, the developer decides.
   */
  readonly forced?: boolean
  /**
   * What the IDE shows with the question.
   *
   * The fields belong to the IDE that asks: the permission request of OpenCode carries
   * the mark of the tool that asked, so its TUI knows the question.
   */
  readonly metadata?: Record<string, unknown>
}

/** The text the agentic IDE takes out of the session. */
export interface WithdrawAction {
  readonly kind: "withdraw"
  /** The id of the text that is to be taken out. */
  readonly id: string
  /** The text that was said, so the tool can report the withdrawal. */
  readonly text: string
}

/** The instruction the agentic IDE gives to the summary of a compaction. */
export interface InformCompactionAction {
  readonly kind: "inform-compaction"
  readonly text: string
}

/** Requests the agentic IDE to start compacting the session when programmatically supported. */
export interface TriggerCompactionAction {
  readonly kind: "trigger-compaction"
  /** Why compaction is requested; tools can reuse this as a fallback nudge when uncarried. */
  readonly reason: string
}

/** Every action of the interface. */
export type Action =
  | SayAction
  | AttachAction
  | RefuseAction
  | AskAction
  | WithdrawAction
  | InformCompactionAction
  | TriggerCompactionAction

/** The kinds of the actions. */
export type ActionKind = Action["kind"]

/** The text of an action, when it carries text. */
export function actionText(action: Action): string | undefined {
  switch (action.kind) {
    case "say":
    case "attach":
    case "inform-compaction":
      return action.text
    case "refuse":
    case "ask":
    case "trigger-compaction":
      return action.reason
    case "withdraw":
      return action.text
  }
}
