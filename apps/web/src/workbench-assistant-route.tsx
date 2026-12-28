import { AssistantPage } from "./assistant-panel.js"
import { useWorkbenchAssistantRuntime } from "./assistant-runtime.js"

/** `/assistant` renders the same conversation the floating panel shows. */
export function WorkbenchAssistantRouteComponent() {
  const runtime = useWorkbenchAssistantRuntime()
  if (!runtime) {
    return null
  }
  return (
    <AssistantPage
      apiBasePath={runtime.apiBasePath}
      routeContext={runtime.routeContext}
      client={runtime.client}
      batchTemplates={runtime.batchTemplates}
      onApplyBatchRows={runtime.onApplyBatchRows}
      onOpenSystem={runtime.onOpenSystem}
      onFileHandoff={runtime.onFileHandoff}
      onOpenPanel={runtime.onOpenPanel}
    />
  )
}
