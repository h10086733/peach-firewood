import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { noise2, random } from "./noise.ts";

const STREAM_HALF_WIDTH = 0.95;
const FALLING_PETALS = 28;
const PETAL_COLORS = ["#f3d3d6", "#eec0c6", "#f7e6e4", "#e5adb7"];

type Mood = {
  sky: THREE.Color;
  horizon: THREE.Color;
  sun: THREE.Color;
  sunPower: number;
  ambient: number;
  lantern: number;
};

const mood = (sky: string, horizon: string, sun: string, sunPower: number, ambient: number, lantern: number): Mood => ({
  sky: new THREE.Color(sky),
  horizon: new THREE.Color(horizon),
  sun: new THREE.Color(sun),
  sunPower,
  ambient,
  lantern,
});

/** Dawn, noon, dusk, night. Each finished bundle of firewood moves the day on by one. */
const MOODS = [
  mood("#8fb4c4", "#f3cdbb", "#ffd9b0", 4.4, 0.6, 0),
  mood("#6fa9cf", "#d9e6dc", "#fff4e0", 5.4, 0.72, 0),
  mood("#69608f", "#f0946a", "#ff9c5c", 3.8, 0.42, 14),
  mood("#0f1a38", "#33456b", "#9fb8f0", 1.3, 0.2, 30),
];

/** Center line of the stream that runs behind the chopping block. */
function streamAt(x: number): number {
  return -5.3 + Math.sin(x * 0.34) * 0.75 + Math.sin(x * 0.13 + 1) * 0.6;
}

export function inStream(x: number, z: number): boolean {
  return Math.abs(z - streamAt(x)) < STREAM_HALF_WIDTH + 0.12;
}

/** The peach valley around the chopping block: sky, hills, trees, water, petals and lantern. */
export class Grove {
  private readonly current: Mood = { ...MOODS[0], sky: MOODS[0].sky.clone(), horizon: MOODS[0].horizon.clone(), sun: MOODS[0].sun.clone() };
  private target = MOODS[0];
  private readonly time = { value: 0 };
  private readonly fog = new THREE.Fog("#f3cdbb", 13, 88);
  private readonly lantern = new THREE.PointLight("#ffb05c", 0, 14, 1.6);
  private readonly paper = new THREE.MeshStandardMaterial({ color: "#e8583f", emissive: "#ff7a2e", roughness: 0.8 });
  private readonly petals: THREE.InstancedMesh;
  private readonly drift: { x: number; y: number; z: number; phase: number; fall: number }[] = [];
  private readonly dummy = new THREE.Object3D();

  private readonly scene: THREE.Scene;
  private readonly sun: THREE.DirectionalLight;
  private readonly bark: THREE.Material;

  constructor(scene: THREE.Scene, sun: THREE.DirectionalLight, bark: THREE.Material, detail: number) {
    this.scene = scene;
    this.sun = sun;
    this.bark = bark;
    scene.fog = this.fog;
    this.addSky();
    this.addHills();
    this.addTrees(detail);
    this.addStream();
    this.addLantern();
    this.addFallenPetals(Math.round(420 * detail));
    this.petals = this.addFallingPetals();
    this.applyMood();
  }

  setPhase(phase: number): void {
    this.target = MOODS[phase % MOODS.length];
  }

  update(time: number, dt: number): void {
    this.time.value = time;
    const ease = 1 - Math.exp(-dt * 0.9);
    this.current.sky.lerp(this.target.sky, ease);
    this.current.horizon.lerp(this.target.horizon, ease);
    this.current.sun.lerp(this.target.sun, ease);
    for (const key of ["sunPower", "ambient", "lantern"] as const) {
      this.current[key] += (this.target[key] - this.current[key]) * ease;
    }
    this.applyMood();

    this.drift.forEach((petal, i) => {
      petal.y -= petal.fall * dt;
      petal.x += (0.32 + Math.sin(time * 1.1 + petal.phase) * 0.3) * dt;
      if (petal.y < 0.02) {
        petal.y = random(4, 6.5);
        petal.x = random(-7, 5);
      }
      this.dummy.position.set(petal.x, petal.y, petal.z);
      this.dummy.rotation.set(time * 1.6 + petal.phase, petal.phase * 3, Math.sin(time * 2 + petal.phase));
      this.dummy.scale.setScalar(0.055);
      this.dummy.updateMatrix();
      this.petals.setMatrixAt(i, this.dummy.matrix);
    });
    this.petals.instanceMatrix.needsUpdate = true;
  }

