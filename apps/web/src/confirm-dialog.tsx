import React from "react"

import { Button } from "./components/ui/button.js"

export type ConfirmDialogRequest = {
  readonly title: string
  readonly description: string
  readonly confirmLabel?: string
  readonly cancelLabel?: string
  readonly destructive?: boolean
}

export function ConfirmDialog({
  request,
  onClose,
}: {
  request: ConfirmDialogRequest
  onClose: (confirmed: boolean) => void
}) {
  const ref = React.useRef<HTMLDialogElement>(null)
  const titleId = React.useId()
  const descriptionId = React.useId()
  const cancelLabel = request.cancelLabel ?? "取消"
  const confirmLabel = request.confirmLabel ?? "确认"

  React.useEffect(() => {
    const dialog = ref.current
    if (!dialog || dialog.open) return
    dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className="tm-confirm-dialog bg-background text-foreground"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault()
        onClose(false)
      }}
      onClose={(event) => {
        if (event.currentTarget.open) return
        onClose(event.currentTarget.returnValue === "confirm")
      }}
    >
      <form method="dialog" className="grid gap-4 p-5">
        <div className="grid gap-2">
          <h2 id={titleId} className="text-base font-semibold">
            {request.title}
          </h2>
          <p id={descriptionId} className="text-sm leading-6 text-muted-foreground">
            {request.description}
          </p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="submit" value="cancel" variant="outline" autoFocus>
            {cancelLabel}
          </Button>
          <Button
            type="submit"
            value="confirm"
            variant={request.destructive ? "destructive" : "default"}
          >
            {confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>
  )
}

export function useConfirmDialog() {
  const [request, setRequest] = React.useState<ConfirmDialogRequest | null>(null)
  const resolverRef = React.useRef<((confirmed: boolean) => void) | null>(null)

  const confirm = React.useCallback((next: ConfirmDialogRequest): Promise<boolean> => {
    resolverRef.current?.(false)
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve
      setRequest(next)
    })
  }, [])

  const close = React.useCallback((confirmed: boolean) => {
    setRequest(null)
    const resolve = resolverRef.current
    resolverRef.current = null
    resolve?.(confirmed)
  }, [])

  return {
    confirm,
    dialog: request ? <ConfirmDialog request={request} onClose={close} /> : null,
  }
}
