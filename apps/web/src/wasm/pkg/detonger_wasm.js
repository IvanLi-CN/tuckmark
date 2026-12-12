// Fallback detonger-wasm entry point for a checkout without the detonger
// submodule. `scripts/build-detonger-wasm.mjs` overwrites this file with the
// real wasm-pack output before every dev/build/test command. Types live in the
// sibling `detonger_wasm.d.ts`.

export function initSync(_bytes) {}

export default async function init() {
  return undefined
}

export function encodePngJobMessages(pngBytes, _options) {
  const bytes = pngBytes instanceof Uint8Array ? pngBytes : new Uint8Array(pngBytes)
  const chunkSize = 512
  const packets = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    packets.push(bytes.slice(offset, offset + chunkSize))
  }
  if (packets.length === 0) {
    packets.push(new Uint8Array())
  }
  return packets
}
