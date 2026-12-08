import {
  DEFAULT_DEMO_SHARE_STATE,
  type DemoDataMode,
  type DemoNetworkMode,
  type DemoPersona,
  type DemoSceneId,
  type DemoShareState,
} from "./demo-types.js"

export const DEMO_PARAM = "demo"
export const DEMO_SCENE_FALLBACK: DemoSceneId = "workbench"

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
  // Detail routes keep their parent scene so a deep link such as
  // `/inventory/<id>` still resolves to a demo scene.
  if (normalized.startsWith("/inventory/")) {
    return "inventory"
  }
  if (normalized.startsWith("/canvas/")) {
    return "canvas"
  }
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

const SCENE_IDS: DemoSceneId[] = [
  "workbench",
  "templates",
  "canvas",
  "inventory",
  "system",
  "agent-import",
]

export const DEMO_SHARE_PARAMS = {
  persona: "d_persona",
  network: "d_network",
  data: "d_data",
} as const

const PERSONAS: DemoPersona[] = ["owner", "reviewer", "agent"]
const NETWORK_MODES: DemoNetworkMode[] = ["healthy", "offline", "failing"]
const DATA_MODES: DemoDataMode[] = ["seeded", "empty"]

export type ParsedDemoRequest =
  | { kind: "runtime" }
  | { kind: "scene-not-found"; requested: string }
  | {
      kind: "demo"
      sceneId: DemoSceneId
      /** `param` = scene came from `demo=<scene-id>`; `default` = `demo=true`. */
      sceneSource: "param" | "default"
      share: DemoShareState
    }

export function parseDemoRequest(search: string): ParsedDemoRequest {
  const params = new URLSearchParams(search)
  const raw = params.get(DEMO_PARAM)
  if (raw === null || raw === "" || raw === "false") {
    return { kind: "runtime" }
  }

  const persona = params.get(DEMO_SHARE_PARAMS.persona) ?? ""
  const network = params.get(DEMO_SHARE_PARAMS.network) ?? ""
  const data = params.get(DEMO_SHARE_PARAMS.data) ?? ""
  const share: DemoShareState = {
    persona: (PERSONAS as string[]).includes(persona)
      ? (persona as DemoPersona)
      : DEFAULT_DEMO_SHARE_STATE.persona,
    network: (NETWORK_MODES as string[]).includes(network)
      ? (network as DemoNetworkMode)
      : DEFAULT_DEMO_SHARE_STATE.network,
    data: (DATA_MODES as string[]).includes(data)
      ? (data as DemoDataMode)
      : DEFAULT_DEMO_SHARE_STATE.data,
  }

  if (raw === "true") {
    return { kind: "demo", sceneId: DEMO_SCENE_FALLBACK, sceneSource: "default", share }
  }
  if ((SCENE_IDS as string[]).includes(raw)) {
    return { kind: "demo", sceneId: raw as DemoSceneId, sceneSource: "param", share }
  }
  return { kind: "scene-not-found", requested: raw }
}

export function writeDemoSearchParams(
  params: URLSearchParams,
  demo: { sceneId: DemoSceneId; share: DemoShareState }
): URLSearchParams {
  const next = new URLSearchParams(params)
  next.set(DEMO_PARAM, demo.sceneId)
  for (const key of Object.values(DEMO_SHARE_PARAMS)) {
    next.delete(key)
  }
  if (demo.share.persona !== DEFAULT_DEMO_SHARE_STATE.persona) {
    next.set(DEMO_SHARE_PARAMS.persona, demo.share.persona)
  }
  if (demo.share.network !== DEFAULT_DEMO_SHARE_STATE.network) {
    next.set(DEMO_SHARE_PARAMS.network, demo.share.network)
  }
  if (demo.share.data !== DEFAULT_DEMO_SHARE_STATE.data) {
    next.set(DEMO_SHARE_PARAMS.data, demo.share.data)
  }
  return next
}

/**
 * Joins an entry base with an app-relative route without ever producing a
 * protocol-relative URL: the server-http build has base `/`, which must behave
 * like an empty base when the route already starts with `/`.
 */
export function joinDemoPath(basePath: string, route: string): string {
  const normalizedBase = basePath.replace(/\/+$/u, "")
  return `${normalizedBase}${route.startsWith("/") ? route : `/${route}`}`
}

/**
 * The runtime entry is the sibling of a `/demo/` mount: `/demo` leaves `/`,
 * and a project-site mount such as `/tuckmark/demo` leaves `/tuckmark/`.
 */
export function resolveRuntimeEntryPath(basePath: string): string {
  const normalizedBase = basePath.replace(/\/+$/u, "")
  if (normalizedBase.endsWith("/demo")) {
    const parent = normalizedBase.slice(0, -"/demo".length)
    return parent === "" ? "/" : `${parent}/`
  }
  return "/"
}

/**
 * Demo state is URL-first: every in-app navigation keeps the scene and share
 * parameters so a copied link reproduces the same demo surface.
 */
export function withDemoSearch(to: string, search: string, origin?: string): string {
  const parsed = parseDemoRequest(search)
  if (parsed.kind !== "demo") {
    return to
  }
  const target = new URL(to, origin ?? "https://tuckmark.local")
  // The destination route decides the scene: a navigation must never carry the
  // previous scene into the new URL.
  const sceneId = routeToDemoScene(target.pathname) ?? parsed.sceneId
  const params = writeDemoSearchParams(target.searchParams, { sceneId, share: parsed.share })
  const query = params.toString()
  return `${target.pathname}${query ? `?${query}` : ""}${target.hash}`
}
