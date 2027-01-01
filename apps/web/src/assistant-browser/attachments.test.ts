import { readFile } from "node:fs/promises"
import { strToU8, zipSync } from "fflate"
import { describe, expect, it } from "vitest"
import {
  AssistantAttachmentError,
  ATTACHMENT_LIMITS,
  attachmentCharCount,
  attachmentTextLimit,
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

  it("groups passives by part number before value, package, tolerance and voltage", async () => {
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
    expect(attachment.text).toContain(
      "- 100nF/0402/±10%/50V/X7R | 数量 1 | 位号 C1 | 参考料号 CL05B104KB54PNC, C307331"
    )
    expect(attachment.text).toContain(
      "- 100nF/0402/±10%/50V/X7R | 数量 1 | 位号 C11 | 参考料号 GRM155R71H104KE14D, C77020"
    )
    expect(attachment.text).toContain("- 100nF/0402/±10%/10V/X7R | 数量 1 | 位号 C20")
    expect(attachment.text).not.toContain("- CL05B104KB54PNC")
  })

  it("reports malformed EasyEDA components instead of silently dropping them", async () => {
    const enet = JSON.stringify({
      components: {
        a: { props: { Designator: "R1", Value: "10K", FootprintName: "R0402" } },
        b: {},
        c: { props: {} },
      },
    })
    const attachment = await readAttachment(new File([enet], "broken.enet", { type: "" }))
    expect(attachment.text).toContain("- 10kΩ/R0402 | 数量 1 | 位号 R1")
    expect(attachment.text).toContain("未处理：第 2 个器件缺少 props、第 3 个器件缺少型号/值")
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(["第 2 个器件缺少 props", "第 3 个器件缺少型号/值"])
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
    await expect(readAttachment(new File(["x"], "", { type: "constructor" }))).rejects.toThrow(
      AssistantAttachmentError
    )
    await expect(readAttachment(new File(["x"], "", { type: "toString" }))).rejects.toThrow(
      AssistantAttachmentError
    )
  })

  it("accepts extensionless files whose MIME type is allowed", async () => {
    for (const mediaType of [
      "text/yaml",
      "application/yaml",
      "text/x-markdown",
      "application/jsonl",
      "application/x-ndjson",
    ]) {
      const attachment = await readAttachment(new File(["key: value"], "", { type: mediaType }))
      expect(attachment.kind).toBe("text")
      expect(attachment.text).toBe("key: value")
    }
    const bytes = await readFile(new URL("./__fixtures__/sample.xlsx", import.meta.url))
    const spreadsheet = await readAttachment(
      new File([bytes], "", { type: "application/vnd.ms-excel.sheet.macroEnabled.12" })
    )
    expect(spreadsheet.kind).toBe("spreadsheet")
    expect(spreadsheet.text).toContain("标签贴纸")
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
    expect(attachment.text?.length).toBeLessThanOrEqual(ATTACHMENT_LIMITS.maxTextCharsPerFile)
  })

  it("rejects a workbook whose forged sizes hide a huge deflated part", async () => {
    // A tiny deflate stream can expand far past the budget. The directory and
    // local header both claim a 100-byte XML part, so a metadata-only guard
    // would pass while fflate keeps decoding the whole stream.
    const xml = `<worksheet>${"a".repeat(9_000_000)}</worksheet>`
    const bytes = zipSync({ "xl/worksheets/sheet1.xml": strToU8(xml) }, { level: 9 })
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let endOfDirectory = bytes.length - 22
    while (endOfDirectory >= 0 && view.getUint32(endOfDirectory, true) !== 0x06054b50) {
      endOfDirectory -= 1
    }
    expect(endOfDirectory).toBeGreaterThanOrEqual(0)
    const directoryOffset = view.getUint32(endOfDirectory + 16, true)
    expect(view.getUint32(directoryOffset, true)).toBe(0x02014b50)
    const localOffset = view.getUint32(directoryOffset + 42, true)
    expect(view.getUint32(localOffset, true)).toBe(0x04034b50)
    view.setUint32(directoryOffset + 24, 100, true)
    view.setUint32(localOffset + 22, 100, true)
    const file = new File([bytes], "forged-sizes.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    })
    await expect(readAttachment(file)).rejects.toThrow(/解析上限/)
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
    endView.setUint16(8, 1, true)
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
    endView.setUint16(8, 1, true)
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

  it("refuses a forged EOCD comment that hides the real directory", async () => {
    const name = new TextEncoder().encode("xl/worksheets/sheet1.xml")
    const entry = new Uint8Array(46 + name.length)
    const entryView = new DataView(entry.buffer)
    entryView.setUint32(0, 0x02014b50, true)
    entryView.setUint32(20, 32, true)
    entryView.setUint32(24, 0x10000000, true)
    entryView.setUint16(28, name.length, true)
    entry.set(name, 46)
    const realEnd = new Uint8Array(22)
    const realView = new DataView(realEnd.buffer)
    realView.setUint32(0, 0x06054b50, true)
    realView.setUint16(8, 1, true)
    realView.setUint16(10, 1, true)
    realView.setUint32(12, entry.length, true)
    realView.setUint32(16, 44, true)
    const fakeEnd = new Uint8Array(22)
    const fakeView = new DataView(fakeEnd.buffer)
    fakeView.setUint32(0, 0x06054b50, true)
    fakeView.setUint16(20, 22 + realEnd.length + entry.length, true)
    const file = new File([fakeEnd, realEnd, entry], "forged.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    })
    await expect(readAttachment(file)).rejects.toThrow(/解析上限/)
  })

  it("rejects an EOCD whose entry counts disagree with each other", async () => {
    const name = new TextEncoder().encode("xl/worksheets/sheet1.xml")
    const directory = new Uint8Array(46 + name.length)
    const entryView = new DataView(directory.buffer)
    entryView.setUint32(0, 0x02014b50, true)
    entryView.setUint32(20, 32, true)
    entryView.setUint32(24, 0x10000000, true)
    entryView.setUint16(28, name.length, true)
    directory.set(name, 46)
    const end = new Uint8Array(22)
    const endView = new DataView(end.buffer)
    endView.setUint32(0, 0x06054b50, true)
    endView.setUint16(8, 1, true)
    endView.setUint16(10, 0, true)
    endView.setUint32(12, directory.length, true)
    endView.setUint32(16, 0, true)
    const file = new File([directory, end], "mismatch.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    })
    await expect(readAttachment(file)).rejects.toThrow(/zip 目录/)
  })

  it("reports unprocessed spreadsheet rows and sheets when truncated", async () => {
    const longText = "x".repeat(1200)
    const rows = Array.from(
      { length: 200 },
      (_, index) => `<row r="${index + 1}"><c r="A${index + 1}" t="s"><v>0</v></c></row>`
    ).join("")
    const secondRows =
      '<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>0</v></c></row>'
    const xlsx = zipSync({
      "[Content_Types].xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'
      ),
      "_rels/.rels": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
      ),
      "xl/workbook.xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="物料" sheetId="1" r:id="rId1"/><sheet name="备用" sheetId="2" r:id="rId2"/></sheets></workbook>'
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'
      ),
      "xl/sharedStrings.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><t>${longText}</t></si></sst>`
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`
      ),
      "xl/worksheets/sheet2.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${secondRows}</sheetData></worksheet>`
      ),
    })
    const attachment = await readAttachment(
      new File([xlsx], "large.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(
      expect.arrayContaining([expect.stringContaining("工作表“物料”第"), "工作表“备用”第 1-2 行"])
    )
  })

  it("reports unprocessed rows against the marker-adjusted spreadsheet cap", async () => {
    const longText = "x".repeat(199_980)
    const shortText = "y".repeat(20)
    const xlsx = zipSync({
      "[Content_Types].xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'
      ),
      "_rels/.rels": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
      ),
      "xl/workbook.xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="物料" sheetId="1" r:id="rId1"/></sheets></workbook>'
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'
      ),
      "xl/sharedStrings.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2"><si><t>${longText}</t></si><si><t>${shortText}</t></si></sst>`
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>'
      ),
    })
    const attachment = await readAttachment(
      new File([xlsx], "marker-cap.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    )
    expect(attachment.truncated).toBe(true)
    expect(attachment.unprocessed).toEqual(["工作表“物料”第 1 行尾部", "工作表“物料”第 2-2 行"])
    expect(attachment.text?.length).toBeLessThanOrEqual(200_000)
    expect(composeMessageText("", [attachment])).toContain(
      "未处理：工作表“物料”第 1 行尾部、工作表“物料”第 2-2 行"
    )
    const second = await readAttachment(
      new File([xlsx], "marker-cap-2.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    )
    expect(() => composeMessageText("", [attachment, second])).not.toThrow()
  })

  it("aborts oversized EasyEDA netlists at component, group and character budgets", async () => {
    const manyComponents = Object.fromEntries(
      Array.from({ length: 2001 }, (_, index) => [
        `c${index}`,
        {
          props: {
            Designator: `R${index + 1}`,
            Value: "10k",
            FootprintName: "0402",
            Description: "电阻",
          },
        },
      ])
    )
    await expect(
      readAttachment(
        new File([JSON.stringify({ components: manyComponents })], "many.enet", { type: "" })
      )
    ).rejects.toMatchObject({
      code: "netlist-limit",
      message: expect.stringContaining("2000"),
    })

    const manyGroups = Object.fromEntries(
      Array.from({ length: 1001 }, (_, index) => [
        `c${index}`,
        {
          props: {
            Designator: `R${index + 1}`,
            Value: `v${index}`,
            FootprintName: "0402",
            Description: "电阻",
          },
        },
      ])
    )
    await expect(
      readAttachment(
        new File([JSON.stringify({ components: manyGroups })], "groups.enet", { type: "" })
      )
    ).rejects.toMatchObject({
      code: "netlist-limit",
      message: expect.stringContaining("1000"),
    })

    const longValues = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [
        `c${index}`,
        {
          props: {
            Designator: `R${index + 1}`,
            Value: `${index}-${"x".repeat(3000)}`,
            FootprintName: "0402",
            Description: "电阻",
          },
        },
      ])
    )
    await expect(
      readAttachment(
        new File([JSON.stringify({ components: longValues })], "long.enet", { type: "" })
      )
    ).rejects.toMatchObject({
      code: "netlist-limit",
      message: expect.stringContaining("200000"),
    })
  })

  it("classifies netlist limit errors and shares the type-aware total limit", async () => {
    const text = "R1 10k 0603\n".repeat(20_000)
    await expect(
      readAttachment(new File([text], "board.net", { type: "text/plain" }))
    ).rejects.toMatchObject({
      name: "AssistantAttachmentError",
      code: "netlist-limit",
      message: expect.stringMatching(/240000.*200000/),
    })
    const netlistAttachment = await readAttachment(
      new File(["R1 10k 0603"], "board.net", { type: "" })
    )
    const ordinary = await readAttachment(
      new File(["# 备注"], "note.md", { type: "text/markdown" })
    )
    expect(attachmentTextLimit([ordinary])).toBe(ATTACHMENT_LIMITS.maxTextCharsTotal)
    expect(attachmentTextLimit([ordinary, netlistAttachment])).toBe(
      ATTACHMENT_LIMITS.maxNetlistCharsTotal
    )
    const overNetlist = [1, 2, 3].map((index) => ({
      ...netlistAttachment,
      id: `netlist-${index}`,
      name: `board-${index}.net`,
      text: "x".repeat(150_000),
    }))
    expect(() => composeMessageText("", overNetlist)).toThrow(/450000.*400000/)
    let caught: unknown
    try {
      composeMessageText("", overNetlist)
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: "netlist-limit" })
    const overOrdinary = [1, 2, 3, 4].map((index) => ({
      ...ordinary,
      id: `note-${index}`,
      name: `note-${index}.md`,
      text: "x".repeat(40_000),
    }))
    expect(() => composeMessageText("", overOrdinary)).toThrow(/160000.*120000/)
    try {
      composeMessageText("", overOrdinary)
    } catch (error) {
      expect(error).not.toMatchObject({ code: "netlist-limit" })
    }
  })

  it("leaves plain prose untouched", () => {
    expect(composeMessageText("  嗨  ", [])).toBe("嗨")
    expect(splitMessageText("嗨")).toEqual([{ kind: "text", text: "嗨" }])
  })
})
