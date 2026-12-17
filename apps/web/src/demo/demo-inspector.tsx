import { Check, Copy, RotateCcw, SlidersHorizontal, TriangleAlert, X } from "lucide-react"
import React from "react"
import { ASSISTANT_DEMO_PRESETS } from "../assistant-demo-presets.js"
import { Badge } from "../components/ui/badge.js"
import { Button } from "../components/ui/button.js"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../components/ui/sheet.js"
import {
  DEMO_SCENE_ROUTES,
  type DemoRuntimeState,
  getDemoRuntime,
  resetDemoRuntimeData,
  setDemoShareState,
  subscribeDemoRuntime,
} from "./demo-runtime.js"
import type { DemoDataMode, DemoNetworkMode, DemoPersona, DemoSceneId } from "./demo-types.js"
import { joinDemoPath, writeDemoSearchParams } from "./demo-url-state.js"

const SCENE_LABELS: Record<DemoSceneId, string> = {
  workbench: "工作台",
  assistant: "助手",
  templates: "模板",
  canvas: "画布",
  inventory: "库存",
  system: "系统",
  "agent-import": "Agent 导入",
}

const PERSONA_LABELS: Record<DemoPersona, string> = {
  owner: "Owner",
  reviewer: "Reviewer",
  agent: "Agent",
}

const NETWORK_LABELS: Record<DemoNetworkMode, string> = {
  healthy: "正常",
  offline: "断网",
  failing: "接口失败",
}

const DATA_LABELS: Record<DemoDataMode, string> = {
  seeded: "种子数据",
  empty: "空数据",
}

const SCENE_ORDER: DemoSceneId[] = [
  "workbench",
  "assistant",
  "templates",
  "canvas",
  "inventory",
  "system",
  "agent-import",
]
const PERSONA_ORDER: DemoPersona[] = ["owner", "reviewer", "agent"]
const NETWORK_ORDER: DemoNetworkMode[] = ["healthy", "offline", "failing"]
const DATA_ORDER: DemoDataMode[] = ["seeded", "empty"]

function useDemoRuntimeState(): DemoRuntimeState | null {
  const [state, setState] = React.useState<DemoRuntimeState | null>(() => getDemoRuntime())
  React.useEffect(() => {
    setState(getDemoRuntime())
    return subscribeDemoRuntime(() => setState(getDemoRuntime()))
  }, [])
  return state
}

function buildShareUrl(state: DemoRuntimeState, basePath: string): string {
  const path = joinDemoPath(basePath, DEMO_SCENE_ROUTES[state.sceneId])
  const params = writeDemoSearchParams(new URLSearchParams(), {
    sceneId: state.sceneId,
    share: state.share,
  })
  const query = params.toString()
  const origin = typeof window === "undefined" ? "https://tuckmark.local" : window.location.origin
  return `${origin}${path}${query ? `?${query}` : ""}`
}

function InspectorSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="tm-demo-inspector__section">
      <h3 className="tm-demo-inspector__section-title">{title}</h3>
      {children}
    </section>
  )
}

