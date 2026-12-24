import {
  CircleGeometry,
  Color,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  SphereGeometry,
  Vector2,
  Vector3,
  Vector4,
} from 'three';

import type { Loop } from '@/types/resonance';

import { pinGeometry } from './bodies';
import { SLOTS } from './ModeAtlas';

import type { StageTheme } from './theme';
import type { Object3D } from 'three';

export const PLINTH_HEIGHT = 0.3;
/** Share of the plinth's radius kept for the plates; the loop track runs outside it */
export const INNER_WITH_LOOP = 0.775;
export const INNER_ALONE = 0.87;
const LANE_FIRST = 0.835;
const LANE_LAST = 0.925;
const BEAD_TRACK = 0.962;
const MAX_PINS = 256;

export interface PinStyle {
  readonly lane: number;
  readonly color: Color;
  readonly metal: number;
}

const laneAt = (lane: number, lanes: number): number =>
  lanes < 2
    ? (LANE_FIRST + LANE_LAST) / 2
    : LANE_FIRST + ((LANE_LAST - LANE_FIRST) * lane) / (lanes - 1);

/**
 * The stone plinth with the loop turned into it like a record: one groove per voice, a pin for
 * every hit at the angle where it was really played, tick marks for the grid it was aimed at,
 * and a bead that rolls round once per loop. Twelve o'clock (far side) is the downbeat.
 */
export class Plinth {
  readonly objects: readonly Object3D[];
  /** x, z, radius, presence of each plate: contact shade and hit light on the stone */
  readonly plates: Vector4[] = [];
  readonly heats = new Array<number>(SLOTS).fill(0);

  private readonly deck: Mesh<LatheGeometry, MeshStandardMaterial>;
  private readonly floor: Mesh<CircleGeometry, MeshStandardMaterial>;
  private readonly pins: InstancedMesh;
  private readonly bead: Mesh<SphereGeometry, MeshStandardMaterial>;
  private readonly turns: InstancedBufferAttribute;
  private readonly metals: InstancedBufferAttribute;
  private readonly uTurn = { value: 0 };
  private readonly uBeats = { value: 4 };
  private readonly uSwing = { value: 0.5 };
  private readonly uLanes = { value: 1 };
  private readonly uTrack = { value: 0 };
  private readonly uPlay = { value: 0 };
  private readonly uLevel = { value: 0 };
  private readonly uAccent = { value: new Color() };
  private readonly uEngrave = { value: 0.5 };
  private readonly uInk = { value: 0 };
  private readonly uMottle = { value: 1 };
  private readonly uContact = { value: 0.75 };
  private readonly uRadius = { value: new Vector2(1, 1) };
  private loop: Loop | null = null;
  private styles: ReadonlyMap<number, PinStyle> = new Map();
  private tightness = 0;
  private shownTightness = 0;
  private pinsDirty = true;
  private pinCount = 0;
  private readonly matrix = new Matrix4();
  private readonly spot = new Vector3();
  private readonly size = new Vector3();
  private readonly still = new Quaternion();
  private readonly color = new Color();

  constructor() {
    for (let i = 0; i < SLOTS; i++) this.plates.push(new Vector4(0, 0, 1, 0));

    const h = PLINTH_HEIGHT;
    const profile: Vector2[] = [new Vector2(0.9, -h), new Vector2(0.985, -h)];
    profile.push(new Vector2(1, -h + 0.02), new Vector2(1, -0.022));
    for (let i = 1; i <= 4; i++) {
      const a = (i / 4) * (Math.PI / 2);
      profile.push(new Vector2(0.993 + 0.007 * Math.cos(a), -0.022 + 0.022 * Math.sin(a)));
    }
    profile.push(new Vector2(0.5, 0), new Vector2(0.0001, 0));
    this.deck = new Mesh(
      new LatheGeometry(profile, 160),
      new MeshStandardMaterial({ roughness: 0.62, metalness: 0, dithering: true }),
    );
    this.deck.receiveShadow = true;
    this.deck.castShadow = true;
    this.engrave(this.deck.material);

    this.floor = new Mesh(
      new CircleGeometry(1, 64).rotateX(-Math.PI / 2),
      new MeshStandardMaterial({
        roughness: 0.9,
        dithering: true,
        transparent: true,
        envMapIntensity: 0.35,
      }),
    );
    this.floor.scale.setScalar(26);
    this.floor.position.y = -h;
    this.floor.receiveShadow = true;
    this.floor.renderOrder = -1;
    this.fadeFloor(this.floor.material);

    const pinMaterial = new MeshStandardMaterial({ roughness: 0.34, metalness: 1 });
    this.pins = new InstancedMesh(pinGeometry(), pinMaterial, MAX_PINS);
    this.pins.instanceMatrix.setUsage(DynamicDrawUsage);
    this.pins.count = 0;
    this.pins.castShadow = true;
    this.pins.frustumCulled = false;
    this.pins.setColorAt(0, this.color);
    this.turns = new InstancedBufferAttribute(new Float32Array(MAX_PINS), 1);
    this.metals = new InstancedBufferAttribute(new Float32Array(MAX_PINS), 1);
    this.pins.geometry.setAttribute('aTurn', this.turns);
    this.pins.geometry.setAttribute('aMetal', this.metals);
    this.lightPins(pinMaterial);

    this.bead = new Mesh(
      new SphereGeometry(1, 24, 16),
      new MeshStandardMaterial({ roughness: 0.25, metalness: 0.1 }),
    );
    this.bead.castShadow = false;
    this.bead.visible = false;
    this.objects = [this.floor, this.deck, this.pins, this.bead];
  }

