import {
  Color,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';

import type { BandPart } from '@/types/resonance';

import { rodGeometry } from './bodies';
import { PLINTH_HEIGHT } from './Plinth';

import type { StageTheme } from './theme';

const LOWEST = 33;
const COUNT = 52;
const ARC = 1.12;

const PART_WARMTH: Record<BandPart, number> = { bass: 1, chords: 0.45, lead: 0.12 };

/**
 * The band: a waterphone-like fan of brass rods behind the plinth, one per semitone, low notes on
 * the left. True: a clamped rod's pitch goes as 1/length², so each rod is as long as its note
 * needs relative to its neighbours. The rods stay sunk in the floor until the band plays.
 */
export class Rods {
  readonly mesh: InstancedMesh;
  /** 0 hidden .. 1 raised */
  rise = 0;
  private readonly glow: InstancedBufferAttribute;
  private readonly glowData = new Float32Array(COUNT * 3);
  private readonly hold = new Float32Array(COUNT);
  private readonly uTime = { value: 0 };
  private readonly uAccent = { value: new Color() };
  private readonly uNote = { value: new Color() };
  private readonly uCalm: { value: number };
  private quiet = Infinity;
  private lit = false;
  private readonly matrix = new Matrix4();
  private readonly spot = new Vector3();
  private readonly size = new Vector3();
  private readonly still = new Quaternion();

  constructor(calm: boolean) {
    this.uCalm = { value: calm ? 1 : 0 };
    const material = new MeshStandardMaterial({
      color: '#c9974a',
      metalness: 0.8,
      roughness: 0.36,
    });
    this.mesh = new InstancedMesh(rodGeometry(), material, COUNT);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    // x: strength, y: warmth (part), z: phase start
    this.glow = new InstancedBufferAttribute(this.glowData, 3);
    this.glow.setUsage(DynamicDrawUsage);
    this.mesh.geometry.setAttribute('aGlow', this.glow);
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, {
        uTime: this.uTime,
        uAccent: this.uAccent,
        uNote: this.uNote,
        uCalm: this.uCalm,
      });
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute vec3 aGlow;
          uniform float uTime, uCalm;
          varying vec2 vRod;
          varying float vWarm;`,
        )
        .replace(
          '#include <project_vertex>',
          `vRod = vec2(aGlow.x, position.y);
          vWarm = aGlow.y;
          // First bending mode of a clamped rod, swaying at a visible rate
          float sway = position.y * position.y * aGlow.x * sin((uTime - aGlow.z) * 46.0) * (1.0 - uCalm);
          transformed.x += sway * 0.07 / max(0.004, length(instanceMatrix[0].xyz));
          #include <project_vertex>`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vRod;\nvarying float vWarm;\nuniform vec3 uAccent, uNote;',
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          totalEmissiveRadiance += mix(uNote, uAccent, vWarm) * vRod.x * (0.22 + 1.1 * pow(vRod.y, 3.0));`,
        );
    };
  }

  setTheme(theme: StageTheme): void {
    this.uAccent.value.set(theme.accent);
    this.uNote.value.set(theme.note);
  }

  play(part: BandPart, midi: number, velocity: number, seconds: number): void {
    let index = Math.round(midi) - LOWEST;
    // Notes beyond the fan sound on the rod an octave nearer
    while (index < 0) index += 12;
    while (index >= COUNT) index -= 12;
    const at = index * 3;
    this.glowData[at] = Math.max(this.glowData[at] ?? 0, 0.35 + 0.65 * Math.min(1, velocity));
    this.glowData[at + 1] = PART_WARMTH[part];
    this.glowData[at + 2] = this.uTime.value;
    this.hold[index] = Math.max(0.12, seconds);
    this.lit = true;
    this.quiet = 0;
  }

  /** Keeps the fan up between sparse notes; false lets it sink straight away */
  update(dt: number, rx: number, rz: number): void {
    // Keep the shader clock small enough for float precision
    this.uTime.value = (this.uTime.value + dt) % 512;
    this.quiet += dt;
    const goal = this.quiet < 8 ? 1 : 0;
    this.rise += (goal - this.rise) * (1 - Math.exp(-dt * 3.2));
    if (Math.abs(goal - this.rise) < 0.002) this.rise = goal;
    this.mesh.visible = this.rise > 0.002;
    if (!this.mesh.visible) return;
    if (this.lit) {
      this.lit = false;
      for (let i = 0; i < COUNT; i++) {
        const level = this.glowData[i * 3] ?? 0;
        if (level <= 0.002) {
          this.glowData[i * 3] = 0;
          continue;
        }
        const hold = Math.max(0, (this.hold[i] ?? 0) - dt);
        this.hold[i] = hold;
        this.glowData[i * 3] = level * Math.exp(-dt / (hold > 0 ? 1.2 : 0.16));
        this.lit = true;
      }
      this.glow.needsUpdate = true;
    }
    this.place(rx, rz);
  }

  private lastRx = 0;
  private lastRz = 0;
  private lastRise = -1;

  private place(rx: number, rz: number): void {
    if (this.lastRx === rx && this.lastRz === rz && this.lastRise === this.rise) return;
    this.lastRx = rx;
    this.lastRz = rz;
    this.lastRise = this.rise;
    const scale = Math.sqrt(rx * rz) / 3;
    for (let i = 0; i < COUNT; i++) {
      const a = (i / (COUNT - 1) - 0.5) * 2 * ARC;
      const length = Math.pow(2, -i / 24) * 1.15 * scale + PLINTH_HEIGHT;
      this.spot.set(
        Math.sin(a) * rx * 1.045,
        -PLINTH_HEIGHT - (1 - this.rise) * (length + 0.05),
        -Math.cos(a) * rz * 1.045,
      );
      const r = (0.0165 - 0.0075 * (i / COUNT)) * scale;
      this.size.set(r, length, r);
      this.matrix.compose(this.spot, this.still, this.size);
      this.mesh.setMatrixAt(i, this.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Highest point of the raised fan above the plinth */
  height(rx: number, rz: number): number {
    return 1.15 * (Math.sqrt(rx * rz) / 3) * this.rise;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    if (this.mesh.material instanceof MeshStandardMaterial) this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
