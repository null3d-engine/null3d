// Rays of light that burst from a window or a car of the neon street when the visitor taps it, and
// fade after a few seconds. Each burst is a fan of soft rays, two crossed strips each, in one of two
// instance batches, and a real point light at its heart that lights the wet road and the walls.
import type { InstanceBatch, MeshGeometry, PointLight, SketchContext } from '@null3d/engine';

/** How long a burst lasts, in seconds, and how many can show at once. */
const LIFE = 5;
const SLOTS = 6;
/** The point light's peak brightness, in candela, and its reach in metres. */
const FLASH = 600;
const REACH = 26;

export type BurstKind = 0 | 1;
export const WINDOW: BurstKind = 0;
export const CAR: BurstKind = 1;

/** Writes the place of a followed car into `out`, or returns false when the car is gone. */
export type CarAt = (follow: number, out: Float32Array) => boolean;

export interface Bursts {
	/**
	 * Starts a burst at a place. A window's rays leave along `out`; a car's rise all round it and
	 * follow the car with key `follow`.
	 */
	spawn(kind: BurstKind, x: number, y: number, z: number, out: Float32Array | null, color: Float32Array, follow: number): void;
	/** Fades the bursts with the scene clock, which runs under reduced motion too. */
	update(now: number, day: number, carAt: CarAt): void;
}

const rays = /* wgsl */ `
struct Uniforms { time: f32, boost: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let along = input.uv.x;
    let across = 1.0 - input.uv.y * input.uv.y;
    let seed = input.uv1.x;
    let shimmer = 0.72 + 0.28 * sin(material.time * (2.5 + seed * 3.0) + seed * 40.0 - along * 5.0);
    let a = pow(1.0 - along, 1.3) * across * shimmer * input.vertexColor.a;
    s.baseColor = vec3f(0.0);
    s.metalness = 0.0;
    s.roughness = 1.0;
    s.emissive = input.vertexColor.rgb * a * material.boost;
    s.alpha = a;
    return s;
}
`;

export function createBursts(ctx: SketchContext): Bursts {
	const { scene, geometry, materials } = ctx;
	const golden = Math.PI * (3 - Math.sqrt(5));
	// A window: a cone of rays out into the street, falling a little.
	const windowDirs: number[][] = [];
	for (let k = 0; k < 9; k++) {
		const r = 0.42 * Math.sqrt((k + 0.5) / 9);
		const a = k * golden;
		windowDirs.push(unit([Math.cos(a) * r, Math.sin(a) * r * 0.7, 1]));
	}
	// A car: rays all round it, rising from the road.
	const carDirs: number[][] = [];
	for (let k = 0; k < 14; k++) {
		const a = (k / 14) * Math.PI * 2 + 0.2 * Math.sin(k * 3.1);
		const el = 0.15 + 0.75 * ((k * 0.618) % 1);
		carDirs.push([Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)]);
	}
	const material = materials.shader({
		wgsl: rays,
		uniforms: { time: 0, boost: 1 },
		alphaMode: 'blend',
		blending: 'additive',
		depthWrite: false,
		doubleSided: true,
		forceSinglePass: true,
		contactShadows: false,
	});
	const make = (mesh: MeshGeometry) => {
		const batch = scene.createInstances(mesh, SLOTS, { material, dynamic: true, colors: true });
		batch.setCastShadows(false);
		batch.setActiveCount(0);
		return batch;
	};
	const batches: InstanceBatch[] = [make(fan(geometry, windowDirs, 15, 0.45, 2.6)), make(fan(geometry, carDirs, 13, 0.4, 2.4))];
	const lights: PointLight[] = [];
	for (let k = 0; k < SLOTS; k++) lights.push(scene.createPointLight({ position: [0, -50, 0], intensity: 0, range: REACH, dynamic: true }));

	const kind = new Int8Array(SLOTS).fill(-1);
	const born = new Float64Array(SLOTS).fill(-1e9);
	const follow = new Int32Array(SLOTS).fill(-1);
	const place = new Float32Array(SLOTS * 3);
	const tint = new Float32Array(SLOTS * 3);
	const at = new Float32Array(3);
	let clock = 0;

	/** Hides a slot's row in both batches. */
	const clear = (slot: number) => {
		for (const b of batches) {
			b.scales.fill(0, slot * 3, slot * 3 + 3);
			b.colors?.fill(0, slot * 4, slot * 4 + 4);
		}
	};

	return {
		spawn(k, x, y, z, out, color, car) {
			let slot = 0;
			for (let s = 1; s < SLOTS; s++) if (born[s] < born[slot]) slot = s;
			clear(slot);
			kind[slot] = k;
			born[slot] = clock;
			follow[slot] = car;
			place.set([x, y, z], slot * 3);
			tint.set(color, slot * 3);
			const b = batches[k];
			b.positions.set(place.subarray(slot * 3, slot * 3 + 3), slot * 3);
			b.scales.fill(1, slot * 3, slot * 3 + 3);
			if (out) turnZTo(out[0], out[1], out[2], b.rotations, slot * 4);
			else b.rotations.set([0, 0, 0, 1], slot * 4);
			lights[slot].setColor([color[0], color[1], color[2]]);
		},
		update(now, day, carAt) {
			clock = now;
			material.setUniform('time', now);
			// Rays read brighter against the day's sky than against the night's.
			material.setUniform('boost', 1 + 1.2 * day);
			for (let s = 0; s < SLOTS; s++) {
				if (kind[s] < 0) continue;
				const b = batches[kind[s]];
				const age = now - born[s];
				if (age > LIFE || (follow[s] >= 0 && !carAt(follow[s], at))) {
					clear(s);
					kind[s] = -1;
					lights[s].setIntensity(0);
					continue;
				}
				if (follow[s] >= 0) {
					place[s * 3] = at[0];
					place[s * 3 + 2] = at[2];
					b.positions[s * 3] = at[0];
					b.positions[s * 3 + 2] = at[2];
				}
				const a = Math.min(1, age / 0.25) * (1 - Math.max(0, (age - 3.2) / (LIFE - 3.2)));
				const colors = b.colors as Float32Array;
				colors[s * 4] = tint[s * 3];
				colors[s * 4 + 1] = tint[s * 3 + 1];
				colors[s * 4 + 2] = tint[s * 3 + 2];
				colors[s * 4 + 3] = a * (kind[s] === CAR ? 1.1 : 0.8);
				const light = lights[s];
				light.setPosition(place[s * 3], place[s * 3 + 1] + 0.6, place[s * 3 + 2]);
				light.setIntensity(FLASH * a * a);
			}
			let used = 0;
			for (let s = 0; s < SLOTS; s++) if (kind[s] >= 0) used = s + 1;
			batches[0].setActiveCount(used);
			batches[1].setActiveCount(used);
		},
	};
}

