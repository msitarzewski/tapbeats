import {
  BufferAttribute,
  BufferGeometry,
  Color,
  FloatType,
  GLSL3,
  HalfFloatType,
  Mesh,
  NearestFilter,
  NoBlending,
  OrthographicCamera,
  Points,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Vector3,
  Vector4,
  WebGLRenderTarget,
} from 'three';

import { MODE_GRID, SLOTS } from './ModeAtlas';

import type { ModeAtlas } from './ModeAtlas';
import type { Texture, WebGLRenderer } from 'three';

const COLUMNS = 256;
const ROWS = 128;
export const GRAINS_PER_PLATE = COLUMNS * ROWS;
/** Radius of a typical grain in plate units */
const GRAIN = 0.0052;

/** What the grains of one plate need to know about the plate they lie on */
export interface SandBed {
  /** Half width of the area sand may lie on, in plate units */
  readonly reach: number;
  /** Corner radius as a share of reach; 1 is a circle */
  readonly corner: number;
  /** Radius kept clear in the middle (the bolt), as a share of reach */
  readonly hole: number;
}

/**
 * Grain simulation. Each texel is one grain: position + height in one target, velocity in the
 * other. A grain resting where the plate moves less than its own threshold stays put (true: sand
 * only leaves a surface that accelerates faster than gravity). Elsewhere it is thrown up, and
 * comes down a little nearer the nodal line, which stands in for the many hundred tiny hops a
 * real grain needs.
 */
const SIMULATE = /* glsl */ `
precision highp float;
precision highp sampler2DArray;
layout(location = 0) out vec4 outPlace;
layout(location = 1) out vec4 outSpeed;
uniform sampler2D uPlace;
uniform sampler2D uSpeed;
uniform sampler2DArray uModes;
uniform vec4 uDrive[${String(SLOTS)}];
uniform vec4 uPulse[${String(SLOTS)}]; // x: knock this frame, y: reseed, z: corner, w: hole
uniform float uRatio[${String(SLOTS)}]; // sand area relative to the whole plate
uniform float uDt;
uniform float uSeed;
uniform float uCalm;
#define GRAVITY 15.0

vec4 hash4(vec3 p) {
  uvec3 q = uvec3(floatBitsToUint(p.x), floatBitsToUint(p.y), floatBitsToUint(p.z));
  uint h = q.x * 1597334677u ^ q.y * 3812015801u ^ q.z * 2798796415u;
  uvec4 r;
  r.x = h * 747796405u + 2891336453u;
  r.y = r.x * 747796405u + 2891336453u;
  r.z = r.y * 747796405u + 2891336453u;
  r.w = r.z * 747796405u + 2891336453u;
  r = ((r >> ((r >> 28u) + 4u)) ^ r) * 277803737u;
  r = (r >> 22u) ^ r;
  return vec4(r) / 4294967295.0;
}

float field(vec2 p, int slot, vec4 drive) {
  return dot(texture(uModes, vec3(p * uRatio[slot] * 0.5 + 0.5, float(slot))), drive);
}

vec2 keepOn(vec2 p, float corner, float hole, float inset) {
  vec2 q = abs(p) - (1.0 - corner);
  vec2 outer = max(q, 0.0);
  float d = length(outer) - corner;
  if (d > 0.0) {
    // Move back just inside the outline
    vec2 dir = length(outer) > 0.0 ? normalize(outer) : vec2(0.0);
    p -= sign(p) * dir * (d + inset);
  }
  float r = length(p);
  if (r < hole) p = (r > 0.0001 ? p / r : vec2(1.0, 0.0)) * (hole + 0.3 * inset);
  return p;
}

void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  int slot = cell.y / ${String(ROWS)};
  vec4 place = texelFetch(uPlace, cell, 0);
  vec4 speed = texelFetch(uSpeed, cell, 0);
  vec4 pulse = uPulse[slot];
  vec4 drive = uDrive[slot];
  vec4 own = hash4(vec3(gl_FragCoord.xy, 1.0));

  if (pulse.y > 0.5) {
    vec2 p = own.xy * 2.0 - 1.0;
    if (pulse.z > 0.9) p = sqrt(own.x) * vec2(cos(own.y * 6.28318), sin(own.y * 6.28318));
    outPlace = vec4(keepOn(p, pulse.z, pulse.w, 0.07 * own.w), 0.0, 0.0);
    outSpeed = vec4(0.0);
    return;
  }

  vec2 p = place.xy;
  float h = place.z;
  float heat = place.w * exp(-uDt * 3.2);
  vec3 v = speed.xyz;

  if (h <= 0.0 && v.z <= 0.0) {
    vec4 rnd = hash4(vec3(gl_FragCoord.xy, uSeed));
    float w = field(p, slot, drive);
    float motion = abs(w);
    float hold = 0.012 + 0.075 * own.z * own.z * own.z;
    float knock = pulse.x * step(rnd.w, 0.55) * (0.35 + 0.65 * own.w);
    v = vec3(0.0);
    if (motion > hold || knock > 0.02) {
      float e = 1.0 / ${MODE_GRID.toFixed(1)};
      vec2 grad = vec2(
        field(p + vec2(e, 0.0), slot, drive) - field(p - vec2(e, 0.0), slot, drive),
        field(p + vec2(0.0, e), slot, drive) - field(p - vec2(0.0, e), slot, drive)
      ) / (2.0 * e);
      float steep = max(length(grad), 0.35 * motion);
      // Newton step to the nearest nodal line, never further than one hop can carry
      vec2 home = motion > hold ? -grad * w / (steep * steep) : vec2(0.0);
      home *= min(1.0, 0.22 / max(length(home), 0.0001));
      float lift = sqrt(max(motion, knock * 0.28)) * (0.45 + 0.75 * rnd.x);
      float up = 2.3 * lift;
      float flight = 2.0 * up / GRAVITY;
      float a = rnd.y * 6.28318;
      vec2 stray = vec2(cos(a), sin(a)) * rnd.z * (0.10 * min(motion, 0.6) + 0.012 * knock);
      vec2 hop = home * (0.35 + 0.45 * rnd.w) + stray;
      // Now and then a grain bounces far; that is what keeps every branch of a figure supplied
      if (fract(rnd.w * 61.7) < 0.035 * smoothstep(0.02, 0.2, max(motion, knock * 0.4))) {
        hop = vec2(cos(a), sin(a)) * (0.15 + 0.55 * rnd.z);
        up *= 1.7;
        flight *= 1.7;
      }
      if (uCalm > 0.5) {
        // Reduced motion: grains slide home without leaving the plate
        p += hop * min(1.0, uDt * 5.0);
      } else {
        v = vec3(hop / flight, up);
        heat = max(heat, min(1.0, 0.25 + 1.4 * max(motion, knock * 0.5)));
      }
    }
  }
  if (h > 0.0 || v.z > 0.0) {
    v.z -= GRAVITY * uDt;
    p += v.xy * uDt;
    h += v.z * uDt;
    if (h <= 0.0) { h = 0.0; v = vec3(0.0); }
  }
  // Scattered inset, or strays would draw the plate's outline
  p = keepOn(p, pulse.z, pulse.w, 0.004 + 0.09 * own.w);
  outPlace = vec4(p, h, heat);
  outSpeed = vec4(v, 0.0);
}`;

