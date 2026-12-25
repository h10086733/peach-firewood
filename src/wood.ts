import * as THREE from "three";
import outlines from "./outlines.json";
import { noise2, random } from "./noise.ts";

export type CutPlane = { nx: number; nz: number; seed: number };

/** One side of a log's cross-section. `cut` is null where the side is still bark. */
export type Edge = {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  u0: number;
  u1: number;
  cut: CutPlane | null;
};

export type WoodShape = {
  kind: number;
  height: number;
  scale: number;
  seed: number;
  edges: Edge[];
};

export const LOG_KINDS = outlines.length;

const BARK_ROWS = 18;
const CUT_ROWS = 24;
const CUT_STEP = 0.024;
const CUT_ROUGHNESS = 0.042;
/** Raised slivers per unit of cut width. */
const SLIVERS = 30;
const TEXTURE_SPAN = 1.5;

export function createLog(kind: number, height: number, scale: number): WoodShape {
  const radii = outlines[kind].r;
  const count = radii.length;
  const edges: Edge[] = [];
  const at = (index: number) => {
    const angle = (index / count) * Math.PI * 2;
    const radius = radii[index % count] * scale;
    return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
  };
  for (let i = 0; i < count; i += 1) {
    const a = at(i);
    const b = at(i + 1);
    edges.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z, u0: i / count, u1: (i + 1) / count, cut: null });
  }
  return { kind, height, scale, seed: Math.random() * 100, edges };
}

export function area(shape: WoodShape): number {
  let sum = 0;
  for (const e of shape.edges) {
    sum += e.x0 * e.z1 - e.x1 * e.z0;
  }
  return Math.abs(sum) / 2;
}

export function centroid(shape: WoodShape): { x: number; z: number } {
  let x = 0;
  let z = 0;
  let sum = 0;
  for (const e of shape.edges) {
    const cross = e.x0 * e.z1 - e.x1 * e.z0;
    sum += cross;
    x += (e.x0 + e.x1) * cross;
    z += (e.z0 + e.z1) * cross;
  }
  return { x: x / (3 * sum), z: z / (3 * sum) };
}

export function extent(shape: WoodShape, nx: number, nz: number): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const e of shape.edges) {
    const d = e.x0 * nx + e.z0 * nz;
    min = Math.min(min, d);
    max = Math.max(max, d);
  }
  return { min, max };
}

/** Splits along the plane `p · n = offset`, or returns null if the plane does not cut cleanly through. */
export function split(
  shape: WoodShape,
  nx: number,
  nz: number,
  offset: number,
): { front: WoodShape; back: WoodShape; mid: { x: number; z: number } } | null {
  const plane: CutPlane = { nx, nz, seed: Math.random() * 100 };
  const front = clip(shape.edges, nx, nz, offset, 1, plane);
  const back = clip(shape.edges, nx, nz, offset, -1, plane);
  if (!front || !back) {
    return null;
  }
  const face = front.find((edge) => edge.cut === plane);
  if (!face) {
    return null;
  }
  return {
    front: { ...shape, edges: front },
    back: { ...shape, edges: back },
    mid: { x: (face.x0 + face.x1) / 2, z: (face.z0 + face.z1) / 2 },
  };
}

function clip(
  edges: Edge[],
  nx: number,
  nz: number,
  offset: number,
  sign: number,
  plane: CutPlane,
): Edge[] | null {
  const kept: Edge[] = [];
  for (const e of edges) {
    const a = (e.x0 * nx + e.z0 * nz - offset) * sign;
    const b = (e.x1 * nx + e.z1 * nz - offset) * sign;
    if (a < 0 && b < 0) {
      continue;
    }
    if (a >= 0 && b >= 0) {
      kept.push(e);
      continue;
    }
    const t = a / (a - b);
    const x = e.x0 + (e.x1 - e.x0) * t;
    const z = e.z0 + (e.z1 - e.z0) * t;
    const u = e.u0 + (e.u1 - e.u0) * t;
    kept.push(a >= 0 ? { ...e, x1: x, z1: z, u1: u } : { ...e, x0: x, z0: z, u0: u });
  }
  const closed: Edge[] = [];
  let gaps = 0;
  for (let i = 0; i < kept.length; i += 1) {
    const e = kept[i];
    const next = kept[(i + 1) % kept.length];
    closed.push(e);
    if (Math.hypot(e.x1 - next.x0, e.z1 - next.z0) > 1e-5) {
      gaps += 1;
      closed.push({ x0: e.x1, z0: e.z1, x1: next.x0, z1: next.z0, u0: 0, u1: 0, cut: plane });
    }
  }
  return gaps === 1 && closed.length >= 3 ? closed : null;
}

