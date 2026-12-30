import { z } from "zod";
import { textFontFamilies, textHorizontalAlignments, textVerticalAlignments, } from "./text-layout.js";
export const paperTypeSchema = z.enum(["continuous", "gap"]);
export const printStrengthLevelSchema = z.number().int().min(-2).max(2).default(0);
/** Upper bounds for rendered canvases and safe-text labels. */
export const MAX_CANVAS_DIMENSION = 4096;
export const MAX_CANVAS_AREA = 16_000_000;
export const MAX_PRINT_WIDTH_DOTS = MAX_CANVAS_DIMENSION;
export const renderOptionsSchema = z.object({
    printerModel: z.string().min(1).default("generic"),
    printerDpi: z.number().int().positive().default(203),
    printWidthDots: z.number().int().positive().max(MAX_PRINT_WIDTH_DOTS).default(384),
    threshold: z.number().int().min(0).max(255).default(150),
    xOffsetDots: z.number().int().default(0),
    yOffsetDots: z.number().int().default(0),
    printStrengthLevel: printStrengthLevelSchema,
    paperType: paperTypeSchema.default("gap"),
    previewScale: z.number().int().min(1).max(16).default(4),
});
export const printerCapabilitiesSchema = z.object({
    dpi: z.number().int().positive().default(203),
    printWidthDots: z.number().int().positive().default(384),
    supportedPaperTypes: z.array(paperTypeSchema).default(["gap", "continuous"]),
    colors: z.array(z.string()).default(["mono"]),
    notes: z.array(z.string()).default([]),
});
export const printerSchema = z.object({
    id: z.string(),
    name: z.string().optional(),
    model: z.string().optional(),
    rssi: z.number().int().optional(),
    capabilities: printerCapabilitiesSchema,
});
export const printerProbeStageSchema = z.enum([
    "not_found",
    "open",
    "connect",
    "discover_service",
    "discover_characteristic",
    "disconnect",
    "complete",
]);
export const printerProbeTimingsSchema = z.object({
    connectMs: z.number().int().nonnegative().optional(),
    discoverServiceMs: z.number().int().nonnegative().optional(),
    discoverCharacteristicMs: z.number().int().nonnegative().optional(),
    disconnectMs: z.number().int().nonnegative().optional(),
});
export const printerProbeResultSchema = z.object({
    ok: z.boolean(),
    printerId: z.string(),
    printerName: z.string().optional(),
    stage: printerProbeStageSchema,
    message: z.string(),
    log: z.array(z.string()).default([]),
    timingsMs: printerProbeTimingsSchema.default({}),
});
export const templateFieldSchema = z.object({
    key: z.string().min(1),
    label: z.string().min(1),
    placeholder: z.string().optional(),
    required: z.boolean().default(false),
    multiline: z.boolean().default(false),
    defaultValue: z.string().optional(),
});
const resolvedTextLayoutLineSchema = z.object({
    text: z.string(),
    x: z.number(),
    y: z.number(),
    width: z.number().nonnegative(),
    visualWidth: z.number().nonnegative().optional(),
    letterSpacing: z.number(),
});
const resolvedTextLayoutGlyphSchema = z.object({
    text: z.string(),
    x: z.number(),
    y: z.number(),
});
export const resolvedTextLayoutSchema = z.object({
    lineLayouts: z.array(resolvedTextLayoutLineSchema),
    glyphs: z.array(resolvedTextLayoutGlyphSchema),
    verticalText: z.boolean(),
    resolvedFontSize: z.number().positive(),
    lineHeight: z.number().positive(),
    contentX: z.number(),
    contentY: z.number(),
    contentWidth: z.number().nonnegative(),
    contentHeight: z.number().nonnegative(),
    textOffsetX: z.number(),
    textOffsetY: z.number(),
    baselineOffsetY: z.number(),
    scaleX: z.number().positive(),
    scaleY: z.number().positive(),
});
export const textElementSchema = z.object({
    kind: z.literal("text"),
    key: z.string().min(1),
    x: z.number(),
    y: z.number(),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    fontSize: z.number().positive(),
    fontFamily: z.enum(textFontFamilies).optional(),
    lineHeight: z.number().positive().optional(),
    fontWeight: z.enum(["normal", "bold"]).default("normal"),
    align: z.enum(textHorizontalAlignments).default("left"),
    justifyAlign: z.enum(["left", "center", "right"]).optional(),
    verticalAlign: z.enum(textVerticalAlignments).optional(),
    stretchXGrow: z.boolean().optional(),
    stretchXShrink: z.boolean().optional(),
    stretchYGrow: z.boolean().optional(),
    stretchYShrink: z.boolean().optional(),
    stretchX: z.boolean().optional(),
    stretchY: z.boolean().optional(),
    autoWrap: z.boolean().optional(),
    adaptiveFontSize: z.boolean().optional(),
    verticalText: z.boolean().optional(),
    value: z.string().optional(),
    maxLines: z.number().int().positive().optional(),
    rotation: z.number().default(0),
    resolvedLayout: resolvedTextLayoutSchema.optional(),
});
const CSS_NAMED_COLORS = new Set(("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue " +
    "blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk " +
    "crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki " +
    "darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue " +
    "dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite " +
    "gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen " +
    "lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen " +
    "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream " +
    "mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum " +
    "powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
    "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen " +
    "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen " +
    "none transparent currentcolor").split(" "));
