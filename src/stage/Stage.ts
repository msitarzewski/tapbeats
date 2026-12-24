import {
  Color,
  DirectionalLight,
  HemisphereLight,
  MeshStandardMaterial,
  NeutralToneMapping,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  VSMShadowMap,
  WebGLRenderer,
} from 'three';

import type { BandPart, Loop, Voice } from '@/types/resonance';

import { disposeBodies, loadBodies, STAND_HEIGHT, standGeometry } from './bodies';
import { buildStudio } from './environment';
import { assignFinishes, pinColor } from './finishes';
import { layoutFor, MAX_VOICES } from './layout';
import { ModeAtlas, SLOTS } from './ModeAtlas';
import { Pace } from './pace';
import { Plate } from './Plate';
import { INNER_ALONE, INNER_WITH_LOOP, Plinth } from './Plinth';
import { restingBody, RESTING_FIGURES } from './resting';
import { Rods } from './Rods';
import { Sand } from './Sand';
import { THEMES } from './theme';

import type { BodyLibrary } from './bodies';
import type { PinStyle } from './Plinth';
import type { StageThemeName } from './theme';
import type { BufferGeometry, WebGLRenderTarget } from 'three';

export interface StageOptions {
  /** Current beat, fractional; NaN when stopped */
  readonly clock: () => number;
  readonly reducedMotion: boolean;
  readonly theme: StageThemeName;
}

/** Share of the canvas covered by interface on each side, 0..1 */
export interface StageInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

interface Quality {
  readonly pixels: number;
  readonly grains: number;
  readonly grainShadows: boolean;
}

/** From best to cheapest; the stage steps down when frames run long */
const QUALITY: readonly [Quality, ...Quality[]] = [
  { pixels: 2, grains: 1, grainShadows: true },
  { pixels: 1.5, grains: 1, grainShadows: true },
  { pixels: 1.25, grains: 0.7, grainShadows: true },
  { pixels: 1, grains: 0.5, grainShadows: false },
  { pixels: 0.75, grains: 0.35, grainShadows: false },
];
const FIELD_OF_VIEW = 24;
/** Drawing-buffer width under which fine sand is wasted */
const SMALL_CANVAS = 1000;
/** Sand needs this long after the last movement to land and lie still */
const SETTLE_SECONDS = 1.2;

interface Pose {
  distance: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  elevation: number;
}

const newPose = (): Pose => ({
  distance: 10,
  targetX: 0,
  targetY: 0,
  targetZ: 0,
  elevation: 0.8,
});

/**
 * The photographed table: every voice a plate that rings in its own measured modes, the loop
 * turned into the stone around them. Owns its canvas and its own frame loop.
 */
