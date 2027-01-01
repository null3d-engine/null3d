// Reads the surfaces of a scene out of the engine's own pictures, for the light tracer. Each pixel's
// ray finds the object that the pixel shows, and the pixel gives the object's color, mirror and
// glow. Leaf cards have pictures of their own, since a ray does not see their holes. This module
// also takes out of the rays' way what the engine does not draw at its distance from the eye.
import type {
	InstanceBatch,
	Mesh,
	Object3D,
	Scene,
} from '../../../packages/engine/src/scene/scene';
import type { LightScenePlan } from '../../lib/light-reference-scenes';
import {
	holds,
	type LinearPicture,
	type Pose,
	pixelArea,
	pixelDirection,
	type Rgb,
	type Seen,
	type SurfaceStore,
} from '../../lib/light-survey';
import type { LeafKind } from './light-request';
import {
	type EngineLightScene,
	type Gloss,
	mirrorOf,
	mirrorShare,
	newHits,
	type ObjectNumbers,
	PAST_CARD,
	type SceneHits,
} from './light-scene';

/** The most leaf cards that one pixel's ray counts. */
const MOST_CARDS = 64;
/** The least share of a pixel that leaves cover before it says what color they have. */
const COVERED = 0.5;
/** The most of a pixel that leaves may cover where it still counts for what stands behind them. */
const CLEAR = 0.02;
/** The least color that is not black. */
const BLACK = 0.004;

/** The pictures of one pose: under even light, in an even white surround, and with every light off. */
export interface PosePictures {
	lit: LinearPicture;
	around: LinearPicture;
	glow: LinearPicture;
}
/** The same of the leaf cards alone, before black, and one before white with every light off. */
export interface LeafPictures extends PosePictures {
	white: LinearPicture;
}
/** What the pictures show of one kind of leaf card. */
export interface LeafCount {
	/** The kind's name, or the engine's words for it. */
	name: string;
	/** The pixels that show this kind first and another kind behind it, which say nothing sure. */
	mixed: number;
	/** The cards behind each pixel, and the share of the pixel that shows leaves. */
	crossed: number[];
	covered: number[];
	/** The leaves' color times the area that shows it, summed over the pixels, and that area. */
	color: Rgb;
	area: number;
}
export type LeafCounts = Map<number, LeafCount>;

/** What the survey found of each kind of leaf card, for the report. */
export function kindsOf(counts: LeafCounts): LeafKind[] {
	return [...counts.values()].map(({ name, mixed, covered, area }) => ({
		name,
		read: covered.length,
		mixed,
		colored: area > 0,
	}));
}

/** True where a ray of the picture met something. */
export const meetsAny = ({ distances }: Pick<SceneHits, 'distances'>): boolean =>
	distances.some((distance) => distance >= 0);

/**
 * What the light of a pixel says of its surface: under even light, in an even white surround, and
 * with every light off. The surround lights the diffuse part as the even light does, so what it
 * adds is the mirror's. With `flames`, a black surface that glows is a lamp's own flame, whose
 * light the lamp already gives, so it counts as dark.
 */
export function seenOf(
	lit: Rgb,
	around: Rgb,
	glow: Rgb,
	gloss: Gloss,
	nDotV: number,
	flames: boolean,
): Seen {
	const { mirror, grazing } = mirrorOf(
		around.map((v, c) => v - (lit[c] as number)) as Rgb,
		gloss,
		nDotV,
	);
	const taken = mirrorShare(gloss.specular, grazing, gloss.roughness, nDotV);
	const color = lit.map((v, c) =>
		Math.min(1, Math.max(0, v - (glow[c] as number)) / Math.max(1 - (taken[c] as number), 0.05)),
	) as Rgb;
	const flame = flames && Math.max(...color) <= BLACK;
	return { color, glow: flame ? [0, 0, 0] : glow, mirror, grazing };
}

/** The rays of a picture's pixels, and what each meets on `layers`. */
export function pixelHits(
	scene: Pick<Scene, 'raycastBatchFaces'>,
	pose: Pose,
	width: number,
	height: number,
	layers: number,
	reach: number,
): { rays: Float32Array; hits: SceneHits } {
	const rays = new Float32Array(width * height * 6);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			rays.set([...pose.eye, ...pixelDirection(pose, x, y, width, height)], (y * width + x) * 6);
	const hits = newHits(width * height);
	scene.raycastBatchFaces(
		rays,
		{ layers: layers >>> 0, maxDistance: reach },
		hits,
		new Uint8Array(width * height),
	);
	return { rays, hits };
}

const pixelAt = (from: LinearPicture, i: number): Rgb =>
	[0, 1, 2].map((c) => from.rgb[i * 3 + c] as number) as Rgb;
