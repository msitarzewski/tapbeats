import {
  ClampToEdgeWrapping,
  DataArrayTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  RGBAFormat,
} from 'three';

import { bakeModes } from './chladni';

import type { PlacedMode } from './chladni';

/** Plates that can exist at once: six voices, the resting plate, and plates on their way out */
export const SLOTS = 10;
export const MODE_GRID = 96;

/** Every plate's mode shapes on the GPU: one layer per plate, one figure per colour channel */
export class ModeAtlas {
  readonly texture: DataArrayTexture;
  private readonly data: Uint16Array;

  constructor() {
    this.data = new Uint16Array(MODE_GRID * MODE_GRID * 4 * SLOTS);
    this.texture = new DataArrayTexture(this.data, MODE_GRID, MODE_GRID, SLOTS);
    this.texture.format = RGBAFormat;
    this.texture.type = HalfFloatType;
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.wrapS = ClampToEdgeWrapping;
    this.texture.wrapT = ClampToEdgeWrapping;
    this.texture.needsUpdate = true;
  }

  write(slot: number, modes: readonly PlacedMode[]): void {
    const baked = bakeModes(modes, MODE_GRID);
    const offset = slot * baked.length;
    for (let i = 0; i < baked.length; i++) {
      this.data[offset + i] = DataUtils.toHalfFloat(baked[i] ?? 0);
    }
    this.texture.addLayerUpdate(slot);
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
