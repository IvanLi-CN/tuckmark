import React from "react"

import type { AssistantBatchApplyPayload, AssistantBatchTemplate } from "./assistant-batch.js"
import type { AssistantClient } from "./assistant-client.js"
import type { AssistantRouteContext } from "./assistant-context-chip.js"

/**
 * Assistant wiring shared by both surfaces of one workbench shell.
 *
 * The floating panel and the full page must talk to the same client, otherwise
 * moving between them would open a second runtime on the same conversation.
 */
export type WorkbenchAssistantRuntime = {
  client: AssistantClient | null
  apiBasePath: string
  routeContext: AssistantRouteContext
  batchTemplates: readonly AssistantBatchTemplate[]
  onApplyBatchRows?: (payload: AssistantBatchApplyPayload) => void
  onOpenSystem?: () => void
  /** Full-page route for the same conversation. */
  onOpenPage: () => void
  /** Back to the workbench with the floating panel open. */
  onOpenPanel: () => void
}

const WorkbenchAssistantRuntimeContext = React.createContext<WorkbenchAssistantRuntime | null>(null)

export function WorkbenchAssistantRuntimeProvider({
  value,
  children,
}: {
  value: WorkbenchAssistantRuntime
  children: React.ReactNode
}) {
  return (
    <WorkbenchAssistantRuntimeContext.Provider value={value}>
      {children}
    </WorkbenchAssistantRuntimeContext.Provider>
  )
}

export function useWorkbenchAssistantRuntime(): WorkbenchAssistantRuntime | null {
  return React.useContext(WorkbenchAssistantRuntimeContext)
}

let panelOpenRequests = 0
const panelOpenListeners = new Set<() => void>()

/** Module-level identity: an inline arrow would resubscribe on every render. */
const subscribePanelOpenRequests = (listener: () => void): (() => void) => {
  panelOpenListeners.add(listener)
  return () => {
    panelOpenListeners.delete(listener)
  }
}

/** Ask the shell to open the floating panel on the next render. */
export function requestAssistantPanelOpen(): void {
  panelOpenRequests += 1
  for (const listener of panelOpenListeners) {
    listener()
  }
}

export function useAssistantPanelOpenRequests(): number {
  return React.useSyncExternalStore(
    subscribePanelOpenRequests,
    () => panelOpenRequests,
    () => 0
  )
}
