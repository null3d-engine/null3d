// Generation for concept A, From cube to city. Everything here returns numbers and typed arrays
// only, so the generation cache can keep it.
//
// One world holds both originals: the specimen's grooved cube (from specimen-gen.js) stands on a
// turntable inside a glass crown at the top of the city's tallest tower, and the night city of
// city.js spreads out below it, with a neon street, a river and lanes of flying cars.
import { mulberry32 } from '../lib/util.ts';

// ---- The specimen, in its own units (the studio group scales it up) ---------------------------
export const HALF = 0.6; // half the cube's edge
export const GAP = 0.03; // the groove between cubelets
export const CH = (2 * HALF - GAP) / 4; // half a cubelet's edge
export const OFF = CH + GAP / 2; // a cubelet's centre, on each axis
export const BEVEL = 0.042;
export const HEART_R = 0.42;
export const PLATTER = { radius: 1.1, top: 0.18 };
export const LIFT = PLATTER.top + HALF + 0.001; // the cube's centre above the turntable base

// ---- The world, in metres ------------------------------------------------------------------------
export const SC = 8 / HALF; // specimen units to metres: the cube is 16 m across
export const CELL = 50;
export const N = 22;
export const CITY_HALF = (N * CELL) / 2; // 550: road centre lines fall on multiples of 50
export const ROAD_HALF = 6;
export const RIVER_HALF = 28;
export const riverZ = (x: number): number => 170 + 70 * Math.sin(x / 210);
export const POND = { centre: [24, 640] as const, radius: 18, depth: 1.6 }; // the park's pond, a lake shape of the one water

export const FLOOR = 230; // the crown's floor, at the top of the tallest tower
export const CROWN_R = 66; // glass radius at the floor
export const CROWN_R_TOP = 72;
export const CROWN_H = 46; // glass wall height
export const TOWER_R = 26; // the shaft's radius
export const FLARE_Y = 192; // where the shaft flares out into the crown's underside

// The spire stands in the middle of a block, so no road runs into it.
export const SPIRE_C: readonly [x: number, z: number] = [225, -225];
export const SPIRE_H = 210;
export const STREET = { z: -200, x0: -450, x1: -150, facade: 9 }; // the neon street, along x
export const CUBE_Y = FLOOR + LIFT * SC; // the cube's centre, in metres
/** The presets stop's apartment: the middle of its floor, high in a slim tower east of the crown. */
export const ROOM = { x: 282, z: 124, floor: 150 } as const;

// Areas kept free of generated blocks: [minX, minZ, maxX, maxZ, kind]. Kind 2 removes the roads
// inside; kind 3 (the street district) keeps them.
export type Rect = readonly [minX: number, minZ: number, maxX: number, maxZ: number, kind: number];
export const CROWN_RECT: Rect = [-50, -50, 50, 50, 2];
export const SPIRE_RECT: Rect = [SPIRE_C[0] - 25, SPIRE_C[1] - 25, SPIRE_C[0] + 25, SPIRE_C[1] + 25, 2];
export const STREET_RECT: Rect = [STREET.x0, STREET.z - 50, STREET.x1, STREET.z + 50, 3];
// The presets stop's apartment tower east of the crown, and the lower building west of it whose
// rooftop screen the apartment looks out on. Two blocks, east to west.
export const ROOM_RECT: Rect = [200, 100, 300, 150, 2];
const RESERVED = [CROWN_RECT, SPIRE_RECT, STREET_RECT, ROOM_RECT];
export const HCELL = 4;
export const HN = Math.round((CITY_HALF * 2) / HCELL);

// Yields to the browser when the current slice has run long.
/** Gives the thread a moment between slices of a long generation. */
export type Checkpoint = () => Promise<void>;

const tick = async (checkpoint?: Checkpoint) => {
	const w = checkpoint?.();
	if (w) await w;
};

