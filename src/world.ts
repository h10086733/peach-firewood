import * as THREE from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Grove, inStream } from "./grove.ts";
import { fbm, noise2, random } from "./noise.ts";
import { LOG_KINDS } from "./wood.ts";

export const STUMP_HEIGHT = 0.98;
export const STUMP_RADIUS = 0.92;

const SUN_DIRECTION = new THREE.Vector3(0.7, 0.82, 0.34).normalize();
const MEADOW_RADIUS = 11;

export type Assets = {
  bark: THREE.MeshStandardMaterial;
  face: THREE.MeshStandardMaterial;
  /** `face` with per-vertex heartwood and sapwood color, for split pieces only. */
  cut: THREE.MeshStandardMaterial;
  ends: THREE.MeshStandardMaterial[];
  stumpBark: THREE.MeshStandardMaterial;
  stumpTop: THREE.MeshStandardMaterial;
  ground: { grass: THREE.Texture; dirt: THREE.Texture; normal: THREE.Texture; arm: THREE.Texture };
  environment: THREE.DataTexture;
  axe: THREE.Object3D;
};

export async function loadAssets(onProgress: (ratio: number) => void): Promise<Assets> {
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_url, loaded, total) => onProgress(loaded / total);
  const base = import.meta.env.BASE_URL;
  const textures = new THREE.TextureLoader(manager);

  const load = async (name: string, color = false): Promise<THREE.Texture> => {
    const texture = await textures.loadAsync(`${base}textures/${name}.webp`);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 8;
    if (color) {
      texture.colorSpace = THREE.SRGBColorSpace;
    }
    return texture;
  };
  const surface = async (name: string, options: THREE.MeshStandardMaterialParameters, arm = true) => {
    const [map, normalMap, packed] = await Promise.all([
      load(`${name}_diff`, true),
      load(`${name}_nor`),
      arm ? load(`${name}_arm`) : null,
    ]);
    return new THREE.MeshStandardMaterial({
      map,
      normalMap,
      ...(packed ? { aoMap: packed, roughnessMap: packed } : {}),
      ...options,
    });
  };

  const [bark, face, stumpBark, stumpTop, ends, grass, dirt, normal, arm, environment, axe] = await Promise.all([
    surface("bark", { color: "#cfc6bb", normalScale: new THREE.Vector2(1.7, 1.7) }),
    surface("split", { color: "#e6d2b0", roughness: 0.82, normalScale: new THREE.Vector2(0.9, 0.9) }, false),
    surface("stump_bark", { color: "#a08674", normalScale: new THREE.Vector2(2, 2) }),
    surface("stump_end", { color: "#a79a96", roughness: 0.92, normalScale: new THREE.Vector2(1.6, 1.6) }, false),
    Promise.all(
      Array.from({ length: LOG_KINDS }, (_, kind) =>
        surface(`end${kind}`, { color: "#e2d6c0", roughness: 0.84, normalScale: new THREE.Vector2(0.8, 0.8) }, false),
      ),
    ),
    load("grass_diff", true),
    load("dirt_diff", true),
    load("grass_nor"),
    load("grass_arm"),
    new HDRLoader(manager).loadAsync(`${base}env/forest.hdr`),
    new GLTFLoader(manager).loadAsync(`${base}models/axe/axe.gltf`),
  ]);

  const grain = face.map;
  if (grain) {
    grain.center.set(0.5, 0.5);
    grain.rotation = Math.PI / 2;
  }
  const cut = face.clone();
  cut.vertexColors = true;
  environment.mapping = THREE.EquirectangularReflectionMapping;
  return {
    bark,
    face,
    cut,
    ends,
    stumpBark,
    stumpTop,
    ground: { grass, dirt, normal, arm },
    environment,
    axe: axe.scene,
  };
}

/** Bare-earth amount, 0 (thick grass) to 1 (dirt). Shared by the ground shader and the grass planting. */
function bareness(x: number, z: number): number {
  const patches = fbm(x * 0.42 + 11, z * 0.42 - 4) * 0.5 + 0.5;
  const trodden = Math.max(0, 1 - Math.hypot(x, z) / 2.6) * 0.28;
  return THREE.MathUtils.smoothstep(patches + trodden, 0.5, 0.92);
}