const pointAt = (points: ArrayLike<number>, i: number) =>
	[0, 1, 2].map((c) => points[i * 3 + c] as number) as Rgb;
/** The cosine between a hit's normal and the way back to the eye. */
const facingEye = (rays: Float32Array, hits: SceneHits, i: number): number =>
	-[0, 1, 2].reduce(
		(sum, c) => sum + (rays[i * 6 + 3 + c] as number) * (hits.normals[i * 3 + c] as number),
		0,
	);

/** What a survey reads and fills: the scene behind the tracer, and what the tracer looks up. */
export interface Survey {
	scene: Pick<Scene, 'raycastBatchFaces'>;
	plan: Pick<LightScenePlan, 'solid' | 'leaves' | 'reach' | 'flames'>;
	traced: Pick<EngineLightScene, 'glossOf'>;
	numbers: ObjectNumbers;
	store: SurfaceStore;
}

/** The share of a pixel that shows leaves: white behind the leaf cards adds what their holes let through. */
function coveredShare({ glow, white }: LeafPictures, i: number): number {
	const dark = pixelAt(glow, i);
	const through = pixelAt(white, i).reduce((sum, v, c) => sum + (v - (dark[c] as number)) / 3, 0);
	return 1 - Math.min(Math.max(through, 0), 1);
}

/**
 * Puts the solid surfaces of a pose's pictures into the store, each pixel by the area that it
 * shows. A pixel that shows a leaf before the surface is left out. So is a place that one of the
 * `earlier` poses holds, so nothing counts twice.
 */
export function surveySolids(
	{ scene, plan, traced, numbers, store }: Survey,
	pose: Pose,
	earlier: readonly Pose[],
	{ lit, around, glow }: PosePictures,
	leaves?: LeafPictures,
): void {
	const { width, height } = lit;
	const { rays, hits } = pixelHits(scene, pose, width, height, plan.solid, plan.reach);
	const cards = leaves && pixelHits(scene, pose, width, height, plan.leaves, plan.reach).hits;
	const behindLeaf = (i: number) => {
		if (!leaves || !cards || coveredShare(leaves, i) <= CLEAR) return false;
		// The wind bends a leaf in its shader, and the rays meet it unbent. So a leaf may show where no
		// ray meets one, and it may then stand before the surface.
		const card = cards.distances[i] as number;
		return card < 0 || card <= (hits.distances[i] as number);
	};
	for (let y = 1; y < height - 1; y++)
		for (let x = 1; x < width - 1; x++) {
			const i = y * width + x;
			const object = hits.objects[i];
			if (!object || onEdge(hits, i, width) || behindLeaf(i)) continue;
			const point = pointAt(hits.points, i);
			if (earlier.some((other) => holds(other, point, width, height))) continue;
			const part = hits.parts[i] as number;
			const number = numbers.of(object, part);
			const nDotV = facingEye(rays, hits, i);
			const seen = seenOf(
				pixelAt(lit, i),
				pixelAt(around, i),
				pixelAt(glow, i),
				traced.glossOf(number, object, part),
				nDotV,
				plan.flames,
			);
			const area = pixelArea(
				pose,
				rays.subarray(i * 6 + 3, i * 6 + 6),
				hits.distances[i] as number,
				nDotV,
			);
			store.add(number, hits.points, hits.normals, i * 3, seen, area);
		}
}

/**
 * Puts the leaves of a pose's pictures into the store, and counts for each kind of leaf card how
 * many cards stand behind a pixel and how much of the pixel shows leaves. The pictures hold the leaf
 * cards alone. What white behind them adds came through holes, so the rest of the pixel is leaves.
 * Their light is divided by that share, or the tracer would count the holes twice. Where cards of
 * several kinds stand behind one pixel, no picture says which of them it shows, so it is left out.
 */
