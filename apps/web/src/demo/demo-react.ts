import React from "react"

import { type DemoRuntimeState, getDemoRuntime, subscribeDemoRuntime } from "./demo-runtime.js"

/**
 * Live demo runtime state for React. Inspector changes must reach the app tree,
 * the API client and the query cache, so every consumer subscribes here instead
 * of reading a snapshot captured at bootstrap.
 */
export function useDemoRuntimeSnapshot(): DemoRuntimeState | null {
  const [state, setState] = React.useState<DemoRuntimeState | null>(() => getDemoRuntime())
  React.useEffect(() => {
    setState(getDemoRuntime())
    return subscribeDemoRuntime(() => setState(getDemoRuntime()))
  }, [])
  return state
}