export class World {
  readonly scene = new THREE.Scene();
  readonly stumpOutline: Float32Array;
  readonly grove: Grove;
  private readonly wind = { value: 0 };
  private readonly branches: THREE.Group[] = [];

  constructor(assets: Assets, renderer: THREE.WebGLRenderer, detail: number) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromEquirectangular(assets.environment).texture;
    pmrem.dispose();
    assets.environment.dispose();

    this.grove = new Grove(this.scene, this.addSun(), assets.stumpBark, detail);
    this.addGround(assets);
    this.addGrass(Math.round(13000 * detail));
    this.addLitter(Math.round(1500 * detail), assets.face.normalMap);
    this.stumpOutline = this.addStump(assets);
    this.addCanopy();
  }

  update(time: number, dt: number): void {
    this.wind.value = time;
    this.grove.update(time, dt);
    this.branches.forEach((branch, index) => {
      const phase = time * (0.55 + index * 0.13) + index * 1.9;
      branch.position.x = Math.sin(phase) * 0.16 + Math.sin(phase * 2.7) * 0.05;
      branch.position.z = Math.cos(phase * 0.8) * 0.13;
      branch.rotation.y = Math.sin(phase * 0.6) * 0.012;
    });
  }

  private addSun(): THREE.DirectionalLight {
    const sun = new THREE.DirectionalLight("#fff3df", 5.6);
    sun.position.copy(SUN_DIRECTION).multiplyScalar(24);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.radius = 2.5;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    const { camera } = sun.shadow;
    camera.left = -9;
    camera.right = 9;
    camera.top = 9;
    camera.bottom = -9;
    camera.near = 2;
    camera.far = 40;
    this.scene.add(sun);
    return sun;
  }

  private addGround({ ground }: Assets): void {
    const size = 256;
    const span = MEADOW_RADIUS * 2;
    const mask = new Uint8Array(size * size * 4);
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        const x = (column / (size - 1) - 0.5) * span;
        const z = (row / (size - 1) - 0.5) * span;
        const offset = (row * size + column) * 4;
        mask[offset] = bareness(x, z) * 255;
        mask[offset + 1] = (fbm(x * 0.9 - 5, z * 0.9 + 9) * 0.5 + 0.5) * 255;
        mask[offset + 3] = 255;
      }
    }
    const maskTexture = new THREE.DataTexture(mask, size, size);
    maskTexture.magFilter = THREE.LinearFilter;
    maskTexture.minFilter = THREE.LinearFilter;
    maskTexture.wrapS = THREE.MirroredRepeatWrapping;
    maskTexture.wrapT = THREE.MirroredRepeatWrapping;
    maskTexture.needsUpdate = true;

    const material = new THREE.MeshStandardMaterial({
      map: ground.grass,
      normalMap: ground.normal,
      aoMap: ground.arm,
      roughness: 0.95,
      normalScale: new THREE.Vector2(1.4, 1.4),
    });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.dirtMap = { value: ground.dirt };
      shader.uniforms.maskMap = { value: maskTexture };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vGround;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGround = position.xz;");
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying vec2 vGround;\nuniform sampler2D dirtMap;\nuniform sampler2D maskMap;",
        )
        .replace(
          "#include <map_fragment>",
          /* glsl */ `
          vec4 mask = texture2D(maskMap, vGround / ${span.toFixed(1)} + 0.5);
          vec3 grassColor = texture2D(map, vMapUv).rgb;
          vec2 turned = mat2(0.8, -0.6, 0.6, 0.8) * vGround * 0.23;
          grassColor = mix(grassColor, texture2D(map, turned).rgb, 0.45);
          grassColor *= mix(vec3(0.13, 0.25, 0.07), vec3(0.27, 0.42, 0.13), mask.g);
          vec3 dirtColor = texture2D(dirtMap, vMapUv * 0.8).rgb * vec3(0.72, 0.68, 0.58);
          diffuseColor.rgb *= mix(grassColor, dirtColor, mask.r * 0.9);
          `,
        );
    };

    const geometry = new THREE.PlaneGeometry(120, 120);
    geometry.rotateX(-Math.PI / 2);
    const positions = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    for (let i = 0; i < positions.count; i += 1) {
      uv.setXY(i, positions.getX(i) / 2.6, positions.getZ(i) / 2.6);
    }
    const plane = new THREE.Mesh(geometry, material);
    plane.receiveShadow = true;
    this.scene.add(plane);
  }

  private addGrass(count: number): void {
    const position: number[] = [];
    const color: number[] = [];
    const index: number[] = [];
    const segments = 2;
    for (let blade = 0; blade < 6; blade += 1) {
      const angle = random(0, Math.PI * 2);
      const height = random(0.55, 1);
      const lean = random(0.1, 0.55);
      const width = random(0.045, 0.08);
      const rootX = random(-0.32, 0.32);
      const rootZ = random(-0.32, 0.32);
      const start = position.length / 3;
      for (let i = 0; i <= segments; i += 1) {
        const t = i / segments;
        const bend = lean * t * t;
        const half = width * (1 - t ** 1.6) * 0.5 + 0.001;
        const x = rootX + Math.cos(angle) * bend;
        const z = rootZ + Math.sin(angle) * bend;
        const y = height * (t - 0.18 * lean * t * t);
        const shade = 0.3 + 0.7 * t;
        position.push(x - Math.sin(angle) * half, y, z + Math.cos(angle) * half);
        color.push(shade, shade, shade * 0.9);
        if (i === segments) {
          const a = start + i * 2;
          index.push(a - 2, a - 1, a);
          break;
        }
        position.push(x + Math.sin(angle) * half, y, z - Math.cos(angle) * half);
        color.push(shade, shade, shade * 0.9);
        if (i < segments - 1) {
          const a = start + i * 2;
          index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
    geometry.setAttribute(
      "normal",
      new THREE.Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3),
    );
    geometry.setIndex(index);

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.62,
      side: THREE.DoubleSide,
    });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.wind = this.wind;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float wind;")
        .replace(
          "#include <begin_vertex>",
          /* glsl */ `
          #include <begin_vertex>
          vec2 root = instanceMatrix[3].xz;
          float gust = sin(wind * 1.7 + root.x * 0.9 + root.y * 0.6) + 0.5 * sin(wind * 4.1 + root.x * 3.0);
          transformed.xz += vec2(0.09, 0.05) * gust * position.y * position.y;
          `,
        );
      // Blades are lit as part of the lawn from both sides, so back faces keep the upward normal.
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <normal_fragment_begin>",
        "#include <normal_fragment_begin>\nnormal = normalize(vNormal);",
      );
    };

    const mesh = new THREE.InstancedMesh(geometry, material, count);
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    let placed = 0;
    let attempts = 0;
    while (placed < count && attempts < count * 12) {
      attempts += 1;
      // Denser near the stump, where the lens is in focus.
      const radius = Math.random() ** 0.68 * MEADOW_RADIUS;
      const angle = random(0, Math.PI * 2);
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const bare = bareness(x, z);
      if (radius < STUMP_RADIUS + 0.04 || inStream(x, z) || Math.random() < bare * 0.93) {
        continue;
      }
      const tall = random(0.09, 0.26) * (1.15 - bare * 0.5);
      dummy.position.set(x, -0.01, z);
      dummy.rotation.set(0, random(0, Math.PI * 2), 0);
      dummy.scale.set(random(0.28, 0.42), tall, random(0.28, 0.42));
      dummy.updateMatrix();
      mesh.setMatrixAt(placed, dummy.matrix);
      const dry = Math.random() < 0.08 ? 0.06 : 0;
      tint.setHSL(0.29 - dry * 2.2 + random(-0.03, 0.02), random(0.45, 0.68), random(0.09, 0.2) + dry);
      mesh.setColorAt(placed, tint);
      placed += 1;
    }
    mesh.count = placed;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** Old chips, bark flakes and twigs lying in the grass. */
  private addLitter(count: number, normalMap: THREE.Texture | null): void {
    const palette = ["#c9b594", "#b09a7b", "#94826b", "#84725f", "#a8967f", "#5c4b3d", "#40352c"];
    const material = new THREE.MeshStandardMaterial({ roughness: 0.92, normalMap });
    const variants = 4;
    const tint = new THREE.Color();
    const dummy = new THREE.Object3D();
    for (let variant = 0; variant < variants; variant += 1) {
      const amount = Math.floor(count / variants);
      const mesh = new THREE.InstancedMesh(splinterGeometry(), material, amount);
      let placed = 0;
      while (placed < amount) {
        const radius = STUMP_RADIUS * 0.95 + Math.random() ** 1.35 * (MEADOW_RADIUS - 2);
        const angle = random(0, Math.PI * 2);
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        if (inStream(x, z)) {
          continue;
        }
        const pile = noise2(x * 0.55 + 31, z * 0.55 + 8) * 0.5 + 0.5;
        if (Math.random() > pile * 0.9 + bareness(x, z) * 0.35) {
          continue;
        }
        const length = 0.04 + Math.random() ** 4 * 0.42;
        dummy.position.set(x, random(0.012, 0.05), z);
        dummy.rotation.set(random(-0.28, 0.28), random(0, Math.PI * 2), random(-0.3, 0.3));
        dummy.scale.set(length, random(0.5, 1.1) * (0.03 + length * 0.12), 0.01 + length * random(0.08, 0.26));
        dummy.updateMatrix();
        mesh.setMatrixAt(placed, dummy.matrix);
        const pick = Math.floor(Math.random() * palette.length);
        mesh.setColorAt(placed, tint.set(palette[pick]).multiplyScalar(random(0.75, 1.05)));
        placed += 1;
      }
      mesh.castShadow = variant === 0;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
  }

  private addStump(assets: Assets): Float32Array {
    const around = 144;
    const rows = 18;
    const radiusAt = (angle: number) =>
      STUMP_RADIUS *
      (1 +
        0.045 * Math.cos(angle * 2 + 0.7) +
        0.04 * Math.cos(angle * 3 + 2.1) +
        0.028 * Math.cos(angle * 7 + 0.4) +
        0.022 * noise2(Math.cos(angle) * 6, Math.sin(angle) * 6));
    const point = (i: number, t: number): [number, number, number] => {
      const angle = (i / around) * Math.PI * 2;
      const flare = 1 + 0.1 * (1 - t) ** 3 - 0.02 * t;
      const furrow =
        noise2(Math.cos(angle) * 9, Math.sin(angle) * 9 + t * 0.6) * 0.03 +
        noise2(Math.cos(angle) * 24, Math.sin(angle) * 24 + t * 2.4) * 0.016;
      const worn = t > 0.95 ? 0.012 : 0;
      const radius = radiusAt(angle) * flare + furrow - worn;
      const sag = t === 1 ? noise2(Math.cos(angle) * 4 + 9, Math.sin(angle) * 4) * 0.012 : 0;
      return [Math.cos(angle) * radius, t * STUMP_HEIGHT + sag - (t === 0 ? 0.05 : 0), Math.sin(angle) * radius];
    };

    const side = { position: [] as number[], uv: [] as number[], index: [] as number[] };
    for (let i = 0; i <= around; i += 1) {
      for (let row = 0; row <= rows; row += 1) {
        side.position.push(...point(i, row / rows));
        side.uv.push((i / around) * 3, ((row / rows) * STUMP_HEIGHT) / 1.9);
        if (i < around && row < rows) {
          const a = i * (rows + 1) + row;
          const b = a + rows + 1;
          side.index.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
    }
    const top = { position: [0, STUMP_HEIGHT, 0], uv: [0.5, 0.51], index: [] as number[] };
    const rings = 5;
    for (let ring = 1; ring <= rings; ring += 1) {
      for (let i = 0; i < around; i += 1) {
        const [x, y, z] = point(i, 1);
        const f = ring / rings;
        const angle = (i / around) * Math.PI * 2;
        top.position.push(x * f, STUMP_HEIGHT + (y - STUMP_HEIGHT) * f, z * f);
        top.uv.push(0.5 + Math.cos(angle) * 0.43 * f, 0.51 - Math.sin(angle) * 0.43 * f);
        const next = (i + 1) % around;
        const outer = 1 + (ring - 1) * around;
        if (ring === 1) {
          top.index.push(0, outer + next, outer + i);
        } else {
          const inner = outer - around;
          top.index.push(inner + i, inner + next, outer + i, inner + next, outer + next, outer + i);
        }
      }
    }
    for (const [data, material] of [
      [side, assets.stumpBark],
      [top, assets.stumpTop],
    ] as const) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(data.position, 3));
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(data.uv, 2));
      geometry.setIndex(data.index);
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }

    const hull: number[] = [];
    for (let i = 0; i < around; i += 6) {
      const [x, , z] = point(i, 1);
      hull.push(x, STUMP_HEIGHT, z, x * 1.04, 0, z * 1.04);
    }
    return new Float32Array(hull);
  }

  /** Leaves and branches above the frame. They are never seen, only their moving shadows are. */
  private addCanopy(): void {
    const leaf = new THREE.CircleGeometry(0.5, 5);
    leaf.scale(1, 0.52, 1);
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const facing = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), SUN_DIRECTION);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(facing);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(facing);
    const dummy = new THREE.Object3D();

    for (let layer = 0; layer < 2; layer += 1) {
      const group = new THREE.Group();
      const center = SUN_DIRECTION.clone().multiplyScalar(14 + layer * 1.2);
      const leaves = new THREE.InstancedMesh(leaf, material, 2400);
      const twigs = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.5, 1, 1, 5), material, 16);
      let leafCount = 0;
      for (let branch = 0; branch < 16; branch += 1) {
        const angle = random(0, Math.PI * 2);
        const start = new THREE.Vector2(random(-9, 9), random(-9, 9));
        const length = random(2.5, 5.5);
        const step = new THREE.Vector2(Math.cos(angle), Math.sin(angle));
        const middle = start.clone().addScaledVector(step, length / 2);
        if (middle.length() > 1.7) {
          dummy.position.copy(center).addScaledVector(right, middle.x).addScaledVector(up, middle.y);
          const direction = right.clone().multiplyScalar(step.x).addScaledVector(up, step.y);
          dummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
          dummy.scale.set(0.05, length, 0.05);
          dummy.updateMatrix();
          twigs.setMatrixAt(branch, dummy.matrix);
        } else {
          twigs.setMatrixAt(branch, new THREE.Matrix4().makeScale(0, 0, 0));
        }
        for (let i = 0; i < 150 && leafCount < 2400; i += 1) {
          const along = start.clone().addScaledVector(step, Math.random() * length * 1.1);
          along.x += (Math.random() + Math.random() - 1) * 1.1;
          along.y += (Math.random() + Math.random() - 1) * 1.1;
          // A gap in the leaves keeps the chopping block in the sun.
          if (along.length() < 1.35 && Math.random() < 0.95) {
            continue;
          }
          dummy.position.copy(center).addScaledVector(right, along.x).addScaledVector(up, along.y);
          dummy.quaternion.copy(facing);
          dummy.rotateZ(random(0, Math.PI * 2));
          dummy.rotateX(random(-0.9, 0.9));
          dummy.scale.setScalar(random(0.18, 0.42));
          dummy.updateMatrix();
          leaves.setMatrixAt(leafCount, dummy.matrix);
          leafCount += 1;
        }
      }
      leaves.count = leafCount;
      for (const mesh of [leaves, twigs]) {
        mesh.castShadow = true;
        mesh.frustumCulled = false;
        group.add(mesh);
      }
      this.branches.push(group);
      this.scene.add(group);
    }
  }
}

/** A thin sliver one unit long: straight along the grain, broken unevenly at both ends. */
export function splinterGeometry(): THREE.BufferGeometry {
  const box = new THREE.BoxGeometry(1, 1, 1, 3, 1, 2);
  const position = box.attributes.position;
  const seed = Math.random() * 50;
  const slant = random(-0.35, 0.35);
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const end = Math.abs(x) > 0.49 ? 1 : 0;
    const narrowing = x > 0 ? 1 - x * 1.3 : 1 + x * 0.5;
    position.setX(i, x - end * Math.sign(x) * (0.16 + 0.16 * noise2(z * 9 + seed, x)) + z * slant * 0.3);
    position.setZ(i, z * narrowing + 0.16 * noise2(x * 3 + seed, z > 0 ? 2 : 9));
    position.setY(i, position.getY(i) + 0.7 * noise2(x * 2 + seed, 4));
  }
  const geometry = box.toNonIndexed();
  geometry.computeVertexNormals();
  return geometry;
}
