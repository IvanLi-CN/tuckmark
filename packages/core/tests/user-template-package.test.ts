import { describe, expect, it } from "vitest"
import { directCanvasSchema, MAX_CANVAS_AREA, MAX_CANVAS_DIMENSION } from "../src/types.js"
import {
  compileUserTemplatePackageToCanvas,
  parseUserTemplatePackage,
} from "../src/user-template-package.ts"

const componentPackage = {
  schema: "tuckmark.user-template-package.v1",
  id: "sot23-diode-bin",
  name: "SOT-23 Diode Bin",
  description: "Small component drawer label.",
  canvas: { width: 192, height: 96 },
  fields: [
    { key: "value", label: "Value", defaultValue: "40V 3A" },
    { key: "package", label: "Package", defaultValue: "SOT-23" },
  ],
  elements: [
    {
      kind: "rect",
      x: 2,
      y: 2,
      width: 188,
      height: 92,
      strokeWidth: 2,
      fill: "white",
      stroke: "#111111",
      radius: 8,
      rotation: 0,
    },
    {
      kind: "text",
      key: "value",
      x: 12,
      y: 38,
      width: 168,
      fontSize: 26,
      fontWeight: "bold",
      align: "center",
      maxLines: 1,
      rotation: 0,
    },
    {
      kind: "text",
      key: "package",
      x: 12,
      y: 68,
      width: 168,
      fontSize: 14,
      fontWeight: "normal",
      align: "center",
      maxLines: 1,
      rotation: 0,
    },
  ],
  sampleInput: { value: "60V 3A", package: "SMAF" },
  renderOptions: { paperType: "gap", printWidthDots: 384 },
}