  private applyMood(): void {
    this.fog.color.copy(this.current.horizon);
    this.sun.color.copy(this.current.sun);
    this.sun.intensity = this.current.sunPower;
    this.scene.environmentIntensity = this.current.ambient;
    this.lantern.intensity = this.current.lantern;
    this.paper.emissiveIntensity = 0.08 + this.current.lantern * 0.07;
  }

  private addSky(): void {
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { sky: { value: this.current.sky }, horizon: { value: this.current.horizon } },
      vertexShader: /* glsl */ `
        varying float height;
        void main() {
          height = normalize(position).y;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 sky;
        uniform vec3 horizon;
        varying float height;
        void main() {
          gl_FragColor = vec4(mix(horizon, sky, smoothstep(0.02, 0.42, height)), 1.0);
        }`,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(76, 32, 16), material);
    dome.frustumCulled = false;
    this.scene.add(dome);
  }

  /** Three misty ridges. The fog separates them into layers, as in an ink landscape. */
  private addHills(): void {
    [30, 39, 48].forEach((radius, layer) => {
      const position: number[] = [];
      const index: number[] = [];
      const steps = 180;
      for (let i = 0; i <= steps; i += 1) {
        const angle = (i / steps) * Math.PI * 2;
        const x = Math.sin(angle);
        const z = Math.cos(angle);
        const ridge = noise2(x * 2.6 + layer * 9, z * 2.6) * 0.5 + 0.5;
        const crag = noise2(x * 9 + layer * 5, z * 9) * 0.5 + 0.5;
        const top = 1.2 + layer * 1.6 + ridge * (4 + layer * 2.4) + crag * 1.1;
        position.push(x * radius, -0.5, z * radius, x * radius, top, z * radius);
        if (i < steps) {
          const a = i * 2;
          index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
      geometry.setIndex(index);
      geometry.computeVertexNormals();
      const material = new THREE.MeshLambertMaterial({ color: "#3f6358", side: THREE.DoubleSide });
      this.scene.add(new THREE.Mesh(geometry, material));
    });
  }

  private addTrees(detail: number): void {
    const wood: THREE.BufferGeometry[] = [];
    const tips: THREE.Vector3[] = [];
    const up = new THREE.Vector3(0, 1, 0);

    const grow = (from: THREE.Vector3, direction: THREE.Vector3, length: number, radius: number, depth: number): void => {
      const to = from.clone().addScaledVector(direction, length);
      const limb = new THREE.CylinderGeometry(radius * 0.68, radius, length * 1.06, depth > 2 ? 9 : 5);
      limb.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, direction));
      const middle = from.clone().lerp(to, 0.5);
      limb.translate(middle.x, middle.y, middle.z);
      wood.push(limb);
      if (depth <= 1) {
        tips.push(from.clone().lerp(to, 0.4), to);
      }
      if (depth === 0) {
        return;
      }
      const forks = depth > 2 ? 3 : 2;
      const turn = random(0, Math.PI * 2);
      for (let i = 0; i < forks; i += 1) {
        const angle = turn + (i / forks) * Math.PI * 2 + random(-0.4, 0.4);
        const spread = random(0.55, 0.95);
        const next = direction
          .clone()
          .add(new THREE.Vector3(Math.cos(angle) * spread, random(-0.12, 0.25), Math.sin(angle) * spread))
          .normalize();
        grow(to, next, length * random(0.66, 0.82), radius * 0.62, depth - 1);
      }
    };

    // The camera stays on the near side of the valley, so trees only fill the far side.
    const count = 7;
    for (let i = 0; i < count; i += 1) {
      const angle = 1.62 + (i / (count - 1)) * (Math.PI * 2 - 3.24);
      let radius = i % 2 ? random(12.5, 16) : random(8.4, 10.5);
      while (inStream(Math.sin(angle) * radius, Math.cos(angle) * radius)) {
        radius += 0.8;
      }
      const root = new THREE.Vector3(Math.sin(angle) * radius, -0.1, Math.cos(angle) * radius);
      const lean = new THREE.Vector3(random(-0.25, 0.25), 1, random(-0.25, 0.25)).normalize();
      grow(root, lean, random(1.25, 1.7), random(0.17, 0.25), 4);
    }
    const trunks = new THREE.Mesh(mergeGeometries(wood), this.bark);
    trunks.castShadow = true;
    this.scene.add(trunks);
    wood.forEach((geometry) => geometry.dispose());

    const perTip = Math.max(5, Math.round(9 * detail));
    const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.8 });
    const blossoms = new THREE.InstancedMesh(blossomGeometry(), material, tips.length * perTip);
    const tint = new THREE.Color();
    for (let i = 0; i < blossoms.count; i += 1) {
      const tip = tips[i % tips.length];
      this.dummy.position.set(tip.x + random(-0.42, 0.42), tip.y + random(-0.32, 0.36), tip.z + random(-0.42, 0.42));
      this.dummy.rotation.set(random(0, 6.3), random(0, 6.3), random(0, 6.3));
      this.dummy.scale.setScalar(random(0.09, 0.19));
      this.dummy.updateMatrix();
      blossoms.setMatrixAt(i, this.dummy.matrix);
      blossoms.setColorAt(i, tint.set(PETAL_COLORS[i % PETAL_COLORS.length]));
    }
    blossoms.frustumCulled = false;
    this.scene.add(blossoms);
  }

  private addStream(): void {
    const position: number[] = [];
    const index: number[] = [];
    const steps = 120;
    for (let i = 0; i <= steps; i += 1) {
      const x = (i / steps - 0.5) * 70;
      const z = streamAt(x);
      position.push(x, 0.02, z - STREAM_HALF_WIDTH, x, 0.02, z + STREAM_HALF_WIDTH);
      if (i < steps) {
        const a = i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    const water = new THREE.MeshStandardMaterial({ color: "#4f8583", roughness: 0.12, metalness: 0.25 });
    water.onBeforeCompile = (shader) => {
      shader.uniforms.flow = this.time;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vWater;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWater = position.xz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vWater;\nuniform float flow;")
        .replace(
          "#include <normal_fragment_maps>",
          /* glsl */ `
          float along = vWater.x * 3.0 - flow * 1.5;
          vec2 ripple = vec2(
            cos(along + sin(vWater.y * 5.0 + flow)),
            cos(vWater.y * 8.0 + sin(along * 0.7) * 2.0)
          ) + 0.5 * vec2(cos(along * 2.7 + vWater.y * 4.0), sin(along * 1.9 - vWater.y * 9.0));
          normal = normalize(normal + (viewMatrix * vec4(ripple.x, 0.0, ripple.y, 0.0)).xyz * 0.09);
          `,
        );
    };
    const mesh = new THREE.Mesh(geometry, water);
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    const stone = new THREE.IcosahedronGeometry(1, 2);
    const points = stone.attributes.position;
    for (let i = 0; i < points.count; i += 1) {
      const [x, y, z] = [points.getX(i), points.getY(i), points.getZ(i)];
      const bump = 1 + noise2(x * 1.7 + 3, z * 1.7 + y * 1.3) * 0.28;
      points.setXYZ(i, x * bump, y * bump, z * bump);
    }
    stone.computeVertexNormals();
    const stones = new THREE.InstancedMesh(stone, new THREE.MeshStandardMaterial({ roughness: 0.88 }), 260);
    const tint = new THREE.Color();
    for (let i = 0; i < stones.count; i += 1) {
      const x = random(-17, 17);
      const side = i % 2 ? 1 : -1;
      const size = 0.08 + Math.random() ** 2.5 * 0.3;
      this.dummy.position.set(x, size * 0.16, streamAt(x) + side * (STREAM_HALF_WIDTH + random(-0.16, 0.2)));
      this.dummy.rotation.set(random(-0.3, 0.3), random(0, 6.3), random(-0.3, 0.3));
      this.dummy.scale.set(size * random(0.9, 1.5), size * random(0.5, 0.8), size);
      this.dummy.updateMatrix();
      stones.setMatrixAt(i, this.dummy.matrix);
      stones.setColorAt(i, tint.setHSL(random(0.08, 0.5), 0.05, random(0.2, 0.42)));
    }
    stones.castShadow = true;
    stones.receiveShadow = true;
    stones.frustumCulled = false;
    this.scene.add(stones);
  }

  private addLantern(): void {
    const group = new THREE.Group();
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, turn = 0): void => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, 0);
      mesh.rotation.z = turn;
      mesh.castShadow = material !== this.paper;
      group.add(mesh);
    };
    const dark = new THREE.MeshStandardMaterial({ color: "#2d211b", roughness: 0.9 });
    add(new THREE.CylinderGeometry(0.05, 0.075, 2.7, 9), this.bark, 0, 1.3);
    add(new THREE.CylinderGeometry(0.03, 0.04, 0.95, 7), this.bark, 0.36, 2.52, Math.PI / 2 - 0.1);
    add(new THREE.CylinderGeometry(0.006, 0.006, 0.24, 4), dark, 0.72, 2.44);
    const body = new THREE.SphereGeometry(0.23, 24, 16);
    body.scale(1, 1.12, 1);
    add(body, this.paper, 0.72, 2.08);
    add(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 16), dark, 0.72, 2.34);
    add(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 16), dark, 0.72, 1.82);
    this.lantern.position.set(0.72, 2.05, 0.35);
    group.add(this.lantern);
    group.position.set(-2.75, 0, -1.7);
    this.scene.add(group);
  }

  private addFallenPetals(count: number): void {
    const mesh = this.petalMesh(count);
    for (let i = 0; i < count; i += 1) {
      const angle = random(0, Math.PI * 2);
      const radius = 1.05 + Math.random() ** 0.75 * 10;
      this.dummy.position.set(Math.cos(angle) * radius, random(0.03, 0.12), Math.sin(angle) * radius);
      this.dummy.rotation.set(-Math.PI / 2 + random(-0.5, 0.5), random(-0.4, 0.4), random(0, 6.3));
      this.dummy.scale.setScalar(random(0.035, 0.065));
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
    }
    mesh.receiveShadow = true;
  }

  private addFallingPetals(): THREE.InstancedMesh {
    for (let i = 0; i < FALLING_PETALS; i += 1) {
      this.drift.push({
        x: random(-7, 6),
        y: random(0, 6),
        z: random(-7, 3),
        phase: random(0, 6.3),
        fall: random(0.2, 0.42),
      });
    }
    return this.petalMesh(FALLING_PETALS);
  }

  private petalMesh(count: number): THREE.InstancedMesh {
    const petal = new THREE.CircleGeometry(1, 7);
    petal.scale(0.68, 1, 1);
    const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.7 });
    const mesh = new THREE.InstancedMesh(petal, material, count);
    const tint = new THREE.Color();
    for (let i = 0; i < count; i += 1) {
      mesh.setColorAt(i, tint.set(PETAL_COLORS[i % PETAL_COLORS.length]));
    }
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }
}

/** Five cupped petals around a center. */
function blossomGeometry(): THREE.BufferGeometry {
  const petals = Array.from({ length: 5 }, (_, i) => {
    const petal = new THREE.CircleGeometry(0.5, 5);
    petal.scale(0.8, 1, 1);
    petal.translate(0, 0.52, 0);
    petal.rotateX(0.45);
    petal.rotateZ((i / 5) * Math.PI * 2);
    return petal;
  });
  return mergeGeometries(petals);
}
