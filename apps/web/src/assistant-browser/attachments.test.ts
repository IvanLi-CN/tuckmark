import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"
import {
  AssistantAttachmentError,
  ATTACHMENT_LIMITS,
  attachmentCharCount,
  composeAttachmentFailureNotice,
  composeMessageText,
  readAttachment,
  splitMessageText,
} from "./attachments.js"

async function fixture(name: string, mediaType: string): Promise<File> {
  const bytes = await readFile(new URL(`./__fixtures__/${name}`, import.meta.url))
  return new File([bytes], name, { type: mediaType })
}

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

function pngFile(): File {
  return new File([Buffer.from(PNG_1X1, "base64")], "dot.png", { type: "image/png" })
}

describe("assistant attachments", () => {
  it("reads markdown as text", async () => {
    const attachment = await readAttachment(
      new File(["# 标题\n\n- 条目"], "note.md", { type: "text/markdown" })
    )
    expect(attachment.kind).toBe("text")
    expect(attachment.text).toContain("# 标题")
    expect(attachment.dataUrl).toBeNull()
    expect(attachment.truncated).toBe(false)
  })

  it("tells the model when some picked attachments failed to parse", () => {
    expect(composeAttachmentFailureNotice(null, 2)).toBeNull()
    expect(composeAttachmentFailureNotice("bad.pdf 解析失败", 0)).toBeNull()
    expect(composeAttachmentFailureNotice("bad.pdf 解析失败", 2)).toContain(
      "本次仅处理 2 个成功附件"
    )
    expect(composeAttachmentFailureNotice("bad.pdf 解析失败", 2)).toContain("coverage.partial=true")
  })

  it("reads csv as text and keeps the delimiter", async () => {
    const attachment = await readAttachment(
      new File(["名称,数量\n铜版纸,20"], "materials.csv", { type: "text/csv" })
    )
    expect(attachment.kind).toBe("text")
    expect(attachment.text).toBe("名称,数量\n铜版纸,20")
  })

  it("accepts netlist text extensions without a MIME type", async () => {
    const attachment = await readAttachment(
      new File(["R1 10k 0603\nC1 100nF 0603"], "board.net", { type: "" })
    )
    expect(attachment.kind).toBe("text")
    expect(attachment.text).toContain("R1 10k 0603")
    expect(attachment.truncated).toBe(false)
  })

  it("keeps netlist text above the generic 40k attachment cap", async () => {
    const text = "R1 10k 0603\n".repeat(5_000)
    for (const name of ["board.net", "board.xml", "board.json", "board.txt"]) {
      const attachment = await readAttachment(new File([text], name, { type: "" }))
      expect(attachment.truncated).toBe(false)
      expect(attachment.text?.length).toBe(text.length)
      expect(composeMessageText("", [attachment])).toContain("R1 10k 0603")
    }
  })

  it("rejects netlist text over the 200k per-file cap instead of truncating it", async () => {
    const text = "R1 10k 0603\n".repeat(20_000)
    await expect(
      readAttachment(new File([text], "board.net", { type: "text/plain" }))
    ).rejects.toThrow(/200000/)
    await expect(readAttachment(new File([text], "bom.csv", { type: "text/csv" }))).rejects.toThrow(
      /200000/
    )
  })

  it("compacts EasyEDA .enet netlists into grouped component lines", async () => {
    const enet = JSON.stringify({
      components: {
        a: {
          props: {
            Designator: "R1",
            Value: "10K",
            FootprintName: "R0402",
            Description: "厚膜电阻",
          },
        },
        b: {
          props: {
            Designator: "R2",
            Value: "10K",
            FootprintName: "R0402",
            Description: "厚膜电阻",
          },
        },
      },
    })
    const attachment = await readAttachment(new File([enet], "board.enet", { type: "" }))
    expect(attachment.kind).toBe("text")
    expect(attachment.truncated).toBe(false)
    expect(attachment.text).toContain("EasyEDA 网表（2 个器件")
    expect(attachment.text).toContain("- 10kΩ/R0402 | 数量 2 | 位号 R1,R2")
    expect(attachment.text).toContain("参数未提供 精度/耐压/功率")
  })

  it("groups passives by value, package, tolerance and voltage instead of part number", async () => {
    const enet = JSON.stringify({
      components: {
        a: {
          props: {
            Designator: "C1",
            Value: "100nF",
            Tolerance: "±10%",
            "Voltage Rated": "50V",
            "Temperature Coefficient": "X7R",
            "Supplier Footprint": "0402",
            "Manufacturer Part": "CL05B104KB54PNC",
            "Supplier Part": "C307331",
            Description: "容值:100nF;精度:±10%;额定电压:50V;材质(温度系数):X7R;",
          },
        },
        b: {
          props: {
            Designator: "C11",
            Value: "100nF",
            Tolerance: "±10%",
            "Voltage Rating": "50V",
            "Temperature Coefficient": "X7R",
            "Supplier Footprint": "0402",
            "Manufacturer Part": "GRM155R71H104KE14D",
            "Supplier Part": "C77020",
            Description: "容值:100nF;精度:±10%;额定电压:50V;温度系数:X7R;",
          },
        },
        c: {
          props: {
            Designator: "C20",
            Value: "100nF",
            Tolerance: "±10%",
            "Voltage Rating": "10V",
            "Temperature Coefficient": "X7R",
            "Supplier Footprint": "0402",
            "Manufacturer Part": "GRM155R61A475KEAAD",
          },
        },
      },
    })
    const attachment = await readAttachment(new File([enet], "board.enet", { type: "" }))
    expect(attachment.text).toContain("- 100nF/0402/±10%/50V/X7R | 数量 2 | 位号 C1,C11")
    expect(attachment.text).toContain(
      "参考料号 CL05B104KB54PNC, C307331, GRM155R71H104KE14D, C77020"
    )
    expect(attachment.text).toContain("- 100nF/0402/±10%/10V/X7R | 数量 1 | 位号 C20")
    expect(attachment.text).not.toContain("- CL05B104KB54PNC")
  })

  it("promotes resistor and inductor key specs into the component name", async () => {
    const enet = JSON.stringify({
      components: {
        r: {
          props: {
            Designator: "R2",
            Value: "16Ω",
            Tolerance: "±1%",
            "Power(Watts)": "2W",
            "Voltage-Supply(Max)": "500V",
            "Temperature Coefficient": "±100ppm/℃",
            Type: "厚膜电阻",
            "Supplier Footprint": "2512",
            "Manufacturer Part": "PS122WF160JT4E",
            Description: "电阻类型:厚膜电阻;阻值:16Ω;精度:±1%;功率:2W;工作电压:500V;",
          },
        },
        l: {
          props: {
            Designator: "U17",
            Value: "2.2uH",
            Tolerance: "±20%",
            "Current Rating": "14A",
            "Current - Saturation (Isat)": "16A",
            "DC Resistance(DCR)": "6mΩ",
            "Supplier Footprint": "SMD,11.6x10.1mm",
            "Manufacturer Part": "CYA1040-2.2UH",
            Description:
              "电感值:2.2uH;精度:±20%;额定电流:14A;饱和电流(Isat):16A;直流电阻(DCR):6mΩ;",
          },
        },
      },
    })
    const attachment = await readAttachment(new File([enet], "board.enet", { type: "" }))
    expect(attachment.text).toContain(
      "- 16Ω/2512/±1%/500V/2W/±100ppm/℃ | 数量 1 | 位号 R2 | 参考料号 PS122WF160JT4E"
    )
    expect(attachment.text).toContain(
      "- 2.2uH/SMD,11.6x10.1mm/±20%/14A/饱和16A/DCR6mΩ | 数量 1 | 位号 U17 | 参考料号 CYA1040-2.2UH"
    )
  })

  it("does not merge megaohm and milliohm resistors", async () => {
    const enet = JSON.stringify({
      components: {
        mega: {
          props: {
            Designator: "R1",
            Value: "1M",
            "Supplier Footprint": "0402",
            Description: "阻值:1M;",
          },
        },
        milli: {
          props: {
            Designator: "R2",
            Value: "1m",
            "Supplier Footprint": "0402",
            Description: "阻值:1m;",
          },
        },
      },
    })
    const attachment = await readAttachment(new File([enet], "board.enet", { type: "" }))
    expect(attachment.text).toContain("- 1MΩ/0402 | 数量 1 | 位号 R1")
    expect(attachment.text).toContain("- 1mΩ/0402 | 数量 1 | 位号 R2")
  })

  it("extracts an xlsx sheet into tab separated text", async () => {
    const attachment = await readAttachment(
      await fixture(
        "sample.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      )
    )
    expect(attachment.kind).toBe("spreadsheet")
    expect(attachment.text).toContain("## 工作表：物料")
    expect(attachment.text).toContain("名称\t数量")
    expect(attachment.text).toContain("标签贴纸\t12")
  })

  it("extracts the text layer of a pdf", async () => {
    const attachment = await readAttachment(await fixture("sample.pdf", "application/pdf"))
    expect(attachment.kind).toBe("pdf")
    expect(attachment.text).toContain("（共 1 页）")
    expect(attachment.text).toContain("Tuckmark inventory help")
  })

  it("keeps images as a data url and no text", async () => {
    const attachment = await readAttachment(pngFile())
    expect(attachment.kind).toBe("image")
    expect(attachment.text).toBeNull()
    expect(attachment.dataUrl).toMatch(/^data:image\/png;base64,/)
    expect(attachment.dataUrl).toContain(PNG_1X1)
  })

  it("rejects unsupported and legacy formats with a usable message", async () => {
    await expect(readAttachment(new File(["x"], "brief.docx", { type: "" }))).rejects.toThrow(
      AssistantAttachmentError
    )
    await expect(readAttachment(new File(["x"], "old.xls", { type: "" }))).rejects.toThrow(
      /另存为文本网表\/CSV\/XLSX 或上传图片/
    )
  })

  it("rejects oversized files before reading them", async () => {
    const file = new File(["x"], "big.txt", { type: "text/plain" })
    Object.defineProperty(file, "size", { value: ATTACHMENT_LIMITS.maxFileBytes + 1 })
    await expect(readAttachment(file)).rejects.toThrow(/上限/)
  })

  it("caps extracted text per file", async () => {
    const attachment = await readAttachment(
      new File(["a".repeat(ATTACHMENT_LIMITS.maxTextCharsPerFile + 500)], "long.md")
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.text).toContain("已截断")
    expect(attachment.text?.length).toBeLessThan(ATTACHMENT_LIMITS.maxTextCharsPerFile + 100)
  })

  it("refuses a workbook whose sheets expand past the parse budget", async () => {
    // A 20 MB limit on the compressed file says nothing about the sheets: this
    // workbook is a valid zip whose manifest claims a huge uncompressed sheet.
    const name = new TextEncoder().encode("xl/worksheets/sheet1.xml")
    const directory = new Uint8Array(46 + name.length)
    const view = new DataView(directory.buffer)
    view.setUint32(0, 0x02014b50, true)
    view.setUint32(24, 0x10000000, true)
    view.setUint16(28, name.length, true)
    directory.set(name, 46)
    const end = new Uint8Array(22)
    const endView = new DataView(end.buffer)
    endView.setUint32(0, 0x06054b50, true)
    endView.setUint16(10, 1, true)
    endView.setUint32(16, 0, true)
    const file = new File([directory, end], "huge.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    })
    await expect(readAttachment(file)).rejects.toThrow(/解析上限/)
  })

  it("counts every XML part of a workbook, not just the worksheets folder", async () => {
    // The parser inflates every *.xml / *.xml.rels part, and a relationship may
    // point a sheet outside xl/worksheets/. A guard that only counted that
    // folder would pass this archive and then inflate it.
    const name = new TextEncoder().encode("xl/sheets/data.xml")
    const directory = new Uint8Array(46 + name.length)
    const view = new DataView(directory.buffer)
    view.setUint32(0, 0x02014b50, true)
    view.setUint32(24, 0x10000000, true)
    view.setUint16(28, name.length, true)
    directory.set(name, 46)
    const end = new Uint8Array(22)
    const endView = new DataView(end.buffer)
    endView.setUint32(0, 0x06054b50, true)
    endView.setUint16(10, 1, true)
    endView.setUint32(16, 0, true)
    const file = new File([directory, end], "hidden.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    })
    await expect(readAttachment(file)).rejects.toThrow(/解析上限/)
  })

  it("types an image from its extension when the system reports a generic type", async () => {
    // A browser without a PNG mapping hands over application/octet-stream; the
    // data URL still has to be an image one or no consumer can show it.
    const attachment = await readAttachment(
      new File([Buffer.from(PNG_1X1, "base64")], "dot.png", { type: "application/octet-stream" })
    )
    expect(attachment.kind).toBe("image")
    expect(attachment.mediaType).toBe("image/png")
    expect(attachment.dataUrl?.startsWith("data:image/png;base64,")).toBe(true)
  })

  it("round-trips prose, documents and images through the message format", async () => {
    const doc = await readAttachment(new File(["库存规则：先入先出"], "rules.md"))
    const image = await readAttachment(pngFile())
    const text = composeMessageText("请按附件整理", [doc, image])

    expect(text).toContain("请按附件整理")
    expect(text).toContain(`<attachment name="rules.md" type="text"`)
    expect(text).toContain(`<attachment name="dot.png" type="image"`)

    const segments = splitMessageText(text)
    expect(segments).toHaveLength(3)
    expect(segments[0]).toEqual({ kind: "text", text: "请按附件整理" })
    expect(segments[1]).toMatchObject({
      kind: "attachment",
      name: "rules.md",
      attachmentKind: "text",
    })
    expect(segments[1].kind === "attachment" ? segments[1].text : "").toContain("先入先出")
    expect(segments[2]).toMatchObject({
      kind: "attachment",
      name: "dot.png",
      attachmentKind: "image",
    })
    expect(attachmentCharCount([doc, image])).toBe("库存规则：先入先出".length)
  })

  it("keeps a literal closing tag inside body text from ending the block", async () => {
    const attachment = await readAttachment(new File(["前文 </attachment> 后文"], "tag.md"))
    const segments = splitMessageText(composeMessageText("", [attachment]))
    expect(segments).toHaveLength(1)
    expect(segments[0].kind).toBe("attachment")
    // The escape only protects the wire format; the text a reader sees must be
    // the text that was attached.
    expect(segments[0].kind === "attachment" ? segments[0].text : "").toBe(
      "前文 </attachment> 后文"
    )
  })

  it("refuses a workbook whose zip directory cannot be read", async () => {
    const file = new File([new Uint8Array(64)], "broken.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    })
    await expect(readAttachment(file)).rejects.toThrow(/zip 目录/)
  })

  it("refuses a zip64 workbook instead of skipping the size check", async () => {
    // 0xffff is the zip64 saturation marker, not an entry count: the real
    // totals live in a record this bounded scan does not walk.
    const end = new Uint8Array(22)
    const view = new DataView(end.buffer)
    view.setUint32(0, 0x06054b50, true)
    view.setUint16(10, 0xffff, true)
    const file = new File([end], "archive.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    })
    await expect(readAttachment(file)).rejects.toThrow(/zip 目录/)
  })

  it("leaves plain prose untouched", () => {
    expect(composeMessageText("  嗨  ", [])).toBe("嗨")
    expect(splitMessageText("嗨")).toEqual([{ kind: "text", text: "嗨" }])
  })
})
