import { Color, Group, Mesh, MeshStandardMaterial, Vector2, Vector3, Vector4 } from 'three';

import type { Body, MaterialKind } from '@/types/resonance';

import { STAND_HEIGHT } from './bodies';
import {
  MODES_PER_PLATE,
  placeModes,
  plateScale,
  plateShape,
  visualDecay,
  visualRate,
} from './chladni';
import { finishFor, TEXTURE_MEAN } from './finishes';

import type { BodyModel } from './bodies';
import type { ModeAtlas } from './ModeAtlas';
import type { Sand, SandLayer } from './Sand';
import type { BufferGeometry, Material, Texture } from 'three';

/** Largest bend of the plate surface, in plate units. Real ones move micrometres. */
const BEND = 0.055;
const CARRY_HEIGHT = 0.28;

interface BendUniforms {
  readonly uModes: { value: Texture };
  readonly uWave: { value: Vector4 };
  readonly uSlot: { value: number };
  readonly uSpan: { value: number };
  readonly uRipple: { value: number };
  /** Cosine and sine of the body's quarter turn */
  readonly uFace: { value: Vector2 };
  readonly uTint: { value: Color };
  readonly uMean: { value: Vector3 };
  readonly uGrain: { value: number };
}

/** Teaches a standard material to follow the plate's mode shapes, normals included */
function bend(
  material: MeshStandardMaterial,
  uniforms: BendUniforms,
  turned: boolean,
  kind: MaterialKind,
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        precision highp sampler2DArray;
        uniform sampler2DArray uModes;
        uniform vec4 uWave;
        uniform float uSlot;
        uniform float uSpan;
        uniform float uRipple;
        uniform vec2 uFace;
        vec2 faced(vec2 p) { return vec2(uFace.x * p.x + uFace.y * p.y, uFace.x * p.y - uFace.y * p.x); }
        float bendAt(vec2 p) { return dot(texture(uModes, vec3(p / uSpan * 0.5 + 0.5, uSlot)), uWave); }`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        {
          const float e = 0.03;
          vec2 slope = vec2(
            bendAt(faced(position.xz + vec2(e, 0.0))) - bendAt(faced(position.xz - vec2(e, 0.0))),
            bendAt(faced(position.xz + vec2(0.0, e))) - bendAt(faced(position.xz - vec2(0.0, e)))) / (2.0 * e);
          objectNormal = normalize(objectNormal - vec3(slope.x, 0.0, slope.y) * uRipple * abs(objectNormal.y));
        }`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed.y += bendAt(faced(position.xz));`,
      );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      '#include <common>\nuniform vec3 uTint;\nuniform vec3 uMean;\nuniform float uGrain;',
    );
    if (material.map !== null) {
      // The finish repaints the bake: same grain, another colour. Only the glaze of the dish
      // changes; its bare clay rim is the same under all of them.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        {
          vec3 bake = sampledDiffuseColor.rgb;
          float coat = ${kind === 'ceramic' ? 'smoothstep(-0.004, 0.012, bake.b - bake.r)' : '1.0'};
          diffuseColor.rgb = mix(bake, uTint * pow(max(bake, vec3(1e-4)) / uMean, vec3(uGrain)), coat);
        }`,
      );
    }
    if (turned) {
      // Lathe marks, drawn per pixel so they stay crisp at any distance and melt into
      // roughness once they are finer than a pixel
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vPlate;\nvarying mat3 vToView;',
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvPlate = position.xz;\nvToView = normalMatrix;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec2 vPlate;
          varying mat3 vToView;
          float ringNoise(float x) {
            float i = floor(x), f = fract(x);
            f = f * f * (3.0 - 2.0 * f);
            return mix(fract(sin(i * 91.7) * 43758.5), fract(sin((i + 1.0) * 91.7) * 43758.5), f) * 2.0 - 1.0;
          }`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            float r = length(vPlate);
            float px = fwidth(r);
            float cut = 0.0;
            cut += 0.030 * ringNoise(r * 60.0) * (1.0 - smoothstep(0.3, 1.0, px * 60.0));
            cut += 0.050 * ringNoise(r * 190.0) * (1.0 - smoothstep(0.3, 1.0, px * 190.0));
            cut += 0.060 * ringNoise(r * 420.0) * (1.0 - smoothstep(0.3, 1.0, px * 420.0));
            vec2 out_ = r > 0.0001 ? vPlate / r : vec2(0.0);
            normal = normalize(normal + vToView * vec3(out_.x, 0.0, out_.y) * cut);
            // Tangent frame along the lathe marks, for the anisotropic highlight
            vec3 along = normalize(vToView * vec3(-out_.y, 0.0, out_.x));
            tbn = mat3(along, cross(normal, along), normal);
          }`,
        );
    }
    if (material.transparent) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor = vec4(uTint * 0.6, diffuseColor.a + 0.14);',
      );
      // Glass: more opaque at grazing angles and through the thick polished edge
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `float rim = 1.0 - smoothstep(0.35, 0.95, abs(normalize(inverseTransformDirection(vNormal, viewMatrix)).y));
        // Light travelling the long way through the plate comes out coloured at the edge
        outgoingLight += uTint * rim;
        diffuseColor.a = clamp(mix(diffuseColor.a, 0.88, rim) + dot(outgoingLight, vec3(0.33)) * 0.5, 0.0, 1.0);
        #include <opaque_fragment>`,
      );
    }
  };
  const paint = material.map === null ? 'plain' : kind === 'ceramic' ? 'glazed' : 'painted';
  const form = material.transparent ? 'glass' : turned ? 'turned' : 'flat';
  material.customProgramCacheKey = () => `bend-${form}-${paint}`;
}

