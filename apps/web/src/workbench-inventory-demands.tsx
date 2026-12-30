import {
  getInventoryAvailableQuantity,
  getInventoryDemandLineShortage,
  getInventoryReservedQuantity,
  type InventoryDemand,
  InventoryDemandConfirmationRequiredError,
  type InventoryDemandLine,
  type InventoryMaterial,
} from "@tuckmark/inventory"
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  PackagePlus,
  Play,
  Plus,
  RefreshCcw,
  Save,
  Trash2,
  X,
} from "lucide-react"
import React from "react"

import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js"
import { Badge } from "./components/ui/badge.js"
import { Button } from "./components/ui/button.js"
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card.js"
import { Input } from "./components/ui/input.js"
import { Label } from "./components/ui/label.js"
import { useConfirmDialog } from "./confirm-dialog.js"
import {
  activateInventoryDemandById,
  adjustInventoryDemandReservation,
  applyInventoryMaterialAdjustment,
  cancelInventoryDemandById,
  completeInventoryDemandById,
  deleteInventoryDemand,
  listInventoryDemands,
  listInventoryMaterials,
  saveInventoryDemandDraft,
} from "./inventory-data-store.js"
import type { WorkbenchController } from "./workbench-controller.js"
import { useWorkbenchNavigate } from "./workbench-navigation.js"

type DemandLineDraft = {
  id?: string
  materialId: string
  fullName: string
  packageName?: string
  description?: string
  deviceDetails?: string
  baseQuantity: string
  quantityOverridden: boolean
  requiredQuantity: string
}

type DemandDraftState = {
  name: string
  source: string
  buildQuantity: string
  lines: DemandLineDraft[]
}

const UNRESOLVED_VALUE = "__unresolved__"
const DEMAND_LIST_PAGE_SIZE = 20
const DEMAND_LINE_PAGE_SIZE = 50

const STATUS_LABELS: Record<InventoryDemand["status"], string> = {
  draft: "草稿",
  active: "进行中",
  completed: "已完成",
  cancelled: "已取消",
}

const STATUS_VARIANTS: Record<
  InventoryDemand["status"],
  "default" | "secondary" | "outline" | "destructive"
> = {
  draft: "outline",
  active: "default",
  completed: "secondary",
  cancelled: "destructive",
}

function createEmptyDemandDraft(): DemandDraftState {
  return {
    name: "",
    source: "",
    buildQuantity: "1",
    lines: [
      {
        materialId: "",
        fullName: "",
        baseQuantity: "1",
        quantityOverridden: false,
        requiredQuantity: "1",
      },
    ],
  }
}

function demandToDraft(demand: InventoryDemand): DemandDraftState {
  return {
    name: demand.name,
    source: demand.source ?? "",
    buildQuantity: String(demand.buildQuantity),
    lines: demand.lines.map((line) => ({
      id: line.id,
      materialId: line.materialId ?? "",
      fullName: line.fullName,
      packageName: line.packageName,
      description: line.description,
      deviceDetails: line.deviceDetails,
      baseQuantity: String(line.baseQuantity),
      quantityOverridden: line.quantityOverridden,
      requiredQuantity: String(line.requiredQuantity),
    })),
  }
}

