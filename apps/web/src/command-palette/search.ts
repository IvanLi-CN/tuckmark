import type { PaletteActionDefinition } from "./catalog.js"

export type PalettePageItem = {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly route: string
  readonly keywords: readonly string[]
}

export const PALETTE_PAGES: readonly PalettePageItem[] = [
  {
    id: "page-home",
    title: "首页 · 打印工作台",
    description: "打开首页与快捷入口。",
    route: "/",
    keywords: ["home", "dashboard", "首页", "工作台"],
  },
  {
    id: "page-templates",
    title: "模板",
    description: "模板列表、字段与批量录入表。",
    route: "/templates",
    keywords: ["template", "templates", "模板", "批量"],
  },
  {
    id: "page-canvas",
    title: "画布",
    description: "画布编辑器。",
    route: "/canvas",
    keywords: ["canvas", "editor", "画布", "编辑"],
  },
  {
    id: "page-inventory",
    title: "库存",
    description: "物料列表与库存详情。",
    route: "/inventory",
    keywords: ["inventory", "material", "库存", "物料"],
  },
  {
    id: "page-system",
    title: "系统",
    description: "应用设置、数据存储、诊断与 AI 配置。",
    route: "/system",
    keywords: ["system", "settings", "系统", "设置"],
  },
]

export type PaletteTemplateSearchItem = {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly source: "system" | "user-template"
  readonly width: number | null
  readonly height: number | null
  readonly fieldLabels: readonly string[]
  readonly elementCount: number | null
}

export type PaletteMaterialSearchItem = {
  readonly id: string
  readonly fullName: string
  readonly description: string
  readonly packageName: string
  readonly matrixCode: string
  readonly currentQuantity: number
  readonly archived: boolean
}

export type PaletteRecentTemplateSearchItem = {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly usedAt: string
}

export type PaletteSearchItem =
  | { readonly kind: "action"; readonly id: string; readonly action: PaletteActionDefinition }
  | { readonly kind: "page"; readonly id: string; readonly page: PalettePageItem }
  | { readonly kind: "template"; readonly id: string; readonly template: PaletteTemplateSearchItem }
  | { readonly kind: "material"; readonly id: string; readonly material: PaletteMaterialSearchItem }
  | {
      readonly kind: "recent-template"
      readonly id: string
      readonly recent: PaletteRecentTemplateSearchItem
    }

export type PaletteSearchInput = {
  readonly query: string
  readonly actions: readonly PaletteActionDefinition[]
  readonly templates: readonly PaletteTemplateSearchItem[]
  readonly materials: readonly PaletteMaterialSearchItem[]
  readonly recentTemplates: readonly PaletteRecentTemplateSearchItem[]
}

function normalize(value: string): string {
  return value.trim().toLowerCase()
}

function matchesQuery(texts: readonly string[], query: string): boolean {
  const tokens = normalize(query).split(/\s+/u).filter(Boolean)
  if (tokens.length === 0) {
    return true
  }
  const haystack = texts.map(normalize).join(" ")
  return tokens.every((token) => haystack.includes(token))
}

/**
 * Search the v1 scope: pages, top-level commands, templates, materials, and
 * recent templates. Artifacts, print history, and assistant history are not
 * inputs to this function.
 */
export function searchPaletteItems(input: PaletteSearchInput): PaletteSearchItem[] {
  const query = input.query.trim()
  if (query.length === 0) {
    return []
  }
  const results: PaletteSearchItem[] = []
  for (const action of input.actions) {
    if (action.kind === "search") {
      continue
    }
    if (
      matchesQuery(
        [action.title, action.description, action.group, ...(action.keywords ?? [])],
        query
      )
    ) {
      results.push({ kind: "action", id: action.id, action })
    }
  }
  for (const page of PALETTE_PAGES) {
    if (matchesQuery([page.title, page.description, page.route, ...page.keywords], query)) {
      results.push({ kind: "page", id: page.id, page })
    }
  }
  for (const template of input.templates) {
    if (
      matchesQuery(
        [
          template.name,
          template.description,
          template.source === "user-template" ? "用户模板" : "系统模板",
          ...template.fieldLabels,
        ],
        query
      )
    ) {
      results.push({ kind: "template", id: `template:${template.id}`, template })
    }
  }
  for (const material of input.materials) {
    if (
      matchesQuery(
        [
          material.fullName,
          material.description,
          material.packageName,
          material.matrixCode,
          material.archived ? "已归档" : "活跃",
        ],
        query
      )
    ) {
      results.push({ kind: "material", id: `material:${material.id}`, material })
    }
  }
  for (const recent of input.recentTemplates) {
    if (matchesQuery([recent.name, recent.description], query)) {
      results.push({ kind: "recent-template", id: `recent:${recent.id}`, recent })
    }
  }
  return results
}
