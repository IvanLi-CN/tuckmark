import type { UserTemplatePackage } from "../../../packages/core/src/web.js"
import { Button } from "./components/ui/button.js"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog.js"

export type TemplateImportPreviewProps = {
  open: boolean
  fileName: string
  templatePackage: UserTemplatePackage | null
  targetStorage: string
  saving: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}

export function TemplateImportPreview({
  open,
  fileName,
  templatePackage,
  targetStorage,
  saving,
  error,
  onCancel,
  onConfirm,
}: TemplateImportPreviewProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !saving) {
          onCancel()
        }
      }}
    >
      <DialogContent className="w-[min(560px,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>导入模板包</DialogTitle>
          <DialogDescription>
            先核对名称、尺寸、字段与目标存储；确认后才会保存，取消不会写入。
          </DialogDescription>
        </DialogHeader>
        {templatePackage ? (
          <div className="grid gap-3 text-sm">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
              <dt className="text-muted-foreground">文件</dt>
              <dd className="break-all text-foreground">{fileName}</dd>
              <dt className="text-muted-foreground">名称</dt>
              <dd className="break-words font-medium text-foreground">{templatePackage.name}</dd>
              <dt className="text-muted-foreground">尺寸</dt>
              <dd className="text-foreground">
                {templatePackage.canvas.width} × {templatePackage.canvas.height} mm
              </dd>
              <dt className="text-muted-foreground">字段</dt>
              <dd className="break-words text-foreground">
                {templatePackage.fields.length === 0
                  ? "无字段"
                  : templatePackage.fields
                      .map((field) => `${field.label}（${field.key}）`)
                      .join("、")}
              </dd>
              <dt className="text-muted-foreground">元素</dt>
              <dd className="text-foreground">{templatePackage.elements.length} 个</dd>
              <dt className="text-muted-foreground">目标存储</dt>
              <dd className="break-words text-foreground">{targetStorage}</dd>
            </dl>
            {templatePackage.description ? (
              <p className="break-words rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs leading-5 text-muted-foreground">
                {templatePackage.description}
              </p>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <p className="text-sm leading-5 text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
            取消
          </Button>
          <Button type="button" disabled={saving || !templatePackage} onClick={onConfirm}>
            {saving ? "保存中…" : "确认导入"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
