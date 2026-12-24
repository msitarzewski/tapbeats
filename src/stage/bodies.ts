import {
  CylinderGeometry,
  LatheGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Vector2,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import type { MaterialKind } from '@/types/resonance';

import type { SandBed } from './Sand';
import type { BufferGeometry, Material, Object3D } from 'three';

const KINDS: readonly MaterialKind[] = ['wood', 'metal', 'glass', 'ceramic', 'cardboard', 'soft'];

/** One drawable part of a body; `bends` parts follow the vibration */
export interface BodyPart {
  readonly geometry: BufferGeometry;
  readonly material: MeshStandardMaterial;
  /** Has lathe marks */
  readonly turned: boolean;
}

export interface BodyModel {
  readonly parts: readonly BodyPart[];
  readonly bed: SandBed;
  /** Half width that the mode shapes are stretched over */
  readonly span: number;
  /** Underside of the plate, where the stand ends */
  readonly depth: number;
  /** How strongly reflections ripple when it rings */
  readonly ripple: number;
  /** Whether this material's pins on the loop track are metal */
  readonly pinMetal: number;
}

interface BodySpec {
  readonly bed: SandBed;
  readonly span: number;
  readonly depth: number;
  readonly ripple: number;
  readonly pinMetal: number;
}

const SPECS: Record<MaterialKind, BodySpec> = {
  wood: {
    bed: { reach: 0.845, corner: 0.13, hole: 0 },
    span: 0.88,
    depth: 0.125,
    ripple: 1,
    pinMetal: 0,
  },
  metal: {
    bed: { reach: 0.945, corner: 1, hole: 0.075 },
    span: 1,
    depth: 0.03,
    ripple: 1.5,
    pinMetal: 1,
  },
  glass: {
    bed: { reach: 0.925, corner: 1, hole: 0 },
    span: 0.98,
    depth: 0.115,
    ripple: 1.3,
    pinMetal: 0,
  },
  ceramic: {
    bed: { reach: 0.79, corner: 1, hole: 0 },
    span: 0.95,
    depth: 0.13,
    ripple: 1.2,
    pinMetal: 0,
  },
  cardboard: {
    bed: { reach: 0.855, corner: 0.05, hole: 0 },
    span: 0.88,
    depth: 0.11,
    ripple: 1,
    pinMetal: 0,
  },
  soft: {
    bed: { reach: 0.735, corner: 0.2, hole: 0 },
    span: 0.89,
    depth: 0.15,
    ripple: 0.8,
    pinMetal: 0,
  },
};

/** Height of the plate's top face above the plinth */
export const STAND_HEIGHT = 0.3;

export type BodyLibrary = Record<MaterialKind, BodyModel>;

const isMesh = (node: Object3D): node is Mesh => node instanceof Mesh;

function finish(kind: MaterialKind, source: Material): MeshStandardMaterial {
  if (kind === 'glass') {
    // Cheap glass: clear in the middle, Fresnel takes over toward the edge. Real transmission
    // would cost a second render of the scene.
    return new MeshPhysicalMaterial({
      color: '#16241f',
      roughness: 0.04,
      metalness: 0,
      ior: 1.52,
      transparent: true,
      opacity: 0.16,
      envMapIntensity: 3,
      specularIntensity: 1,
    });
  }
  if (!(source instanceof MeshStandardMaterial)) return new MeshStandardMaterial();
  if (kind === 'metal') {
    // Spun metal: the lathe marks stretch every highlight into a fan (direction set in Plate.ts)
    return new MeshPhysicalMaterial({
      map: source.map,
      roughnessMap: source.roughnessMap,
      metalness: 1,
      roughness: 1,
      anisotropy: 0.9,
      envMapIntensity: 1.25,
    });
  }
  const material =
    kind === 'ceramic' && source.map !== null
      ? new MeshPhysicalMaterial({
          map: source.map,
          roughnessMap: source.roughnessMap,
          normalMap: source.normalMap,
          metalness: 0,
          roughness: 1,
          clearcoat: 0.6,
          clearcoatRoughness: 0.08,
        })
      : source;
  for (const map of [material.map, material.normalMap, material.roughnessMap]) {
    if (map !== null) map.anisotropy = 8;
  }
  return material;
}

/** Loads the six bodies made by art/blender/build_bodies.py */
export async function loadBodies(base: string): Promise<BodyLibrary> {
  const loader = new GLTFLoader();
  const load = async (kind: MaterialKind): Promise<BodyModel> => {
    const gltf = await loader.loadAsync(`${base}models/${kind}.glb`);
    const parts: BodyPart[] = [];
    gltf.scene.traverse((node) => {
      if (!isMesh(node)) return;
      const source = Array.isArray(node.material) ? node.material[0] : node.material;
      if (source === undefined) return;
      parts.push({
        geometry: node.geometry,
        material: finish(kind, source),
        turned: kind === 'metal',
      });
    });
    if (kind === 'metal') parts.push(centreBolt());
    if (parts.length === 0) throw new Error(`Model ${kind} is empty`);
    return { parts, ...SPECS[kind] };
  };
  const [wood, metal, glass, ceramic, cardboard, soft] = await Promise.all([
    load('wood'),
    load('metal'),
    load('glass'),
    load('ceramic'),
    load('cardboard'),
    load('soft'),
  ]);
  return { wood, metal, glass, ceramic, cardboard, soft };
}

export function disposeBodies(library: BodyLibrary): void {
  for (const kind of KINDS) {
    for (const { geometry, material } of library[kind].parts) {
      geometry.dispose();
      material.map?.dispose();
      material.normalMap?.dispose();
      material.roughnessMap?.dispose();
      material.dispose();
    }
  }
}

/** Chladni clamped his brass plates in the middle; so do we */
function centreBolt(): BodyPart {
  const outline = [
    [0, 0.05],
    [0.022, 0.048],
    [0.034, 0.04],
    [0.038, 0.03],
    [0.038, 0.012],
    [0.056, 0.01],
    [0.058, 0],
  ].map(([r = 0, y = 0]) => new Vector2(r, y));
  return {
    geometry: new LatheGeometry(outline.reverse(), 24),
    material: new MeshStandardMaterial({ color: '#2c2a29', metalness: 1, roughness: 0.32 }),
    turned: false,
  };
}

/** Slim turned post with a weighted foot, shared by every plate; stands on y = 0 */
export function standGeometry(): BufferGeometry {
  const outline = [
    [0.3, 0],
    [0.3, 0.012],
    [0.29, 0.022],
    [0.06, 0.034],
    [0.036, 0.05],
    [0.03, 0.08],
    [0.03, 0.28],
    [0.05, 0.31],
    [0.11, 0.325],
    [0.11, 1],
  ].map(([r = 0, y = 0]) => new Vector2(r, y));
  return new LatheGeometry(outline, 40);
}

export function pinGeometry(): BufferGeometry {
  const outline = [
    [0.034, 0],
    [0.034, 0.92],
    [0.03, 0.965],
    [0.018, 0.992],
    [0, 1],
  ].map(([r = 0, y = 0]) => new Vector2(r, y));
  return new LatheGeometry(outline, 14);
}

export function rodGeometry(): BufferGeometry {
  const rod = new CylinderGeometry(1, 1, 1, 8, 10, false);
  rod.translate(0, 0.5, 0);
  return rod;
}