export function surveyLeaves(
	{ scene, plan, traced, numbers, store }: Survey,
	pose: Pose,
	earlier: readonly Pose[],
	pictures: LeafPictures,
	counts: LeafCounts,
): void {
	const { lit, around, glow } = pictures;
	const { width, height } = lit;
	const { rays, hits } = pixelHits(scene, pose, width, height, plan.leaves, plan.reach);
	const { crossed, mixed, kinds } = countCards(scene, plan, rays, hits, numbers);
	for (const [number, object] of kinds)
		if (!counts.has(number))
			counts.set(number, {
				name: nameOf(object),
				mixed: 0,
				crossed: [],
				covered: [],
				color: [0, 0, 0],
				area: 0,
			});
	for (let i = 0; i < width * height; i++) {
		const object = hits.objects[i];
		if (!object) continue;
		const part = hits.parts[i] as number;
		const number = numbers.of(object, part);
		const seen = counts.get(number) as LeafCount;
		if (mixed[i] === 1) {
			seen.mixed++;
			continue;
		}
		const covered = coveredShare(pictures, i);
		seen.crossed.push(crossed[i] as number);
		seen.covered.push(covered);
		if (covered < COVERED) continue;
		if (earlier.some((other) => holds(other, pointAt(hits.points, i), width, height))) continue;
		const whole = (from: LinearPicture) => pixelAt(from, i).map((v) => v / covered) as Rgb;
		const nDotV = facingEye(rays, hits, i);
		const leaf = seenOf(
			whole(lit),
			whole(around),
			whole(glow),
			traced.glossOf(number, object, part),
			nDotV,
			plan.flames,
		);
		const way = rays.subarray(i * 6 + 3, i * 6 + 6);
		const area = covered * pixelArea(pose, way, hits.distances[i] as number, nDotV);
		store.add(number, hits.points, hits.normals, i * 3, leaf, area);
		seen.area += area;
		for (let c = 0; c < 3; c++)
			seen.color[c] = (seen.color[c] as number) + area * (leaf.color[c] as number);
	}
}

/** The name that a thing was given, or the engine's words for it. */
function nameOf(object: object): string {
	const { name, describe } = object as { name?: string; describe?: () => string };
	return name || (describe ? describe.call(object) : 'a thing with no name');
}

/**
 * Counts the leaf cards along each pixel's ray, marks the rays that meet several kinds, and lists
 * every kind that a ray meets.
 */
function countCards(
	scene: Survey['scene'],
	plan: Survey['plan'],
	rays: Float32Array,
	hits: SceneHits,
	numbers: ObjectNumbers,
): {
	crossed: Int32Array;
	mixed: Uint8Array;
	kinds: Map<number, NonNullable<SceneHits['objects'][number]>>;
} {
	const kinds = new Map<number, NonNullable<SceneHits['objects'][number]>>();
	const kindOf = (from: SceneHits, i: number) => {
		const object = from.objects[i];
		if (!object) return -1;
		const number = numbers.of(object, from.parts[i] as number);
		kinds.set(number, object);
		return number;
	};
	const count = hits.distances.length;
	const crossed = new Int32Array(count);
	const mixed = new Uint8Array(count);
	const first = Int32Array.from({ length: count }, (_, i) => kindOf(hits, i));
	const at = hits.points.slice();
	let on = [...first.keys()].filter((i) => (first[i] as number) >= 0);
	for (let card = 0; card < MOST_CARDS && on.length > 0; card++) {
		const further = new Float32Array(on.length * 6);
		for (const [k, i] of on.entries()) {
			crossed[i] = (crossed[i] as number) + 1;
			for (let c = 0; c < 3; c++) {
				const way = rays[i * 6 + 3 + c] as number;
				further[k * 6 + c] = (at[i * 3 + c] as number) + way * PAST_CARD;
				further[k * 6 + 3 + c] = way;
			}
		}
		const met = newHits(on.length);
		const options = { layers: plan.leaves >>> 0, maxDistance: plan.reach };
		scene.raycastBatchFaces(further, options, met, new Uint8Array(on.length));
		const next: number[] = [];
		for (const [k, i] of on.entries()) {
			if ((met.distances[k] as number) < 0) continue;
			if (kindOf(met, k) !== first[i]) mixed[i] = 1;
			for (let c = 0; c < 3; c++) at[i * 3 + c] = met.points[k * 3 + c] as number;
			next.push(i);
		}
		on = next;
	}
	return { crossed, mixed, kinds };
}

/** True where a pixel's neighbors show another surface, so its color mixes the two. */
function onEdge(hits: SceneHits, i: number, width: number): boolean {
	for (const by of [-1, 1, -width, width]) {
		if (hits.objects[i + by] !== hits.objects[i] || hits.parts[i + by] !== hits.parts[i])
			return true;
		let same = 0;
		for (let c = 0; c < 3; c++)
			same += (hits.normals[(i + by) * 3 + c] as number) * (hits.normals[i * 3 + c] as number);
		if (same < 0.9) return true;
	}
	return false;
}

/** The draw range that each batch took from `setDrawRange`, which the engine keeps out of reach. */
export type BatchRanges = ReadonlyMap<InstanceBatch, readonly [number, number]>;
/** The radius that each batch took from `setBoundingRadius`, which the engine keeps out of reach too. */
export type BatchRadii = ReadonlyMap<InstanceBatch, number>;

