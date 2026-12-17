import { logPrintStage } from "./logging/helpers.js"
import { diagnostics } from "./logging/index.js"
import type { ArtifactPackets } from "./types.js"

export type BrowserPrinterSession = {
  deviceId: string
  name: string
}

export type BrowserPrintArtifact = {
  id: string
  packets: ArtifactPackets
}

export type BrowserPrintResult = {
  artifactId: string
  printer: BrowserPrinterSession
  statusCode: number
  printable?: number
  message: string
  packetCount?: number
  totalBytes?: number
}

export type BrowserPrintErrorCode =
  | "cancelled"
  | "permission_denied"
  | "device_not_found"
  | "service_not_found"
  | "char_not_found"
  | "write_failed"
  | "unsupported"

export type BrowserPrintError = Error & { code: BrowserPrintErrorCode }

const PRINTER_SERVICE_UUID = "49535343-fe7d-4ae5-8fa9-9fafd205e455"
const PRINTER_WRITE_CHARACTERISTIC_UUID = "49535343-8841-43f4-a8d4-ecbe34729bb3"
const WRITE_DELAY_MS = 5

let selectedPrinter: BrowserPrinterSession | null = null
let connectedDevice: BluetoothDevice | undefined
let connectedCharacteristic: BluetoothRemoteGATTCharacteristic | undefined

function createPrintError(code: BrowserPrintErrorCode, message: string): BrowserPrintError {
  const error = new Error(message) as BrowserPrintError
  error.code = code
  return error
}

function isBluetoothChooserCancelled(error: unknown): boolean {
  const name = error instanceof Error ? error.name.toLowerCase() : ""
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return (
    (name === "notfounderror" && message.includes("requestdevice")) ||
    ((message.includes("user cancelled") || message.includes("user canceled")) &&
      message.includes("requestdevice"))
  )
}

function ensureBrowserEnvironment(): void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("当前环境不是浏览器，无法直接连接蓝牙打印机。")
  }

  if (!isBrowserPrintSupported()) {
    throw createPrintError(
      "unsupported",
      "当前浏览器不支持 Web Bluetooth。请使用 Chrome 桌面版并在 localhost/HTTPS 下访问。"
    )
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function detachDevice(device: BluetoothDevice | undefined, waitForDisconnectEvent = false): void {
  if (!device) {
    return
  }
  if (device.gatt?.connected) {
    device.gatt.disconnect()
    if (waitForDisconnectEvent) {
      return
    }
  }
  device.removeEventListener("gattserverdisconnected", handleDisconnected)
}

const handleDisconnected = () => {
  detachDevice(connectedDevice)
  connectedDevice = undefined
  connectedCharacteristic = undefined
}

function describeDevice(device: BluetoothDevice): BrowserPrinterSession {
  return {
    deviceId: device.id,
    name: device.name ?? device.id,
  }
}

function rememberConnectedPrinter(
  device: BluetoothDevice,
  characteristic: BluetoothRemoteGATTCharacteristic
): BrowserPrinterSession {
  connectedDevice = device
  connectedCharacteristic = characteristic
  selectedPrinter = describeDevice(device)
  return selectedPrinter
}

async function connectGrantedPrinterDevice(
  device: BluetoothDevice
): Promise<BrowserPrinterSession> {
  if (connectedDevice && connectedDevice.id !== device.id) {
    detachDevice(connectedDevice)
    connectedDevice = undefined
    connectedCharacteristic = undefined
  }

  device.removeEventListener("gattserverdisconnected", handleDisconnected)
  device.addEventListener("gattserverdisconnected", handleDisconnected)

  try {
    const server = device.gatt?.connected ? device.gatt : await device.gatt?.connect()
    if (!server) {
      throw createPrintError("device_not_found", "设备未建立 GATT 连接。请重试。")
    }

    const service = await server.getPrimaryService(PRINTER_SERVICE_UUID).catch(() => undefined)
    if (!service) {
      throw createPrintError("service_not_found", `未找到目标服务 UUID: ${PRINTER_SERVICE_UUID}`)
    }

    const characteristic = await service
      .getCharacteristic(PRINTER_WRITE_CHARACTERISTIC_UUID)
      .catch(() => undefined)
    if (!characteristic) {
      throw createPrintError(
        "char_not_found",
        `未找到写入特征 UUID: ${PRINTER_WRITE_CHARACTERISTIC_UUID}`
      )
    }

    return rememberConnectedPrinter(device, characteristic)
  } catch (error) {
    detachDevice(device)
    if (connectedDevice?.id === device.id) {
      connectedDevice = undefined
      connectedCharacteristic = undefined
    }
    throw error
  }
}

async function reconnectGrantedPrinter(
  targetDeviceId?: string
): Promise<BrowserPrinterSession | null> {
  const getDevices = navigator.bluetooth.getDevices
  if (typeof getDevices !== "function") {
    return null
  }

  const grantedDevices = await getDevices.call(navigator.bluetooth)
  if (grantedDevices.length === 0) {
    return null
  }

  const orderedDevices = targetDeviceId
    ? [
        ...grantedDevices.filter((device) => device.id === targetDeviceId),
        ...grantedDevices.filter((device) => device.id !== targetDeviceId),
      ]
    : grantedDevices

  for (const device of orderedDevices) {
    try {
      return await connectGrantedPrinterDevice(device)
    } catch {
      // Try the next granted device.
    }
  }

  return null
}

function decodePacket(packet: string, index: number): Uint8Array {
  try {
    const binary = window.atob(packet)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  } catch (error) {
    throw new Error(
      `协议包 base64 解码失败（packet ${index + 1}）：${error instanceof Error ? error.message : String(error)}`
    )
  }
}

async function ensureConnectedPrinter(session: BrowserPrinterSession): Promise<{
  device: BluetoothDevice
  characteristic: BluetoothRemoteGATTCharacteristic
}> {
  if (
    connectedDevice?.gatt?.connected &&
    connectedCharacteristic &&
    connectedDevice.id === session.deviceId
  ) {
    return {
      device: connectedDevice,
      characteristic: connectedCharacteristic,
    }
  }

  const restored = await reconnectGrantedPrinter(session.deviceId)
  if (
    restored &&
    connectedDevice?.gatt?.connected &&
    connectedCharacteristic &&
    restored.deviceId === session.deviceId
  ) {
    return {
      device: connectedDevice,
      characteristic: connectedCharacteristic,
    }
  }

  throw createPrintError("device_not_found", "浏览器打印机会话已失效，请重新连接。")
}

export function isBrowserPrintSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.bluetooth !== "undefined"
}

