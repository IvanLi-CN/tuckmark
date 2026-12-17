/**
 * Convert a validated `tuckmark.user-template-package.v1` candidate into the
 * canvas draft document that DEVD's `save-template` command accepts.
 *
 * This mirrors the CLI importer so an assistant candidate and a CLI import
 * produce the same document shape; it is the only place the server maps
 * package millimetre-agnostic dot geometry into draft millimetres.
 */

import type { TemplateDefinition, UserTemplatePackage } from "../../../../packages/core/src/web.js"
import { randomId } from "./ids.js"

const DOTS_PER_MILLIMETER = 8

type DraftElement = Record<string, unknown>
type DraftField = {
  key: string
  label: string
  defaultValue: string
  sampleValue?: string | undefined
  multiline: boolean
  bindings: string[]
}

function dotsToMillimeters(value: number): number {
  return Number((value / DOTS_PER_MILLIMETER).toFixed(4))
}

function layerName(
  element: TemplateDefinition["elements"][number],
  field: TemplateDefinition["fields"][number] | undefined,
  index: number
): string {
  if (field) return field.label
  const labels: Record<TemplateDefinition["elements"][number]["kind"], string> = {
    text: "Text",
    rect: "Rect",
    circle: "Circle",
    triangle: "Triangle",
    line: "Line",
    barcode: "Barcode",
    qr: "QR",
    datamatrix: "Data Matrix",
  }
  return `${labels[element.kind]} ${index + 1}`
}

