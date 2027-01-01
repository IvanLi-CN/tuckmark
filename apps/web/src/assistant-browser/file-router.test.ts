import { describe, expect, it } from "vitest"

import { intakeFiles } from "./attachment-intake.js"
import { ATTACHMENT_LIMITS } from "./attachments.js"
import { routeFile } from "./file-router.js"

const templatePackage = {
  schema: "tuckmark.user-template-package.v1",
  id: "asset-tag",
  name: "资产标签",
  description: "资产编号与批次",
  canvas: { width: 192, height: 96 },
  fields: [{ key: "asset", label: "资产编号", defaultValue: "A-001" }],
  elements: [
    {
      kind: "text",
      key: "asset",
      x: 12,
      y: 38,
      width: 168,
      fontSize: 20,
      fontWeight: "bold",
      align: "center",
      maxLines: 1,
      rotation: 0,
    },
  ],
  sampleInput: { asset: "A-001" },
  renderOptions: { paperType: "gap", printWidthDots: 384 },
}

function jsonFile(value: unknown, name = "package.json"): File {
  return new File([JSON.stringify(value)], name, { type: "application/json" })
}

describe("shared file router", () => {
  it("routes a valid template package JSON to the template import handoff", async () => {
    const outcome = await routeFile(jsonFile(templatePackage))
    expect(outcome.kind).toBe("template-package")
    if (outcome.kind === "template-package") {
      expect(outcome.templatePackage.name).toBe("资产标签")
    }
  })

  it("reports invalid JSON and invalid template packages as file-level errors", async () => {
    const invalidSyntax = new File(["<p>secret</p>"], "broken.json", {
      type: "application/json",
    })
    const broken = await routeFile(invalidSyntax)
    expect(broken).toMatchObject({
      kind: "error",
      fileName: "broken.json",
    })
    if (broken.kind === "error") {
      expect(broken.message).toContain("请检查 JSON 语法")
      expect(broken.message).not.toContain("secret")
    }

    const invalidPackage = await routeFile(
      jsonFile({ ...templatePackage, schema: "tuckmark.user-template-package.v1", id: "" })
    )
    expect(invalidPackage).toMatchObject({ kind: "error", fileName: "package.json" })
    if (invalidPackage.kind === "error") {
      expect(invalidPackage.message).toContain("模板包校验失败")
      expect(invalidPackage.message).toContain("请检查后重试")
    }
  })

  it("keeps generic JSON as an attachment and routes ZIP and legacy formats separately", async () => {
    expect(await routeFile(jsonFile({ hello: "world" }, "data.json"))).toMatchObject({
      kind: "attachment",
    })
    expect(
      await routeFile(
        jsonFile({ canvas: { width: 800, height: 600 }, elements: [], fields: [] }, "generic.json")
      )
    ).toMatchObject({ kind: "attachment" })
    const zip = await routeFile(new File(["PK"], "backup.zip", { type: "application/zip" }))
    expect(zip).toMatchObject({
      kind: "system-data-storage",
      target: "/system?panel=data-storage",
    })
    const legacy = await routeFile(new File(["old"], "sheet.xls"))
    expect(legacy).toMatchObject({ kind: "error", fileName: "sheet.xls" })
    if (legacy.kind === "error") {
      expect(legacy.message).toMatch(/另存为 \.xlsx 或 \.csv/)
    }
    expect(await routeFile(new File(["x"], "data.constructor"))).toMatchObject({
      kind: "attachment",
    })
  })

  it("rejects oversized JSON before parsing, including template packages", async () => {
    const oversized = jsonFile(templatePackage, "huge-package.json")
    Object.defineProperty(oversized, "size", { value: ATTACHMENT_LIMITS.maxFileBytes + 1 })

    expect(await routeFile(oversized)).toMatchObject({
      kind: "error",
      fileName: "huge-package.json",
    })
    const result = await intakeFiles([oversized])
    expect(result.templatePackages).toHaveLength(0)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]?.message).toContain("上限")
  })
})

describe("shared attachment intake", () => {
  it("reports failures per file and does not let rejected files consume the ready-file budget", async () => {
    const existing = Array.from({ length: 5 }, (_, index) => ({
      id: `existing-${index}`,
      name: `existing-${index}.txt`,
      mediaType: "text/plain",
      size: 4,
      kind: "text" as const,
      text: "ok",
      dataUrl: null,
      truncated: false,
    }))
    const files = [
      new File(["x"], "old.xls"),
      new File(["# 新文件"], "new.md", { type: "text/markdown" }),
      new File(["额外"], "extra.md", { type: "text/markdown" }),
      jsonFile(templatePackage),
      new File(["PK"], "backup.zip"),
    ]
    const result = await intakeFiles(files, existing)
    expect(result.accepted.map((attachment) => attachment.name)).toEqual(["new.md"])
    expect(result.failures.map((failure) => failure.fileName)).toEqual(["old.xls", "extra.md"])
    expect(result.templatePackages).toHaveLength(1)
    expect(result.systemHandoffs).toHaveLength(1)
    expect(result.handoffs.map((handoff) => handoff.kind)).toEqual([
      "template-package",
      "system-data-storage",
    ])
  })

  it("rejects unsupported text/html attachments instead of bypassing the picker allowlist", async () => {
    const result = await intakeFiles([new File(["<p>hi</p>"], "page.html", { type: "text/html" })])
    expect(result.accepted).toHaveLength(0)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]?.fileName).toBe("page.html")
  })
})
