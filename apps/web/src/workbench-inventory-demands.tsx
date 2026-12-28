import {
  getInventoryAvailableQuantity,
  getInventoryDemandLineShortage,
  getInventoryReservedQuantity,
  type InventoryDemand,
  type InventoryDemandLine,
  type InventoryMaterial,
} from "@tuckmark/inventory"
import {
  ArrowLeft,
  Check,
  ChevronLeft,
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
  packageName: string
  baseQuantity: string
}

type DemandDraftState = {
  name: string
  source: string
  buildQuantity: string
  lines: DemandLineDraft[]
}

const UNRESOLVED_VALUE = "__unresolved__"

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
    lines: [{ materialId: "", fullName: "", packageName: "", baseQuantity: "1" }],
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
      packageName: line.packageName ?? "",
      baseQuantity: String(line.baseQuantity),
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

  const selectedDemand = React.useMemo(
    () => (demandId && !isNew ? (demands.find((demand) => demand.id === demandId) ?? null) : null),
    [demandId, demands, isNew]
  )
  const materialMap = React.useMemo(
    () => new Map(materials.map((material) => [material.id, material])),
    [materials]
  )
  const isDraftDetail = isNew || selectedDemand?.status === "draft"
  const detailUnavailable = Boolean(demandId && !isNew && !loading && !busy && !selectedDemand)

  const refresh = React.useCallback(async () => {
    if (storyState) {
      setDemands(storyState.demands ?? [])
      setMaterials(storyState.materials)
      setLoading(false)
      return
    }
    const requestedGeneration = runtimeDataGenerationRef.current
    setLoading(true)
    setError(null)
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

  React.useEffect(() => {
    if (isNew) {
      if (loadedDraftId !== "__new__") {
        setDraft(createEmptyDemandDraft())
        setLoadedDraftId("__new__")
      }
      return
    }
    if (selectedDemand?.status === "draft") {
      if (loadedDraftId !== selectedDemand.id) {
        setDraft(demandToDraft(selectedDemand))
        setLoadedDraftId(selectedDemand.id)
      }
      return
    }
    setLoadedDraftId(null)
  }, [isNew, loadedDraftId, selectedDemand])

  const replaceDemand = (next: InventoryDemand) => {
    setDemands((current) =>
      current.some((demand) => demand.id === next.id)
        ? current.map((demand) => (demand.id === next.id ? next : demand))
        : [next, ...current]
    )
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
        return {
          id: line.id,
          materialId: line.materialId || null,
          fullName,
          packageName: line.packageName.trim() || undefined,
          baseQuantity: parsePositiveInteger(line.baseQuantity, `第 ${index + 1} 个需求行数量`),
        }
      })
      const saved = await saveInventoryDemandDraft({
        id: isNew ? undefined : selectedDemand?.id,
        name: draft.name,
        source: draft.source.trim() || null,
        buildQuantity,
        lines,
      })
      replaceDemand(saved)
      setLoadedDraftId(null)
      if (isNew) {
        await navigate(`/inventory/demands/${encodeURIComponent(saved.id)}`)
      } else {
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
    setBusy(true)
    setError(null)
    try {
      const next = await activateInventoryDemandById(selectedDemand.id, "web")
      replaceDemand(next)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const deleteDraft = async () => {
    if (!selectedDemand || !window.confirm(`删除草稿需求「${selectedDemand.name}」？`)) return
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
    if (!fullySatisfied && !window.confirm("仍有未满足的需求行，确认完成并放弃剩余需求？")) {
      return
    }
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
    if (!selectedDemand || !window.confirm(`取消需求「${selectedDemand.name}」并释放剩余预留？`)) {
      return
    }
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
                        {demands.map((demand) => {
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
      ) : isDraftDetail ? (
        <Card className="tm-panel">
          <CardHeader className="pb-2">
            <CardTitle as="h2">需求草稿</CardTitle>
            <p className="tm-inventory__section-note">
              草稿不会预留库存；保存后激活才会占用可用库存。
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
                        { materialId: "", fullName: "", packageName: "", baseQuantity: "1" },
                      ],
                    }))
                  }
                >
                  <Plus className="size-4" />
                  <span>添加需求行</span>
                </Button>
              </div>
              {draft.lines.map((line, index) => (
                <div key={line.id ?? index} className="tm-demand-line-edit">
                  <div className="grid gap-2">
                    <Label htmlFor={`demand-line-material-${index}`}>物料</Label>
                    <select
                      id={`demand-line-material-${index}`}
                      className="tm-demand-line-edit__select"
                      value={line.materialId || UNRESOLVED_VALUE}
                      onChange={(event) => selectDraftLineMaterial(index, event.target.value)}
                    >
                      <option value={UNRESOLVED_VALUE}>未匹配库存（保留为待处理行）</option>
                      {materials.map((material) => (
                        <option key={material.id} value={material.id}>
                          {materialLabel(material)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor={`demand-line-name-${index}`}>器件名称</Label>
                    <Input
                      id={`demand-line-name-${index}`}
                      value={line.fullName}
                      onChange={(event) => updateDraftLine(index, { fullName: event.target.value })}
                      placeholder="例如：TPS62933DRLR"
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor={`demand-line-package-${index}`}>封装</Label>
                    <Input
                      id={`demand-line-package-${index}`}
                      value={line.packageName}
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
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`移除第 ${index + 1} 条需求行`}
                    disabled={draft.lines.length <= 1}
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
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={busy} onClick={() => void saveDraft()}>
                <Save className="size-4" />
                <span>保存草稿</span>
              </Button>
              {selectedDemand ? (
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
              <Badge variant={STATUS_VARIANTS[selectedDemand.status]}>
                {STATUS_LABELS[selectedDemand.status]}
              </Badge>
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
                  {selectedDemand.lines.map((line) => {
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