const GRAIN_VERTEX = /* glsl */ `
precision highp sampler2DArray;
attribute float aGrain;
uniform sampler2D uPlace;
uniform sampler2DArray uModes;
uniform vec4 uWave;
uniform float uSlot;
uniform float uReach;
uniform float uSpan;
uniform float uPixels;
uniform float uShadow;
uniform float uGrain;
uniform vec3 uLight;
varying float vShade;
varying float vHeat;
varying float vFade;
varying float vSmall;

float grainHash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }

void main() {
  int id = int(aGrain);
  ivec2 cell = ivec2(id % ${String(COLUMNS)}, id / ${String(COLUMNS)} + int(uSlot) * ${String(ROWS)});
  vec4 place = texelFetch(uPlace, cell, 0);
  vec2 flat_ = place.xy * uReach;
  float w = dot(texture(uModes, vec3(flat_ / uSpan * 0.5 + 0.5, uSlot)), uWave);
  float r1 = grainHash(aGrain + 1.0);
  float r2 = grainHash(aGrain + 77.7);
  float size = uGrain * (0.75 + 0.85 * r1 * r1);
  // Grains lie on each other, so lines read as small ridges
  float pile = size * 0.5 + 0.016 * r2 * r2;
  vec3 local = vec3(flat_.x, w + place.z + pile, flat_.y);
  if (uShadow > 0.5) {
    float up = place.z + pile;
    local.y = w + 0.002;
    local.xz -= uLight.xz / uLight.y * up;
    size *= 1.5 + 5.0 * place.z;
  }
  vec4 view = modelViewMatrix * vec4(local, 1.0);
  gl_Position = projectionMatrix * view;
  float pixels = 2.0 * size * uPixels * length(modelMatrix[0].xyz) / -view.z;
  // Never thinner than about a pixel; fade instead, so far plates keep the same density
  gl_PointSize = max(pixels, 1.7);
  vFade = min(1.0, pixels / 2.1);
  // A grain only a pixel or two wide has no visible shadow of its own
  if (uShadow > 0.5) vFade *= smoothstep(2.0, 5.0, pixels) / (1.0 + 14.0 * place.z);
  vSmall = 1.0 - smoothstep(1.7, 3.5, pixels);
  vShade = r1 * 0.6 + r2 * 0.4;
  vHeat = place.w;
}`;

