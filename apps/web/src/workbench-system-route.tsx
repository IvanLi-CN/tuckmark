import { AlertCircle, CheckCircle2, RefreshCcw, ScanSearch } from "lucide-react"
import React from "react"
import { useWorkbenchAssistantRuntime } from "./assistant-runtime.js"
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js"
import { Button } from "./components/ui/button.js"
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card.js"
import { SystemAssistantCard } from "./system-assistant-card.js"
import { SystemDataStorageCard } from "./system-data-storage-card.js"
import { SystemDiagnosticsCard } from "./system-diagnostics-card.js"
import type { WorkbenchController } from "./workbench-controller.js"
import { useWorkbenchSearchParams } from "./workbench-navigation.js"
import { useWorkbenchPanelFocusNonce } from "./workbench-panel-focus.js"
import {
  ArchivedTemplateManagementCard,
  EmptyMini,
  RenderOptionsForm,
} from "./workbench-route-shared.js"

export default function WorkbenchSystemRoute({
  controller,
  onRouteChunkReady,
}: {
  controller: WorkbenchController
  onRouteChunkReady?: () => void
}) {
  React.useEffect(() => {
    onRouteChunkReady?.()
  }, [onRouteChunkReady])

  // The shell owns one assistant client for the whole workbench. Opening a
  // second one here would give this page its own Chat runtimes over the same
  // browser store, so a config change or a history wipe would leave the panel
  // showing state nobody updated.
  const assistantRuntime = useWorkbenchAssistantRuntime()
  const systemAssistantClient = assistantRuntime?.client ?? null
  const searchParams = useWorkbenchSearchParams()
  const panelParam = searchParams.get("panel")
  const panelTargetId = React.useMemo(() => {
    switch (panelParam) {
      case "settings":
        return "system-panel-settings"
      case "data-storage":
        return "system-panel-data-storage"
      case "diagnostics":
        return "system-panel-diagnostics"
      case "assistant":
        return "system-panel-assistant"
      case "archived-templates":
        return "system-panel-archived-templates"
      default:
        return null
    }
  }, [panelParam])
  const focusNonce = useWorkbenchPanelFocusNonce(panelTargetId)

  React.useEffect(() => {
    void focusNonce
    if (!panelTargetId) {
      return
    }
    const target = document.getElementById(panelTargetId)
    if (!target) {
      return
    }
    target.scrollIntoView({ block: "nearest" })
    target.focus({ preventScroll: true })
  }, [focusNonce, panelTargetId])

  return (
    <section className="tm-system">
      <div className="tm-system__grid">
        <div id="system-panel-data-storage" tabIndex={-1} className="tm-panel-focus-target">
          <SystemDataStorageCard
            busy={controller.dataDirectoryBusy}
            dialog={controller.dataDirectoryDialog}
            isDemo={controller.context.mode === "demo"}
            status={controller.dataDirectoryStatus}
            onCancelDialog={controller.cancelDataDirectoryDialog}
            onChooseDirectory={() => void controller.chooseDataDirectory()}
            onConfirmAttachment={(mode) => void controller.confirmDataDirectoryAttachment(mode)}
            onConfirmImport={() => void controller.confirmImportDataArchive()}
            onConfirmRestore={() => void controller.confirmRestoreBackup()}
            onConfirmForcedReplacement={() => void controller.confirmForcedDataReplacement()}
            onCreateBackup={() => void controller.createManualDataBackup()}
            onExportArchive={() => void controller.exportDataArchive()}
            onInspectImportArchive={(file) => void controller.inspectImportDataArchive(file)}
            onInspectRestoreBackup={(entry) => void controller.inspectRestoreBackup(entry)}
            onRequestPermission={() => void controller.requestDataDirectoryPermission()}
            onOpenForceReplacementConfirmation={controller.openForceReplacementConfirmation}
            onRetryPendingDrafts={() => void controller.retryPendingDataReplacement()}
            onSyncNow={() => void controller.syncDataDirectoryNow()}
            onTakeOverWrites={controller.takeOverDataDirectoryWrites}
          />
        </div>

        <div id="system-panel-assistant" tabIndex={-1} className="tm-panel-focus-target">
          <SystemAssistantCard
            context={controller.context}
            client={systemAssistantClient ?? undefined}
          />
        </div>

        <div id="system-panel-diagnostics" tabIndex={-1} className="tm-panel-focus-target">
          <SystemDiagnosticsCard />
        </div>

        <div id="system-panel-archived-templates" tabIndex={-1} className="tm-panel-focus-target">
          <ArchivedTemplateManagementCard controller={controller} />
        </div>

        <Card id="system-panel-settings" tabIndex={-1} className="tm-panel tm-panel-focus-target">
          <CardHeader>
            <CardTitle as="h2">应用设置</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm text-muted-foreground">
            <div className="tm-list-item">
              <span>模式</span>
              <strong>{controller.context.mode === "demo" ? "Demo" : "Runtime"}</strong>
            </div>
            <div className="tm-list-item">
              <span>运行面</span>
              <strong>
                {controller.context.surface === "server-http" ? "Server HTTP" : "Browser static"}
              </strong>
            </div>
            <div className="tm-list-item">
              <span>当前设备</span>
              <strong>
                {controller.selectedPrinter?.name ?? controller.browserPrinter?.name ?? "未选择"}
              </strong>
            </div>
            <div className="tm-list-item">
              <div className="grid gap-1">
                <span>文字 BBOX</span>
                <span className="text-xs text-muted-foreground">控制画布里的红色虚线文字框。</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant={controller.showTextBoundingBoxes ? "default" : "outline"}
                aria-pressed={controller.showTextBoundingBoxes}
                onClick={() => controller.updateShowTextBoundingBoxes((current) => !current)}
              >
                {controller.showTextBoundingBoxes ? "隐藏文字 BBOX" : "显示文字 BBOX"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="tm-panel">
          <CardHeader>
            <CardTitle as="h2">默认打印参数</CardTitle>
          </CardHeader>
          <CardContent>
            <RenderOptionsForm controller={controller} onFocusRight={() => undefined} compact />
          </CardContent>
        </Card>

        <Card className="tm-panel">
          <CardHeader>
            <CardTitle as="h2">设备管理与探测</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            <Button type="button" variant="outline" onClick={() => void controller.refreshSetup()}>
              <RefreshCcw className="size-4" />
              <span>刷新打印机列表</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void controller.probeSelectedPrinter()}
            >
              <ScanSearch className="size-4" />
              <span>探测当前设备</span>
            </Button>
            {controller.probeResult ? (
              <Alert variant={controller.probeResult.ok ? "default" : "destructive"}>
                {controller.probeResult.ok ? (
                  <CheckCircle2 className="mt-0.5 size-4" />
                ) : (
                  <AlertCircle className="mt-0.5 size-4" />
                )}
                <AlertTitle>{controller.probeResult.stage}</AlertTitle>
                <AlertDescription>{controller.probeResult.message}</AlertDescription>
              </Alert>
            ) : (
              <EmptyMini text="尚未执行探测。" />
            )}
          </CardContent>
        </Card>
      </div>
    </section>
  )
}