/** One resonating body on its stand: geometry, sand, and the state of its vibration */
export class Plate {
  readonly group = new Group();
  leaving = false;
  /** In the player's hand: it follows closely and floats */
  carried = false;
  /** 0 = absent, 1 = fully here */
  presence = 0;
  /** Where the layout wants it */
  targetX = 0;
  targetZ = 0;
  /** Recent hit strength, for light */
  heat = 0;
  body: Body;
  size = 1;

  private readonly tilt = new Group();
  private readonly layer: SandLayer;
  private readonly wave: Vector4;
  private readonly materials: Material[] = [];
  private readonly level = new Float32Array(MODES_PER_PLATE);
  private readonly weight = new Float32Array(MODES_PER_PLATE);
  private readonly decay = new Float32Array(MODES_PER_PLATE).fill(0.3);
  private readonly rate = new Float32Array(MODES_PER_PLATE);
  private readonly angle = new Float32Array(MODES_PER_PLATE);
  private velocityX = 0;
  private velocityZ = 0;

  constructor(
    readonly id: number | null,
    readonly slot: number,
    body: Body,
    readonly model: BodyModel,
    stand: { readonly geometry: BufferGeometry; readonly material: Material },
    private readonly atlas: ModeAtlas,
    private readonly sand: Sand,
    private readonly calm: boolean,
    finishIndex: number,
  ) {
    this.body = body;
    this.layer = sand.layer(slot, model.bed, model.span);
    this.wave = this.layer.wave;
    const { kind } = body.material;
    const finish = finishFor(kind, finishIndex);
    const turn = (finish.turn * Math.PI) / 2;
    const uniforms: BendUniforms = {
      uModes: { value: atlas.texture },
      uWave: { value: this.wave },
      uSlot: { value: slot },
      uSpan: { value: model.span },
      uRipple: { value: model.ripple },
      uFace: { value: new Vector2(Math.cos(turn), Math.sin(turn)) },
      uTint: { value: new Color(finish.color) },
      uMean: { value: new Vector3(...TEXTURE_MEAN[kind]) },
      uGrain: { value: finish.grain },
    };
    for (const part of model.parts) {
      const material = part.material.clone();
      bend(material, uniforms, part.turned, kind);
      this.materials.push(material);
      const mesh = new Mesh(part.geometry, material);
      mesh.rotation.y = turn;
      mesh.castShadow = true;
      mesh.receiveShadow = !material.transparent;
      mesh.renderOrder = material.transparent ? 1 : 0;
      this.tilt.add(mesh);
    }
    this.tilt.add(this.layer.shadow, this.layer.grains);
    this.tilt.position.y = STAND_HEIGHT;
    const post = new Mesh(stand.geometry, stand.material);
    // The stand reaches exactly to the underside
    post.scale.y = STAND_HEIGHT - model.depth;
    post.castShadow = true;
    post.receiveShadow = true;
    this.group.add(post, this.tilt);
    this.retune(body);
    sand.strew(slot, model.bed, model.span);
  }

