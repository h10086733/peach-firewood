import * as THREE from "three";
import { random } from "./noise.ts";
import { STUMP_HEIGHT, STUMP_RADIUS, splinterGeometry } from "./world.ts";

const CAPACITY = 320;
const GRAVITY = 20;

type Chip = {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  rotation: THREE.Euler;
  spin: THREE.Vector3;
  scale: THREE.Vector3;
  resting: boolean;
};

/** Fresh splinters thrown out by each chop. They stay where they land until the pool wraps around. */
export class Chips {
  private readonly mesh: THREE.InstancedMesh;
  private readonly chips: (Chip | undefined)[] = [];
  private readonly dummy = new THREE.Object3D();
  private next = 0;

  constructor(scene: THREE.Scene, material: THREE.MeshStandardMaterial) {
    this.mesh = new THREE.InstancedMesh(splinterGeometry(), material, CAPACITY);
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < CAPACITY; i += 1) {
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  burst(origin: THREE.Vector3, normal: THREE.Vector3, count: number): void {
    for (let i = 0; i < count; i += 1) {
      const length = 0.035 + Math.random() ** 2.4 * 0.24;
      const side = Math.random() < 0.5 ? -1 : 1;
      this.chips[this.next] = {
        position: origin.clone().add(new THREE.Vector3(random(-0.2, 0.2), random(-0.1, 0.05), random(-0.2, 0.2))),
        velocity: normal
          .clone()
          .multiplyScalar(side * random(0.8, 4.6))
          .add(new THREE.Vector3(random(-1.1, 1.1), random(1.4, 5.4), random(-1.1, 1.1))),
        rotation: new THREE.Euler(random(0, 6), random(0, 6), random(0, 6)),
        spin: new THREE.Vector3(random(-16, 16), random(-16, 16), random(-16, 16)),
        scale: new THREE.Vector3(length, random(0.012, 0.028), 0.008 + length * random(0.1, 0.3)),
        resting: false,
      };
      this.next = (this.next + 1) % CAPACITY;
    }
  }

  update(dt: number): void {
    let moved = false;
    this.chips.forEach((chip, index) => {
      if (!chip || chip.resting) {
        return;
      }
      moved = true;
      chip.velocity.y -= GRAVITY * dt;
      chip.velocity.multiplyScalar(1 - 0.8 * dt);
      chip.position.addScaledVector(chip.velocity, dt);
      chip.rotation.x += chip.spin.x * dt;
      chip.rotation.y += chip.spin.y * dt;
      chip.rotation.z += chip.spin.z * dt;
      const overStump = Math.hypot(chip.position.x, chip.position.z) < STUMP_RADIUS * 0.95;
      const floor = (overStump && chip.position.y > STUMP_HEIGHT - 0.25 ? STUMP_HEIGHT : 0) + 0.018;
      if (chip.position.y < floor && chip.velocity.y < 0) {
        chip.position.y = floor;
        if (chip.velocity.y < -2.4) {
          chip.velocity.set(chip.velocity.x * 0.4, -chip.velocity.y * 0.22, chip.velocity.z * 0.4);
        } else {
          chip.resting = true;
          chip.rotation.x = random(-0.2, 0.2);
          chip.rotation.z = random(-0.2, 0.2);
        }
      }
      this.dummy.position.copy(chip.position);
      this.dummy.rotation.copy(chip.rotation);
      this.dummy.scale.copy(chip.scale);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(index, this.dummy.matrix);
    });
    if (moved) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
