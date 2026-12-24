/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { TextAttributes } from "@opentui/core"
import { createEffect, createMemo, createSignal, Match, on, Switch } from "solid-js"
import { useTheme } from "../../context/theme"
import { DispatchRpc } from "./rpc"

type State =
  | { readonly type: "off" }
  | { readonly type: "loading" }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "ready"; readonly parts: ReadonlyArray<DispatchRpc.WalkthroughPart>; readonly index: number }

// Above the server's per-file cap, so it still sees (and marks) the patch as truncated.
const PATCH_LIMIT = 20_000

export type DiffWalkthrough = ReturnType<typeof createDiffWalkthrough>

/**
 * The diff viewer's walkthrough: the server asks a model to group the files on screen into parts,
 * and the viewer then shows one part at a time under its title and summary.
 */
export function createDiffWalkthrough(input: {
  readonly context: Plugin.Context
  readonly files: () => ReadonlyArray<DispatchRpc.WalkthroughFile>
}) {
  const [state, setState] = createSignal<State>({ type: "off" })
  const [shown, setShown] = createSignal(false)
  // Bumped when the diff changes, so an answer for the old one is dropped.
  let request = 0

  // Parts name files of the diff they were written for; a new diff starts over.
  createEffect(
    on(
      input.files,
      () => {
        request++
        setState({ type: "off" })
        setShown(false)
      },
      { defer: true },
    ),
  )

  const visible = createMemo<State>(() => (shown() ? state() : { type: "off" }))
  const part = createMemo(() => {
    const current = visible()
    return current.type === "ready" ? current.parts[current.index] : undefined
  })

  return {
    state: visible,
    /** The part on screen, or undefined when every file should show. */
    part,
    // Hiding keeps the answer (and a request still in flight), so showing again never pays for the model twice.
    toggle() {
      if (shown()) return setShown(false)
      if (input.files().length === 0) return
      setShown(true)
      if (state().type === "loading" || state().type === "ready") return
      const id = ++request
      setState({ type: "loading" })
      void DispatchRpc.call(input.context.client, "diff.walkthrough", {
        // The server leaves oversized patches out of the prompt anyway; do not upload them whole.
        files: input.files().map((file) => ({ ...file, patch: file.patch?.substring(0, PATCH_LIMIT) })),
      })
        .catch((error: unknown) => ({
          error:
            error instanceof DispatchRpc.UnavailableError
              ? "This server cannot generate walkthroughs."
              : "Could not generate the walkthrough.",
        }))
        .then((result) => {
          if (id !== request) return
          if (!result || "error" in result)
            return setState({ type: "error", message: result?.error ?? "Could not generate the walkthrough." })
          if (result.parts.length === 0) return setState({ type: "error", message: "Nothing to walk through." })
          setState({ type: "ready", parts: result.parts, index: 0 })
        })
    },
    move(offset: -1 | 1) {
      const current = visible()
      if (current.type !== "ready") return false
      const index = current.index + offset
      if (index < 0 || index >= current.parts.length) return false
      setState({ ...current, index })
      return true
    },
    /** Switches to the part that holds `file`. True when the part changed. */
    reveal(file: string) {
      const current = visible()
      if (current.type !== "ready") return false
      const index = current.parts.findIndex((part) => part.files.includes(file))
      if (index === -1 || index === current.index) return false
      setState({ ...current, index })
      return true
    },
  }
}

export function DiffWalkthroughHeader(props: {
  walkthrough: DiffWalkthrough
  reviewed: ReadonlySet<string>
  inset: number
  keys: { readonly previous?: string; readonly next?: string }
}) {
  const theme = useTheme()
  return (
    <Switch>
      <Match when={props.walkthrough.state().type === "loading"}>
        <box paddingLeft={props.inset + 1} paddingRight={props.inset + 1} paddingBottom={1} flexShrink={0}>
          <text fg={theme.text.muted}>Writing walkthrough…</text>
        </box>
      </Match>
      <Match when={errorMessage(props.walkthrough.state())}>
        {(message) => (
          <box paddingLeft={props.inset + 1} paddingRight={props.inset + 1} paddingBottom={1} flexShrink={0}>
            <text fg={theme.text.feedback.error.base}>{message()}</text>
          </box>
        )}
      </Match>
      <Match when={ready(props.walkthrough.state())}>
        {(current) => {
          const part = () => current().parts[current().index]!
          return (
            <box
              id="diff-walkthrough-header"
              paddingLeft={props.inset + 1}
              paddingRight={props.inset + 1}
              paddingBottom={1}
              flexShrink={0}
            >
              <box flexDirection="row" gap={1}>
                <text fg={theme.text.muted} flexGrow={1} minWidth={0} wrapMode="none" truncate selectable={false}>
                  {props.keys.previous ? `${props.keys.previous} ` : ""}Part {current().index + 1} of{" "}
                  {current().parts.length}
                  {props.keys.next ? ` ${props.keys.next}` : ""}
                </text>
                <text fg={theme.text.muted} flexShrink={0} wrapMode="none">
                  {part().files.filter((file) => props.reviewed.has(file)).length}/{part().files.length}
                </text>
              </box>
              <text fg={theme.markdown.strong} attributes={TextAttributes.BOLD} wrapMode="word">
                {part().title}
              </text>
              <text fg={theme.text.base} wrapMode="word">
                {part().summary}
              </text>
            </box>
          )
        }}
      </Match>
    </Switch>
  )
}

function errorMessage(state: State) {
  return state.type === "error" ? state.message : undefined
}

function ready(state: State) {
  return state.type === "ready" ? state : undefined
}