  private engrave(material: MeshStandardMaterial): void {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, {
        uTurn: this.uTurn,
        uBeats: this.uBeats,
        uSwing: this.uSwing,
        uLanes: this.uLanes,
        uTrack: this.uTrack,
        uPlay: this.uPlay,
        uLevel: this.uLevel,
        uAccent: this.uAccent,
        uInk: this.uInk,
        uMottle: this.uMottle,
        uEngrave: this.uEngrave,
        uRadius: this.uRadius,
        uPlates: { value: this.plates },
        uHeats: { value: this.heats },
      });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vUnit;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvUnit = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vUnit;
          uniform float uTurn, uBeats, uSwing, uLanes, uTrack, uPlay, uLevel, uEngrave;
          uniform vec3 uAccent;
          uniform vec2 uRadius;
          uniform vec4 uPlates[${String(SLOTS)}];
          uniform float uHeats[${String(SLOTS)}];
          float grit(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            vec4 h = fract(sin(vec4(dot(i, vec2(127.1, 311.7)), dot(i + vec2(1, 0), vec2(127.1, 311.7)),
              dot(i + vec2(0, 1), vec2(127.1, 311.7)), dot(i + 1.0, vec2(127.1, 311.7)))) * 43758.5453);
            return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
          }
          // 1 on a line of half width w at distance d, one pixel of feather
          float inked(float d, float w, float px) { return 1.0 - smoothstep(w - px * 0.5, w + px * 0.5, abs(d)); }
          float glow = 0.0;
          uniform float uInk;
          uniform float uMottle;`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float top = smoothstep(-0.004, -0.0005, vUnit.y);
          vec2 world = vUnit.xz * uRadius;
          vec2 side = vec2(atan(vUnit.x, vUnit.z) * 4.0, vUnit.y * 1.5) + 40.0;
          vec2 at_ = mix(side, world, step(-0.02, vUnit.y));
          // Honed basalt: slow clouding, fine salt-and-pepper crystal
          float cloud = grit(at_ * 1.3) * 0.6 + grit(at_ * 5.0) * 0.4;
          float crystal = grit(at_ * 46.0) * 0.5 + grit(at_ * 97.0) * 0.5;
          float stone = 0.55 * cloud + 0.45 * crystal;
          diffuseColor.rgb *= mix(1.0, 0.72 + 0.34 * cloud + 0.34 * crystal * crystal, uMottle);
          diffuseColor.rgb += 0.05 * smoothstep(0.80, 0.95, crystal);
          float rho = length(vUnit.xz);
          float px = fwidth(rho) + 1e-5;
          float turn = fract(atan(vUnit.x, -vUnit.z) / 6.2831853 + 1.0);
          float carve = 0.0;
          float lip = 0.0;
          for (float i = 0.0; i < 8.0; i++) {
            if (i >= uLanes) break;
            float at = uLanes < 1.5 ? ${((LANE_FIRST + LANE_LAST) / 2).toFixed(4)}
              : mix(${LANE_FIRST.toFixed(4)}, ${LANE_LAST.toFixed(4)}, i / (uLanes - 1.0));
            carve = max(carve, inked(rho - at, 0.0016, px));
            lip = max(lip, inked(rho - at - 0.0026, 0.0009, px));
          }
          carve = max(carve, inked(rho - ${BEAD_TRACK.toFixed(4)}, 0.0055, px) * 0.8);
          lip = max(lip, inked(rho - ${(BEAD_TRACK + 0.0068).toFixed(4)}, 0.0010, px));
          // Grid: beats long, eighths (at the measured swing) short
          float beat = turn * uBeats;
          float around = 6.2831853 * rho / uBeats;
          float toBeat = (fract(beat + 0.5) - 0.5) * around;
          float toOff = (fract(beat) - uSwing) * around;
          float inRing = step(rho, 0.815);
          float tick = inked(toBeat, 0.0017, px) * step(0.795, rho) * inRing;
          tick = max(tick, inked(toOff, 0.0011, px) * step(0.805, rho) * inRing * 0.6);
          float downbeat = inked((fract(turn + 0.5) - 0.5) * 6.2831853 * rho, 0.0032, px)
            * step(0.788, rho) * inRing * top * uTrack;
          float etched = top * uTrack;
          diffuseColor.rgb *= 1.0 - uEngrave * max(carve, 0.0) * etched;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.60, 0.57) * (1.0 - 0.85 * uInk), etched * max(lip * 0.35, tick * 0.75));
          diffuseColor.rgb = mix(diffuseColor.rgb, uAccent * 0.45, downbeat);
          glow += downbeat * 0.3;

          // Playhead: a line of light with a short wake over the grooves
          float band = smoothstep(0.79, 0.80, rho) * (1.0 - smoothstep(0.968, 0.972, rho)) * etched * uPlay;
          float behind = fract(uTurn - turn);
          float wake = exp(-behind * uBeats * 2.6);
          float signedTurn = fract(turn - uTurn + 0.5) - 0.5;
          float hand = inked(signedTurn * 6.2831853 * rho, 0.0022, px);
          glow += band * (0.26 * wake * (0.35 + 0.65 * stone) + 0.85 * hand);

          // Contact shade under each plate and the light a hit throws on the stone
          for (int i = 0; i < ${String(SLOTS)}; i++) {
            vec4 plate = uPlates[i];
            if (plate.w <= 0.0) continue;
            float d = length(world - plate.xy) / plate.z;
            float shade = 1.0 - smoothstep(0.15, 1.35, d);
            diffuseColor.rgb *= 1.0 - 0.5 * shade * plate.w * top;
            glow += uHeats[i] * plate.w * top * 0.9 * exp(-d * d * 1.5) * (0.6 + 0.8 * stone);
          }
          // Room sound shows as a thread of light round the rim
          glow += uLevel * inked(rho - 0.9905, 0.0022, px) * top * 1.6;
          // On pale stone light cannot show, so the accent stains it instead
          diffuseColor.rgb = mix(diffuseColor.rgb, uAccent, uInk * min(0.9, glow * 1.15));`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uAccent * glow * (1.0 - uInk);',
        );
    };
  }

  private fadeFloor(material: MeshStandardMaterial): void {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { uRadius: this.uRadius, uContact: this.uContact });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvGround = position.xz * 26.0;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vGround;\nuniform vec2 uRadius;\nuniform float uContact;',
        )
        .replace(
          '#include <shadowmap_pars_fragment>',
          // The blur of the shadow map reads past its border and leaves a false line of shade
          // there, which only the floor is wide enough to show: ignore the border
          `#include <shadowmap_pars_fragment>
          #ifdef USE_SHADOWMAP
          float innerShadow(sampler2D map, vec2 size, float strength, float bias, float radius, vec4 at) {
            vec2 p = at.xy / at.w;
            vec2 border = (radius + 2.0) / size;
            bool inside = all(greaterThan(p, border)) && all(lessThan(p, 1.0 - border));
            return inside ? getShadow(map, size, strength, bias, radius, at) : 1.0;
          }
          #define getShadow innerShadow
          #endif`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float away = length(vGround / uRadius);
          // Contact shade where the plinth meets the floor
          diffuseColor.rgb *= 1.0 - uContact * exp(-max(0.0, away - 1.0) * 7.0);
          diffuseColor.a = 1.0 - smoothstep(1.02, 2.3, away);`,
        );
    };
  }

  private lightPins(material: MeshStandardMaterial): void {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, {
        uTurn: this.uTurn,
        uBeats: this.uBeats,
        uPlay: this.uPlay,
        uAccent: this.uAccent,
      });
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aTurn;
          attribute float aMetal;
          uniform float uTurn, uBeats, uPlay;
          varying float vGlow;
          varying float vMetal;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vGlow = uPlay * exp(-fract(uTurn - aTurn) * uBeats * 4.5) * (0.35 + 0.65 * position.y);
          vMetal = aMetal;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying float vGlow;\nvarying float vMetal;\nuniform vec3 uAccent;',
        )
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vMetal;')
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uAccent * vGlow * 1.3;',
        );
    };
  }

  setTheme(theme: StageTheme): void {
    this.deck.material.color.set(theme.plinth);
    this.floor.material.color.set(theme.floor);
    this.uAccent.value.set(theme.accent);
    this.uEngrave.value = theme.engraving;
    this.uInk.value = theme.ink;
    this.uMottle.value = theme.mottle;
    this.uContact.value = theme.contact;
    this.bead.material.color.set(theme.accent).multiplyScalar(0.5);
    this.bead.material.emissive.set(theme.accent);
    this.bead.material.emissiveIntensity = 0.3;
  }

  setLoop(loop: Loop | null, styles: ReadonlyMap<number, PinStyle>): void {
    // Keep the old pins while the track sinks away, so they leave rather than vanish
    if (loop !== null) {
      this.loop = loop;
      this.uBeats.value = Math.max(1, loop.beats);
      this.uSwing.value = loop.swing;
    }
    this.styles = styles;
    this.uLanes.value = Math.max(1, styles.size);
    this.pinsDirty = true;
  }

  setTightness(t: number): void {
    this.tightness = Math.min(1, Math.max(0, t));
  }

  setLevel(level: number): void {
    this.uLevel.value = level;
  }

  /** rx, rz: half axes of the stone. track 0..1: how far the loop has risen */
  update(dt: number, rx: number, rz: number, track: number, beat: number, calm: boolean): boolean {
    let changed = false;
    if (this.uRadius.value.x !== rx || this.uRadius.value.y !== rz || this.uTrack.value !== track) {
      this.uRadius.value.set(rx, rz);
      this.uTrack.value = track;
      this.deck.scale.set(rx, 1, rz);
      this.pinsDirty = true;
    }
    if (this.shownTightness !== this.tightness) {
      const gap = this.tightness - this.shownTightness;
      this.shownTightness =
        Math.abs(gap) < 0.002 || calm
          ? this.tightness
          : this.shownTightness + gap * (1 - Math.exp(-dt * 10));
      this.pinsDirty = true;
    }
    const playing = Number.isFinite(beat) && track > 0.01;
    const fade = 1 - Math.exp(-dt * 9);
    this.uPlay.value += ((playing ? track : 0) - this.uPlay.value) * fade;
    if (playing) {
      const beats = this.uBeats.value;
      this.uTurn.value = (((beat / beats) % 1) + 1) % 1;
    }
    const pinScale = Math.max(1, Math.sqrt(rx * rz) / 3.2);
    this.bead.visible = track > 0.01;
    const a = this.uTurn.value * 2 * Math.PI;
    this.bead.scale.setScalar(0.046 * pinScale * track);
    this.bead.position.set(
      Math.sin(a) * BEAD_TRACK * rx,
      0.034 * pinScale,
      -Math.cos(a) * BEAD_TRACK * rz,
    );
    if (this.pinsDirty) {
      this.placePins(rx, rz, track, pinScale);
      this.pinsDirty = false;
      changed = true;
    }
    return changed;
  }

  private placePins(rx: number, rz: number, track: number, scale: number): void {
    const loop = this.loop;
    this.pinCount = 0;
    if (loop !== null && track > 0) {
      for (const hit of loop.hits) {
        const style = this.styles.get(hit.voiceId);
        if (style === undefined || this.pinCount >= MAX_PINS) continue;
        // A hit just before the loop point aims at beat 0 of the next round: go the short way
        let gap = hit.grid - hit.beat;
        gap -= Math.round(gap / loop.beats) * loop.beats;
        const beat = hit.beat + gap * this.shownTightness;
        const turn = (((beat / loop.beats) % 1) + 1) % 1;
        const a = turn * 2 * Math.PI;
        const rho = laneAt(style.lane, this.styles.size);
        const height = (0.09 + 0.17 * hit.velocity) * scale;
        this.spot.set(Math.sin(a) * rho * rx, (track - 1) * height * 1.05, -Math.cos(a) * rho * rz);
        this.size.set(scale, height, scale);
        this.matrix.compose(this.spot, this.still, this.size);
        this.pins.setMatrixAt(this.pinCount, this.matrix);
        this.pins.setColorAt(this.pinCount, style.color);
        this.turns.setX(this.pinCount, turn);
        this.metals.setX(this.pinCount, style.metal);
        this.pinCount++;
      }
    }
    this.pins.count = this.pinCount;
    this.pins.instanceMatrix.needsUpdate = true;
    if (this.pins.instanceColor !== null) this.pins.instanceColor.needsUpdate = true;
    this.turns.needsUpdate = true;
    this.metals.needsUpdate = true;
  }

  dispose(): void {
    this.deck.geometry.dispose();
    this.deck.material.dispose();
    this.floor.geometry.dispose();
    this.floor.material.dispose();
    this.pins.geometry.dispose();
    if (this.pins.material instanceof MeshStandardMaterial) this.pins.material.dispose();
    this.pins.dispose();
    this.bead.geometry.dispose();
    this.bead.material.dispose();
  }
}
