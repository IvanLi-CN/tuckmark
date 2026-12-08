import { Button } from "../components/ui/button.js"
import type { DemoBootstrapResult } from "./demo-bootstrap.js"
import { resolveRuntimeEntryPath } from "./demo-url-state.js"

const STATUS_BY_KIND: Record<"scene-not-found" | "failed", { title: string; detail: string }> = {
  "scene-not-found": {
    title: "未知的演示场景",
    detail: "演示链接里的 scene 不存在。请回到已知场景，或重新复制分享链接。",
  },
  failed: {
    title: "演示运行时启动失败",
    detail: "演示运行时没有准备好，已阻止进入真实运行时以避免读取真实数据。",
  },
}

export type DemoFailureSurfaceProps = {
  result: Extract<DemoBootstrapResult, { kind: "scene-not-found" | "failed" }>
  basePath: string
}

/**
 * A demo request that cannot be honoured stops here. Falling back to the live
 * app would expose the real backend under a demo URL, so the only allowed exits
 * are an explicit runtime link and a safe error surface.
 */
export function DemoFailureSurface({ result, basePath }: DemoFailureSurfaceProps) {
  const status = STATUS_BY_KIND[result.kind]

  return (
    <main className="tm-demo-failure" role="alert">
      <div className="tm-demo-failure__panel">
        <p className="tm-demo-failure__kicker">Tuckmark · Demo</p>
        <h1 className="tm-demo-failure__title">{status.title}</h1>
        <p className="tm-demo-failure__detail">
          {status.detail}
          {result.kind === "failed" ? `（${result.reason}）` : null}
        </p>
        {result.kind === "scene-not-found" ? (
          <p className="tm-demo-failure__detail">
            请求的 scene：<code>{result.requested}</code>
          </p>
        ) : null}
        <div className="tm-demo-failure__actions">
          <Button type="button" onClick={() => window.location.reload()}>
            重新加载
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              window.location.assign(resolveRuntimeEntryPath(basePath))
            }}
          >
            进入正式运行时
          </Button>
        </div>
      </div>
    </main>
  )
}