export class Stage {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.5, 120);
  private readonly key = new DirectionalLight();
  private readonly fill = new HemisphereLight('#ffffff', '#3a3530', 0.1);
  private readonly atlas = new ModeAtlas();
  private readonly sand: Sand;
  private readonly plinth = new Plinth();
  private readonly rods: Rods;
  private readonly standShape: BufferGeometry = standGeometry();
  private readonly standMaterial = new MeshStandardMaterial({
    color: '#232326',
    metalness: 0.9,
    roughness: 0.38,
  });
  private readonly plates: Plate[] = [];
  private readonly freeSlots: number[] = Array.from({ length: SLOTS }, (_, i) => i);
  private readonly watcher: IntersectionObserver | null;

  /** Called after every frame, for interface that follows the objects */
  afterDraw: (() => void) | null = null;

  private bodies: BodyLibrary | null = null;
  private studio: WebGLRenderTarget | null = null;
  private theme: StageThemeName;
  private voices: readonly Voice[] = [];
  private finishes: ReadonlyMap<number, number> = new Map();
  private loop: Loop | null = null;
  private insets: StageInsets = { top: 0, right: 0, bottom: 0, left: 0 };

  private level = 0;
  private heardLevel = 0;
  private quietFor = 1;
  private figure = 0;

  private track = 0;
  private innerX = 1.2;
  private innerZ = 1.2;
  private goalX = 1.2;
  private goalZ = 1.2;

  private readonly pose = newPose();
  private readonly goalPose = newPose();
  private poseFor = '';
  private width = 1;
  private height = 1;

  private frame = 0;
  private frames = 0;
  private last = 0;
  private seconds = 0;
  private unsettled = SETTLE_SECONDS;
  private readonly pace = new Pace(QUALITY.length);
  private onScreen = true;
  private disposed = false;
  private lost = false;

  private readonly eye = new Vector3();
  private readonly ray = new Vector3();
  private readonly point = new Vector3();
  private readonly bufferSize = new Vector2();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: StageOptions,
  ) {
    // Throws when WebGL is unavailable; the caller falls back to the flat interface
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.theme = options.theme;
    try {
      this.sand = new Sand(this.renderer, this.atlas, options.reducedMotion);
    } catch (error) {
      this.renderer.dispose();
      throw error;
    }
    this.rods = new Rods(options.reducedMotion);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = VSMShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    this.key.position.set(-5.5, 11, -5);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(1024, 1024);
    this.key.shadow.radius = 11;
    this.key.shadow.blurSamples = 20;
    this.key.shadow.bias = -0.0004;
    this.sand.look.light.copy(this.key.position).normalize();
    this.scene.add(this.key, this.key.target, this.fill, this.rods.mesh, ...this.plinth.objects);

    this.applyTheme();
    this.resize();

    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.watcher =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver((entries) => {
            this.onScreen = entries.at(-1)?.isIntersecting ?? true;
            this.wake();
          });
    this.watcher?.observe(canvas);
  }

  /** Fetches the models and shows the first frame */
  async load(): Promise<void> {
    const bodies = await loadBodies(import.meta.env.BASE_URL);
    if (this.disposed) {
      disposeBodies(bodies);
      return;
    }
    this.bodies = bodies;
    this.arrange(true);
    this.presettle();
    this.settlePose();
    await this.renderer.compileAsync(this.scene, this.camera);
    this.wake();
  }

  setVoices(voices: readonly Voice[]): void {
    this.voices = voices.slice(0, MAX_VOICES);
    this.finishes = assignFinishes(
      this.voices.map((voice) => voice.id),
      this.finishes,
    );
    this.arrange(false);
  }

  /** A voice sounded: ring its plate */
  hit(voiceId: number, velocity: number): void {
    const plate = this.plates.find((p) => p.id === voiceId && !p.leaving);
    if (plate === undefined) return;
    plate.strike(velocity);
    this.unsettled = SETTLE_SECONDS;
  }

  /** The band played a note */
  note(part: BandPart, midi: number, velocity: number, seconds: number): void {
    this.rods.play(part, midi, velocity, seconds);
  }

  setLoop(loop: Loop | null): void {
    this.loop = loop;
    this.styleTrack();
    this.measure();
  }

  /** 0 = pins where they were played, 1 = pins on the grid */
  setTightness(t: number): void {
    this.plinth.setTightness(t);
  }

  /** Microphone level, 0..1 */
  setLevel(level: number): void {
    this.heardLevel = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  }

  /** Voice under a point given in CSS pixels from the canvas's top left */
  pick(x: number, y: number, except: number | null = null): number | null {
    const at = this.onTable(x, y);
    if (at === null) return null;
    let best: number | null = null;
    let nearest = 1.12;
    for (const plate of this.plates) {
      if (plate.id === null || plate.leaving || plate.id === except) continue;
      const d =
        Math.hypot(at.x - plate.group.position.x, at.z - plate.group.position.z) / plate.size;
      if (d < nearest) {
        nearest = d;
        best = plate.id;
      }
    }
    return best;
  }

  /** Move an object with the pointer. Returns the one it is held over, which answers by ringing. */
  carry(voiceId: number, x: number, y: number): number | null {
    const plate = this.plates.find((p) => p.id === voiceId && !p.leaving);
    const at = this.onTable(x, y);
    if (plate === undefined || at === null) return null;
    plate.carried = true;
    // Not off the stone
    const reach = Math.max(1, Math.hypot(at.x / this.goalX, at.z / this.goalZ));
    plate.targetX = at.x / reach;
    plate.targetZ = at.z / reach;
    const over = this.pick(x, y, voiceId);
    this.plates.find((p) => p.id === over)?.stir(0.5);
    this.unsettled = SETTLE_SECONDS;
    return over;
  }

  /** Let go: whatever was carried returns to its place */
  putDown(): void {
    for (const plate of this.plates) plate.carried = false;
    this.placeTargets();
    this.unsettled = SETTLE_SECONDS;
  }

  /** Point at the height of the objects under a point on the screen */
  private onTable(x: number, y: number): { x: number; z: number } | null {
    this.point.set((x / this.width) * 2 - 1, 1 - (y / this.height) * 2, 0.5).unproject(this.camera);
    this.ray.copy(this.point).sub(this.camera.position).normalize();
    if (this.ray.y >= 0) return null;
    const reach = (STAND_HEIGHT - this.camera.position.y) / this.ray.y;
    return {
      x: this.camera.position.x + this.ray.x * reach,
      z: this.camera.position.z + this.ray.z * reach,
    };
  }

  /** Where an object's front edge, or the free corner beside the stone, is on screen, in CSS pixels */
  locate(target: number | 'corner'): { x: number; y: number } | null {
    if (target === 'corner') {
      this.point.set(0.84 * this.innerX, 0, 0.84 * this.innerZ);
    } else {
      const plate = this.plates.find((p) => p.id === target && !p.leaving);
      if (plate === undefined) return null;
      const { x, z } = plate.group.position;
      this.point.set(x, STAND_HEIGHT, z + plate.size);
    }
    this.point.project(this.camera);
    return {
      x: ((this.point.x + 1) / 2) * this.width,
      y: ((1 - this.point.y) / 2) * this.height,
    };
  }

  /** Keeps the subject clear of interface laid over the canvas */
  setInsets(insets: StageInsets): void {
    this.insets = insets;
    this.poseFor = '';
  }

  /** Call after the canvas changed its CSS size */
  resize(): void {
    this.width = Math.max(1, this.canvas.clientWidth);
    this.height = Math.max(1, this.canvas.clientHeight);
    const wasPortrait = this.camera.aspect < 1;
    this.applySize();
    this.placeTargets();
    if (wasPortrait !== this.camera.aspect < 1)
      for (const plate of this.plates) plate.jumpToTarget();
    this.settlePose();
    this.wake();
  }

  setTheme(theme: StageThemeName): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.applyTheme();
  }

  /** A still of the current moment at any size, as PNG */
  async snapshot(width: number, height: number): Promise<Blob> {
    const { aspect } = this.camera;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.sand.setPixelScale(this.pixelScale(height));
    this.computePose(this.goalPose, { top: 0, right: 0, bottom: 0, left: 0 });
    this.aim(this.goalPose, 0);
    this.renderer.render(this.scene, this.camera);
    // toBlob copies the canvas at call time, so the view can be put back at once
    const blob = new Promise<Blob>((resolve, reject) => {
      this.canvas.toBlob((result) => {
        if (result === null) reject(new Error('The canvas could not be encoded'));
        else resolve(result);
      }, 'image/png');
    });
    this.camera.aspect = aspect;
    this.applySize();
    this.poseFor = '';
    this.draw();
    return blob;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.watcher?.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const plate of this.plates) plate.dispose();
    this.plates.length = 0;
    if (this.bodies !== null) disposeBodies(this.bodies);
    this.studio?.dispose();
    this.sand.dispose();
    this.atlas.dispose();
    this.plinth.dispose();
    this.rods.dispose();
    this.standShape.dispose();
    this.standMaterial.dispose();
    this.key.dispose();
    this.renderer.dispose();
  }

  // ---------------------------------------------------------------- arranging

  /** Brings the plates in line with the voices */
  private arrange(atOnce: boolean): void {
    if (this.bodies === null) return;
    const wanted = new Set(this.voices.map((voice) => voice.id));
    const empty = this.voices.length === 0;
    for (const plate of this.plates) {
      plate.leaving = plate.id === null ? !empty : !wanted.has(plate.id);
    }
    for (const voice of this.voices) {
      const plate = this.plates.find((p) => p.id === voice.id);
      if (plate === undefined) this.add(voice, atOnce);
      else if (plate.body.material.kind !== voice.body.material.kind) {
        // Better measurements changed what it seems to be made of: swap the object in place
        const { x, z } = plate.group.position;
        this.remove(plate);
        this.add(voice, true)?.group.position.set(x, 0, z);
      } else if (plate.body !== voice.body) plate.retune(voice.body);
    }
    if (empty && !this.plates.some((plate) => plate.id === null)) this.add(null, atOnce);
    this.styleTrack();
    this.placeTargets();
    if (atOnce) for (const plate of this.plates) plate.jumpToTarget();
    this.unsettled = SETTLE_SECONDS;
  }

  private add(voice: Voice | null, atOnce: boolean): Plate | null {
    if (this.bodies === null) return null;
    // Quick changes can leave more plates departing than there are slots: finish the oldest
    if (this.freeSlots.length === 0) {
      const oldest = this.plates.find((plate) => plate.leaving);
      if (oldest !== undefined) this.remove(oldest);
    }
    const slot = this.freeSlots.shift();
    if (slot === undefined) return null;
    const body = voice?.body ?? restingBody(this.figure);
    const plate = new Plate(
      voice?.id ?? null,
      slot,
      body,
      this.bodies[body.material.kind],
      { geometry: this.standShape, material: this.standMaterial },
      this.atlas,
      this.sand,
      this.options.reducedMotion,
      voice === null ? 0 : (this.finishes.get(voice.id) ?? 0),
    );
    if (atOnce) plate.presence = 1;
    this.plates.push(plate);
    this.scene.add(plate.group);
    this.placeTargets();
    plate.jumpToTarget();
    // It arrives ringing, which draws its figure for the first time
    if (voice !== null) plate.strike(1);
    return plate;
  }

  private remove(plate: Plate): void {
    const index = this.plates.indexOf(plate);
    if (index >= 0) this.plates.splice(index, 1);
    plate.dispose();
    this.plinth.plates[plate.slot]?.setW(0);
    this.plinth.heats[plate.slot] = 0;
    this.freeSlots.push(plate.slot);
    this.freeSlots.sort((a, b) => a - b);
  }

  private placeTargets(): void {
    const { spots } = layoutFor(this.voices.length, this.camera.aspect);
    this.voices.forEach((voice, i) => {
      const plate = this.plates.find((p) => p.id === voice.id);
      const spot = spots[i];
      if (plate === undefined || spot === undefined || plate.carried) return;
      plate.targetX = spot[0];
      plate.targetZ = spot[1];
    });
    this.measure();
  }

  private measure(): void {
    const { rx, rz } = layoutFor(this.voices.length, this.camera.aspect);
    const inner = this.loop === null ? INNER_ALONE : INNER_WITH_LOOP;
    this.goalX = rx / inner;
    this.goalZ = rz / inner;
    this.poseFor = '';
  }

  private styleTrack(): void {
    const styles = new Map<number, PinStyle>();
    if (this.bodies !== null) {
      this.voices.forEach((voice, lane) => {
        const { kind } = voice.body.material;
        const model = this.bodies?.[kind];
        if (model !== undefined) {
          const color = pinColor(kind, this.finishes.get(voice.id) ?? 0);
          styles.set(voice.id, { lane, color, metal: model.pinMetal });
        }
      });
    }
    this.plinth.setLoop(this.loop, styles);
  }

  /** Gives the resting plate a finished figure before anyone sees it */
  private presettle(): void {
    for (const plate of this.plates) plate.strike(1);
    for (let i = 0; i < 90; i++) {
      for (const plate of this.plates) {
        if (i < 60) plate.stir(1);
        plate.update(1 / 60);
      }
      this.stepSand(1 / 60);
    }
    for (const plate of this.plates) plate.heat = 0;
  }

  // ---------------------------------------------------------------- looks

  private applyTheme(): void {
    const theme = THEMES[this.theme];
    this.scene.background = new Color(theme.backdrop);
    this.key.color.set(theme.keyColor);
    this.key.intensity = theme.key;
    this.fill.intensity = theme.fill;
    this.plinth.setTheme(theme);
    this.rods.setTheme(theme);
    this.sand.look.lightColor.set(theme.keyColor);
    this.sand.look.ambient.set(theme.sandAmbient);
    this.sand.look.accent.set(theme.accent);
    this.studio?.dispose();
    this.studio = buildStudio(this.renderer, theme);
    this.scene.environment = this.studio.texture;
    this.scene.environmentIntensity = theme.environment;
    this.renderer.shadowMap.needsUpdate = true;
  }

  private pixelScale(bufferHeight: number): number {
    return bufferHeight / (2 * Math.tan((FIELD_OF_VIEW * Math.PI) / 360));
  }

  private applySize(): void {
    const quality = QUALITY[this.pace.quality] ?? QUALITY[0];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality.pixels));
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.getDrawingBufferSize(this.bufferSize);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.sand.setPixelScale(this.pixelScale(this.bufferSize.y));
    // Phones: half the grains, drawn larger, look the same at that size and cost half as much
    const share = this.bufferSize.x < SMALL_CANVAS ? 0.5 : 1;
    this.sand.setQuality(quality.grains * share, quality.grainShadows);
  }

  // ---------------------------------------------------------------- camera

  /** Nearest camera that keeps plinth, plates and rods inside the free part of the canvas */
  private computePose(out: Pose, insets: StageInsets): void {
    const aspect = this.camera.aspect;
    const portrait = aspect < 1;
    const freeX = Math.max(0.3, 1 - insets.left - insets.right);
    const freeY = Math.max(0.3, 1 - insets.top - insets.bottom);
    out.elevation = portrait ? 1.06 : 0.8;
    const tanY = Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    const halfX = tanY * aspect * freeX * (portrait ? 0.96 : 0.92);
    const halfY = tanY * freeY * 0.86;
    const sin = Math.sin(out.elevation);
    const cos = Math.cos(out.elevation);
    const rodTop = this.rods.rise > 0 || this.rods.mesh.visible ? this.rods.height(1, 1) : 0;

    // A lone plate is the subject: its plinth may run a little past the frame
    const rim = this.voices.length < 2 && this.loop === null ? 0.88 : 1;

    let lift = 0;
    let distance = 1;
    // Each pass refines the last. Starting from too near runs away, from too far never does.
    out.distance = (4 * Math.max(this.goalX, this.goalZ)) / Math.min(halfX, halfY);
    for (let pass = 0; pass < 8; pass++) {
      distance = 1;
      let low = Infinity;
      let high = -Infinity;
      for (let side = 0; side < 2; side++) {
        for (let i = 0; i < 32; i++) {
          // Side 0 is the rim of the stone (and the rods), side 1 the tops of the plates
          const a = (i / 32) * 2 * Math.PI;
          const inner = side === 0 ? rim : this.loop === null ? INNER_ALONE : INNER_WITH_LOOP;
          const x = Math.sin(a) * this.goalX * inner;
          const z = -Math.cos(a) * this.goalZ * inner;
          const back = z < 0 ? -z / this.goalZ : 0;
          const top = Math.max(0.1, rodTop * Math.sqrt(this.goalX * this.goalZ) * back);
          const y = side === 0 ? top : STAND_HEIGHT;
          // Camera axes: up = (0, cos, -sin), toward the viewer = (0, sin, cos)
          const v = y * cos - z * sin - lift;
          const near = y * sin + z * cos;
          distance = Math.max(distance, Math.abs(x) / halfX + near, Math.abs(v) / halfY + near);
          low = Math.min(low, v / Math.max(1, out.distance - near));
          high = Math.max(high, v / Math.max(1, out.distance - near));
        }
      }
      out.distance = distance;
      lift += ((low + high) / 2) * distance;
    }
    // Slide sideways and up to the middle of the free area
    const shiftX = (insets.left - insets.right) / 2;
    const shiftY = (insets.bottom - insets.top) / 2;
    const viewY = lift - 2 * shiftY * tanY * distance;
    out.targetX = -2 * shiftX * tanY * aspect * distance;
    out.targetY = viewY * cos;
    out.targetZ = -viewY * sin;
  }

  private settlePose(): void {
    this.innerX = this.goalX;
    this.innerZ = this.goalZ;
    this.track = this.loop === null ? 0 : 1;
    this.computePose(this.goalPose, this.insets);
    Object.assign(this.pose, this.goalPose);
  }

  private aim(pose: Pose, sway: number): void {
    const azimuth = sway * 0.045;
    const elevation = pose.elevation + sway * 0.012;
    const flat = Math.cos(elevation) * pose.distance;
    this.eye.set(
      pose.targetX + Math.sin(azimuth) * flat,
      pose.targetY + Math.sin(elevation) * pose.distance,
      pose.targetZ + Math.cos(azimuth) * flat,
    );
    this.camera.position.copy(this.eye);
    this.camera.lookAt(pose.targetX, pose.targetY, pose.targetZ);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  // ---------------------------------------------------------------- frames

  private stepSand(dt: number): void {
    let slots = 0;
    for (const plate of this.plates) slots = Math.max(slots, plate.slot + 1);
    this.sand.step(dt, slots);
  }

  private readonly onVisibility = (): void => {
    this.wake();
  };

  private readonly onLost = (event: Event): void => {
    event.preventDefault();
    this.lost = true;
  };

  private readonly onRestored = (): void => {
    this.lost = false;
    this.applyTheme();
    this.sand.strewAll();
    this.presettle();
    this.wake();
  };

  private get awake(): boolean {
    return (
      !this.disposed && !this.lost && this.onScreen && !document.hidden && this.bodies !== null
    );
  }

  private wake(): void {
    cancelAnimationFrame(this.frame);
    if (!this.awake) return;
    this.last = 0;
    this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    if (!this.awake) return;
    this.frame = requestAnimationFrame(this.tick);
    const elapsed = this.last === 0 ? 1 / 60 : (now - this.last) / 1000;
    this.last = now;
    if (this.pace.frame(elapsed)) this.applySize();
    this.advance(Math.min(1 / 24, elapsed));
    // A still scene only sways; every other frame is plenty and saves the battery
    this.frames++;
    if (this.unsettled <= 0 && this.track === 0 && !this.rods.mesh.visible && this.frames % 2 === 0)
      return;
    this.draw();
  };

  private advance(dt: number): void {
    const calm = this.options.reducedMotion;
    this.seconds += dt;
    const beat = this.options.clock();

    // Level: quick up, slower down, like a needle
    const ease = this.heardLevel > this.level ? 1 - Math.exp(-dt * 30) : 1 - Math.exp(-dt * 7);
    this.level += (this.heardLevel - this.level) * ease;
    this.plinth.setLevel(this.level);

    let moving = false;
    let ringing = false;
    for (let i = this.plates.length - 1; i >= 0; i--) {
      const plate = this.plates[i];
      if (plate === undefined) continue;
      if (plate.id === null && !plate.leaving) this.listen(plate, dt);
      if (plate.update(dt)) moving = true;
      if (plate.ringing) ringing = true;
      if (plate.leaving && plate.presence === 0) {
        this.remove(plate);
        moving = true;
        continue;
      }
      const eased = plate.presence * plate.presence * (3 - 2 * plate.presence);
      this.plinth.plates[plate.slot]?.set(
        plate.group.position.x,
        plate.group.position.z,
        plate.size,
        eased,
      );
      this.plinth.heats[plate.slot] = plate.heat;
    }

    this.unsettled = ringing || moving ? SETTLE_SECONDS : Math.max(0, this.unsettled - dt);
    if (this.unsettled > 0) this.stepSand(Math.min(dt, 1 / 30));

    // Stone, track and camera glide to where the arrangement wants them
    const glide = 1 - Math.exp(-dt * (calm ? 14 : 4.2));
    this.innerX = this.approach(this.innerX, this.goalX, glide);
    this.innerZ = this.approach(this.innerZ, this.goalZ, glide);
    this.track = this.approach(this.track, this.loop === null ? 0 : 1, glide);
    if (this.plinth.update(dt, this.innerX, this.innerZ, this.track, beat, calm)) moving = true;
    this.rods.update(dt, this.innerX, this.innerZ);

    const poseKey = this.rods.rise > 0.5 ? 'rods' : 'bare';
    if (this.poseFor !== poseKey) {
      this.poseFor = poseKey;
      this.computePose(this.goalPose, this.insets);
      this.fitShadow();
    }
    const { pose, goalPose } = this;
    pose.distance += (goalPose.distance - pose.distance) * glide;
    pose.targetX += (goalPose.targetX - pose.targetX) * glide;
    pose.targetY += (goalPose.targetY - pose.targetY) * glide;
    pose.targetZ += (goalPose.targetZ - pose.targetZ) * glide;
    pose.elevation += (goalPose.elevation - pose.elevation) * glide;
    if (moving) this.renderer.shadowMap.needsUpdate = true;
  }

  private approach(value: number, goal: number, share: number): number {
    return Math.abs(goal - value) < 0.0008 ? goal : value + (goal - value) * share;
  }

  /** The resting plate rings with whatever the microphone hears, a new figure each time */
  private listen(plate: Plate, dt: number): void {
    if (this.level > 0.1) {
      if (this.quietFor > 0.6) {
        this.figure = (this.figure + 1) % RESTING_FIGURES;
        plate.retune(restingBody(this.figure));
      }
      this.quietFor = 0;
      plate.stir(Math.min(1, 0.15 + this.level));
    } else {
      this.quietFor += dt;
      if (this.level > 0.02) plate.stir(this.level);
    }
  }

  private fitShadow(): void {
    const reach = Math.max(this.goalX, this.goalZ) * 1.12 + 0.6;
    const frustum = this.key.shadow.camera;
    frustum.left = -reach;
    frustum.right = reach;
    frustum.top = reach;
    frustum.bottom = -reach;
    frustum.near = 1;
    frustum.far = 13.2 * 3;
    this.key.position.copy(this.sand.look.light).multiplyScalar(17);
    frustum.updateProjectionMatrix();
    this.renderer.shadowMap.needsUpdate = true;
  }

  private draw(): void {
    const sway = this.options.reducedMotion ? 0 : Math.sin(this.seconds * 0.16);
    this.aim(this.pose, sway);
    this.renderer.render(this.scene, this.camera);
    this.afterDraw?.();
  }
}