describe("UserTemplatePackage", () => {
  it("parses and compiles fixed-element user template packages to printable canvases", () => {
    const parsed = parseUserTemplatePackage(componentPackage)
    const canvas = compileUserTemplatePackageToCanvas(parsed)

    expect(canvas).toMatchObject({
      id: "sot23-diode-bin",
      name: "SOT-23 Diode Bin",
      width: 192,
      height: 96,
    })
    expect(canvas.elements[1]).toMatchObject({ kind: "text", value: "60V 3A" })
  })

  it("accepts one suggested-use string and rejects the retired collection key", () => {
    const parsed = parseUserTemplatePackage({
      ...componentPackage,
      recommendedUse: "electronics",
    })

    expect(parsed.recommendedUse).toBe("electronics")
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        recommendedUses: ["electronics"],
      })
    ).toThrow(/Unrecognized key/)
  })

  it("lets field input override bindable element literal defaults", () => {
    const parsed = parseUserTemplatePackage({
      ...componentPackage,
      elements: [
        {
          kind: "text",
          key: "value",
          value: "OLD",
          x: 12,
          y: 38,
          width: 168,
          fontSize: 26,
          fontWeight: "bold",
          align: "center",
          maxLines: 1,
          rotation: 0,
        },
      ],
    })
    const canvas = compileUserTemplatePackageToCanvas(parsed, { value: "ESP32" })

    expect(canvas.elements[0]).toMatchObject({ kind: "text", value: "ESP32" })
  })

  it("preserves bindable element literals when fields have no value", () => {
    const parsed = parseUserTemplatePackage({
      ...componentPackage,
      fields: [{ key: "value", label: "Value", defaultValue: "" }],
      elements: [
        {
          kind: "text",
          key: "value",
          value: "Fallback",
          x: 12,
          y: 38,
          width: 168,
          fontSize: 26,
          fontWeight: "bold",
          align: "center",
          maxLines: 1,
          rotation: 0,
        },
      ],
      sampleInput: {},
    })
    const canvas = compileUserTemplatePackageToCanvas(parsed)

    expect(canvas.elements[0]).toMatchObject({ kind: "text", value: "Fallback" })
  })

  it("merges partial field input over sample input before falling back to defaults", () => {
    const parsed = parseUserTemplatePackage(componentPackage)
    const canvas = compileUserTemplatePackageToCanvas(parsed, { value: "ESP32-C3" })

    expect(canvas.elements[1]).toMatchObject({ kind: "text", value: "ESP32-C3" })
    expect(canvas.elements[2]).toMatchObject({ kind: "text", value: "SMAF" })
  })

  it("accepts freeform package dimensions beyond a printer capability", () => {
    expect(
      parseUserTemplatePackage({
        ...componentPackage,
        canvas: { width: 512, height: 768 },
        renderOptions: {},
      }).canvas
    ).toEqual({ width: 512, height: 768 })
  })

  it("rejects canvases beyond the maximum dimension or area", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        canvas: { width: 4097, height: 96 },
        elements: [],
      })
    ).toThrow(/too big|maximum|4096/u)
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        canvas: { width: 4096, height: 4096 },
        elements: [],
      })
    ).toThrow(/Canvas area must not exceed/u)
    expect(
      parseUserTemplatePackage({
        ...componentPackage,
        canvas: { width: 4000, height: 4000 },
      }).canvas
    ).toEqual({ width: 4000, height: 4000 })
  })

  it("rejects unsafe SVG paint values and accepts safe color syntax", () => {
    const rect = {
      kind: "rect" as const,
      x: 2,
      y: 2,
      width: 188,
      height: 92,
      strokeWidth: 2,
      fill: '"><script>alert(1)</script>',
      stroke: "#111111",
      radius: 0,
      rotation: 0,
    }
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        elements: [rect],
      })
    ).toThrow(/Unsafe color value/u)
    for (const fill of [
      "#0af",
      "#11223344",
      "rgb(17, 17, 17)",
      "hsl(210 50% 40%)",
      "red",
      "none",
    ]) {
      expect(
        parseUserTemplatePackage({
          ...componentPackage,
          elements: [{ ...rect, fill }],
        }).elements[0]
      ).toMatchObject({ fill })
    }
  })

  it("excludes hidden editor layers from rendered canvases", () => {
    const parsed = parseUserTemplatePackage({
      ...componentPackage,
      editor: {
        gridEnabled: true,
        gridSize: 1,
        snapEnabled: true,
        snapStep: 1,
        layers: componentPackage.elements.map((_, index) => ({
          id: `layer-${index}`,
          name: `Layer ${index}`,
          visible: index !== 1,
          locked: false,
        })),
      },
    })

    expect(compileUserTemplatePackageToCanvas(parsed).elements).toHaveLength(2)
  })

  it("rejects rotated elements that exceed the canvas bounds", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        elements: [
          {
            kind: "rect",
            x: 0,
            y: 20,
            width: 10,
            height: 80,
            strokeWidth: 2,
            fill: "white",
            stroke: "#111111",
            radius: 0,
            rotation: 90,
          },
        ],
      })
    ).toThrow(/rotated canvas bounds/)
  })

  it("rejects line strokes that extend beyond the canvas", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        elements: [
          {
            kind: "line",
            x1: 0,
            y1: 0,
            x2: 192,
            y2: 0,
            strokeWidth: 8,
            stroke: "#111111",
          },
        ],
      })
    ).toThrow(/outside the canvas/)
  })

  it("rejects rect strokes that extend beyond the canvas", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        elements: [
          {
            kind: "rect",
            x: 0,
            y: 0,
            width: 192,
            height: 96,
            strokeWidth: 4,
            fill: "white",
            stroke: "#111111",
            radius: 0,
            rotation: 0,
          },
        ],
      })
    ).toThrow(/rotated canvas bounds/)
  })

  it("rejects circle strokes that extend beyond the canvas", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        elements: [
          {
            kind: "circle",
            x: 0,
            y: 0,
            size: 96,
            strokeWidth: 4,
            fill: "none",
            stroke: "#111111",
          },
        ],
      })
    ).toThrow(/canvas bounds/)
  })

  it("rejects rotated triangles that exceed the canvas bounds", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        elements: [
          {
            kind: "triangle",
            x: 0,
            y: 20,
            width: 10,
            height: 80,
            strokeWidth: 2,
            fill: "none",
            stroke: "#111111",
            rotation: 90,
          },
        ],
      })
    ).toThrow(/rotated canvas bounds/)
  })

  it("rejects wrapped text that extends beyond the canvas", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        fields: [
          {
            key: "x",
            label: "Text",
            defaultValue: "LONG WRAPPED TEXT THAT NEEDS THREE LINES",
          },
        ],
        elements: [
          {
            kind: "text",
            key: "x",
            x: 4,
            y: 82,
            width: 60,
            fontSize: 16,
            fontWeight: "normal",
            align: "left",
            maxLines: 3,
            rotation: 0,
          },
        ],
      })
    ).toThrow(/rotated canvas bounds/)
  })

  it("rejects widthless text that renders beyond the canvas", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        canvas: { width: 192, height: 96 },
        fields: [{ key: "x", label: "Text", defaultValue: "LONG_LONG_LONG_TEXT" }],
        elements: [
          {
            kind: "text",
            key: "x",
            x: 150,
            y: 40,
            fontSize: 20,
            fontWeight: "normal",
            align: "left",
            rotation: 0,
          },
        ],
        sampleInput: {},
      })
    ).toThrow(/rotated canvas bounds/)
  })

  it("rejects widthless centered text that overflows left of its anchor", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        fields: [{ key: "x", label: "Text", defaultValue: "LONG_TEXT" }],
        elements: [
          {
            kind: "text",
            key: "x",
            x: 8,
            y: 40,
            fontSize: 24,
            fontWeight: "normal",
            align: "center",
            rotation: 0,
          },
        ],
        sampleInput: {},
      })
    ).toThrow(/rotated canvas bounds/)
  })

  it("rejects widthless right-aligned text using renderer-matched glyph estimates", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        canvas: { width: 20, height: 96 },
        fields: [{ key: "x", label: "Text", defaultValue: "AA" }],
        elements: [
          {
            kind: "text",
            key: "x",
            x: 13,
            y: 40,
            fontSize: 10,
            fontWeight: "normal",
            align: "right",
            rotation: 0,
          },
        ],
        sampleInput: {},
      })
    ).toThrow(/rotated canvas bounds/)
  })

  it("rejects bindable elements that reference unknown fields", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        elements: [
          {
            kind: "text",
            key: "missing",
            x: 0,
            y: 20,
            fontSize: 16,
            fontWeight: "normal",
            align: "left",
            rotation: 0,
          },
        ],
      })
    ).toThrow(/unknown field/)
  })

  it("rejects empty barcode or QR defaults before preview", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        fields: [{ key: "code", label: "Code", defaultValue: "" }],
        sampleInput: {},
        elements: [
          {
            kind: "qr",
            key: "code",
            x: 10,
            y: 10,
            size: 64,
            rotation: 0,
          },
        ],
      })
    ).toThrow(/requires default qr content/)
  })

  it("parses and compiles Data Matrix package elements through the shared canvas schema", () => {
    const parsed = parseUserTemplatePackage({
      ...componentPackage,
      id: "component-bin-dm",
      name: "Component Bin DM",
      fields: [{ key: "part", label: "Part", defaultValue: "INA219" }],
      elements: [
        {
          kind: "datamatrix",
          key: "part",
          x: 12,
          y: 12,
          size: 72,
          value: "INA219",
          rotation: 0,
        },
      ],
      sampleInput: { part: "INA219" },
    })
    const canvas = compileUserTemplatePackageToCanvas(parsed)

    expect(canvas.elements[0]).toMatchObject({
      kind: "datamatrix",
      key: "part",
      value: "INA219",
      size: 72,
    })
  })

  it("rejects empty Data Matrix defaults before preview", () => {
    expect(() =>
      parseUserTemplatePackage({
        ...componentPackage,
        fields: [{ key: "code", label: "Code", defaultValue: "" }],
        sampleInput: {},
        elements: [
          {
            kind: "datamatrix",
            key: "code",
            x: 10,
            y: 10,
            size: 64,
            rotation: 0,
          },
        ],
      })
    ).toThrow(/requires default datamatrix content/)
  })
})

