import * as THREE from "three";
import { random } from "./noise.ts";
import type { Assets } from "./world.ts";

const BUNDLE_RADIUS = 0.3;
const BUNDLE_LENGTH = 1.05;
/** Bottom row, middle row, top row. */
const SLOTS = [
  [-0.6, 0],
  [0, 0],
  [0.6, 0],
  [-0.3, 1],
  [0.3, 1],
  [0, 2],
];

/** Finished bundles, stacked beside the chopping block. A full stack starts over. */
export class Woodpile {
  private readonly pile = new THREE.Group();
  private readonly stick = new THREE.CylinderGeometry(0.1, 0.1, BUNDLE_LENGTH, 9);
  private readonly rope = new THREE.TorusGeometry(BUNDLE_RADIUS, 0.018, 6, 28);
  private readonly twine = new THREE.MeshStandardMaterial({ color: "#c0453f", roughness: 0.9 });

  private readonly assets: Assets;

  constructor(scene: THREE.Scene, assets: Assets) {
    this.assets = assets;
    this.pile.position.set(3.15, 0, -2.5);
    this.pile.rotation.y = -0.35;
    scene.add(this.pile);
  }

  add(): void {
    if (this.pile.children.length === SLOTS.length) {
      this.pile.clear();
    }
    const [x, row] = SLOTS[this.pile.children.length];
    const bundle = new THREE.Group();
    for (let i = 0; i < 7; i += 1) {
      const angle = (i / 6) * Math.PI * 2;
      const reach = i === 6 ? 0 : 0.195;
      const end = this.assets.ends[i % this.assets.ends.length];
      const stick = new THREE.Mesh(this.stick, [i % 2 ? this.assets.bark : this.assets.face, end, end]);
      stick.rotation.set(Math.PI / 2, random(0, 6.3), 0, "XYZ");
      stick.position.set(Math.cos(angle) * reach, Math.sin(angle) * reach, random(-0.05, 0.05));
      stick.castShadow = true;
      stick.receiveShadow = true;
      bundle.add(stick);
    }
    for (const z of [-0.28, 0.28]) {
      const loop = new THREE.Mesh(this.rope, this.twine);
      loop.position.z = z;
      bundle.add(loop);
    }
    bundle.userData.rest = BUNDLE_RADIUS + row * 0.52;
    bundle.position.set(x, bundle.userData.rest + 1.4, 0);
    this.pile.add(bundle);
  }

  update(dt: number): void {
    for (const bundle of this.pile.children) {
      const rest: number = bundle.userData.rest;
      bundle.position.y = rest + (bundle.position.y - rest) * Math.exp(-dt * 7);
    }
  }
}
