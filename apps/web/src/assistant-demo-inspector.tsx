import { CheckCircle2, Info, RotateCcw } from "lucide-react"
import React from "react"
import { createAssistantClient } from "./assistant-client.js"
import type { AssistantRouteContext } from "./assistant-context-chip.js"
import {
  ASSISTANT_DEMO_PRESETS,
  type AssistantDemoPreset,
  resolveAssistantDemoPreset,
} from "./assistant-demo-presets.js"
import { AssistantPanel } from "./assistant-panel.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import type { AppContext } from "./types.js"

/**
 * Runtime inspector for the assistant demo presets.
 *
 * `/demo/assistant?preset=<id>` renders the real `AssistantPanel` against the
 * scenario's seeded client and shows what each preset proves. Without this the
 * rich states only existed inside Storybook, so a reviewer could not reach them
 * in the actual Web runtime.
 */

const DEMO_CONTEXT: AppContext = {
  apiBasePath: "",
  basePath: "",
  surface: "browser-static",
  mode: "demo",
  capabilities: { browserDirectPrintPath: "mocked", serviceApiPrintPath: "mocked" },
}

function routeContextFor(preset: AssistantDemoPreset): AssistantRouteContext {
  const templateId = preset.route === "/templates" ? "shipping-compact" : null
  return {
    route: preset.route,
    templateId,
    templateName: templateId === null ? null : "配送标签",
    elementCount: templateId === null ? null : 6,
    inventoryScope: preset.route === "/inventory" ? "全部物料" : null,
  }
}

function readPresetId(search: string): string | null {
  return new URLSearchParams(search).get("preset")
}

function writePresetId(presetId: string): void {
  const url = new URL(window.location.href)
  url.searchParams.set("preset", presetId)
  window.history.replaceState(null, "", url)
}

export type AssistantDemoInspectorProps = {
  /** Initial preset id; defaults to the `?preset=` query parameter. */
  initialPresetId?: string | null
  /** Called with the preset id whenever the selection changes. */
  onPresetChange?: (presetId: string) => void
}

export function AssistantDemoInspector({
  initialPresetId,
  onPresetChange,
}: AssistantDemoInspectorProps = {}) {
  const [presetId, setPresetId] = React.useState<string>(() => {
    const fromProps = initialPresetId ?? readPresetId(window.location.search)
    return resolveAssistantDemoPreset(fromProps).id
  })
  // Recreate the seeded client whenever the preset changes so the panel starts
  // from a clean scenario instead of carrying conversation state across.
  const [nonce, setNonce] = React.useState(0)
  const preset = React.useMemo(() => resolveAssistantDemoPreset(presetId), [presetId])
  const client = React.useMemo(() => {
    void nonce
    return createAssistantClient(DEMO_CONTEXT, preset)
  }, [preset, nonce])
  const routeContext = React.useMemo(() => routeContextFor(preset), [preset])

  React.useEffect(() => {
    writePresetId(presetId)
    onPresetChange?.(presetId)
  }, [presetId, onPresetChange])

  return (
    <div className="tm-demo-inspector grid min-h-screen bg-background text-foreground lg:grid-cols-[minmax(0,1fr)_560px]">
      <main className="grid content-start gap-4 px-6 py-6">
        <header className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold">助手演示 · 场景 Inspector</h1>
            <Badge variant="secondary">demo</Badge>
          </div>
          <p className="text-sm leading-6 text-muted-foreground">
            每个预设是一份自洽的助手状态，直接用真实
            <code className="mx-1 rounded bg-muted px-1 font-mono text-[13px]">AssistantPanel</code>
            渲染。选择左侧场景，在右侧核对界面表达。
          </p>
        </header>

        <section className="grid gap-3" aria-label="预设列表">
          {ASSISTANT_DEMO_PRESETS.map((entry) => {
            const active = entry.id === presetId
            return (
              <article
                key={entry.id}
                data-demo-preset={entry.id}
                data-demo-preset-active={active ? "true" : "false"}
                className={
                  active
                    ? "grid gap-2 rounded-xl border border-primary/40 bg-primary/5 p-4"
                    : "grid gap-2 rounded-xl border border-border/70 bg-card p-4"
                }
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-medium">
                    {active ? <CheckCircle2 className="size-4 text-primary" /> : null}
                    {entry.title}
                  </h2>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                    {entry.id}
                  </code>
                </div>
                <p className="text-sm leading-6 text-foreground">{entry.proves}</p>
                <ul className="grid gap-1 text-xs leading-5 text-muted-foreground">
                  {entry.notes.map((note) => (
                    <li key={note} className="flex gap-1.5">
                      <span className="text-primary">·</span>
                      <span>{note}</span>
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "default"}
                    onClick={() => setPresetId(entry.id)}
                  >
                    {active ? "当前场景" : "切换到该场景"}
                  </Button>
                  {active ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setNonce((value) => value + 1)}
                    >
                      <RotateCcw className="size-3.5" />
                      重置场景
                    </Button>
                  ) : null}
                  <span className="text-xs text-muted-foreground">路由 {entry.route}</span>
                </div>
              </article>
            )
          })}
        </section>

        <section className="grid gap-2 rounded-xl border border-dashed border-border/70 p-4">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <Info className="size-4 text-muted-foreground" />
            覆盖哪些契约
          </h2>
          <p className="text-xs leading-5 text-muted-foreground">
            「就绪 / 生成中 / 失败 / 未配置 / 不可用 / 中断」覆盖运行态与错误态； 「审批 /
            审批无预览 / 审批已确认」覆盖写操作门禁与结果回执；
            「用量」覆盖预算与审计；「批量」覆盖表格整理入口。
          </p>
        </section>
      </main>

      <aside className="border-t border-border/70 lg:border-l lg:border-t-0">
        <div className="sticky top-0 h-screen">
          <AssistantPanel
            // The panel body keeps its own mode, draft and attachments, so a
            // new preset needs a new instance or it renders on the tab the
            // previous scenario left behind.
            key={`${preset.id}:${nonce}`}
            open
            onOpenChange={() => undefined}
            context={DEMO_CONTEXT}
            routeContext={routeContext}
            client={client}
          />
        </div>
      </aside>
    </div>
  )
}