/**
 * Takes the meshes and rows out of every ray's way that `setDrawRange` hides from the eye. It
 * returns how many, and a call that puts them back. The engine's rays meet a mesh at every distance,
 * so they would meet a tree and its far card at one place. The engine measures a range to the
 * nearest point of the bounding sphere, and so does this. The sphere of a batch may be larger than
 * its mesh's own: `setBoundingRadius` gives a far card the reach of its picture. A mesh leaves its
 * layers and a row takes a scale of 0, so no picture changes. A mesh inside the fading edge of its
 * range stays, as a part of it draws. The next frame's rays pass through what is hidden.
 */
export function hideUndrawn(
	scene: Pick<Scene, 'lightingObjects' | 'lightingBatches'>,
	eye: readonly [number, number, number],
	ranges: BatchRanges,
	radii: BatchRadii = new Map(),
): { count: number; show: () => void } {
	let count = 0;
	const undo: (() => void)[] = [];
	const matrix = new Float64Array(16);
	for (const object of scene.lightingObjects) {
		const { drawRange, mesh } = (object ?? {}) as Partial<Mesh>;
		if (!object || object.destroyedFrame !== -1 || !drawRange || !mesh) continue;
		if (drawsAtAll(drawRange)) continue;
		(object as Object3D).getWorldMatrix(matrix);
		const at = (row: number) => matrix[row] as number;
		const middle = [0, 1, 2].map(
			(c) =>
				at(12 + c) +
				at(c) * mesh.center[0] +
				at(4 + c) * mesh.center[1] +
				at(8 + c) * mesh.center[2],
		) as Rgb;
		const scale = Math.max(...[0, 4, 8].map((k) => Math.hypot(at(k), at(k + 1), at(k + 2))));
		if (inRange(drawRange, eye, middle, mesh.radius * scale)) continue;
		const layers = object.getLayers();
		object.setLayers(0);
		undo.push(() => object.setLayers(layers));
		count++;
	}
	for (const batch of new Set(scene.lightingBatches)) {
		if (!batch || batch.destroyedFrame !== -1) continue;
		const range = ranges.get(batch);
		const own = batch.ranges;
		const mesh = batch.uses.meshes[0];
		if (!mesh || (!own && (!range || drawsAtAll(range)))) continue;
		const { positions, rotations, scales } = batch;
		// The engine keeps the sphere around the mesh's middle, so a radius around the row's origin
		// grows by the way between the two.
		const given = radii.get(batch);
		const reachOut = given === undefined ? mesh.radius : given + Math.hypot(...mesh.center);
		const before = scales.slice();
		let changed = false;
		for (let row = 0; row < batch.activeRows; row++) {
			const [x, y, z] = pointAt(scales, row);
			const middle = turned(rotations, row * 4, [
				x * mesh.center[0],
				y * mesh.center[1],
				z * mesh.center[2],
			]).map((v, c) => v + (positions[row * 3 + c] as number)) as Rgb;
			const radius = reachOut * Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
			const reach = own
				? ([own[row * 2], own[row * 2 + 1]] as [number, number])
				: (range as readonly [number, number]);
			if (inRange(reach, eye, middle, radius)) continue;
			scales.fill(0, row * 3, row * 3 + 3);
			changed = true;
			count++;
		}
		if (!changed) continue;
		batch.markDirty();
		// The arrays move when the engine's memory grows, so this takes them again.
		undo.push(() => {
			batch.scales.set(before);
			batch.markDirty();
		});
	}
	return {
		count,
		show() {
			for (const back of undo) back();
		},
	};
}

/** True for the range of a thing that draws at every distance. */
const drawsAtAll = ([start, end]: readonly [number, number]): boolean =>
	start <= 0 && end === Number.POSITIVE_INFINITY;

/** True where the nearest point of a sphere lies between the two distances of a range. */
function inRange(
	[start, end]: readonly [number, number],
	eye: readonly [number, number, number],
	middle: Rgb,
	radius: number,
): boolean {
	const away = Math.hypot(...middle.map((v, c) => v - (eye[c] as number))) - radius;
	const distance = Math.max(away, 0);
	return distance >= start && distance <= end;
}

/** A vector turned by the unit quaternion at `at` of `turns`. */
function turned(turns: ArrayLike<number>, at: number, [x, y, z]: Rgb): Rgb {
	const [qx, qy, qz, qw] = [0, 1, 2, 3].map((k) => turns[at + k] as number) as [
		number,
		number,
		number,
		number,
	];
	const tx = 2 * (qy * z - qz * y);
	const ty = 2 * (qz * x - qx * z);
	const tz = 2 * (qx * y - qy * x);
	return [
		x + qw * tx + qy * tz - qz * ty,
		y + qw * ty + qz * tx - qx * tz,
		z + qw * tz + qx * ty - qy * tx,
	];
}