function parsePositiveInteger(raw: string, label: string): number {
  const value = Number(raw)
  if (!raw.trim() || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label}必须是正整数。`)
  }
  return value
}

function parsePositiveIntegerOrFallback(raw: string, fallback: number): number {
  const value = Number(raw)
  return raw.trim() && Number.isSafeInteger(value) && value >= 1 ? value : fallback
}

function isConfirmationRequired(cause: unknown): boolean {
  return (
    cause instanceof InventoryDemandConfirmationRequiredError ||
    (cause instanceof Error && /需要释放 \d+ 个有效预留/u.test(cause.message))
  )
}

function materialLabel(material: InventoryMaterial): string {
  return material.packageName ? `${material.fullName} · ${material.packageName}` : material.fullName
}

export default function WorkbenchInventoryDemands({
  controller,
  demandId,
  onRouteChunkReady,
}: {
  controller: WorkbenchController
  demandId?: string
  onRouteChunkReady?: () => void
}) {
  const storyState = controller.inventoryStoryState
  const runtimeDataGeneration = controller.runtimeDataGeneration
  const runtimeDataGenerationRef = React.useRef(runtimeDataGeneration)
  const navigate = useWorkbenchNavigate()
  const isList = !demandId
  const isNew = demandId === "new"
  const [loading, setLoading] = React.useState(!storyState)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [demands, setDemands] = React.useState<InventoryDemand[]>(storyState?.demands ?? [])
  const [materials, setMaterials] = React.useState<InventoryMaterial[]>(storyState?.materials ?? [])
  const [draft, setDraft] = React.useState<DemandDraftState>(createEmptyDemandDraft)
  const [loadedDraftId, setLoadedDraftId] = React.useState<string | null>(null)
  const [lineValues, setLineValues] = React.useState<Record<string, string>>({})
  const [editingDemandId, setEditingDemandId] = React.useState<string | null>(null)
  const [listPage, setListPage] = React.useState(0)
  const [linePage, setLinePage] = React.useState(0)
  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  const selectedDemand = React.useMemo(
    () => (demandId && !isNew ? (demands.find((demand) => demand.id === demandId) ?? null) : null),
    [demandId, demands, isNew]
  )
  const materialMap = React.useMemo(
    () => new Map(materials.map((material) => [material.id, material])),
    [materials]
  )
  const editingActive = selectedDemand?.status === "active" && editingDemandId === selectedDemand.id
  const isEditorOpen = isNew || selectedDemand?.status === "draft" || editingActive
  const detailUnavailable = Boolean(demandId && !isNew && !loading && !busy && !selectedDemand)
  const listPageCount = Math.max(1, Math.ceil(demands.length / DEMAND_LIST_PAGE_SIZE))
  const safeListPage = Math.min(listPage, listPageCount - 1)
  const visibleDemands = demands.slice(
    safeListPage * DEMAND_LIST_PAGE_SIZE,
    safeListPage * DEMAND_LIST_PAGE_SIZE + DEMAND_LIST_PAGE_SIZE
  )
  const linePageCount = Math.max(
    1,
    Math.ceil((selectedDemand?.lines.length ?? 0) / DEMAND_LINE_PAGE_SIZE)
  )
  const safeLinePage = Math.min(linePage, linePageCount - 1)
  const visibleDemandLines = selectedDemand
    ? selectedDemand.lines.slice(
        safeLinePage * DEMAND_LINE_PAGE_SIZE,
        safeLinePage * DEMAND_LINE_PAGE_SIZE + DEMAND_LINE_PAGE_SIZE
      )
    : []

  const refresh = React.useCallback(async () => {
    setError(null)
    if (storyState) {
      setDemands(storyState.demands ?? [])
      setMaterials(storyState.materials)
      setLoading(false)
      return
    }
    const requestedGeneration = runtimeDataGenerationRef.current
    setLoading(true)
    try {
      const [nextDemands, nextMaterials] = await Promise.all([
        listInventoryDemands(),
        listInventoryMaterials("", { includeArchived: true }),
      ])
      if (requestedGeneration !== runtimeDataGenerationRef.current) {
        return
      }
      setDemands(nextDemands)
      setMaterials(nextMaterials)
    } catch (cause) {
      if (requestedGeneration === runtimeDataGenerationRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      if (requestedGeneration === runtimeDataGenerationRef.current) {
        setLoading(false)
      }
    }
  }, [storyState])

  React.useEffect(() => {
    onRouteChunkReady?.()
  }, [onRouteChunkReady])

  React.useEffect(() => {
    runtimeDataGenerationRef.current = runtimeDataGeneration
    void refresh()
  }, [refresh, runtimeDataGeneration])

  React.useEffect(() => {
    if (controller.context?.surface !== "server-http") return
    const onRevision = (raw: Event) => {
      const detail = (raw as CustomEvent<{ domains?: string[] }>).detail
      if (detail?.domains?.includes("inventory") || detail?.domains?.includes("archive")) {
        void refresh()
      }
    }
    window.addEventListener("tuckmark:devd-data-revision", onRevision)
    return () => window.removeEventListener("tuckmark:devd-data-revision", onRevision)
  }, [controller.context?.surface, refresh])

  const lastDemandId = React.useRef(demandId)
  React.useEffect(() => {
    if (lastDemandId.current === demandId) return
    lastDemandId.current = demandId
    setEditingDemandId(null)
    setListPage(0)
    setLinePage(0)
    setError(null)
  }, [demandId])

  React.useEffect(() => {
    if (isNew) {
      if (loadedDraftId !== "__new__") {
        setDraft(createEmptyDemandDraft())
        setLoadedDraftId("__new__")
      }
      return
    }
    if (selectedDemand?.status === "draft" || editingActive) {
      if (loadedDraftId !== selectedDemand.id) {
        setDraft(demandToDraft(selectedDemand))
        setLoadedDraftId(selectedDemand.id)
      }
      return
    }
    setLoadedDraftId(null)
  }, [editingActive, isNew, loadedDraftId, selectedDemand])

  const replaceDemand = (next: InventoryDemand) => {
    setDemands((current) =>
      current.some((demand) => demand.id === next.id)
        ? current.map((demand) => (demand.id === next.id ? next : demand))
        : [next, ...current]
    )
  }

  const resetLineValue = (lineId: string) => {
    setLineValues((current) => {
      if (!(lineId in current)) return current
      const next = { ...current }
      delete next[lineId]
      return next
    })
  }

  const updateDraftLine = (index: number, patch: Partial<DemandLineDraft>) => {
    setDraft((current) => ({
      ...current,
      lines: current.lines.map((line, lineIndex) =>
        lineIndex === index ? { ...line, ...patch } : line
      ),
    }))
  }

  const selectDraftLineMaterial = (index: number, value: string) => {
    if (value === UNRESOLVED_VALUE) {
      updateDraftLine(index, { materialId: "" })
      return
    }
    const material = materialMap.get(value)
    if (material?.archivedAt) {
      return
    }
    updateDraftLine(index, {
      materialId: value,
      fullName: material?.fullName ?? "",
      packageName: material?.packageName ?? "",
    })
  }

  const saveDraft = async () => {
    setBusy(true)
    setError(null)
    try {
      const buildQuantity = parsePositiveInteger(draft.buildQuantity, "build 数量")
      const lines = draft.lines.map((line, index) => {
        const fullName = line.fullName.trim()
        if (!fullName) {
          throw new Error(`第 ${index + 1} 个需求行缺少名称。`)
        }
        const baseQuantity = parsePositiveInteger(line.baseQuantity, `第 ${index + 1} 个需求行数量`)
        return {
          id: line.id,
          materialId: line.materialId || null,
          fullName,
          ...(line.packageName === undefined ? {} : { packageName: line.packageName.trim() }),
          ...(line.description === undefined ? {} : { description: line.description }),
          ...(line.deviceDetails === undefined ? {} : { deviceDetails: line.deviceDetails }),
          baseQuantity,
          quantityOverridden: line.quantityOverridden,
          ...(line.quantityOverridden
            ? {
                requiredQuantity: parsePositiveInteger(
                  line.requiredQuantity,
                  `第 ${index + 1} 个需求行需求数量`
                ),
              }
            : {}),
        }
      })
      const save = async (confirmReservationRelease = false) =>
        await saveInventoryDemandDraft({
          id: isNew ? undefined : selectedDemand?.id,
          name: draft.name,
          source: draft.source.trim() || null,
          buildQuantity,
          lines,
          actor: "web",
          ...(confirmReservationRelease ? { confirmReservationRelease: true } : {}),
        })
      let saved: InventoryDemand
      try {
        saved = await save()
      } catch (cause) {
        if (!isConfirmationRequired(cause)) throw cause
        const confirmed = await confirm({
          title: "确认释放预留",
          description:
            cause instanceof Error
              ? `${cause.message} 释放后的数量会记入已释放历史，且不会回滚已发生的出库。`
              : "此修改需要释放有效预留，确认继续？",
          confirmLabel: "释放并保存",
          destructive: true,
        })
        if (!confirmed) {
          setBusy(false)
          return
        }
        saved = await save(true)
      }
      replaceDemand(saved)
      setLoadedDraftId(null)
      if (isNew) {
        await navigate(`/inventory/demands/${encodeURIComponent(saved.id)}`)
      } else {
        setEditingDemandId(null)
        setDraft(demandToDraft(saved))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const activateDemand = async () => {
    if (!selectedDemand) return
    const boundLines = selectedDemand.lines.filter((line) => line.materialId)
    const confirmed = await confirm({
      title: "激活需求并预留库存",
      description: `激活后会按当前可用库存自动预留 ${boundLines.length} 条已绑定需求行；缺料部分会继续显示为缺料，不会排队或自动补足。`,
      confirmLabel: "激活并预留",
    })
    if (!confirmed) return
    setBusy(true)
    setError(null)
    try {
      const next = await activateInventoryDemandById(selectedDemand.id, "web")
      replaceDemand(next)
      setEditingDemandId(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const deleteDraft = async () => {
    if (!selectedDemand) return
    const confirmed = await confirm({
      title: "删除草稿需求",
      description: `删除草稿需求「${selectedDemand.name}」及其 ${selectedDemand.lines.length} 条需求行？此操作不可撤销。`,
      confirmLabel: "删除草稿",
      destructive: true,
    })
    if (!confirmed) return
    setBusy(true)
    setError(null)
    try {
      await deleteInventoryDemand(selectedDemand.id)
      setDemands((current) => current.filter((demand) => demand.id !== selectedDemand.id))
      await navigate("/inventory/demands")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const adjustReservation = async (line: InventoryDemandLine, sign: 1 | -1) => {
    if (!selectedDemand) return
    if (sign === -1) {
      const confirmed = await confirm({
        title: "释放需求预留",
        description: `释放「${line.fullName}」的预留数量？释放数量会记入已释放历史。`,
        confirmLabel: "释放预留",
      })
      if (!confirmed) return
    }
    setBusy(true)
    setError(null)
    try {
      const quantity = parsePositiveInteger(lineValues[line.id] ?? "1", "预留调整数量")
      const next = await adjustInventoryDemandReservation({
        demandId: selectedDemand.id,
        lineId: line.id,
        delta: sign * quantity,
        actor: "web",
      })
      replaceDemand(next)
      resetLineValue(line.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const consumeLine = async (line: InventoryDemandLine) => {
    if (!selectedDemand || !line.materialId) return
    setBusy(true)
    setError(null)
    try {
      const quantity = parsePositiveInteger(lineValues[line.id] ?? "1", "出库数量")
      const result = await applyInventoryMaterialAdjustment({
        materialId: line.materialId,
        input: {
          kind: "out",
          quantity,
          note: `需求 ${selectedDemand.name}`,
          actor: "web",
          demandId: selectedDemand.id,
          demandLineId: line.id,
        },
      })
      setMaterials((current) =>
        current.map((material) => (material.id === result.material.id ? result.material : material))
      )
      if (result.demand) {
        replaceDemand(result.demand)
      }
      resetLineValue(line.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const completeDemand = async () => {
    if (!selectedDemand) return
    const fullySatisfied =
      selectedDemand.lines.length > 0 &&
      selectedDemand.lines.every(
        (line) => line.materialId && line.fulfilledQuantity === line.requiredQuantity
      )
    const unsatisfied = selectedDemand.lines.filter(
      (line) => !line.materialId || line.fulfilledQuantity !== line.requiredQuantity
    ).length
    const reserved = selectedDemand.lines.reduce(
      (total, line) => total + line.activeReservedQuantity,
      0
    )
    const confirmed = await confirm({
      title: fullySatisfied ? "完成需求" : "完成并放弃剩余需求",
      description: fullySatisfied
        ? `需求全部满足。完成后会释放剩余预留（当前 ${reserved}），并保留已消耗历史。`
        : `仍有 ${unsatisfied} 条需求行未满足。确认完成会把未满足数量按放弃处理，释放剩余预留 ${reserved}，且不会回滚已发生的出库。`,
      confirmLabel: fullySatisfied ? "完成需求" : "完成并放弃",
      destructive: !fullySatisfied,
    })
    if (!confirmed) return
    setBusy(true)
    setError(null)
    try {
      const next = await completeInventoryDemandById({
        demandId: selectedDemand.id,
        actor: "web",
        force: !fullySatisfied,
      })
      replaceDemand(next)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const cancelDemand = async () => {
    if (!selectedDemand) return
    const reserved = selectedDemand.lines.reduce(
      (total, line) => total + line.activeReservedQuantity,
      0
    )
    const confirmed = await confirm({
      title: "取消需求",
      description: `取消需求「${selectedDemand.name}」并释放剩余预留 ${reserved}？已发生的出库不会回滚。`,
      confirmLabel: "取消需求",
      destructive: true,
    })
    if (!confirmed) return
    setBusy(true)
    setError(null)
    try {
      const next = await cancelInventoryDemandById({
        demandId: selectedDemand.id,
        actor: "web",
      })
      replaceDemand(next)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const demandStats = React.useMemo(
    () => ({
      total: demands.length,
      active: demands.filter((demand) => demand.status === "active").length,
      draft: demands.filter((demand) => demand.status === "draft").length,
    }),
    [demands]
  )

  const errorAlert = error ? (
    <Alert variant="destructive">
      <AlertTitle>需求操作失败</AlertTitle>
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : null

  if (isList) {
    return (
      <section className="tm-inventory tm-inventory-demands">
        {confirmDialog}
        <div className="tm-inventory__page-head">
          <div className="tm-inventory__section-head">
            <strong className="tm-inventory__page-title">需求单</strong>
            <p className="tm-inventory__page-note">
              用需求单把器件数量变成可追踪的库存预留，再按需求行领料出库。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => void navigate("/inventory")}>
              <ArrowLeft className="size-4" />
              <span>物料列表</span>
            </Button>
            <Button type="button" onClick={() => void navigate("/inventory/demands/new")}>
              <PackagePlus className="size-4" />
              <span>新建需求</span>
            </Button>
          </div>
        </div>
        {errorAlert}
        {loading ? (
          <Alert>
            <AlertTitle>正在读取需求单</AlertTitle>
            <AlertDescription>正在读取当前运行时的需求与库存，请稍候。</AlertDescription>
          </Alert>
        ) : null}
        <div className="tm-inventory__catalog-layout">
          <div className="tm-inventory__catalog-sidebar">
            <div className="tm-inventory__stats">
              <div className="tm-inventory__stat-card">
                <span className="tm-inventory__stat-label">全部需求</span>
                <strong className="tm-inventory__stat-value">{demandStats.total}</strong>
              </div>
              <div className="tm-inventory__stat-card tm-inventory__stat-card--accent">
                <span className="tm-inventory__stat-label">进行中</span>
                <strong className="tm-inventory__stat-value">{demandStats.active}</strong>
              </div>
              <div className="tm-inventory__stat-card">
                <span className="tm-inventory__stat-label">草稿</span>
                <strong className="tm-inventory__stat-value">{demandStats.draft}</strong>
              </div>
            </div>
            <Card className="tm-panel tm-inventory__filters">
              <CardHeader className="pb-2">
                <CardTitle as="h2">刷新</CardTitle>
                <p className="tm-inventory__section-note">重新读取需求、预留与库存数量。</p>
              </CardHeader>
              <CardContent>
                <Button type="button" variant="outline" onClick={() => void refresh()}>
                  <RefreshCcw className="size-4" />
                  <span>刷新需求</span>
                </Button>
              </CardContent>
            </Card>
          </div>
          <Card className="tm-panel tm-inventory__results">
            <CardHeader className="tm-inventory__results-header">
              <div className="tm-inventory__results-lead">
                <CardTitle as="h2" className="tm-inventory__results-title">
                  需求列表
                </CardTitle>
                <span className="tm-inventory__list-count">{demands.length} 项</span>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              <div className="tm-inventory__list-surface">
                {demands.length === 0 ? (
                  <div className="tm-inventory__results-empty">
                    <p className="tm-inventory__page-note">
                      还没有需求单。新建一个需求，或从助手识别网表后生成需求草稿。
                    </p>
                  </div>
                ) : (
                  <>
                    <section className="tm-demand-table-wrap" aria-labelledby="demand-list-caption">
                      <table className="tm-demand-table">
                        <caption id="demand-list-caption" className="sr-only">
                          需求单列表
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">需求单</th>
                            <th scope="col">来源</th>
                            <th scope="col">build</th>
                            <th scope="col">需求行</th>
                            <th scope="col">缺料</th>
                            <th scope="col">状态</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleDemands.map((demand) => {
                            const shortageLines = demand.lines.filter(
                              (line) => getInventoryDemandLineShortage(line) > 0
                            ).length
                            return (
                              <tr key={demand.id}>
                                <th scope="row">
                                  <button
                                    type="button"
                                    className="tm-demand-table__name"
                                    onClick={() =>
                                      void navigate(
                                        `/inventory/demands/${encodeURIComponent(demand.id)}`
                                      )
                                    }
                                  >
                                    {demand.name}
                                  </button>
                                </th>
                                <td data-label="来源">{demand.source || "—"}</td>
                                <td data-label="build">× {demand.buildQuantity}</td>
                                <td data-label="需求行">{demand.lines.length}</td>
                                <td
                                  data-label="缺料"
                                  className={
                                    shortageLines > 0 ? "tm-demand-table__shortage" : undefined
                                  }
                                >
                                  {shortageLines > 0 ? `${shortageLines} 行` : "0"}
                                </td>
                                <td data-label="状态">
                                  <Badge variant={STATUS_VARIANTS[demand.status]}>
                                    {STATUS_LABELS[demand.status]}
                                  </Badge>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </section>
                    {listPageCount > 1 ? (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={safeListPage <= 0}
                          onClick={() => setListPage(Math.max(0, safeListPage - 1))}
                        >
                          <ChevronLeft className="size-4" />
                          上一页
                        </Button>
                        <span>
                          第 {safeListPage + 1} / {listPageCount} 页 · 共 {demands.length} 项
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={safeListPage >= listPageCount - 1}
                          onClick={() => setListPage(Math.min(listPageCount - 1, safeListPage + 1))}
                        >
                          下一页
                          <ChevronRight className="size-4" />
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </section>
    )
  }

  return (
    <section className="tm-inventory tm-inventory-demands">
      {confirmDialog}
      <div className="tm-inventory__page-head">
        <div className="tm-inventory__section-head">
          <strong className="tm-inventory__page-title">
            {isNew ? "新建需求" : (selectedDemand?.name ?? "需求详情")}
          </strong>
          <p className="tm-inventory__page-note">
            {isNew
              ? "先建立需求草稿；激活时会按可用库存自动预留。"
              : selectedDemand
                ? "需求数量、预留、已消耗与缺料都来自同一条需求行记录。"
                : "正在读取需求详情。"}
          </p>
        </div>
        <Button type="button" variant="outline" onClick={() => void navigate("/inventory/demands")}>
          <ChevronLeft className="size-4" />
          <span>返回需求列表</span>
        </Button>
      </div>
      {errorAlert}
      {loading ? (
        <Alert>
          <AlertTitle>正在读取需求详情</AlertTitle>
          <AlertDescription>正在读取当前运行时的需求与库存，请稍候。</AlertDescription>
        </Alert>
      ) : null}
      {detailUnavailable ? (
        <Card className="tm-panel">
          <CardContent className="grid gap-4 py-8">
            <p className="tm-inventory__page-note">没有找到这个需求单。</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void navigate("/inventory/demands")}>
                <ChevronLeft className="size-4" />
                <span>返回需求列表</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : isEditorOpen ? (
        <Card className="tm-panel">
          <CardHeader className="pb-2">
            <CardTitle as="h2">
              {selectedDemand?.status === "active" ? "编辑进行中的需求" : "需求草稿"}
            </CardTitle>
            <p className="tm-inventory__section-note">
              {selectedDemand?.status === "active"
                ? "可新增行、调整未完成行数量或改绑未消耗行；减少数量或改绑需要确认释放有效预留。"
                : "草稿不会预留库存；保存后激活才会占用可用库存。"}
            </p>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="tm-inventory__form-grid">
              <div className="grid gap-2">
                <Label htmlFor="demand-name">需求名称</Label>
                <Input
                  id="demand-name"
                  value={draft.name}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, name: event.target.value }))
                  }
                  placeholder="例如：控制板 V1.2 打样"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="demand-source">来源</Label>
                <Input
                  id="demand-source"
                  value={draft.source}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, source: event.target.value }))
                  }
                  placeholder="可选：网表文件名或项目"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="demand-build-quantity">build 数量</Label>
                <Input
                  id="demand-build-quantity"
                  type="number"
                  min={1}
                  value={draft.buildQuantity}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, buildQuantity: event.target.value }))
                  }
                />
              </div>
            </div>
            <div className="tm-demand-lines">
              <div className="tm-demand-lines__head">
                <strong>需求行</strong>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      lines: [
                        ...current.lines,
                        {
                          materialId: "",
                          fullName: "",
                          baseQuantity: "1",
                          quantityOverridden: false,
                          requiredQuantity: "1",
                        },
                      ],
                    }))
                  }
                >
                  <Plus className="size-4" />
                  <span>添加需求行</span>
                </Button>
              </div>
              {draft.lines.map((line, index) => {
                const existingLine = line.id
                  ? selectedDemand?.lines.find((entry) => entry.id === line.id)
                  : undefined
                const computedRequired =
                  parsePositiveIntegerOrFallback(line.baseQuantity, 1) *
                  parsePositiveIntegerOrFallback(draft.buildQuantity, 1)
                return (
                  <div key={line.id ?? index} className="tm-demand-line-edit">
                    <div className="grid gap-2">
                      <Label htmlFor={`demand-line-material-${index}`}>物料</Label>
                      <select
                        id={`demand-line-material-${index}`}
                        className="tm-demand-line-edit__select"
                        value={line.materialId || UNRESOLVED_VALUE}
                        disabled={Boolean(existingLine && existingLine.fulfilledQuantity > 0)}
                        onChange={(event) => selectDraftLineMaterial(index, event.target.value)}
                      >
                        <option value={UNRESOLVED_VALUE}>未匹配库存（保留为待处理行）</option>
                        {materials.map((material) => (
                          <option
                            key={material.id}
                            value={material.id}
                            disabled={Boolean(material.archivedAt)}
                          >
                            {materialLabel(material)}
                            {material.archivedAt ? "（已归档）" : ""}
                          </option>
                        ))}
                      </select>
                      {existingLine && existingLine.fulfilledQuantity > 0 ? (
                        <span className="text-xs text-muted-foreground">
                          已有消耗，不能改绑物料。
                        </span>
                      ) : null}
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor={`demand-line-name-${index}`}>器件名称</Label>
                      <Input
                        id={`demand-line-name-${index}`}
                        value={line.fullName}
                        onChange={(event) =>
                          updateDraftLine(index, { fullName: event.target.value })
                        }
                        placeholder="例如：TPS62933DRLR"
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor={`demand-line-package-${index}`}>封装</Label>
                      <Input
                        id={`demand-line-package-${index}`}
                        value={line.packageName ?? ""}
                        onChange={(event) =>
                          updateDraftLine(index, { packageName: event.target.value })
                        }
                        placeholder="可选"
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor={`demand-line-quantity-${index}`}>每 build 数量</Label>
                      <Input
                        id={`demand-line-quantity-${index}`}
                        type="number"
                        min={1}
                        value={line.baseQuantity}
                        onChange={(event) =>
                          updateDraftLine(index, { baseQuantity: event.target.value })
                        }
                      />
                    </div>
                    <div className="grid gap-2">
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={line.quantityOverridden}
                          onChange={(event) =>
                            updateDraftLine(index, {
                              quantityOverridden: event.target.checked,
                              requiredQuantity: event.target.checked
                                ? String(computedRequired)
                                : line.requiredQuantity,
                            })
                          }
                        />
                        <span>覆盖需求数量</span>
                      </label>
                      <Input
                        id={`demand-line-required-${index}`}
                        aria-label={`第 ${index + 1} 个需求行需求数量`}
                        type="number"
                        min={1}
                        disabled={!line.quantityOverridden}
                        value={
                          line.quantityOverridden ? line.requiredQuantity : String(computedRequired)
                        }
                        onChange={(event) =>
                          updateDraftLine(index, { requiredQuantity: event.target.value })
                        }
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`移除第 ${index + 1} 条需求行`}
                      disabled={draft.lines.length <= 1 || selectedDemand?.status === "active"}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          lines: current.lines.filter((_, lineIndex) => lineIndex !== index),
                        }))
                      }
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                )
              })}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={busy} onClick={() => void saveDraft()}>
                <Save className="size-4" />
                <span>{selectedDemand?.status === "active" ? "保存修改" : "保存草稿"}</span>
              </Button>
              {selectedDemand?.status === "draft" ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void activateDemand()}
                  >
                    <Play className="size-4" />
                    <span>激活需求</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void deleteDraft()}
                  >
                    <Trash2 className="size-4" />
                    <span>删除草稿</span>
                  </Button>
                </>
              ) : null}
              {selectedDemand?.status === "active" ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setEditingDemandId(null)
                    setLoadedDraftId(null)
                  }}
                >
                  <X className="size-4" />
                  <span>取消编辑</span>
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>
      ) : selectedDemand ? (
        <Card className="tm-panel">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="grid gap-1">
                <CardTitle as="h2">{selectedDemand.name}</CardTitle>
                <p className="tm-inventory__section-note">
                  {selectedDemand.source ? `${selectedDemand.source} · ` : ""}
                  build × {selectedDemand.buildQuantity} · {selectedDemand.lines.length} 条需求行
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selectedDemand.status === "active" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setLoadedDraftId(null)
                      setEditingDemandId(selectedDemand.id)
                    }}
                  >
                    <Save className="size-4" />
                    <span>编辑需求</span>
                  </Button>
                ) : null}
                <Badge variant={STATUS_VARIANTS[selectedDemand.status]}>
                  {STATUS_LABELS[selectedDemand.status]}
                </Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4">
            <section
              className="tm-demand-table-wrap tm-demand-table-wrap--lines"
              aria-labelledby="demand-lines-caption"
            >
              <table className="tm-demand-table tm-demand-table--lines">
                <caption id="demand-lines-caption" className="sr-only">
                  需求行
                </caption>
                <thead>
                  <tr>
                    <th scope="col">物料 / 器件</th>
                    <th scope="col">在库/预留/可用</th>
                    <th scope="col">需求</th>
                    <th scope="col">已消耗</th>
                    <th scope="col">有效预留</th>
                    <th scope="col">已释放</th>
                    <th scope="col">缺料</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleDemandLines.map((line) => {
                    const material = line.materialId ? materialMap.get(line.materialId) : null
                    const reserved = material
                      ? getInventoryReservedQuantity(demands, material.id)
                      : 0
                    const available = material
                      ? getInventoryAvailableQuantity(material, demands)
                      : 0
                    const shortage = getInventoryDemandLineShortage(line)
                    return (
                      <tr key={line.id}>
                        <th scope="row">
                          <span className="tm-demand-line-row__main">
                            <strong>{line.fullName}</strong>
                            <small>
                              {!line.materialId
                                ? "未匹配库存，不能预留或出库"
                                : material
                                  ? line.packageName || "未填写封装"
                                  : "物料不存在"}
                              {line.lastReservationChangedAt
                                ? ` · 最近预留变化 ${line.lastReservationChangedAt}${line.lastReservationChangedBy ? `（${line.lastReservationChangedBy}）` : ""}`
                                : ""}
                            </small>
                          </span>
                        </th>
                        <td data-label="在库/预留/可用">
                          {material
                            ? `${material.currentQuantity} / ${reserved} / ${available}`
                            : "—"}
                        </td>
                        <td data-label="需求">{line.requiredQuantity}</td>
                        <td data-label="已消耗">{line.fulfilledQuantity}</td>
                        <td data-label="有效预留">{line.activeReservedQuantity}</td>
                        <td data-label="已释放">{line.releasedQuantity}</td>
                        <td
                          data-label="缺料"
                          className={shortage > 0 ? "tm-demand-table__shortage" : undefined}
                        >
                          {shortage}
                        </td>
                        <td data-label="操作">
                          {selectedDemand.status === "active" && line.materialId ? (
                            <div className="tm-demand-line-row__actions">
                              <Label className="sr-only" htmlFor={`demand-line-value-${line.id}`}>
                                {line.fullName} 数量
                              </Label>
                              <Input
                                id={`demand-line-value-${line.id}`}
                                aria-label={`${line.fullName} 数量`}
                                type="number"
                                min={1}
                                value={lineValues[line.id] ?? "1"}
                                onChange={(event) =>
                                  setLineValues((current) => ({
                                    ...current,
                                    [line.id]: event.target.value,
                                  }))
                                }
                                className="tm-demand-line-row__input"
                              />
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => void adjustReservation(line, 1)}
                              >
                                增加预留
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => void adjustReservation(line, -1)}
                              >
                                释放预留
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                disabled={busy}
                                onClick={() => void consumeLine(line)}
                              >
                                关联出库
                              </Button>
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </section>
            {linePageCount > 1 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || safeLinePage <= 0}
                  onClick={() => setLinePage(Math.max(0, safeLinePage - 1))}
                >
                  <ChevronLeft className="size-4" />
                  上一页
                </Button>
                <span>
                  第 {safeLinePage + 1} / {linePageCount} 页 · 共 {selectedDemand.lines.length}{" "}
                  条需求行
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || safeLinePage >= linePageCount - 1}
                  onClick={() => setLinePage(Math.min(linePageCount - 1, safeLinePage + 1))}
                >
                  下一页
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            ) : null}
            {selectedDemand.status === "active" ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void completeDemand()}
                >
                  <Check className="size-4" />
                  <span>完成需求</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void cancelDemand()}
                >
                  <X className="size-4" />
                  <span>取消需求</span>
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </section>
  )
}