export function hullPoints(shape: WoodShape): Float32Array {
  const points: number[] = [];
  shape.edges.forEach((e, index) => {
    const previous = shape.edges[(index + shape.edges.length - 1) % shape.edges.length];
    const isCorner = e.cut !== null || previous.cut !== null;
    if (isCorner || index % 4 === 0) {
      points.push(e.x0, 0, e.z0, e.x0, shape.height, e.z0);
    }
  });
  return new Float32Array(points);
}

export function buildGeometry(shape: WoodShape): THREE.BufferGeometry {
  const { height, scale, kind } = shape;
  const outline = outlines[kind];
  const position: number[] = [];
  const uv: number[] = [];
  const color: number[] = [];
  const indices: [number[], number[], number[]] = [[], [], []];
  const rim: { x: number; z: number; edge: Edge; t: number }[] = [];

  const radiusAt = (x: number, z: number): number => {
    const slot = ((Math.atan2(z, x) / (Math.PI * 2) + 1) % 1) * outline.r.length;
    const lower = Math.floor(slot);
    const from = outline.r[lower % outline.r.length];
    const to = outline.r[(lower + 1) % outline.r.length];
    return (from + (to - from) * (slot - lower)) * scale;
  };

  /** Split wood is darker in the heart, pale in the sapwood, and brown just under the bark. */
  const woodTint = (x: number, z: number): [number, number, number] => {
    const reach = Math.hypot(x, z) / radiusAt(x, z);
    const heart = 1 - THREE.MathUtils.smoothstep(reach + noise2(x * 9, z * 9 + shape.seed) * 0.07, 0.24, 0.5);
    const inner = THREE.MathUtils.smoothstep(reach, 0.9, 0.98);
    return [1 - heart * 0.13 - inner * 0.48, 1 - heart * 0.27 - inner * 0.6, 1 - heart * 0.4 - inner * 0.68];
  };

  const place = (x: number, y: number, z: number, edge: Edge, t: number): [number, number, number] => {
    const angle = Math.atan2(z, x);
    const edgeness = Math.min(1, Math.hypot(x, z) / radiusAt(x, z)) ** 8;
    const bump =
      noise2(Math.cos(angle) * 5 + shape.seed, Math.sin(angle) * 5 + y * 1.6) * 0.042 +
      noise2(Math.cos(angle) * 16 + shape.seed, Math.sin(angle) * 16 + y * 4) * 0.018;
    let px = x * (1 + bump * edgeness);
    let pz = z * (1 + bump * edgeness);
    if (edge.cut) {
      const { nx, nz, seed } = edge.cut;
      const along = -x * nz + z * nx;
      const length = Math.hypot(edge.x1 - edge.x0, edge.z1 - edge.z0);
      const fade = Math.min(1, (Math.min(t, 1 - t) * length) / 0.06);
      const fibre =
        noise2(along * 5 + seed, y * 0.9 + seed) * 0.55 +
        // Torn fibres leave sharp ridges running with the grain.
        (0.5 - Math.abs(noise2(along * 15 + seed, y * 0.8 + seed))) * 0.55 +
        noise2(along * 40 + seed, y * 1.6) * 0.16;
      px += nx * fibre * fade * CUT_ROUGHNESS;
      pz += nz * fibre * fade * CUT_ROUGHNESS;
    }
    return [px, y, pz];
  };

  const push = (p: [number, number, number], u: number, v: number, tint = [1, 1, 1]): number => {
    position.push(...p);
    color.push(...tint);
    uv.push(u, v);
    return position.length / 3 - 1;
  };

  const strip = (samples: { x: number; z: number; edge: Edge; t: number; u: number }[], rows: number, group: number) => {
    const start = position.length / 3;
    for (const s of samples) {
      const tint = group === 1 ? woodTint(s.x, s.z) : undefined;
      for (let row = 0; row <= rows; row += 1) {
        const y = (row / rows) * height;
        push(place(s.x, y, s.z, s.edge, s.t), s.u, y / TEXTURE_SPAN, tint);
      }
    }
    const stride = rows + 1;
    for (let i = 0; i < samples.length - 1; i += 1) {
      for (let row = 0; row < rows; row += 1) {
        const a = start + i * stride + row;
        const b = a + stride;
        indices[group].push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  };

  /** Slivers still rooted in the cut face, with their free ends lifting away from it. */
  const addSlivers = (edge: Edge, length: number): void => {
    const dx = (edge.x1 - edge.x0) / length;
    const dz = (edge.z1 - edge.z0) / length;
    const count = Math.round(length * SLIVERS);
    for (let i = 0; i < count; i += 1) {
      const t = random(0.05, 0.95);
      const x = edge.x0 + dx * length * t;
      const z = edge.z0 + dz * length * t;
      const long = random(0.07, 0.3);
      const upward = Math.random() < 0.5 ? 1 : -1;
      const atEnd = Math.random() < 0.45;
      const root = upward > 0 ? random(0.02, height - long) : random(long, height - 0.02);
      const y = atEnd ? (upward > 0 ? height - long * 0.75 : long * 0.75) : root;
      const width = random(0.007, 0.022);
      const lift = random(0.008, 0.04);
      const [ax, , az] = place(x, y, z, edge, t);
      const tip: [number, number, number] = [ax + dz * lift, y + upward * long, az - dx * lift];
      const left: [number, number, number] = [ax - dx * width, y, az - dz * width];
      const right: [number, number, number] = [ax + dx * width, y, az + dz * width];
      const tint = woodTint(x, z).map((value) => value * random(0.82, 1.08));
      const u = t * length;
      for (const [a, b] of [
        [left, right],
        [right, left],
      ]) {
        indices[1].push(push(a, u, 0, tint), push(b, u + 0.02, 0, tint), push(tip, u + 0.01, long, tint));
      }
    }
  };

  const firstCut = shape.edges.findIndex((edge) => edge.cut);
  const ordered =
    firstCut < 0 ? shape.edges : [...shape.edges.slice(firstCut), ...shape.edges.slice(0, firstCut)];
  let bark: { x: number; z: number; edge: Edge; t: number; u: number }[] = [];
  const flushBark = () => {
    if (bark.length > 1) {
      strip(bark, BARK_ROWS, 0);
    }
    bark = [];
  };

  for (const edge of ordered) {
    if (!edge.cut) {
      const last = bark[bark.length - 1];
      if (last && Math.abs(last.u - edge.u0 * 2) > 1e-4) {
        flushBark();
      }
      if (bark.length === 0) {
        bark.push({ x: edge.x0, z: edge.z0, edge, t: 0, u: edge.u0 * 2 });
      }
      bark.push({ x: edge.x1, z: edge.z1, edge, t: 1, u: edge.u1 * 2 });
      rim.push({ x: edge.x0, z: edge.z0, edge, t: 0 });
      continue;
    }
    flushBark();
    const { nx, nz, seed } = edge.cut;
    const length = Math.hypot(edge.x1 - edge.x0, edge.z1 - edge.z0);
    const steps = Math.max(2, Math.ceil(length / CUT_STEP));
    const samples = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const x = edge.x0 + (edge.x1 - edge.x0) * t;
      const z = edge.z0 + (edge.z1 - edge.z0) * t;
      samples.push({ x, z, edge, t, u: (-x * nz + z * nx) / TEXTURE_SPAN + seed });
      if (i < steps) {
        rim.push({ x, z, edge, t });
      }
    }
    strip(samples, CUT_ROWS, 1);
    addSlivers(edge, length);
  }
  flushBark();

  for (const y of [0, height]) {
    const ring = rim.map((r) => place(r.x, y, r.z, r.edge, r.t));
    const start = position.length / 3;
    for (const p of ring) {
      push(p, outline.cx + p[0] / scale, 1 - (outline.cy + p[2] / scale));
    }
    const contour = ring.map((p) => new THREE.Vector2(p[0], p[2]));
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, [])) {
      const turn =
        (contour[b].x - contour[a].x) * (contour[c].y - contour[a].y) -
        (contour[b].y - contour[a].y) * (contour[c].x - contour[a].x);
      const facesUp = turn < 0;
      if (facesUp === y > 0) {
        indices[2].push(start + a, start + b, start + c);
      } else {
        indices[2].push(start + a, start + c, start + b);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
  geometry.setIndex(indices.flat());
  let offset = 0;
  indices.forEach((list, group) => {
    geometry.addGroup(offset, list.length, group);
    offset += list.length;
  });
  geometry.computeVertexNormals();
  return geometry;
}
