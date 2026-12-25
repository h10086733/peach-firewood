import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { WoodAudio } from "./audio.ts";
import { Chips } from "./chips.ts";
import { random } from "./noise.ts";
import { LensPass } from "./post.ts";
import {
  LOG_KINDS,
  area,
  buildGeometry,
  centroid,
  createLog,
  extent,
  hullPoints,
  split,
  type WoodShape,
} from "./wood.ts";
import { Woodpile } from "./woodpile.ts";
import { STUMP_HEIGHT, STUMP_RADIUS, World, loadAssets, type Assets } from "./world.ts";

type Piece = {
  shape: WoodShape;
  size: number;
  mesh: THREE.Mesh;
  body: RAPIER.RigidBody;
  colliderHandle: number;
  speed: number;
  quietUntil: number;
  /** Set once the piece has been retired and is sinking out of sight. */
  sinking: number | null;
};

type Chop = {
  piece: Piece;
  normal: THREE.Vector2;
  offset: number;
  impact: THREE.Vector3;
  time: number;
  struck: boolean;
};

const GRAVITY = 22;
const STEP = 1 / 90;
const LOG_HEIGHT = 1.12;
const LOG_SCALE = 1.06;
const MIN_SPLIT_AREA = 0.07;
const MIN_THICKNESS = 0.07;
const MAX_LOOSE_PIECES = 16;
const SWING_TIME = 0.32;
/** Share of the swing spent raising the axe before it comes down. */
const RAISE = 0.38;
/** On impact the world almost stops for a moment, which makes the blow feel heavy. */
const HOLD_TIME = 0.06;
const HOLD_SPEED = 0.06;
const RECOVER_TIME = 0.42;
const AXE_SCALE = 3.5;
const DRAG_THRESHOLD = 7;
const MAX_COAST = 2.2;
/** The trees fill the far side of the valley, so the view swings between these limits. */
const MAX_YAW = 1.15;
const UP = new THREE.Vector3(0, 1, 0);

let rapier: typeof RAPIER;

async function loadRapier(): Promise<typeof RAPIER> {
  const module = await import("@dimforge/rapier3d-compat");
  rapier = module.default;
  await rapier.init();
  return rapier;
}

export type Progress = { splits: number; goal: number; bundles: number };

type Hooks = { onFirstChop: () => void; onProgress: (progress: Progress) => void };

export class FirewoodGame {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera = new THREE.PerspectiveCamera(36, 1, 0.5, 100);
  private readonly lens: LensPass;
  private readonly audio = new WoodAudio();
  private readonly raycaster = new THREE.Raycaster();
  private readonly assets: Assets;
  private readonly world: World;
  private readonly physics: RAPIER.World;
  private readonly events: RAPIER.EventQueue;
  private readonly chips: Chips;
  private readonly axe = new THREE.Group();
  private readonly axeArm = new THREE.Group();
  private readonly hooks: Hooks;
  private readonly woodpile: Woodpile;
  private splits = 0;
  private bundles = 0;

  private pieces: Piece[] = [];
  private chop: Chop | null = null;
  private queued: PointerEvent | null = null;
  private incoming: { shape: WoodShape; mesh: THREE.Mesh; velocity: number } | null = null;
  private emptyFor = 0;
  private logIndex = 0;

  private yaw = 0.25;
  private pitch = 0.26;
  private yawSpeed = 0;
  private pitchSpeed = 0;
  private distance = 8;
  private shake = 0;
  private dip = 0;
  private hold = 0;
  private readonly calmMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private pointer: { id: number; x: number; y: number; time: number; travelled: number } | null = null;

  private pixelRatio: number;
  private frameTimes: number[] = [];
  private clock = 0;
  private lastFrame = 0;
  private accumulator = 0;