const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;
function isRgbComponent(value) {
    const match = /^(\d{1,3})(%)?$/u.exec(value);
    if (!match)
        return false;
    const numeric = Number(match[1]);
    return match[2] ? numeric <= 100 : numeric <= 255;
}
function isHueComponent(value) {
    return /^-?\d+(?:\.\d+)?(?:deg)?$/iu.test(value);
}
function isPercentageComponent(value) {
    const match = /^(\d{1,3})%$/u.exec(value);
    return match !== null && Number(match[1]) <= 100;
}
function isAlphaComponent(value) {
    if (isPercentageComponent(value))
        return true;
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value))
        return false;
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 1;
}
function isSafeColorFunction(value) {
    const match = /^(rgba?|hsla?)\(([^()]*)\)$/iu.exec(value);
    if (!match)
        return false;
    const fn = (match[1] ?? "").toLowerCase();
    const body = (match[2] ?? "").trim();
    if (body.length === 0)
        return false;
    const checkColorComponents = (parts) => parts.length === 3 &&
        (fn.startsWith("rgb")
            ? parts.every(isRgbComponent)
            : isHueComponent(parts[0] ?? "") &&
                isPercentageComponent(parts[1] ?? "") &&
                isPercentageComponent(parts[2] ?? ""));
    if (body.includes("/")) {
        const segments = body.split("/");
        if (segments.length !== 2)
            return false;
        const components = (segments[0] ?? "").trim().split(/\s+/u);
        return checkColorComponents(components) && isAlphaComponent((segments[1] ?? "").trim());
    }
    const parts = body.split(",").map((part) => part.trim());
    if (parts.length === 3)
        return checkColorComponents(parts);
    if (parts.length === 4) {
        return checkColorComponents(parts.slice(0, 3)) && isAlphaComponent(parts[3] ?? "");
    }
    const spaced = body.split(/\s+/u);
    if (spaced.length === 3)
        return checkColorComponents(spaced);
    if (spaced.length === 4) {
        return checkColorComponents(spaced.slice(0, 3)) && isAlphaComponent(spaced[3] ?? "");
    }
    return false;
}
/** Allowlist of color values safe to interpolate into SVG paint attributes. */
export function isSafeColor(value) {
    const normalized = value.trim().toLowerCase();
    if (normalized.length === 0 || normalized.length > 64)
        return false;
    if (CSS_NAMED_COLORS.has(normalized))
        return true;
    if (HEX_COLOR_PATTERN.test(normalized))
        return true;
    return isSafeColorFunction(normalized);
}
export const colorSchema = z.string().trim().min(1).max(64).refine(isSafeColor, {
    message: "Unsafe color value: use hex, rgb()/hsl(), a named color, or none.",
});
export const rectElementSchema = z.object({
    kind: z.literal("rect"),
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
    strokeWidth: z.number().nonnegative().default(1),
    fill: colorSchema.default("none"),
    stroke: colorSchema.default("#111111"),
    radius: z.number().nonnegative().default(0),
    rotation: z.number().default(0),
});
export const circleElementSchema = z.object({
    kind: z.literal("circle"),
    x: z.number(),
    y: z.number(),
    size: z.number().positive(),
    strokeWidth: z.number().nonnegative().default(1),
    fill: colorSchema.default("none"),
    stroke: colorSchema.default("#111111"),
});
export const triangleElementSchema = z.object({
    kind: z.literal("triangle"),
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
    strokeWidth: z.number().nonnegative().default(1),
    fill: colorSchema.default("none"),
    stroke: colorSchema.default("#111111"),
    rotation: z.number().default(0),
});
export const lineElementSchema = z.object({
    kind: z.literal("line"),
    x1: z.number(),
    y1: z.number(),
    x2: z.number(),
    y2: z.number(),
    strokeWidth: z.number().positive().default(1),
    stroke: colorSchema.default("#111111"),
});
export const barcodeElementSchema = z.object({
    kind: z.literal("barcode"),
    key: z.string().min(1),
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
    value: z.string().optional(),
    format: z.literal("CODE128").default("CODE128"),
    showValue: z.boolean().default(false),
    rotation: z.number().default(0),
});
export const qrElementSchema = z.object({
    kind: z.literal("qr"),
    key: z.string().min(1),
    x: z.number(),
    y: z.number(),
    size: z.number().positive(),
    value: z.string().optional(),
    errorCorrectionLevel: z.enum(["L", "M", "Q", "H"]).default("M"),
    rotation: z.number().default(0),
});
export const dataMatrixElementSchema = z.object({
    kind: z.literal("datamatrix"),
    key: z.string().min(1),
    x: z.number(),
    y: z.number(),
    size: z.number().positive(),
    value: z.string().optional(),
    rotation: z.number().default(0),
});
export const templateElementSchema = z.discriminatedUnion("kind", [
    textElementSchema,
    rectElementSchema,
    circleElementSchema,
    triangleElementSchema,
    lineElementSchema,
    barcodeElementSchema,
    qrElementSchema,
    dataMatrixElementSchema,
]);
export const templateRecommendedUseSchema = z.string().trim().min(1);
export const templateSchema = z
    .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().default(""),
    width: z.number().positive(),
    height: z.number().positive(),
    fields: z.array(templateFieldSchema),
    elements: z.array(templateElementSchema),
    tags: z.array(z.string()).default([]),
    recommendedUse: templateRecommendedUseSchema.optional(),
})
    .strict();