const GRAIN_FRAGMENT = /* glsl */ `
uniform vec3 uLight;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
uniform vec3 uAccent;
uniform float uShadow;
varying float vShade;
varying float vHeat;
varying float vFade;
varying float vSmall;

void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float d = dot(q, q);
  float edge = fwidth(d) + 0.0001;
  float cover = mix(1.0 - smoothstep(1.0 - edge, 1.0, d), 1.0, vSmall);
  if (cover <= 0.01) discard;
  if (uShadow > 0.5) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 0.42 * vFade * (1.0 - d));
    return;
  }
  // At pixel size the sphere shading would alias: use its average, a normal toward the light
  vec3 n = normalize(mix(vec3(q.x, -q.y, sqrt(max(0.0, 1.0 - d))), vec3(0.0, 0.45, 0.9), vSmall));
  vec3 key = normalize((viewMatrix * vec4(uLight, 0.0)).xyz);
  float lit = max(0.0, dot(n, key) * 0.75 + 0.25);
  vec3 up = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  float sky = 0.5 + 0.5 * dot(n, up);
  // Quartz: mostly pale, some honey, the odd dark grain
  vec3 tint = mix(vec3(0.86, 0.80, 0.70), vec3(0.98, 0.95, 0.90), fract(vShade * 7.0));
  tint = mix(tint, vec3(0.70, 0.50, 0.30), step(0.86, fract(vShade * 13.0)) * 0.7);
  tint = mix(tint, vec3(0.20, 0.17, 0.15), step(0.95, fract(vShade * 29.0)) * 0.8);
  vec3 color = tint * (uLightColor * lit + uAmbient * sky);
  color *= mix(1.0, 0.45 + 0.75 * fract(vShade * 17.0), vSmall);
  color = mix(color, uAccent * (0.62 + 0.55 * lit), 0.85 * vHeat * vHeat);
  gl_FragColor = vec4(color, cover * vFade);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export interface SandLook {
  readonly light: Vector3;
  readonly lightColor: Color;
  readonly ambient: Color;
  readonly accent: Color;
}

/** The visible sand of one plate: grains plus their contact shadows */
export interface SandLayer {
  readonly shadow: Points;
  readonly grains: Points;
  readonly materials: readonly ShaderMaterial[];
  readonly wave: Vector4;
}

/** One strip of the grain textures per plate, so absent plates cost nothing */
function slotQuads(): BufferGeometry {
  const corners = new Float32Array(SLOTS * 18);
  for (let slot = 0; slot < SLOTS; slot++) {
    const low = (slot / SLOTS) * 2 - 1;
    const high = ((slot + 1) / SLOTS) * 2 - 1;
    corners.set(
      [-1, low, 0, 1, low, 0, 1, high, 0, -1, low, 0, 1, high, 0, -1, high, 0],
      slot * 18,
    );
  }
  return new BufferGeometry().setAttribute('position', new BufferAttribute(corners, 3));
}

export class Sand {
  /** Set by the owner every frame: how hard each figure of each plate is being driven */
  readonly drive: Vector4[] = [];
  readonly look: SandLook = {
    light: new Vector3(0, 1, 0),
    lightColor: new Color(1, 1, 1),
    ambient: new Color(0.3, 0.3, 0.3),
    accent: new Color(1, 0.4, 0.2),
  };

  private readonly pulse: Vector4[] = [];
  private readonly ratio = new Array<number>(SLOTS).fill(1);
  private readonly targets: [WebGLRenderTarget, WebGLRenderTarget];
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly geometry = new BufferGeometry();
  private readonly uPlaceIn: { value: Texture | null } = { value: null };
  private readonly uSpeedIn: { value: Texture | null } = { value: null };
  /** Read by every grain material: the latest positions */
  private readonly uPlace: { value: Texture | null } = { value: null };
  private readonly uDt = { value: 0 };
  private readonly uSeed = { value: 1 };
  private readonly uCalm: { value: number };
  private readonly uPixels = { value: 1000 };
  private readonly uGrain = { value: GRAIN };
  private readonly layers = new Set<SandLayer>();
  private current = 0;
  private shadowsOn = true;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly atlas: ModeAtlas,
    calm: boolean,
  ) {
    this.uCalm = { value: calm ? 1 : 0 };
    for (let i = 0; i < SLOTS; i++) {
      this.drive.push(new Vector4());
      this.pulse.push(new Vector4(0, 1, 1, 0));
    }
    const precise = renderer.extensions.has('EXT_color_buffer_float');
    if (!precise && !renderer.extensions.has('EXT_color_buffer_half_float')) {
      throw new Error('Float render targets are not available');
    }
    const make = (): WebGLRenderTarget =>
      new WebGLRenderTarget(COLUMNS, ROWS * SLOTS, {
        count: 2,
        type: precise ? FloatType : HalfFloatType,
        format: RGBAFormat,
        minFilter: NearestFilter,
        magFilter: NearestFilter,
        depthBuffer: false,
      });
    this.targets = [make(), make()];

    const material = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: SIMULATE,
      blending: NoBlending,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uPlace: this.uPlaceIn,
        uSpeed: this.uSpeedIn,
        uModes: { value: atlas.texture },
        uDrive: { value: this.drive },
        uPulse: { value: this.pulse },
        uRatio: { value: this.ratio },
        uDt: this.uDt,
        uSeed: this.uSeed,
        uCalm: this.uCalm,
      },
    });
    this.quad = new Mesh(slotQuads(), material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    const ids = new Float32Array(GRAINS_PER_PLATE);
    for (let i = 0; i < ids.length; i++) ids[i] = i;
    this.geometry.setAttribute('aGrain', new BufferAttribute(ids, 1));
    // three sizes the draw call from "position"; the shader never reads it
    this.geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array(GRAINS_PER_PLATE * 3), 3),
    );
  }

  /** Grains for a plate; add the objects to the plate so they move with it */
  layer(slot: number, bed: SandBed, span: number): SandLayer {
    const wave = new Vector4();
    const uniforms = {
      uPlace: this.uPlace,
      uModes: { value: this.atlas.texture },
      uWave: { value: wave },
      uSlot: { value: slot },
      uReach: { value: bed.reach },
      uSpan: { value: span },
      uPixels: this.uPixels,
      uGrain: this.uGrain,
      uLight: { value: this.look.light },
      uLightColor: { value: this.look.lightColor },
      uAmbient: { value: this.look.ambient },
      uAccent: { value: this.look.accent },
    };
    const material = (shadow: boolean): ShaderMaterial =>
      new ShaderMaterial({
        vertexShader: GRAIN_VERTEX,
        fragmentShader: GRAIN_FRAGMENT,
        uniforms: { ...uniforms, uShadow: { value: shadow ? 1 : 0 } },
        transparent: true,
        depthWrite: false,
      });
    const materials = [material(true), material(false)] as const;
    const shadow = new Points(this.geometry, materials[0]);
    const grains = new Points(this.geometry, materials[1]);
    shadow.frustumCulled = false;
    grains.frustumCulled = false;
    shadow.renderOrder = 2;
    grains.renderOrder = 3;
    shadow.visible = this.shadowsOn;
    const layer: SandLayer = { shadow, grains, materials, wave };
    this.layers.add(layer);
    return layer;
  }

  release(layer: SandLayer): void {
    this.layers.delete(layer);
    for (const material of layer.materials) material.dispose();
  }

  /** Strew fresh sand evenly over a plate */
  strew(slot: number, bed: SandBed, span: number): void {
    this.ratio[slot] = bed.reach / span;
    this.pulse[slot]?.set(0, 1, bed.corner, bed.hole);
  }

  strewAll(): void {
    for (const pulse of this.pulse) pulse.y = 1;
  }

  /** The knock of the finger itself: lifts grains even on nodal lines */
  knock(slot: number, strength: number): void {
    const pulse = this.pulse[slot];
    if (pulse !== undefined) pulse.x = Math.max(pulse.x, strength);
  }

  /** Simulates the first `slots` plates */
  step(dt: number, slots: number): void {
    this.quad.geometry.setDrawRange(0, slots * 6);
    const from = this.targets[this.current === 0 ? 0 : 1];
    const to = this.targets[this.current === 0 ? 1 : 0];
    this.uPlaceIn.value = from.textures[0] ?? null;
    this.uSpeedIn.value = from.textures[1] ?? null;
    this.uDt.value = dt;
    this.uSeed.value = (this.uSeed.value % 9973) + 1;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    this.uPlace.value = to.textures[0] ?? null;
    this.current = 1 - this.current;
    for (const pulse of this.pulse) {
      pulse.x = 0;
      pulse.y = 0;
    }
  }

  /** Drawing-buffer pixels covered by one world unit at distance one */
  setPixelScale(pixels: number): void {
    this.uPixels.value = pixels;
  }

  setQuality(share: number, shadows: boolean): void {
    this.geometry.setDrawRange(0, Math.floor(GRAINS_PER_PLATE * share));
    // Fewer grains are drawn larger, so a figure keeps its weight
    this.uGrain.value = GRAIN * Math.pow(share, -0.3);
    this.shadowsOn = shadows;
    for (const layer of this.layers) layer.shadow.visible = shadows;
  }

  dispose(): void {
    for (const target of this.targets) target.dispose();
    for (const layer of this.layers) this.release(layer);
    this.quad.geometry.dispose();
    this.quad.material.dispose();
    this.geometry.dispose();
  }
}