  static async create(
    canvas: HTMLCanvasElement,
    hooks: Hooks & { onLoad: (ratio: number) => void },
  ): Promise<FirewoodGame> {
    const [assets] = await Promise.all([loadAssets(hooks.onLoad), loadRapier()]);
    // Let the loader paint once more before the scene is built.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    return new FirewoodGame(canvas, assets, hooks);
  }

  private constructor(canvas: HTMLCanvasElement, assets: Assets, hooks: Hooks) {
    this.canvas = canvas;
    this.assets = assets;
    this.hooks = hooks;
    this.renderer = new THREE.WebGLRenderer({ canvas, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    const touch = window.matchMedia("(pointer: coarse)").matches;
    this.pixelRatio = Math.min(window.devicePixelRatio, touch ? 1.6 : 2);

    this.lens = new LensPass(touch ? 16 : 28);
    this.world = new World(assets, this.renderer, touch ? 0.65 : 1);
    this.chips = new Chips(this.world.scene, assets.face);
    this.woodpile = new Woodpile(this.world.scene, assets);
    this.physics = new rapier.World({ x: 0, y: -GRAVITY, z: 0 });
    this.events = new rapier.EventQueue(true);
    this.physics.timestep = STEP;
    this.physics.createCollider(rapier.ColliderDesc.cuboid(60, 1, 60).setTranslation(0, -1, 0).setFriction(1.1));
    const stump = rapier.ColliderDesc.convexHull(this.world.stumpOutline);
    if (!stump) {
      throw new Error("stump collider could not be built");
    }
    this.physics.createCollider(stump.setFriction(0.85));
    this.buildAxe();
    this.addLog(this.nextLogShape(), 0);

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    window.addEventListener("resize", this.resize);
    document.addEventListener("visibilitychange", () => this.audio.setPaused(document.hidden));
    this.resize();
    this.renderer.setAnimationLoop(this.tick);
  }

  setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
  }

  private buildAxe(): void {
    const model = this.assets.axe;
    model.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        node.castShadow = true;
      }
    });
    // In the model the handle runs along y and the blade points to +z. Turn it so the blade
    // points down, the handle runs towards +z, and the cutting edge sits at the origin.
    const oriented = new THREE.Group();
    const basis = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(-1, 0, 0),
      new THREE.Vector3(0, 0, -1),
      new THREE.Vector3(0, -1, 0),
    );
    oriented.quaternion.setFromRotationMatrix(basis);
    oriented.scale.setScalar(AXE_SCALE);
    model.position.set(0, -0.335, -0.17);
    oriented.add(model);
    const tilt = new THREE.Group();
    tilt.rotation.x = -0.3;
    tilt.add(oriented);

    const grip = new THREE.Vector3(0, 0, 0.62 * AXE_SCALE).applyEuler(tilt.rotation);
    this.axeArm.position.copy(grip);
    tilt.position.copy(grip).negate();
    this.axeArm.add(tilt);
    this.axe.add(this.axeArm);
    this.axe.visible = false;
    this.world.scene.add(this.axe);
  }

  private nextLogShape(): WoodShape {
    const kind = this.logIndex % LOG_KINDS;
    this.logIndex += 1;
    return createLog(kind, LOG_HEIGHT * random(0.93, 1.08), LOG_SCALE * random(0.94, 1.05));
  }

  private createMesh(shape: WoodShape): THREE.Mesh {
    const mesh = new THREE.Mesh(buildGeometry(shape), [
      this.assets.bark,
      this.assets.cut,
      this.assets.ends[shape.kind],
    ]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.world.scene.add(mesh);
    return mesh;
  }

  private addLog(shape: WoodShape, yaw: number): Piece | null {
    return this.addPiece(
      shape,
      new THREE.Vector3(0, STUMP_HEIGHT + 0.012, 0),
      new THREE.Quaternion().setFromAxisAngle(UP, yaw),
    );
  }

  private addPiece(shape: WoodShape, position: THREE.Vector3, rotation: THREE.Quaternion): Piece | null {
    const hull = rapier.ColliderDesc.convexHull(hullPoints(shape));
    if (!hull) {
      return null;
    }
    const body = this.physics.createRigidBody(
      rapier.RigidBodyDesc.dynamic()
        .setTranslation(position.x, position.y, position.z)
        .setRotation(rotation)
        .setAngularDamping(0.7)
        .setLinearDamping(0.08)
        .setCcdEnabled(true),
    );
    const collider = this.physics.createCollider(
      hull
        .setDensity(1)
        .setFriction(0.8)
        .setRestitution(0.12)
        .setActiveEvents(rapier.ActiveEvents.COLLISION_EVENTS),
      body,
    );
    const piece: Piece = {
      shape,
      size: area(shape),
      mesh: this.createMesh(shape),
      body,
      colliderHandle: collider.handle,
      speed: 0,
      quietUntil: this.clock + 0.12,
      sinking: null,
    };
    piece.mesh.position.copy(position);
    piece.mesh.quaternion.copy(rotation);
    this.pieces.push(piece);
    return piece;
  }

  private discard(piece: Piece): void {
    if (piece.sinking === null) {
      this.physics.removeRigidBody(piece.body);
    }
    this.world.scene.remove(piece.mesh);
    piece.mesh.geometry.dispose();
    this.pieces = this.pieces.filter((other) => other !== piece);
  }

  private isStanding(piece: Piece): boolean {
    if (piece.sinking !== null) {
      return false;
    }
    const upright = Math.abs(UP.clone().applyQuaternion(piece.mesh.quaternion).y);
    // Slivers can end up leaning on the pile around the stump. Those no longer need chopping.
    const needed = piece.size < MIN_SPLIT_AREA ? 0.97 : 0.86;
    return upright > needed && this.isOnStump(piece);
  }

  private isOnStump(piece: Piece): boolean {
    const center = this.centerOf(piece);
    return center.y > STUMP_HEIGHT * 0.9 && Math.hypot(center.x, center.z) < STUMP_RADIUS * 1.25;
  }

  private centerOf(piece: Piece): THREE.Vector3 {
    const middle = centroid(piece.shape);
    return new THREE.Vector3(middle.x, piece.shape.height / 2, middle.z)
      .applyQuaternion(piece.mesh.quaternion)
      .add(piece.mesh.position);
  }

  private onPointerDown = (event: PointerEvent): void => {
    this.audio.unlock();
    if (this.pointer) {
      return;
    }
    this.canvas.setPointerCapture(event.pointerId);
    this.pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, travelled: 0 };
    this.yawSpeed = 0;
    this.pitchSpeed = 0;
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.pointer?.id !== event.pointerId) {
      return;
    }
    const dx = event.clientX - this.pointer.x;
    const dy = event.clientY - this.pointer.y;
    this.pointer.x = event.clientX;
    this.pointer.y = event.clientY;
    this.pointer.travelled += Math.hypot(dx, dy);
    if (this.pointer.travelled > DRAG_THRESHOLD) {
      this.canvas.classList.add("is-dragging");
      const turn = -dx * 0.0056;
      const tilt = dy * 0.003;
      this.yaw += turn;
      this.pitch += tilt;
      const seconds = Math.max(0.008, (event.timeStamp - this.pointer.time) / 1000);
      this.yawSpeed = THREE.MathUtils.clamp(turn / seconds, -MAX_COAST, MAX_COAST);
      this.pitchSpeed = THREE.MathUtils.clamp(tilt / seconds, -MAX_COAST, MAX_COAST);
    }
    this.pointer.time = event.timeStamp;
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (this.pointer?.id !== event.pointerId) {
      return;
    }
    const tapped = this.pointer.travelled <= DRAG_THRESHOLD;
    this.pointer = null;
    this.canvas.classList.remove("is-dragging");
    if (!tapped) {
      return;
    }
    if (this.chop) {
      this.queued = event;
    } else {
      this.startChop(event);
    }
  };

  private onPointerCancel = (): void => {
    this.pointer = null;
    this.canvas.classList.remove("is-dragging");
  };

  /** Finds the wood under the tap, widening the search a little so thin pieces are easy to hit. */
  private pick(event: PointerEvent): { piece: Piece; point: THREE.Vector3; ray: THREE.Vector3 } | null {
    const bounds = this.canvas.getBoundingClientRect();
    const targets = this.pieces.filter((piece) => piece.sinking === null);
    const meshes = targets.map((piece) => piece.mesh);
    for (const reach of [0, 12, 26]) {
      const directions = reach === 0 ? 1 : 8;
      for (let i = 0; i < directions; i += 1) {
        const angle = (i / directions) * Math.PI * 2;
        const x = event.clientX + Math.cos(angle) * reach - bounds.left;
        const y = event.clientY + Math.sin(angle) * reach - bounds.top;
        this.raycaster.setFromCamera(
          new THREE.Vector2((x / bounds.width) * 2 - 1, -(y / bounds.height) * 2 + 1),
          this.camera,
        );
        const hit = this.raycaster.intersectObjects(meshes, false)[0];
        const piece = hit && targets.find((item) => item.mesh === hit.object);
        if (piece && (reach === 0 || this.isStanding(piece))) {
          return { piece, point: hit.point, ray: this.raycaster.ray.direction.clone() };
        }
      }
    }
    return null;
  }

  private startChop(event: PointerEvent): void {
    const target = this.pick(event);
    if (!target) {
      return;
    }
    const { piece, point, ray } = target;
    const toLocal = piece.mesh.quaternion.clone().invert();
    const standing = this.isStanding(piece);
    // The cut always follows the grain. Upright wood splits away from the viewer, fallen wood straight down.
    const along = (standing ? ray : UP).clone().applyQuaternion(toLocal);
    const length = Math.hypot(along.x, along.z);
    if (length < 1e-3) {
      return;
    }
    const normal = new THREE.Vector2(-along.z / length, along.x / length);
    const local = piece.mesh.worldToLocal(point.clone());
    const range = extent(piece.shape, normal.x, normal.y);
    const margin = Math.min(MIN_THICKNESS, (range.max - range.min) * 0.4);
    const offset = THREE.MathUtils.clamp(
      local.x * normal.x + local.z * normal.y,
      range.min + margin,
      range.max - margin,
    );

    let impact = point.clone();
    const preview = split(piece.shape, normal.x, normal.y, offset);
    if (standing && preview) {
      const upright = UP.clone().applyQuaternion(piece.mesh.quaternion).y > 0;
      impact = piece.mesh.localToWorld(
        new THREE.Vector3(preview.mid.x, upright ? piece.shape.height : 0, preview.mid.z),
      );
    }
    let facing = this.yaw;
    if (!standing) {
      const grain = UP.clone().applyQuaternion(piece.mesh.quaternion);
      facing = Math.atan2(grain.x, grain.z);
      if (Math.cos(facing - this.yaw) < 0) {
        facing += Math.PI;
      }
    }
    this.axe.position.copy(impact);
    this.axe.rotation.y = facing + (standing ? 0.16 : 0);
    this.axe.visible = true;
    this.chop = { piece, normal, offset, impact, time: 0, struck: false };
    this.poseAxe();
  }

  private poseAxe(): void {
    if (!this.chop) {
      return;
    }
    const { time, struck } = this.chop;
    if (!struck) {
      const t = Math.min(1, time / SWING_TIME);
      const raise = Math.min(1, t / RAISE);
      const fall = Math.max(0, (t - RAISE) / (1 - RAISE));
      this.axeArm.rotation.x = (1.35 + 0.6 * (1 - (1 - raise) ** 2)) * (1 - fall ** 2.6);
      this.axe.rotation.z = -0.42 * (1 - fall);
      return;
    }
    const t = Math.max(0, (time - SWING_TIME - 0.07) / (RECOVER_TIME - 0.07));
    this.axeArm.rotation.x = -0.05 + 1.7 * t * t;
    this.axe.rotation.z = -0.35 * t;
  }

  private updateChop(dt: number): void {
    const chop = this.chop;
    if (!chop) {
      return;
    }
    const before = chop.time;
    chop.time += dt;
    const release = SWING_TIME * RAISE;
    if (before < release && chop.time >= release) {
      this.audio.swing(this.panOf(chop.impact));
    }
    if (!chop.struck && chop.time >= SWING_TIME) {
      chop.struck = true;
      this.strike(chop);
    }
    this.poseAxe();
    if (chop.time >= SWING_TIME + RECOVER_TIME) {
      this.finishChop();
    } else if (this.queued && chop.time >= SWING_TIME + 0.14) {
      this.finishChop();
    }
  }

  private finishChop(): void {
    this.chop = null;
    this.axe.visible = false;
    const next = this.queued;
    this.queued = null;
    if (next) {
      this.startChop(next);
    }
  }

  private strike({ piece, normal, offset, impact }: Chop): void {
    if (!this.pieces.includes(piece) || piece.sinking !== null) {
      return;
    }
    this.hooks.onFirstChop();
    this.shake = 1;
    this.dip = 1;
    this.hold = HOLD_TIME;
    navigator.vibrate?.([24, 30, 10]);
    const pan = this.panOf(impact);
    const across = new THREE.Vector3(normal.x, 0, normal.y).applyQuaternion(piece.mesh.quaternion);
    const halves = piece.size >= MIN_SPLIT_AREA ? split(piece.shape, normal.x, normal.y, offset) : null;
    if (!halves) {
      const away = this.centerOf(piece).setY(0);
      const push = away.lengthSq() > 0.01 ? away.normalize() : across;
      this.shove(piece, push, 1.5, 3.4, 2.6);
      this.audio.play("knock", 0.9, 1.15, pan);
      this.chips.burst(impact, across, 4);
      return;
    }

    this.audio.split(piece.size, pan);
    this.chips.burst(impact, across, 13 + Math.round(piece.size * 14));
    this.countSplit();
    const standing = this.isStanding(piece);
    const position = piece.mesh.position.clone();
    const rotation = piece.mesh.quaternion.clone();
    this.discard(piece);
    for (const [shape, sign] of [
      [halves.front, 1],
      [halves.back, -1],
    ] as const) {
      const half = this.addPiece(shape, position.clone().addScaledVector(across, sign * 0.012), rotation);
      if (!half) {
        continue;
      }
      const range = extent(shape, normal.x, normal.y);
      const thickness = range.max - range.min;
      const share = 1 - half.size / piece.size;
      const topples = standing && thickness < 0.31;
      const push = across.clone().multiplyScalar(sign);
      this.shove(half, push, 1.05 + share * 0.95, topples ? 2.3 + share * 1.2 : 0.4, 0.5);
    }
  }

  /** Bundles get larger as the day goes on: 8 splits for the first, up to 16. */
  private get goal(): number {
    return Math.min(16, 8 + this.bundles * 2);
  }

  private countSplit(): void {
    this.splits += 1;
    if (this.splits >= this.goal) {
      this.splits = 0;
      this.bundles += 1;
      this.woodpile.add();
      this.world.grove.setPhase(this.bundles);
      this.audio.pluck(this.bundles);
    }
    this.hooks.onProgress({ splits: this.splits, goal: this.goal, bundles: this.bundles });
  }

  /** Slides a piece sideways while tipping its top the same way. */
  private shove(piece: Piece, direction: THREE.Vector3, speed: number, tip: number, hop = 0): void {
    const axis = UP.clone().cross(direction).normalize();
    const lift = (piece.shape.height / 2) * tip * 0.5;
    piece.body.setLinvel(
      { x: direction.x * (speed + lift), y: hop, z: direction.z * (speed + lift) },
      true,
    );
    piece.body.setAngvel({ x: axis.x * tip, y: random(-0.25, 0.25), z: axis.z * tip }, true);
  }

  private panOf(point: THREE.Vector3): number {
    return point.clone().project(this.camera).x * 0.6;
  }

  private stepPhysics(dt: number): void {
    this.accumulator = Math.min(this.accumulator + dt, STEP * 8);
    while (this.accumulator >= STEP) {
      this.accumulator -= STEP;
      for (const piece of this.pieces) {
        if (piece.sinking === null) {
          const v = piece.body.linvel();
          const w = piece.body.angvel();
          piece.speed = Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z) * 0.3;
        }
      }
      this.physics.step(this.events);
      this.events.drainCollisionEvents((a, b, started) => {
        if (started) {
          this.onContact(a, b);
        }
      });
    }
    for (const piece of this.pieces) {
      if (piece.sinking === null) {
        piece.mesh.position.copy(piece.body.translation());
        piece.mesh.quaternion.copy(piece.body.rotation());
      }
    }
  }

  private onContact(a: number, b: number): void {
    const first = this.pieces.find((piece) => piece.colliderHandle === a && piece.sinking === null);
    const second = this.pieces.find((piece) => piece.colliderHandle === b && piece.sinking === null);
    const mover = !second || (first && first.speed >= second.speed) ? first : second;
    if (!mover || mover.speed < 0.9 || this.clock < mover.quietUntil) {
      return;
    }
    mover.quietUntil = this.clock + 0.11;
    const center = this.centerOf(mover);
    const strength = Math.min(1, (mover.speed - 0.5) / 6);
    const rate = THREE.MathUtils.clamp(1.3 - mover.size * 0.7, 0.82, 1.3);
    const onGrass = !(first && second) && center.y < STUMP_HEIGHT * 0.75;
    if (onGrass) {
      this.audio.land(strength, rate, this.panOf(center));
      this.audio.play("knock", strength * 0.16, rate * 0.8, this.panOf(center));
    } else {
      this.audio.play("knock", 0.15 + strength * 0.7, rate, this.panOf(center));
    }
  }

  private updateLogs(dt: number): void {
    if (this.incoming) {
      this.dropIncoming(dt);
      return;
    }
    if (this.chop || this.pieces.some((piece) => this.isStanding(piece))) {
      this.emptyFor = 0;
      return;
    }
    const before = this.emptyFor;
    this.emptyFor += dt;
    const leftovers = this.pieces.filter((piece) => piece.sinking === null && this.isOnStump(piece));
    if (before < 0.7 && this.emptyFor >= 0.7) {
      for (const piece of leftovers) {
        const away = this.centerOf(piece).setY(0);
        const direction = away.lengthSq() > 0.02 ? away.normalize() : new THREE.Vector3(1, 0, 0);
        this.shove(piece, direction, 2.4, 1.6, 2.8);
      }
    }
    if (this.emptyFor > 1.1 && (leftovers.length === 0 || this.emptyFor > 2.4)) {
      leftovers.forEach((piece) => this.discard(piece));
      this.emptyFor = 0;
      const shape = this.nextLogShape();
      const mesh = this.createMesh(shape);
      mesh.rotation.y = random(0, Math.PI * 2);
      mesh.position.y = STUMP_HEIGHT + 3.4;
      this.incoming = { shape, mesh, velocity: -2 };
      this.retireOldPieces();
    }
  }

  private dropIncoming(dt: number): void {
    const incoming = this.incoming;
    if (!incoming) {
      return;
    }
    incoming.velocity -= GRAVITY * dt;
    incoming.mesh.position.y += incoming.velocity * dt;
    if (incoming.mesh.position.y > STUMP_HEIGHT) {
      return;
    }
    this.incoming = null;
    this.world.scene.remove(incoming.mesh);
    incoming.mesh.geometry.dispose();
    this.addLog(incoming.shape, incoming.mesh.rotation.y);
    this.audio.play("knock", 0.95, 0.72);
    this.audio.land(0.8, 0.85, 0);
    this.shake = 0.5;
    this.dip = 0.6;
  }

  private retireOldPieces(): void {
    const loose = this.pieces.filter((piece) => piece.sinking === null);
    for (const piece of loose.slice(0, Math.max(0, loose.length - MAX_LOOSE_PIECES))) {
      this.physics.removeRigidBody(piece.body);
      piece.sinking = 0;
    }
  }

  private updateCamera(dt: number): void {
    if (!this.pointer) {
      const friction = Math.exp(-4.5 * dt);
      this.yawSpeed *= friction;
      this.pitchSpeed *= friction;
      this.yaw += this.yawSpeed * dt;
      this.pitch += this.pitchSpeed * dt;
    }
    this.pitch = THREE.MathUtils.clamp(this.pitch, 0.16, 0.95);
    this.yaw = THREE.MathUtils.clamp(this.yaw, -MAX_YAW, MAX_YAW);
    this.shake *= Math.exp(-13 * dt);
    this.dip *= Math.exp(-8 * dt);
    const motion = this.calmMotion ? 0 : 1;
    const height = 1.35 + motion * (Math.sin(this.clock * 62) * this.shake * 0.014 - this.dip * 0.035);
    const distance = this.distance * (1 - motion * this.dip * 0.022);
    const flat = Math.cos(this.pitch) * distance;
    this.camera.position.set(
      Math.sin(this.yaw) * flat,
      height + Math.sin(this.pitch) * distance,
      Math.cos(this.yaw) * flat,
    );
    this.camera.lookAt(0, height, 0);
  }

  private resize = (): void => {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    this.lens.setSize(Math.round(width * this.pixelRatio), Math.round(height * this.pixelRatio));
    this.camera.aspect = width / height;
    const slope = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.distance = Math.max(4.5 / slope, 3.7 / (slope * this.camera.aspect));
    this.camera.updateProjectionMatrix();
  };

  /** Lowers the render resolution on devices that cannot keep up. */
  private adaptQuality(elapsed: number): void {
    this.frameTimes.push(elapsed);
    if (this.frameTimes.length < 50) {
      return;
    }
    const median = this.frameTimes.sort((a, b) => a - b)[25];
    this.frameTimes = [];
    if (median > 0.026 && this.pixelRatio > 0.8) {
      this.pixelRatio = Math.max(0.8, this.pixelRatio * 0.82);
      this.resize();
    }
  }

  private tick = (now: number): void => {
    const elapsed = this.lastFrame ? (now - this.lastFrame) / 1000 : STEP;
    this.lastFrame = now;
    if (elapsed < 0.5) {
      this.adaptQuality(elapsed);
    }
    this.advance(Math.min(elapsed, 0.05));
    this.lens.render(this.renderer, this.world.scene, this.camera, this.distance);
  };

  /** Moves the whole game forward without drawing. */
  private advance(dt: number): void {
    this.clock += dt;
    const slowed = this.hold > 0 ? dt * HOLD_SPEED : dt;
    this.hold = Math.max(0, this.hold - dt);
    this.updateChop(slowed);
    this.stepPhysics(slowed);
    this.updateLogs(dt);
    this.chips.update(slowed);
    for (const piece of this.pieces) {
      if (piece.sinking !== null) {
        piece.sinking += dt;
        piece.mesh.position.y -= dt * 0.35;
        if (piece.sinking > 2) {
          this.discard(piece);
        }
      }
    }
    this.updateCamera(dt);
    this.woodpile.update(dt);
    this.world.update(this.clock, dt);
  }
}
