export function synthidInput(blob: Blob): Promise<Float32Array>;
export function pairedInputFromRgb(rgb: Uint8Array, width: number, height: number): Float32Array;
export function pairedInput(blob: Blob): Promise<Float32Array>;
export function overviewInput(blob: Blob, side: number): Promise<Float32Array>;