function unit(v: number[]): number[] {
	const l = Math.hypot(v[0], v[1], v[2]);
	return [v[0] / l, v[1] / l, v[2] / l];
}

/** A fan of rays along local +z, each one two crossed strips that widen as they go. */
function fan(geometry: SketchContext['geometry'], dirs: number[][], length: number, w0: number, w1: number): MeshGeometry {
	const positions: number[] = [];
	const uvs: number[] = [];
	const uvs1: number[] = [];
	const indices: number[] = [];
	dirs.forEach((d, k) => {
		const up = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
		const u = unit(cross(d, up));
		const v = unit(cross(d, u));
		const len = length * (0.75 + 0.5 * ((k * 0.618) % 1));
		const seed = (k * 0.381966) % 1;
		for (const side of [u, v]) {
			const b = positions.length / 3;
			for (const [t, s, w] of [
				[0, -1, w0],
				[0, 1, w0],
				[1, 1, w1],
				[1, -1, w1],
			] as const) {
				for (let i = 0; i < 3; i++) positions.push(d[i] * len * t + side[i] * w * s);
				uvs.push(t, s);
				uvs1.push(seed, 0);
			}
			indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
		}
	});
	return geometry.fromArrays({
		positions: new Float32Array(positions),
		uvs: new Float32Array(uvs),
		uvs1: new Float32Array(uvs1),
		indices: new Uint16Array(indices),
		computeNormals: true,
		levels: false,
	});
}

const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Writes the rotation that turns +z onto the unit direction (x, y, z), as a quaternion. */
function turnZTo(x: number, y: number, z: number, out: Float32Array, at: number) {
	const l = Math.hypot(x, y, z) || 1;
	x /= l;
	y /= l;
	z /= l;
	// The half-way vector between +z and the direction gives the quaternion directly.
	const w = 1 + z;
	if (w < 1e-6) {
		out.set([0, 1, 0, 0], at);
		return;
	}
	const n = Math.hypot(-y, x, 0, w);
	out[at] = -y / n;
	out[at + 1] = x / n;
	out[at + 2] = 0;
	out[at + 3] = w / n;
}
