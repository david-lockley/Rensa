export interface GpuModel {
  predict(pixels: Float32Array): Promise<number>;
  release(): void;
}
export function createGpuModel(bytes: ArrayBuffer, layout: {entries: Record<string, number[]>}): Promise<GpuModel>;