describe("DirectCanvasDefinition", () => {
  it("accepts canvases at the maximum dimension and area bounds", () => {
    expect(
      directCanvasSchema.parse({
        width: MAX_CANVAS_DIMENSION,
        height: 96,
        elements: [],
      })
    ).toMatchObject({ width: MAX_CANVAS_DIMENSION, height: 96 })
    expect(
      directCanvasSchema.parse({
        width: 4000,
        height: 4000,
        elements: [],
      })
    ).toMatchObject({ width: 4000, height: 4000 })
  })

  it("rejects canvases beyond the maximum dimension or area", () => {
    expect(() =>
      directCanvasSchema.parse({
        width: MAX_CANVAS_DIMENSION + 1,
        height: 96,
        elements: [],
      })
    ).toThrow(/4096|too big|maximum/iu)
    expect(() =>
      directCanvasSchema.parse({
        width: 96,
        height: MAX_CANVAS_DIMENSION + 1,
        elements: [],
      })
    ).toThrow(/4096|too big|maximum/iu)
    expect(() =>
      directCanvasSchema.parse({
        width: 4000,
        height: 4001,
        elements: [],
      })
    ).toThrow(/Canvas area must not exceed/u)
    expect(MAX_CANVAS_AREA).toBe(16_000_000)
  })
})