function OptionRow<T extends string>({
  label,
  options,
  value,
  labels,
  onChange,
}: {
  label: string
  options: T[]
  value: T
  labels: Record<T, string>
  onChange: (next: T) => void
}) {
  return (
    <fieldset className="tm-demo-inspector__row">
      <legend className="tm-demo-inspector__row-label">{label}</legend>
      <div className="tm-demo-inspector__options">
        {options.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={value === option}
            className="tm-demo-inspector__option"
            onClick={() => onChange(option)}
          >
            {labels[option]}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

function InspectorBody({
  basePath,
  state,
  onNavigateScene,
  onReset,
  activePresetId,
  onNavigatePreset,
}: {
  basePath: string
  state: DemoRuntimeState
  onNavigateScene: (scene: DemoSceneId) => void
  onReset: () => void
  /** Demo assistant preset currently in the URL, when the host exposes presets. */
  activePresetId?: string | null
  /** Opens the assistant surface on one preset; the host owns navigation. */
  onNavigatePreset?: (presetId: string) => void
}) {
  const [copied, setCopied] = React.useState(false)
  const shareUrl = buildShareUrl(state, basePath)

  React.useEffect(() => {
    if (!copied) {
      return
    }
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  return (
    <div className="tm-demo-inspector__body">
      <InspectorSection title="Scene">
        <fieldset className="tm-demo-inspector__row">
          <legend className="tm-demo-inspector__row-label">Scene</legend>
          <div className="tm-demo-inspector__options">
            {SCENE_ORDER.map((scene) => (
              <button
                key={scene}
                type="button"
                aria-pressed={state.sceneId === scene}
                className="tm-demo-inspector__option"
                onClick={() => onNavigateScene(scene)}
              >
                {SCENE_LABELS[scene]}
              </button>
            ))}
          </div>
        </fieldset>
      </InspectorSection>

      {onNavigatePreset ? (
        <InspectorSection title="Assistant preset">
          <p className="tm-demo-inspector__hint">
            每个预设固定一种助手状态，在真实 /assistant 页面上渲染，不需要手写 query。
          </p>
          <fieldset className="tm-demo-inspector__row">
            <legend className="tm-demo-inspector__row-label">Preset</legend>
            <div className="tm-demo-inspector__options">
              {ASSISTANT_DEMO_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={activePresetId === preset.id}
                  title={preset.proves}
                  className="tm-demo-inspector__option"
                  onClick={() => onNavigatePreset(preset.id)}
                >
                  {preset.title}
                </button>
              ))}
            </div>
          </fieldset>
        </InspectorSection>
      ) : null}

      <InspectorSection title="Persona / 权限">
        <OptionRow
          label="Persona"
          options={PERSONA_ORDER}
          value={state.share.persona}
          labels={PERSONA_LABELS}
          onChange={(persona) => setDemoShareState({ persona })}
        />
      </InspectorSection>

      <InspectorSection title="Network">
        <OptionRow
          label="Network"
          options={NETWORK_ORDER}
          value={state.share.network}
          labels={NETWORK_LABELS}
          onChange={(network) => setDemoShareState({ network })}
        />
      </InspectorSection>

      <InspectorSection title="Data">
        <OptionRow
          label="Data"
          options={DATA_ORDER}
          value={state.share.data}
          labels={DATA_LABELS}
          onChange={(data) => setDemoShareState({ data })}
        />
      </InspectorSection>

      <InspectorSection title="Simulated actions">
        <p className="tm-demo-inspector__hint">
          打印、预览与目录写入全部在内存中模拟，不会触达真实设备或后端。
        </p>
        <ul className="tm-demo-inspector__list" aria-label="最近模拟动作">
          {state.mutations.length === 0 ? (
            <li className="tm-demo-inspector__list-empty">暂无模拟动作</li>
          ) : (
            state.mutations.slice(0, 5).map((mutation) => (
              <li key={mutation.id} className="tm-demo-inspector__list-item">
                <Badge variant="secondary">simulated</Badge>
                <span>{mutation.label}</span>
              </li>
            ))
          )}
        </ul>
        <Button type="button" variant="outline" size="sm" onClick={onReset}>
          <RotateCcw className="size-3.5" />
          <span>重置演示状态</span>
        </Button>
      </InspectorSection>

      <InspectorSection title="Share">
        <div className="tm-demo-inspector__share">
          <input
            aria-label="演示分享链接"
            className="tm-demo-inspector__share-input"
            readOnly
            value={shareUrl}
            onFocus={(event) => event.currentTarget.select()}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(shareUrl)
                .then(() => setCopied(true))
                .catch(() => setCopied(false))
            }}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </Button>
        </div>
        {state.violations.length > 0 ? (
          <p className="tm-demo-inspector__violation" role="alert">
            <TriangleAlert className="size-3.5" />
            <span>已拦截 {state.violations.length} 次真实网络请求</span>
          </p>
        ) : null}
      </InspectorSection>
    </div>
  )
}

export type DemoInspectorProps = {
  /** Mounted entry base, so a copied link keeps the deployed base path. */
  basePath: string
  onNavigateScene: (scene: DemoSceneId) => void
  /** Demo assistant preset currently selected, read from the `preset` query. */
  activePresetId?: string | null
  /** Opens the assistant surface on one preset; omitted hosts stay read-only. */
  onNavigatePreset?: (presetId: string) => void
}

/**
 * Demo Inspector is the structured evidence surface: scene, persona, network,
 * data, simulated actions and a share link. It floats over the product on
 * desktop and becomes a bottom drawer on compact viewports, always collapsible
 * into a bubble so the formal layout can be reviewed unobstructed.
 */
export function DemoInspector({
  basePath,
  onNavigateScene,
  activePresetId,
  onNavigatePreset,
}: DemoInspectorProps) {
  const state = useDemoRuntimeState()
  const [open, setOpen] = React.useState(false)
  const [compactOpen, setCompactOpen] = React.useState(false)

  if (!state) {
    return null
  }

  const handleReset = () => {
    resetDemoRuntimeData()
  }

  return (
    <>
      <aside
        className="tm-demo-inspector tm-selectable-none"
        aria-label="Demo Inspector"
        data-demo-inspector="pinned"
        data-state={open ? "open" : "collapsed"}
      >
        <button
          type="button"
          className="tm-demo-inspector__toggle"
          aria-expanded={open}
          aria-label={open ? "收起 Demo Inspector" : "展开 Demo Inspector"}
          onClick={() => setOpen((current) => !current)}
        >
          <SlidersHorizontal className="size-4" />
          <span>Demo</span>
          <Badge variant="secondary">{SCENE_LABELS[state.sceneId]}</Badge>
        </button>
        {open ? (
          <>
            <button
              type="button"
              className="tm-demo-inspector__close"
              aria-label="收起 Demo Inspector"
              onClick={() => setOpen(false)}
            >
              <X className="size-4" />
            </button>
            <InspectorBody
              basePath={basePath}
              state={state}
              onNavigateScene={onNavigateScene}
              onReset={handleReset}
              activePresetId={activePresetId}
              onNavigatePreset={onNavigatePreset}
            />
          </>
        ) : null}
      </aside>

      {compactOpen ? null : (
        <button
          type="button"
          className="tm-demo-inspector__bubble"
          aria-label="打开 Demo Inspector"
          onClick={() => setCompactOpen(true)}
        >
          <SlidersHorizontal className="size-4" />
        </button>
      )}

      <Sheet open={compactOpen} onOpenChange={setCompactOpen}>
        <SheetContent side="bottom" className="tm-demo-inspector__sheet">
          <SheetHeader>
            <SheetTitle>Demo Inspector</SheetTitle>
            <SheetDescription>
              结构化控制 scene、persona、network、data 与分享状态；所有写入均为模拟。
            </SheetDescription>
          </SheetHeader>
          <div className="tm-demo-inspector__sheet-body">
            <InspectorBody
              basePath={basePath}
              state={state}
              onNavigateScene={(scene) => {
                setCompactOpen(false)
                onNavigateScene(scene)
              }}
              onReset={handleReset}
              activePresetId={activePresetId}
              // Omitting the prop is documented as read-only, so the section
              // must stay hidden rather than render buttons that only close
              // the drawer.
              onNavigatePreset={
                onNavigatePreset
                  ? (presetId) => {
                      setCompactOpen(false)
                      onNavigatePreset(presetId)
                    }
                  : undefined
              }
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
