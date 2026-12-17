import React from "react"
import ReactDOM from "react-dom/client"

import { App, type AppProps } from "./app.js"
import { initializeDiagnostics } from "./logging/index.js"
import { resolveAppContext, resolveAppRoutePathname } from "./runtime.js"
import "./runtime-core-fonts.css"
import "./styles.css"

/**
 * Boot the browser app. Diagnostics start here, outside React render, so the
 * environment descriptor and global error handlers exist before the first
 * route chunk and before any component can fail.
 */
export function mountApp(element: HTMLElement, props: AppProps = {}, useStrictMode = true) {
  const context =
    props.context ?? resolveAppContext(import.meta.env as Record<string, string | undefined>)
  const pathname =
    typeof window === "undefined"
      ? "/"
      : resolveAppRoutePathname(window.location.pathname, context.basePath)
  initializeDiagnostics({ surface: context.surface, mode: context.mode, route: pathname })

  const root = ReactDOM.createRoot(element)
  root.render(
    useStrictMode ? (
      <React.StrictMode>
        <App {...props} />
      </React.StrictMode>
    ) : (
      <App {...props} />
    )
  )
  return root
}
