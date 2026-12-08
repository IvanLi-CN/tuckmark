import { recordDemoNetworkViolation } from "./demo-runtime.js"

let originalWebSocketRef: typeof WebSocket | null = null
let originalEventSourceRef: typeof EventSource | null = null

/**
 * Demo surfaces must never reach a product backend. Mock writes live in memory,
 * so any transport that would leave the demo runtime is a contract violation and
 * is blocked before it reaches the network.
 */
export const DEMO_BLOCKED_PATH_PREFIXES = ["/api", "/health"] as const

export class DemoTransportBlockedError extends Error {
  readonly code = "demo_transport_blocked"

  constructor(readonly target: string) {
    super(`Demo mode 已阻止真实网络请求：${target}`)
    this.name = "DemoTransportBlockedError"
  }
}

function isBlockedTarget(rawUrl: string): boolean {
  if (typeof window === "undefined") {
    return false
  }
  let url: URL
  try {
    url = new URL(rawUrl, window.location.href)
  } catch {
    return false
  }
  if (url.origin !== window.location.origin) {
    return true
  }
  return DEMO_BLOCKED_PATH_PREFIXES.some(
    (prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)
  )
}

function blockedUrlFor(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input
  }
  if (input instanceof URL) {
    return input.href
  }
  return input.url
}

function guardedWebSocket(url: string | URL, protocols?: string | string[]): WebSocket {
  if (!originalWebSocketRef) {
    throw new DemoTransportBlockedError(String(url))
  }
  if (isBlockedTarget(String(url))) {
    recordDemoNetworkViolation({ transport: "websocket", target: String(url) })
    throw new DemoTransportBlockedError(String(url))
  }
  return new originalWebSocketRef(url, protocols)
}

function guardedEventSource(url: string | URL, init?: EventSourceInit): EventSource {
  if (!originalEventSourceRef) {
    throw new DemoTransportBlockedError(String(url))
  }
  if (isBlockedTarget(String(url))) {
    recordDemoNetworkViolation({ transport: "eventsource", target: String(url) })
    throw new DemoTransportBlockedError(String(url))
  }
  return new originalEventSourceRef(url, init)
}

export function installDemoTransportGuard(): () => void {
  if (typeof window === "undefined") {
    return () => undefined
  }

  const originalFetch = window.fetch
  const originalXhrOpen = XMLHttpRequest.prototype.open
  const originalXhrSend = XMLHttpRequest.prototype.send
  const originalBeacon = navigator.sendBeacon?.bind(navigator)
  const xhrTargets = new WeakMap<XMLHttpRequest, string>()

  originalWebSocketRef = window.WebSocket
  originalEventSourceRef = window.EventSource

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = blockedUrlFor(input)
    if (isBlockedTarget(target)) {
      recordDemoNetworkViolation({ transport: "fetch", target })
      throw new DemoTransportBlockedError(target)
    }
    return await originalFetch(input, init)
  }) as typeof window.fetch

  XMLHttpRequest.prototype.open = function open(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    xhrTargets.set(this, String(url))
    return (originalXhrOpen as unknown as (...args: unknown[]) => void).call(
      this,
      method,
      url,
      ...rest
    )
  } as typeof XMLHttpRequest.prototype.open

  XMLHttpRequest.prototype.send = function send(this: XMLHttpRequest, ...args: unknown[]) {
    const target = xhrTargets.get(this) ?? ""
    if (isBlockedTarget(target)) {
      recordDemoNetworkViolation({ transport: "xhr", target })
      throw new DemoTransportBlockedError(target)
    }
    return (originalXhrSend as unknown as (...innerArgs: unknown[]) => void).call(this, ...args)
  } as typeof XMLHttpRequest.prototype.send

  if (originalWebSocketRef) {
    guardedWebSocket.prototype = originalWebSocketRef.prototype
    window.WebSocket = guardedWebSocket as unknown as typeof WebSocket
  }

  if (originalEventSourceRef) {
    guardedEventSource.prototype = originalEventSourceRef.prototype
    window.EventSource = guardedEventSource as unknown as typeof EventSource
  }

  if (originalBeacon) {
    navigator.sendBeacon = ((url: string | URL, data?: BodyInit | null) => {
      if (isBlockedTarget(String(url))) {
        recordDemoNetworkViolation({ transport: "beacon", target: String(url) })
        return false
      }
      return originalBeacon(url, data)
    }) as typeof navigator.sendBeacon
  }

  return () => {
    window.fetch = originalFetch
    XMLHttpRequest.prototype.open = originalXhrOpen
    XMLHttpRequest.prototype.send = originalXhrSend
    if (originalWebSocketRef) {
      window.WebSocket = originalWebSocketRef
    }
    if (originalEventSourceRef) {
      window.EventSource = originalEventSourceRef
    }
    if (originalBeacon) {
      navigator.sendBeacon = originalBeacon
    }
    originalWebSocketRef = null
    originalEventSourceRef = null
  }
}

export function isDemoTransportBlocked(error: unknown): error is DemoTransportBlockedError {
  return error instanceof DemoTransportBlockedError
}
