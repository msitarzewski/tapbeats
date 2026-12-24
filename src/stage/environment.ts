import {
  BackSide,
  BoxGeometry,
  Color,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
} from 'three';

import type { StageTheme } from './theme';
import type { WebGLRenderer, WebGLRenderTarget } from 'three';

/**
 * The photo studio the objects reflect: a dark room, one long softbox behind and above the set
 * with a graduated edge, a narrow strip on the left, a small warm lamp low on the right, and a dim card in front.
 * Built and prefiltered at load, so no HDR file has to travel.
 */
export function buildStudio(renderer: WebGLRenderer, theme: StageTheme): WebGLRenderTarget {
  const scene = new Scene();
  const box = new BoxGeometry(1, 1, 1);
  const plane = new PlaneGeometry(1, 1);
  const room = new MeshBasicMaterial({ color: new Color(theme.room), side: BackSide });
  const walls = new Mesh(box, room);
  walls.scale.set(30, 16, 30);
  walls.position.y = 5;
  scene.add(walls);

  const panels: ShaderMaterial[] = [];
  const softbox = (
    color: string,
    power: number,
    size: readonly [number, number],
    at: readonly [number, number, number],
  ): void => {
    const material = new ShaderMaterial({
      uniforms: { uColor: { value: new Color(color).multiplyScalar(power) } },
      vertexShader:
        'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uColor; varying vec2 vUv;
        void main() {
          vec2 e = smoothstep(vec2(0.0), vec2(0.35, 0.55), vUv) * smoothstep(vec2(0.0), vec2(0.35, 0.25), 1.0 - vUv);
          gl_FragColor = vec4(uColor * e.x * e.y, 1.0);
        }`,
      transparent: false,
    });
    panels.push(material);
    const panel = new Mesh(plane, material);
    panel.scale.set(size[0], size[1], 1);
    panel.position.set(at[0], at[1], at[2]);
    panel.lookAt(0, 0, 0);
    scene.add(panel);
  };
  softbox('#fff9f1', 7 * theme.softbox, [13, 6], [-3, 10.5, -8.5]);
  softbox('#dfe9ff', 3.2 * theme.softbox, [2.2, 9], [-12, 5, 2]);
  softbox('#ffc9a8', 2.2 * theme.softbox, [3, 3], [12, 4, -3]);
  softbox('#ffffff', 1.1 * theme.softbox, [8, 5], [3, 12, 7]);
  // Low card in front of the set: gives uprights (pins, rods, plate edges) a lit side
  softbox('#fff3e8', 1.7 * theme.softbox, [14, 4], [2, 3.2, 12]);

  const generator = new PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0.015);
  generator.dispose();
  for (const material of panels) material.dispose();
  room.dispose();
  box.dispose();
  plane.dispose();
  return target;
}
