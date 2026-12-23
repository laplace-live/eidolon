import { WebGPURenderer } from "three/webgpu";
import { vi } from "vitest";

/**
 * Stands in for the GPU under WebGPURenderer until `vi.restoreAllMocks()`: it starts on
 * `backend()`, draws nothing and reads an opaque pixel back.
 */
export function stubRenderer(backend: () => object = () => ({})) {
  const proto = WebGPURenderer.prototype;
  let target: unknown = null;
  vi.spyOn(proto, "init").mockImplementation(async function (this: WebGPURenderer) {
    Object.assign(this as unknown as Record<string, unknown>, {
      _initialized: true,
      backend: backend(),
    });
    return this;
  });
  vi.spyOn(proto, "setClearColor").mockImplementation(() => {});
  vi.spyOn(proto, "setSize").mockImplementation(() => {});
  vi.spyOn(proto, "getRenderTarget").mockImplementation(() => target as never);
  vi.spyOn(proto, "setRenderTarget").mockImplementation((next) => {
    target = next;
  });
  vi.spyOn(proto, "clear").mockImplementation(() => {});
  vi.spyOn(proto, "dispose").mockImplementation(async () => {});
  return {
    compile: vi.spyOn(proto, "compileAsync").mockResolvedValue({} as never),
    render: vi.spyOn(proto, "render").mockImplementation(() => {}),
    readPixels: vi
      .spyOn(proto, "readRenderTargetPixelsAsync")
      .mockResolvedValue(new Uint8Array([0, 0, 0, 255])),
    /** Where the next draw goes: null is the canvas. */
    get target() {
      return target;
    },
  };
}