export function createDraftFromUserTemplatePackage(
  templatePackage: UserTemplatePackage
): Record<string, unknown> {
  const templateId = templatePackage.id
  const template: TemplateDefinition = {
    id: templatePackage.id,
    name: templatePackage.name,
    description: templatePackage.description,
    width: templatePackage.canvas.width,
    height: templatePackage.canvas.height,
    fields: templatePackage.fields.map((field) => ({
      key: field.key,
      label: field.label,
      required: false,
      multiline: field.multiline,
      defaultValue: field.defaultValue,
      sampleValue: templatePackage.sampleInput[field.key],
    })),
    elements: templatePackage.elements,
    tags: templatePackage.tags,
    ...(templatePackage.recommendedUse === undefined
      ? {}
      : { recommendedUse: templatePackage.recommendedUse }),
  }
  const fields: DraftField[] = template.fields.map((field) => ({
    key: field.key,
    label: field.label,
    defaultValue: field.defaultValue ?? "",
    sampleValue: templatePackage.sampleInput[field.key],
    multiline: field.multiline ?? false,
    bindings: [],
  }))
  const fieldMap = new Map(template.fields.map((field) => [field.key, field]))
  const elements: DraftElement[] = template.elements.map((element, index) => {
    const field = "key" in element ? fieldMap.get(element.key) : undefined
    const exportedLayer = templatePackage.editor?.layers[index]
    const meta = exportedLayer
      ? {
          name: exportedLayer.name,
          visible: exportedLayer.visible,
          locked: exportedLayer.locked,
        }
      : { name: layerName(element, field, index), visible: true, locked: false }
    const id = exportedLayer?.id ?? `draft-${element.kind}-${randomId()}`

    const bindingKind =
      element.kind === "text" ||
      element.kind === "barcode" ||
      element.kind === "qr" ||
      element.kind === "datamatrix"
        ? element.kind
        : undefined
    const binding =
      field === undefined || bindingKind === undefined
        ? undefined
        : { fieldKey: field.key, kind: bindingKind }
    const fieldValue =
      ("key" in element ? templatePackage.sampleInput[element.key] : undefined) ??
      field?.defaultValue ??
      field?.label
    switch (element.kind) {
      case "text":
        return {
          id,
          kind: "text",
          x: dotsToMillimeters(element.x),
          y: dotsToMillimeters(
            element.height === undefined ? element.y - element.fontSize : element.y
          ),
          width: dotsToMillimeters(element.width ?? 180),
          height: dotsToMillimeters(
            element.height ?? element.fontSize * (element.lineHeight ?? 1.2)
          ),
          fontSize: dotsToMillimeters(element.fontSize),
          fontFamily: element.fontFamily ?? "inter",
          lineHeight: element.lineHeight ?? 1.2,
          fontWeight: element.fontWeight,
          align: element.align,
          ...(element.justifyAlign === undefined ? {} : { justifyAlign: element.justifyAlign }),
          verticalAlign: element.verticalAlign ?? "top",
          stretchXGrow: element.stretchXGrow ?? element.stretchX ?? false,
          stretchXShrink: element.stretchXShrink ?? element.stretchX ?? false,
          stretchYGrow: element.stretchYGrow ?? element.stretchY ?? false,
          stretchYShrink: element.stretchYShrink ?? element.stretchY ?? false,
          autoWrap: element.autoWrap ?? true,
          adaptiveFontSize: element.adaptiveFontSize ?? false,
          verticalText: element.verticalText ?? false,
          value: fieldValue ?? element.value ?? "",
          ...(element.maxLines === undefined ? {} : { maxLines: element.maxLines }),
          rotation: element.rotation,
          ...(binding === undefined ? {} : { binding }),
          meta,
        }
      case "rect":
        return {
          id,
          kind: "rect",
          x: dotsToMillimeters(element.x),
          y: dotsToMillimeters(element.y),
          width: dotsToMillimeters(element.width),
          height: dotsToMillimeters(element.height),
          strokeWidth: dotsToMillimeters(element.strokeWidth),
          fill: element.fill,
          stroke: element.stroke,
          radius: dotsToMillimeters(element.radius),
          rotation: element.rotation,
          meta,
        }
      case "circle":
        return {
          id,
          kind: "circle",
          x: dotsToMillimeters(element.x),
          y: dotsToMillimeters(element.y),
          size: dotsToMillimeters(element.size),
          strokeWidth: dotsToMillimeters(element.strokeWidth),
          fill: element.fill,
          stroke: element.stroke,
          meta,
        }
      case "triangle":
        return {
          id,
          kind: "triangle",
          x: dotsToMillimeters(element.x),
          y: dotsToMillimeters(element.y),
          width: dotsToMillimeters(element.width),
          height: dotsToMillimeters(element.height),
          strokeWidth: dotsToMillimeters(element.strokeWidth),
          fill: element.fill,
          stroke: element.stroke,
          rotation: element.rotation,
          meta,
        }
      case "line":
        return {
          id,
          kind: "line",
          x: dotsToMillimeters(element.x1),
          y: dotsToMillimeters(element.y1),
          x2: dotsToMillimeters(element.x2),
          y2: dotsToMillimeters(element.y2),
          strokeWidth: dotsToMillimeters(element.strokeWidth),
          stroke: element.stroke,
          meta,
        }
      case "barcode":
        return {
          id,
          kind: "barcode",
          x: dotsToMillimeters(element.x),
          y: dotsToMillimeters(element.y),
          width: dotsToMillimeters(element.width),
          height: dotsToMillimeters(element.height),
          value: fieldValue ?? element.value ?? "",
          format: element.format,
          showValue: element.showValue,
          rotation: element.rotation,
          ...(binding === undefined ? {} : { binding }),
          meta,
        }
      case "qr":
        return {
          id,
          kind: "qr",
          x: dotsToMillimeters(element.x),
          y: dotsToMillimeters(element.y),
          size: dotsToMillimeters(element.size),
          value: fieldValue ?? element.value ?? "",
          errorCorrectionLevel: element.errorCorrectionLevel,
          rotation: element.rotation,
          ...(binding === undefined ? {} : { binding }),
          meta,
        }
      case "datamatrix":
        return {
          id,
          kind: "datamatrix",
          x: dotsToMillimeters(element.x),
          y: dotsToMillimeters(element.y),
          size: dotsToMillimeters(element.size),
          value: fieldValue ?? element.value ?? "",
          rotation: element.rotation,
          ...(binding === undefined ? {} : { binding }),
          meta,
        }
      default:
        throw new Error("Unsupported template element kind")
    }
  })
  const fieldMapForBindings = new Map(fields.map((field) => [field.key, field]))
  for (const element of elements) {
    const binding = element.binding as { fieldKey?: string } | undefined
    if (!binding?.fieldKey) continue
    const field = fieldMapForBindings.get(binding.fieldKey)
    if (field) field.bindings.push(String(element.id))
  }
  return {
    version: 1,
    unit: "mm",
    id: `shared-template-${templateId}`,
    presetId: templatePackage.id,
    name: templatePackage.name,
    description: templatePackage.description,
    source: { kind: "user-template", templateId },
    templateId,
    width: dotsToMillimeters(templatePackage.canvas.width),
    height: dotsToMillimeters(templatePackage.canvas.height),
    renderOptions: templatePackage.renderOptions,
    tags: templatePackage.tags,
    ...(templatePackage.recommendedUse === undefined
      ? {}
      : { recommendedUse: templatePackage.recommendedUse }),
    fields,
    elements,
    editor: templatePackage.editor
      ? {
          gridEnabled: templatePackage.editor.gridEnabled,
          gridSize: templatePackage.editor.gridSize,
          snapEnabled: templatePackage.editor.snapEnabled,
          snapStep: templatePackage.editor.snapStep,
        }
      : { gridEnabled: true, gridSize: 1, snapEnabled: true, snapStep: 1 },
  }
}
