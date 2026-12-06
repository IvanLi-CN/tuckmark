import type { DemoMutationRecord, DemoNetworkViolation } from "./demo-types.js"
import {
  DEFAULT_DEMO_SHARE_STATE,
  type DemoPersona,
  type DemoSceneId,
  type DemoShareState,
} from "./demo-types.js"
import { writeDemoSearchParams } from "./demo-url-state.js"

const MAX_MUTATIONS = 20
const MAX_VIOLATIONS = 20

export type DemoRuntimeState = {
  sceneId: DemoSceneId
  /** True when the entry URL named the scene explicitly (`demo=<scene-id>`). */
  explicitScene: boolean
  share: DemoShareState
  mutations: DemoMutationRecord[]
  violations: DemoNetworkViolation[]
}

type Listener = () => void

let state: DemoRuntimeState | null = null
const listeners = new Set<Listener>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function createId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}`
}

export const DEMO_SCENE_ROUTES: Record<DemoSceneId, string> = {
  workbench: "/",
  templates: "/templates",
  canvas: "/canvas",
  inventory: "/inventory",
  system: "/system",
  "agent-import": "/agent-import/demo",
}

export function routeToDemoScene(pathname: string): DemoSceneId | null {
  if (/^\/agent-import\//u.test(pathname)) {
    return "agent-import"
  }
  const normalized = pathname.replace(/\/+$/u, "") || "/"
  switch (normalized) {
    case "/":
      return "workbench"
    case "/templates":
      return "templates"
    case "/canvas":
    case "/canvas/draft-processing":
      return "canvas"
    case "/inventory":
      return "inventory"
    case "/system":
      return "system"
    default:
      return null
  }
}

export function installDemoRuntime(args: {
  sceneId: DemoSceneId
  explicitScene?: boolean
  share: DemoShareState
}): void {
  state = {
    sceneId: args.sceneId,
    explicitScene: args.explicitScene ?? false,
    share: { ...DEFAULT_DEMO_SHARE_STATE, ...args.share },
    mutations: [],
    violations: [],
  }
  emit()
}

export function clearDemoRuntime(): void {
  state = null
  emit()
}

export function getDemoRuntime(): DemoRuntimeState | null {
  return state
}

export function isDemoRuntime(): boolean {
  return state !== null
}

export function isDemoRuntimeInstalled(): boolean {
  return state !== null
}

export function subscribeDemoRuntime(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setDemoScene(sceneId: DemoSceneId): void {
  if (!state || state.sceneId === sceneId) {
    return
  }
  state = { ...state, sceneId, explicitScene: true }
  emit()
}

/**
 * Share state is URL-first: changing persona, network or data rewrites the
 * current entry instead of reloading the document, so the App keeps its state
 * and the copied link reproduces exactly what the reviewer saw.
 */
export function setDemoShareState(patch: Partial<DemoShareState>): void {
  if (!state) {
    return
  }
  state = { ...state, share: { ...state.share, ...patch } }
  if (typeof window !== "undefined") {
    const params = writeDemoSearchParams(new URLSearchParams(window.location.search), {
      sceneId: state.sceneId,
      share: state.share,
    })
    const query = params.toString()
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`
    )
  }
  emit()
}

export function recordDemoMutation(input: {
  kind: DemoMutationRecord["kind"]
  label: string
}): void {
  if (!state) {
    return
  }
  const record: DemoMutationRecord = {
    id: createId("demo-mutation"),
    kind: input.kind,
    label: input.label,
    simulated: true,
    at: new Date().toISOString(),
  }
  state = { ...state, mutations: [record, ...state.mutations].slice(0, MAX_MUTATIONS) }
  emit()
}

export function recordDemoNetworkViolation(input: {
  transport: DemoNetworkViolation["transport"]
  target: string
}): void {
  if (!state) {
    return
  }
  const record: DemoNetworkViolation = {
    id: createId("demo-violation"),
    transport: input.transport,
    target: input.target,
    at: new Date().toISOString(),
  }
  state = { ...state, violations: [record, ...state.violations].slice(0, MAX_VIOLATIONS) }
  emit()
}

/**
 * Persona is a real permission axis, not a label. `reviewer` is the read-only
 * demo role: it may inspect every scene but cannot simulate a write, so the
 * Inspector demonstrates the product's own separation between reading and
 * changing state.
 */
export function demoPersonaAllowsWrite(persona: DemoPersona): boolean {
  return persona !== "reviewer"
}

export function getDemoWriteBlockedMessage(persona: DemoPersona): string {
  return persona === "reviewer"
    ? "演示角色 Reviewer 为只读：不会执行打印、保存或导入等写操作。"
    : ""
}

export function assertDemoWriteAllowed(): void {
  if (state && !demoPersonaAllowsWrite(state.share.persona)) {
    throw new Error(getDemoWriteBlockedMessage(state.share.persona))
  }
}

export function resetDemoRuntimeData(): void {
  if (!state) {
    return
  }
  state = { ...state, mutations: [], violations: [] }
  emit()
  recordDemoMutation({ kind: "reset", label: "已重置演示状态" })
}
