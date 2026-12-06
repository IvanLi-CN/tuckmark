export type DemoSceneId =
  | "workbench"
  | "templates"
  | "canvas"
  | "inventory"
  | "system"
  | "agent-import"

export type DemoPersona = "owner" | "reviewer" | "agent"

export type DemoNetworkMode = "healthy" | "offline" | "failing"

export type DemoDataMode = "seeded" | "empty"

export type DemoShareState = {
  persona: DemoPersona
  network: DemoNetworkMode
  data: DemoDataMode
}

export type DemoRuntimeContext = {
  sceneId: DemoSceneId
  share: DemoShareState
}

export type DemoMutationRecord = {
  id: string
  kind: "print" | "preview" | "sync" | "data-directory" | "assistant" | "reset"
  label: string
  simulated: true
  at: string
}

export type DemoNetworkViolation = {
  id: string
  transport: "fetch" | "xhr" | "websocket" | "eventsource" | "beacon"
  target: string
  at: string
}

export const DEFAULT_DEMO_SHARE_STATE: DemoShareState = {
  persona: "owner",
  network: "healthy",
  data: "seeded",
}