export function getSelectedBrowserPrinter(): BrowserPrinterSession | null {
  return selectedPrinter
}

export async function restoreBrowserPrinter(): Promise<BrowserPrinterSession | null> {
  ensureBrowserEnvironment()

  if (connectedCharacteristic && connectedDevice?.gatt?.connected) {
    const printer = describeDevice(connectedDevice)
    selectedPrinter = printer
    return printer
  }

  selectedPrinter = null
  return reconnectGrantedPrinter()
}

export async function connectBrowserPrinter(): Promise<BrowserPrinterSession> {
  ensureBrowserEnvironment()

  if (connectedCharacteristic && connectedDevice?.gatt?.connected) {
    const printer = describeDevice(connectedDevice)
    selectedPrinter = printer
    return printer
  }

  let device: BluetoothDevice
  try {
    device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [PRINTER_SERVICE_UUID],
    })
  } catch (error) {
    if (isBluetoothChooserCancelled(error)) {
      throw createPrintError("cancelled", "已取消选择蓝牙打印机。")
    }
    throw createPrintError(
      "permission_denied",
      `蓝牙权限被拒绝：${error instanceof Error ? error.message : String(error)}`
    )
  }

  try {
    return await connectGrantedPrinterDevice(device)
  } catch (error) {
    if (error instanceof Error) {
      throw error
    }
    throw createPrintError("device_not_found", String(error))
  }
}

export async function printPreviewArtifact(
  session: BrowserPrinterSession,
  artifact: BrowserPrintArtifact
): Promise<BrowserPrintResult> {
  const printerId = session.deviceId
  const printerName = session.name
  const artifactId = artifact.packets.artifactId
  logPrintStage(diagnostics, {
    path: "browser-direct",
    stage: "submit",
    result: "ok",
    printerId,
    printerName,
    artifactId,
  })
  try {
    const result = await writeBrowserPrintPackets(session, artifact)
    logPrintStage(diagnostics, {
      path: "browser-direct",
      stage: "result",
      result: "ok",
      printerId,
      printerName,
      artifactId,
    })
    return result
  } catch (error) {
    logPrintStage(diagnostics, {
      path: "browser-direct",
      stage: "result",
      result: "failed",
      printerId,
      printerName,
      artifactId,
      errorCode: readBrowserPrintErrorCode(error),
    })
    throw error
  }
}

function readBrowserPrintErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code
    return typeof code === "string" ? code : null
  }
  return null
}

async function writeBrowserPrintPackets(
  session: BrowserPrinterSession,
  artifact: BrowserPrintArtifact
): Promise<BrowserPrintResult> {
  ensureBrowserEnvironment()

  const { characteristic } = await ensureConnectedPrinter(session)

  for (const [index, packet] of artifact.packets.packets.entries()) {
    const bytes = decodePacket(packet, index)
    const payload = bytes as unknown as BufferSource
    try {
      if (typeof characteristic.writeValueWithoutResponse === "function") {
        await characteristic.writeValueWithoutResponse(payload)
      } else if (typeof characteristic.writeValueWithResponse === "function") {
        await characteristic.writeValueWithResponse(payload)
      } else {
        await characteristic.writeValue(payload)
      }
    } catch (error) {
      throw createPrintError(
        "write_failed",
        `写入 BLE 数据失败（packet ${index + 1}/${artifact.packets.packetCount}，${bytes.byteLength} bytes）：${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }

    if (WRITE_DELAY_MS > 0) {
      await sleep(WRITE_DELAY_MS)
    }
  }

  return {
    artifactId: artifact.packets.artifactId,
    printer: session,
    statusCode: 0,
    printable: 0,
    message: "浏览器蓝牙打印已提交。",
    packetCount: artifact.packets.packetCount,
    totalBytes: artifact.packets.totalBytes,
  }
}