export const directCanvasSchema = z
    .object({
    id: z.string().default("canvas"),
    name: z.string().default("Canvas"),
    width: z.number().positive().max(MAX_CANVAS_DIMENSION),
    height: z.number().positive().max(MAX_CANVAS_DIMENSION),
    elements: z.array(templateElementSchema),
})
    .refine((canvas) => canvas.width * canvas.height <= MAX_CANVAS_AREA, {
    message: `Canvas area must not exceed ${MAX_CANVAS_AREA} square units.`,
});
export const previewSourceSchema = z.enum(["template", "canvas", "batch_row", "safe_text"]);
export const safeTextLabelSchema = z.object({
    text: z.string().min(1),
    title: z.string().default("Safe Text Label"),
    renderOptions: renderOptionsSchema.partial().default({
        paperType: "continuous",
    }),
});
export const previewArtifactSchema = z.object({
    id: z.string(),
    source: previewSourceSchema,
    name: z.string(),
    templateId: z.string().optional(),
    batchIndex: z.number().int().nonnegative().optional(),
    createdAt: z.string(),
    renderOptions: renderOptionsSchema,
    input: z.record(z.string(), z.string()),
    pngPath: z.string(),
    bitmapPath: z.string(),
    svgPath: z.string(),
    width: z.number().positive(),
    height: z.number().positive(),
});
export const previewBatchItemSchema = z.object({
    index: z.number().int().nonnegative(),
    input: z.record(z.string(), z.string()),
    artifact: previewArtifactSchema,
});
export const previewResultSchema = z.object({
    artifact: previewArtifactSchema,
});
export const artifactPacketsSchema = z.object({
    artifactId: z.string(),
    packetsJsonPath: z.string(),
    packets: z.array(z.string()).min(1),
    packetCount: z.number().int().positive(),
    totalBytes: z.number().int().positive(),
});
export const batchPreviewResultSchema = z.object({
    templateId: z.string(),
    total: z.number().int().nonnegative(),
    items: z.array(previewBatchItemSchema),
});
export const printJobSchema = z.object({
    id: z.string(),
    artifactId: z.string(),
    printerId: z.string(),
    createdAt: z.string(),
    status: z.enum(["queued", "completed", "failed"]),
    error: z.string().optional(),
});
export const previewRequestSchema = z.object({
    templateId: z.string(),
    input: z.record(z.string(), z.string()),
    renderOptions: renderOptionsSchema.partial().optional(),
});
export const batchPreviewRequestSchema = z.object({
    templateId: z.string(),
    csvText: z.string().min(1),
    renderOptions: renderOptionsSchema.partial().optional(),
});
export const directCanvasPreviewRequestSchema = z.object({
    canvas: directCanvasSchema,
    renderOptions: renderOptionsSchema.partial().optional(),
});
export const printByArtifactRequestSchema = z.object({
    printerId: z.string(),
    printerName: z.string().min(1).optional(),
    artifactId: z.string(),
});
export const printBatchRequestSchema = z.object({
    printerId: z.string(),
    printerName: z.string().min(1).optional(),
    artifactIds: z.array(z.string()).min(1),
});
export const printByTemplateRequestSchema = z.object({
    printerId: z.string(),
    printerName: z.string().min(1).optional(),
    templateId: z.string(),
    input: z.record(z.string(), z.string()),
    renderOptions: renderOptionsSchema.partial().optional(),
});
export const printCanvasRequestSchema = z.object({
    printerId: z.string(),
    printerName: z.string().min(1).optional(),
    canvas: directCanvasSchema,
    renderOptions: renderOptionsSchema.partial().optional(),
});
//# sourceMappingURL=types.js.map