  /** Take new measurements for the same object */
  retune(body: Body): void {
    this.body = body;
    const placed = placeModes(body.modes, plateShape(body.material.kind));
    this.atlas.write(this.slot, placed);
    this.size = plateScale(body.modes);
    for (let i = 0; i < MODES_PER_PLATE; i++) {
      const mode = placed[i];
      this.weight[i] = mode?.weight ?? 0;
      this.decay[i] = visualDecay(mode?.source.decay ?? 0.1);
      this.rate[i] = visualRate(mode?.source.freq ?? 100) * 2 * Math.PI;
    }
  }

  strike(velocity: number): void {
    const v = Math.min(1, Math.max(0, velocity));
    const push = 0.25 + 0.75 * v;
    for (let i = 0; i < MODES_PER_PLATE; i++) {
      this.level[i] = Math.min(1.15, (this.level[i] ?? 0) * 0.35 + push);
      this.angle[i] = Math.PI / 2;
    }
    this.sand.knock(this.slot, push);
    this.heat = Math.max(this.heat, push);
  }

  /** Continuous excitation, such as the room's sound reaching the resting plate */
  stir(amount: number): void {
    for (let i = 0; i < MODES_PER_PLATE; i++) {
      this.level[i] = Math.max(this.level[i] ?? 0, amount);
    }
    this.heat = Math.max(this.heat, amount * 0.8);
  }

  /** True while it moves enough to matter to the sand */
  get ringing(): boolean {
    for (let i = 0; i < MODES_PER_PLATE; i++) {
      if ((this.level[i] ?? 0) * (this.weight[i] ?? 0) > 0.008) return true;
    }
    return false;
  }

  jumpToTarget(): void {
    this.group.position.set(this.targetX, 0, this.targetZ);
  }

  /** Advances motion; returns true while the plate is still arriving, moving or leaving */
  update(dt: number): boolean {
    const drive = this.sand.drive[this.slot];
    for (let i = 0; i < MODES_PER_PLATE; i++) {
      const level = (this.level[i] ?? 0) * Math.exp(-dt / (this.decay[i] ?? 0.3));
      const angle = ((this.angle[i] ?? 0) + (this.rate[i] ?? 0) * dt) % (2 * Math.PI);
      this.level[i] = level;
      this.angle[i] = angle;
      const share = level * (this.weight[i] ?? 0);
      drive?.setComponent(i, share);
      this.wave.setComponent(i, this.calm ? 0 : share * BEND * Math.sin(angle));
    }
    this.heat *= Math.exp(-dt / 0.28);

    const goal = this.leaving ? 0 : 1;
    const step = dt / (this.calm ? 0.25 : this.leaving ? 0.4 : 0.8);
    const before = this.presence;
    this.presence =
      goal > this.presence ? Math.min(1, this.presence + step) : Math.max(0, this.presence - step);
    const p = this.presence;
    const eased = 1 - Math.pow(1 - p, 4);
    const base = this.calm ? 0.94 : 0.001;
    this.group.scale.setScalar(this.size * (base + (1 - base) * eased));
    this.group.visible = p > 0;
    this.tilt.position.y = STAND_HEIGHT;

    // Critically damped glide to the assigned spot
    const k = this.calm || this.carried ? 400 : 42;
    const c = 2 * Math.sqrt(k);
    const pos = this.group.position;
    const dx = this.targetX - pos.x;
    const dz = this.targetZ - pos.z;
    this.velocityX += (k * dx - c * this.velocityX) * dt;
    this.velocityZ += (k * dz - c * this.velocityZ) * dt;
    pos.x += this.velocityX * dt;
    pos.z += this.velocityZ * dt;
    pos.y += ((this.carried ? CARRY_HEIGHT : 0) - pos.y) * (1 - Math.exp(-dt * 14));
    return before !== p || Math.abs(dx) + Math.abs(dz) + pos.y > 0.0005;
  }

  dispose(): void {
    this.sand.drive[this.slot]?.set(0, 0, 0, 0);
    this.sand.release(this.layer);
    for (const material of this.materials) material.dispose();
    this.group.removeFromParent();
  }
}