const smoothstep = (a: number, b: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

export const cubeletSign = (k: number, axis: number): 1 | -1 => ((k >> axis) & 1 ? 1 : -1);

// ---- The cube shell (from specimen-gen.js) ---------------------------------------------------------

function faceParam(t: number) {
	const flat = 1 - BEVEL / CH;
	const a = Math.abs(t);
	const knee = 0.68;
	const u = a < knee ? (a / knee) * flat : flat + ((a - knee) / (1 - knee)) * (1 - flat);
	return Math.sign(t) * u;
}

// The eight cubelets with rounded bevels, grooves between them and engraved rings on the outer
// faces. Tone weights (top, x side, z side, groove) pick the colours in the shader.
export interface ShellData {
	position: Float32Array;
	normal: Int16Array;
	tone: Uint8Array;
	index: Uint32Array;
}

export async function generateShell(n: number, checkpoint?: Checkpoint): Promise<ShellData> {
	const perFace = (n + 1) * (n + 1);
	const verts = 8 * 6 * perFace;
	const position = new Float32Array(verts * 3);
	const normal = new Int16Array(verts * 3);
	const tone = new Uint8Array(verts * 4);
	const index = new Uint32Array(8 * 6 * n * n * 6);
	const params = new Float32Array(n + 1);
	for (let i = 0; i <= n; i++) params[i] = faceParam((i / n) * 2 - 1);
	const e = CH - BEVEL;
	const spacing = (2 * CH) / n;
	const pitch = Math.max(0.03, spacing * 6.5);
	const depth = Math.min(pitch * 0.035, 0.0019);
	const k2 = (Math.PI * 2) / pitch;
	let v = 0;
	let t = 0;
	const p = [0, 0, 0];
	const nrm = [0, 0, 0];
	const Nn = [0, 0, 0];
	const T = [0, 0, 0];
	const B = [0, 0, 0];
	for (let c = 0; c < 8; c++) {
		const s = [cubeletSign(c, 0), cubeletSign(c, 1), cubeletSign(c, 2)];
		const centre = [s[0] * OFF, s[1] * OFF, s[2] * OFF];
		for (let axis = 0; axis < 3; axis++) {
			for (const sigma of [1, -1]) {
				Nn[0] = Nn[1] = Nn[2] = 0;
				T[0] = T[1] = T[2] = 0;
				B[0] = B[1] = B[2] = 0;
				Nn[axis] = sigma;
				const ta = sigma > 0 ? (axis + 1) % 3 : (axis + 2) % 3;
				const ba = sigma > 0 ? (axis + 2) % 3 : (axis + 1) % 3;
				T[ta] = 1;
				B[ba] = 1;
				const outer = sigma === s[axis] && !(axis === 1 && sigma < 0);
				const base = v;
				for (let j = 0; j <= n; j++) {
					for (let i = 0; i <= n; i++) {
						const u = params[i];
						const w = params[j];
						for (let q = 0; q < 3; q++) p[q] = (Nn[q] + T[q] * u + B[q] * w) * CH;
						let dl = 0;
						for (let q = 0; q < 3; q++) {
							const inner = Math.min(e, Math.max(-e, p[q]));
							nrm[q] = p[q] - inner;
							p[q] = inner;
							dl += nrm[q] * nrm[q];
						}
						dl = Math.sqrt(dl) || 1;
						for (let q = 0; q < 3; q++) {
							nrm[q] /= dl;
							p[q] = centre[q] + p[q] + nrm[q] * BEVEL;
						}
						let wt = 0;
						let wx = 0;
						let wz = 0;
						let wg = 0;
						for (let q = 0; q < 3; q++) {
							const d = nrm[q] * s[q];
							const w4 = d * d * d * d;
							if (d > 0) {
								if (q === 0) wx += w4;
								else if (q === 2) wz += w4;
								else if (s[1] > 0) wt += w4;
								else wx += w4;
							} else wg += w4;
						}
						const sum = wt + wx + wz + wg || 1;
						tone[v * 4] = Math.round((wt / sum) * 255);
						tone[v * 4 + 1] = Math.round((wx / sum) * 255);
						tone[v * 4 + 2] = Math.round((wz / sum) * 255);
						tone[v * 4 + 3] = Math.round((wg / sum) * 255);
						let nx = nrm[0];
						let ny = nrm[1];
						let nz = nrm[2];
						if (outer) {
							const fade = 1 - smoothstep(e - BEVEL * 0.9, e - BEVEL * 0.1, Math.max(Math.abs(u), Math.abs(w)) * CH);
							if (fade > 0) {
								const a = p[ta];
								const b = p[ba];
								const r = Math.hypot(a, b) || 1e-6;
								const h = -depth * (0.5 - 0.5 * Math.cos(k2 * r)) * fade;
								const dh = -depth * 0.5 * k2 * Math.sin(k2 * r) * fade;
								p[axis] += h * sigma;
								const ga = (dh * a) / r;
								const gb = (dh * b) / r;
								nx -= ga * T[0] + gb * B[0];
								ny -= ga * T[1] + gb * B[1];
								nz -= ga * T[2] + gb * B[2];
								const l = Math.hypot(nx, ny, nz);
								nx /= l;
								ny /= l;
								nz /= l;
							}
						}
						position[v * 3] = p[0];
						position[v * 3 + 1] = p[1];
						position[v * 3 + 2] = p[2];
						normal[v * 3] = Math.round(nx * 32767);
						normal[v * 3 + 1] = Math.round(ny * 32767);
						normal[v * 3 + 2] = Math.round(nz * 32767);
						v++;
					}
				}
				for (let j = 0; j < n; j++) {
					for (let i = 0; i < n; i++) {
						const a = base + j * (n + 1) + i;
						index[t++] = a;
						index[t++] = a + 1;
						index[t++] = a + n + 2;
						index[t++] = a;
						index[t++] = a + n + 2;
						index[t++] = a + n + 1;
					}
				}
				await tick(checkpoint);
			}
		}
	}
	return { position, normal, tone, index };
}

// The heart: a sheet gyroid inside a sphere, meshed with surface nets (from specimen-gen.js).
export interface HeartData {
	position: Float32Array;
	normal: Int16Array;
	index: Uint32Array;
}

export async function generateHeart(m: number, checkpoint?: Checkpoint): Promise<HeartData> {
	const R = HEART_R;
	const lo = -R * 1.04;
	const size = (R * 1.04 * 2) / m;
	const k = (Math.PI * 2) / 0.3;
	const tau = 0.32;
	const P = m + 1;
	const sx = new Float32Array(P);
	const cx = new Float32Array(P);
	for (let i = 0; i < P; i++) {
		const x = lo + i * size;
		sx[i] = Math.sin(k * x);
		cx[i] = Math.cos(k * x);
	}
	const field = new Float32Array(P * P * P);
	for (let z = 0; z < P; z++) {
		const pz = lo + z * size;
		for (let y = 0; y < P; y++) {
			const py = lo + y * size;
			for (let x = 0; x < P; x++) {
				const px = lo + x * size;
				const g = sx[x] * cx[y] + sx[y] * cx[z] + sx[z] * cx[x];
				field[(z * P + y) * P + x] = Math.max(Math.abs(g) - tau, (Math.hypot(px, py, pz) - R) * k * 0.5);
			}
		}
		await tick(checkpoint);
	}
	const cellVert = new Int32Array(m * m * m).fill(-1);
	const pos: number[] = [];
	const nor: number[] = [];
	const corner = new Float32Array(8);
	const EDGES = [
		[0, 1], [2, 3], [4, 5], [6, 7],
		[0, 2], [1, 3], [4, 6], [5, 7],
		[0, 4], [1, 5], [2, 6], [3, 7],
	];
	const at = (x: number, y: number, z: number) => field[(z * P + y) * P + x];
	for (let z = 0; z < m; z++) {
		for (let y = 0; y < m; y++) {
			for (let x = 0; x < m; x++) {
				let mask = 0;
				for (let c = 0; c < 8; c++) {
					const f = at(x + (c & 1), y + ((c >> 1) & 1), z + ((c >> 2) & 1));
					corner[c] = f;
					if (f < 0) mask |= 1 << c;
				}
				if (mask === 0 || mask === 255) continue;
				let ax = 0;
				let ay = 0;
				let az = 0;
				let cnt = 0;
				for (const [a, b] of EDGES) {
					const fa = corner[a];
					const fb = corner[b];
					if (fa < 0 === fb < 0) continue;
					const tt = fa / (fa - fb);
					ax += (a & 1) + ((b & 1) - (a & 1)) * tt;
					ay += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * tt;
					az += ((a >> 2) & 1) + (((b >> 2) & 1) - ((a >> 2) & 1)) * tt;
					cnt++;
				}
				const px = lo + (x + ax / cnt) * size;
				const py = lo + (y + ay / cnt) * size;
				const pz = lo + (z + az / cnt) * size;
				cellVert[(z * m + y) * m + x] = pos.length / 3;
				pos.push(px, py, pz);
				const g = Math.sin(k * px) * Math.cos(k * py) + Math.sin(k * py) * Math.cos(k * pz) + Math.sin(k * pz) * Math.cos(k * px);
				const r = Math.hypot(px, py, pz) || 1;
				let gx;
				let gy;
				let gz;
				if (Math.abs(g) - tau > (r - R) * k * 0.5) {
					const sg = Math.sign(g) || 1;
					gx = sg * (Math.cos(k * px) * Math.cos(k * py) - Math.sin(k * pz) * Math.sin(k * px));
					gy = sg * (-Math.sin(k * px) * Math.sin(k * py) + Math.cos(k * py) * Math.cos(k * pz));
					gz = sg * (-Math.sin(k * py) * Math.sin(k * pz) + Math.cos(k * pz) * Math.cos(k * px));
				} else {
					gx = px / r;
					gy = py / r;
					gz = pz / r;
				}
				const l = Math.hypot(gx, gy, gz) || 1;
				nor.push(gx / l, gy / l, gz / l);
			}
		}
		await tick(checkpoint);
	}
	const idx: number[] = [];
	const cell = (x: number, y: number, z: number) => cellVert[(z * m + y) * m + x];
	const quad = (a: number, b: number, c: number, d: number, outward: boolean) => {
		if (a < 0 || b < 0 || c < 0 || d < 0) return;
		if (outward) idx.push(a, b, c, a, c, d);
		else idx.push(a, c, b, a, d, c);
	};
	for (let z = 1; z < m; z++) {
		for (let y = 1; y < m; y++) {
			for (let x = 1; x < m; x++) {
				const f0 = at(x, y, z);
				const fx = at(x + 1, y, z);
				if (f0 < 0 !== fx < 0) quad(cell(x, y - 1, z - 1), cell(x, y, z - 1), cell(x, y, z), cell(x, y - 1, z), f0 < 0);
				const fy = at(x, y + 1, z);
				if (f0 < 0 !== fy < 0) quad(cell(x - 1, y, z - 1), cell(x - 1, y, z), cell(x, y, z), cell(x, y, z - 1), f0 < 0);
				const fz = at(x, y, z + 1);
				if (f0 < 0 !== fz < 0) quad(cell(x - 1, y - 1, z), cell(x, y - 1, z), cell(x, y, z), cell(x - 1, y, z), f0 < 0);
			}
		}
		await tick(checkpoint);
	}
	const position = new Float32Array(pos);
	const normal = new Int16Array(nor.length);
	for (let i = 0; i < nor.length; i++) normal[i] = Math.round(nor[i] * 32767);
	const index = new Uint32Array(idx);
	for (let i = 0; i < index.length; i += 3) {
		const a = index[i] * 3;
		const b = index[i + 1] * 3;
		const c = index[i + 2] * 3;
		const ux = position[b] - position[a];
		const uy = position[b + 1] - position[a + 1];
		const uz = position[b + 2] - position[a + 2];
		const vx = position[c] - position[a];
		const vy = position[c + 1] - position[a + 1];
		const vz = position[c + 2] - position[a + 2];
		const nx = nor[index[i] * 3] + nor[index[i + 1] * 3] + nor[index[i + 2] * 3];
		const ny = nor[index[i] * 3 + 1] + nor[index[i + 1] * 3 + 1] + nor[index[i + 2] * 3 + 1];
		const nz = nor[index[i] * 3 + 2] + nor[index[i + 1] * 3 + 2] + nor[index[i + 2] * 3 + 2];
		if ((uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz < 0) {
			const tmp = index[i + 1];
			index[i + 1] = index[i + 2];
			index[i + 2] = tmp;
		}
	}
	return { position, normal, index };
}

// ---- The city (after city.js) ----------------------------------------------------------------------

const inside = (r: Rect, x: number, z: number, pad = 0) => x > r[0] - pad && z > r[1] - pad && x < r[2] + pad && z < r[3] + pad;

// Buildings as rows of x, z, width, depth, height, seed. The street district gets a row of
// narrow shopfront buildings flush with its pavements; the rest follows city.js's blocks.
export interface Layout {
	// Six numbers per building: x, z, width, depth, height, seed.
	buildings: Float32Array;
	// One kind per city cell: 0 blocks, 1 park, or the kind of the reserved area.
	cells: Uint8Array;
	count: number;
	// The first of the street district's buildings.
	streetStart: number;
}

export async function generateLayout(checkpoint?: Checkpoint): Promise<Layout> {
	const rand = mulberry32(0x5eed1);
	const cells = new Uint8Array(N * N);
	const out: number[] = [];
	for (let i = 0; i < N; i++) {
		for (let j = 0; j < N; j++) {
			const x0 = -CITY_HALF + i * CELL;
			const z0 = -CITY_HALF + j * CELL;
			const cx = x0 + CELL / 2;
			const cz = z0 + CELL / 2;
			const res = RESERVED.find((r) => inside(r, cx, cz));
			if (res) {
				cells[j * N + i] = res[4];
				continue;
			}
			const d = Math.hypot(cx, cz);
			if (d > 160 && rand() < 0.07) {
				cells[j * N + i] = 1; // park
				continue;
			}
			const split = rand() < 0.3 + d / 1400 ? (rand() < 0.5 ? 4 : 2) : 1;
			const inner = CELL - ROAD_HALF * 2 - 4;
			const lots: [x: number, z: number, w: number, d: number][] = [];
			if (split === 1) lots.push([cx, cz, inner, inner]);
			else if (split === 2) {
				const alongX = rand() < 0.5;
				for (const s of [-1, 1])
					lots.push(alongX ? [cx + (s * inner) / 4, cz, inner / 2 - 2, inner] : [cx, cz + (s * inner) / 4, inner, inner / 2 - 2]);
			} else {
				for (const sx of [-1, 1])
					for (const sz of [-1, 1]) lots.push([cx + (sx * inner) / 4, cz + (sz * inner) / 4, inner / 2 - 2, inner / 2 - 2]);
			}
			for (const [lx, lz, lw, ld] of lots) {
				if (Math.abs(lz - riverZ(lx)) < RIVER_HALF + ld / 2 + 3) continue;
				const down = Math.exp(-((d / 300) ** 2));
				const r = rand();
				let h = 6 + r * r * 24 + down * (30 + rand() * 125);
				if (rand() < 0.02 && d > 150 && d < 450) h += 60;
				// The crown stands clear of its neighbours.
				if (d < 110) h = Math.min(h, 60 + rand() * 50);
				out.push(lx, lz, lw * (0.72 + rand() * 0.28), ld * (0.72 + rand() * 0.28), h, rand());
			}
		}
		await tick(checkpoint);
	}
	// The street district: a row each side, flush with the pavement, and taller blocks behind.
	const streetStart = out.length / 6;
	for (const side of [-1, 1]) {
		const face = STREET.z + side * STREET.facade;
		for (let bx = STREET.x0; bx < STREET.x1; bx += CELL) {
			let x = bx + 8;
			const end = bx + CELL - 8;
			while (x < end - 4) {
				const w = Math.min(end - x, 7 + rand() * 9);
				const depth = 14 + rand() * 10;
				const h = rand() < 0.18 ? 55 + rand() * 50 : 11 + rand() * 26;
				out.push(x + w / 2, face + (side * depth) / 2, w - 0.6, depth, h, rand());
				x += w;
			}
			const back = 16 + rand() * 6;
			out.push(bx + CELL / 2, face + side * (24 + back / 2), CELL - 18, back, 40 + rand() * 70, rand());
		}
		await tick(checkpoint);
	}
	return { buildings: new Float32Array(out), cells, count: out.length / 6, streetStart };
}

// A twisted four-lobed tower (after city.js). Each vertex keeps its angle and height fraction
// for the light seams on its ridges.
export interface SpireData {
	position: Float32Array;
	index: Uint32Array;
	theta: Float32Array;
	height: Float32Array;
}

export async function generateSpire(along: number, around: number, H: number, checkpoint?: Checkpoint): Promise<SpireData> {
	const verts = (along + 1) * (around + 1);
	const position = new Float32Array(verts * 3);
	const theta = new Float32Array(verts);
	const height = new Float32Array(verts);
	for (let i = 0; i <= along; i++) {
		const t = i / along;
		const y = t * H;
		const R = (20 - 17 * t ** 1.25) * (1 + 0.06 * Math.sin(t * Math.PI * 4)) * (t > 0.985 ? (1 - t) / 0.015 : 1);
		const phi = t * Math.PI * 2.1;
		for (let j = 0; j <= around; j++) {
			const a = (j / around) * Math.PI * 2;
			const r = R * (0.8 + 0.2 * Math.cos(4 * a) + 0.1 * Math.max(0, Math.cos(4 * a)) ** 24);
			const v = i * (around + 1) + j;
			position[v * 3] = r * Math.cos(a + phi);
			position[v * 3 + 1] = y;
			position[v * 3 + 2] = r * Math.sin(a + phi);
			theta[v] = a;
			height[v] = t;
		}
		await tick(checkpoint);
	}
	const index = new Uint32Array(along * around * 6);
	let k = 0;
	for (let i = 0; i < along; i++) {
		for (let j = 0; j < around; j++) {
			const a = i * (around + 1) + j;
			const b = a + around + 1;
			index[k++] = a;
			index[k++] = b;
			index[k++] = a + 1;
			index[k++] = b;
			index[k++] = b + 1;
			index[k++] = a + 1;
		}
	}
	return { position, index, theta, height };
}

// Rain: a position in a unit box and a fall speed per drop.
export interface RainData {
	rain: Float32Array;
}

export async function generateRain(count: number): Promise<RainData> {
	const rand = mulberry32(0x7a1);
	const rain = new Float32Array(count * 4);
	for (let i = 0; i < count; i++) rain.set([rand(), rand(), rand(), rand()], i * 4);
	return { rain };
}

// A coarse grid of the tallest thing in each 4 m cell, so the camera never goes into a building.
export function heightGrid(layout: Pick<Layout, 'buildings' | 'count'>): Float32Array {
	const g = new Float32Array(HN * HN);
	const raise = (x0: number, z0: number, x1: number, z1: number, h: number) => {
		const a0 = Math.max(0, Math.floor((x0 + CITY_HALF) / HCELL));
		const a1 = Math.min(HN - 1, Math.floor((x1 + CITY_HALF) / HCELL));
		const c0 = Math.max(0, Math.floor((z0 + CITY_HALF) / HCELL));
		const c1 = Math.min(HN - 1, Math.floor((z1 + CITY_HALF) / HCELL));
		for (let a = a0; a <= a1; a++) for (let c = c0; c <= c1; c++) g[c * HN + a] = Math.max(g[c * HN + a], h);
	};
	const b = layout.buildings;
	for (let i = 0; i < layout.count; i++) {
		const x = b[i * 6];
		const z = b[i * 6 + 1];
		const w = b[i * 6 + 2] / 2;
		const d = b[i * 6 + 3] / 2;
		raise(x - w, z - d, x + w, z + d, b[i * 6 + 4]);
	}
	raise(SPIRE_C[0] - 22, SPIRE_C[1] - 22, SPIRE_C[0] + 22, SPIRE_C[1] + 22, SPIRE_H);
	return g;
}
