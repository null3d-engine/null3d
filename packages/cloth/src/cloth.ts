// The cloth system: the makers that cut pieces, the block that the solver reads, and the frame that
// sends the one and draws the other.
//
// A frame sends at most one request to the job workers: the steps up to the frame that will draw
// the answer. When the answer lands, the system copies the near pieces' shapes to their meshes and
// the far pieces' rows to their batches. Between two steps the shader follows a smooth curve, so the
// motion is smooth at any frame rate and the result does not depend on it.
import {
	type Camera,
	type ColorInput,
	FeatureHost,
	type InstanceBatch,
	type Material,
	type MeshGeometry,
	runTask,
	type SketchContext,
	type Texture,
} from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import clothShader from './cloth.wgsl';
import { CLOTH_TASK } from './cloth-task';
import { clothFeature, MOST_SOLVED } from './feature';
import * as L from './layout';
import { clothError, DESTROYED, NAMESPACE } from './namespace';
import { checkOptions, type Rules } from './options';
import {
	awningFrame,
	cutAwning,
	cutBunting,
	cutFlag,
	cutRope,
	cutSheet,
	linkCount,
	type Point,
	pointCount,
	type Shape,
	type Stuff,
	shapeFloats,
	sheetPegs,
	triangleCount,
	vertexCount,
} from './shapes';

export type { Point } from './shapes';

/**
 * The air of a page without the wind add-on: one wind with light turbulence.
 *
 * @category api/cloth
 */
export interface ClothAir {
	/** The wind's speed in meters a second. The default is 4. */
	speed?: number;
	/** Where the wind blows to across the ground, in radians from +x toward +z. The default is 0. */
	heading?: number;
	/** How much the wind swells and turns, in meters a second. The default is 1.5. */
	gust?: number;
}

/**
 * The options of `createCloth`.
 *
 * @category api/cloth
 */
export interface ClothOptions {
	/** The camera that the pieces are near to. */
	camera: Camera;
	/** The wind add-on's field, which then moves the cloth and everything else alike. */
	wind?: Wind;
	/** The air of a page with no wind field. */
	air?: ClothAir;
}

/**
 * How a piece of cloth looks and moves, which every maker of cloth takes.
 *
 * @category api/cloth
 */
export interface ClothLook {
	/** The cloth's color, or the tint of its `map`. The default is white. */
	color?: ColorInput;
	/** A picture on the cloth, whose v runs from the top edge down. */
	map?: Texture;
	/** The colors of stripes or pennants, in turn. */
	colors?: readonly ColorInput[];
	/** The share of the light that passes through to the other side, from 0 to 1. The default is 0.35. */
	through?: number;
	/** How rough the cloth is, from 0 to 1. The default is 0.9. */
	roughness?: number;
	/** The mass of a square meter, in kilograms. The default is 0.18, a cotton sheet's. */
	mass?: number;
	/** How stiff the cloth is, from 0 for silk to 1 for canvas. */
	stiffness?: number;
	/** The height of the ripples, as a share of the maker's own. The default is 1. */
	ripple?: number;
	/**
	 * The share of the wind that reaches the piece, from 0 to 1, such as 0.4 for laundry between two
	 * houses. The default is 1.
	 */
	exposure?: number;
	/** The distance from the camera past which the piece's shadow keeps still, in meters. */
	swayDistance?: number;
	/** False for a piece that casts no shadow. */
	castShadows?: boolean;
}

/**
 * The options of `cloth.flag`.
 *
 * @category api/cloth
 */
export interface FlagOptions extends ClothLook {
	/** The top of the flag's hoist on its pole, or a list of them for many flags of one look. */
	at: Point | readonly Point[];
	/** The flag's length and height in meters. The default is 1.5 by 1. */
	size?: readonly [number, number];
}

/**
 * What hangs from a rope or a line of pennants.
 *
 * @category api/cloth
 */
export interface Hanging {
	/** The mesh that hangs, whose own origin is where it ties to the rope. */
	mesh: MeshGeometry;
	/** The mesh's material. */
	material: Material;
	/** How many hang, at even gaps. */
	count: number;
}

/**
 * The options of `cloth.bunting`.
 *
 * @category api/cloth
 */
export interface BuntingOptions extends ClothLook {
	/** Where the line starts, in the world. */
	from: Point;
	/** Where the line ends. */
	to: Point;
	/** How far the middle of the line hangs below its ends, in meters. */
	sag?: number;
	/** How many pennants hang from the line. The default fills it with pennants 0.3 meters wide. */
	pennants?: number;
	/** How far each pennant hangs, in meters. The default is 0.3. */
	drop?: number;
}

/**
 * The options of `cloth.awning`.
 *
 * @category api/cloth
 */
export interface AwningOptions extends ClothLook {
	/** The middle of the edge on the wall, or a list of them for many awnings of one look. */
	at: Point | readonly Point[];
	/** Where the awning faces, as a turn about up in radians. 0 faces +z. A list gives each its own. */
	heading?: number | readonly number[];
	/** The awning's width along the wall, in meters. */
	width: number;
	/** How far it reaches from the wall, in meters. */
	depth: number;
	/** How far its front bar lies below the wall's edge, in meters. The default is 0.4 of the depth. */
	drop?: number;
	/** The height of the cloth that hangs from the front bar, in meters. The default is 0.2. */
	valance?: number;
	/** The shape of the valance's lower edge: a scallop for each stripe, or straight. */
	edge?: 'scalloped' | 'straight';
	/** How many stripes the `colors` make. The default is 9. */
	stripes?: number;
	/** The color of the metal bars that carry the cloth, or false for a page that draws its own. */
	frame?: ColorInput | false;
}

/**
 * The options of `cloth.sheet`.
 *
 * @category api/cloth
 */
export interface SheetOptions extends ClothLook {
	/** The sheet's corners: the top left, the top right, the bottom right and the bottom left. */
	corners: readonly [Point, Point, Point, Point];
	/**
	 * Where the sheet is held: by pegs along its top (`'top'`, the default), along its whole top edge
	 * (`'topEdge'`), at its four corners (`'corners'`), or along its top and bottom (`'topBottom'`).
	 */
	pins?: 'top' | 'topEdge' | 'corners' | 'topBottom';
	/** How many stripes the `colors` make. The default is the count of colors. */
	stripes?: number;
	/** The color of the pegs and the line that hold a `'top'` sheet, or false for a page that draws its own. */
	pegs?: ColorInput | false;
}

/**
 * The options of `cloth.rope`.
 *
 * @category api/cloth
 */
export interface RopeOptions
	extends Pick<ClothLook, 'color' | 'roughness' | 'exposure' | 'swayDistance' | 'castShadows'> {
	/** Where the line starts, in the world. */
	from: Point;
	/** Where the line ends. */
	to: Point;
	/** How far the middle of the rope hangs below its ends, in meters. */
	sag?: number;
	/** The rope's radius in meters. The default is 0.012. */
	radius?: number;
	/** What hangs from the rope, such as lanterns. */
	hang?: Hanging;
}

/** The places that a piece's `move` takes: the ones that its maker took. */
type Moves = {
	at?: Point;
	heading?: number;
	from?: Point;
	to?: Point;
	corners?: readonly [Point, Point, Point, Point];
};

/**
 * A piece of cloth, or a list of them made in one call.
 *
 * @category api/cloth
 */
export interface ClothPiece<Anchors = Moves> {
	/**
	 * Moves what holds the piece, as a boat's mast moves its flag. The cloth follows with its own
	 * weight. `index` picks the piece of a list. Call it in `onUpdate`, before `cloth.update()`.
	 */
	move(anchors: Anchors, index?: number): void;
	/** Removes the piece and what the add-on made for it. */
	destroy(): void;
}

/**
 * A shape that the solved cloth stays out of.
 *
 * @category api/cloth
 */
export type ColliderShape =
	| { sphere: { at: Point; radius: number } }
	| { capsule: { from: Point; to: Point; radius: number } }
	| { plane: { at: Point; normal: Point } };

/**
 * A collider that a page moves.
 *
 * @category api/cloth
 */
export interface ColliderHandle {
	/** Moves the collider. The shape keeps its kind. Call it in `onUpdate`, before `cloth.update()`. */
	move(shape: ColliderShape): void;
	/** Removes the collider. */
	destroy(): void;
}

/**
 * The cloth of a sketch.
 *
 * @category api/cloth
 */
export interface Cloth {
	/** A flag that streams from its pole. */
	flag(options: FlagOptions): ClothPiece<{ at: Point; heading?: number }>;
	/** Pennants on a line between two places. */
	bunting(options: BuntingOptions): ClothPiece<{ from: Point; to: Point }>;
	/** A canvas on a metal frame, with a valance that hangs free. */
	awning(options: AwningOptions): ClothPiece<{ at: Point; heading?: number }>;
	/** Laundry, a curtain or a sail between four corners. */
	sheet(options: SheetOptions): ClothPiece<{ corners: SheetOptions['corners'] }>;
	/** A rope between two places, with what hangs from it. */
	rope(options: RopeOptions): ClothPiece<{ from: Point; to: Point }>;
	/** A shape that the solved cloth stays out of. */
	collider(shape: ColliderShape): ColliderHandle;
	/** Moves the cloth. Call it once in each frame's `onUpdate`, after `wind.update()`. */
	update(): void;
	/** Removes every piece, and stops the solver. */
	destroy(): void;
}

const RATE = 30;
/** The GPU bytes of a vertex of a still mesh, and those that the solver's shapes add. */
const VERTEX_BYTES = 38;
const SOLVED_BYTES = 24;
/** The steps that the cloth runs before the sketch's first frame, so nothing starts at rest. */
const WARM_STEPS = 45;
/** The most steps that a live frame catches up, and a held one. */
const LIVE_STEPS = 6;
const HELD_STEPS = 300;
/** The most frames ahead that a request aims, when the workers answer late. */
const MOST_AHEAD = 3;

/** Where a piece stands: its place, turn and scale, as the block holds them. */
type Place = Float32Array;

function placeAt(at: Point, turn: number, scale = 1, tilt = 0): Place {
	// The tilt turns about the piece's own z, and the turn then turns about up.
	const [cy, sy, cz, sz] = [
		Math.cos(turn / 2),
		Math.sin(turn / 2),
		Math.cos(tilt / 2),
		Math.sin(tilt / 2),
	];
	return Float32Array.of(...at, sy * sz, sy * cz, cy * sz, cy * cz, scale, scale, scale);
}

/** The turn about up that takes +x to the direction from `a` to `b`, and the direction's rise. */
function toward(a: Point, b: Point) {
	const [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	return { turn: Math.atan2(-z, x), rise: y, run: Math.hypot(x, z), length: Math.hypot(x, y, z) };
}

const middle = (a: Point, b: Point): Point => [
	(a[0] + b[0]) / 2,
	(a[1] + b[1]) / 2,
	(a[2] + b[2]) / 2,
];

/** The frame of a sheet's corners: its center, and its turn as a unit quaternion. */
function sheetFrame(corners: SheetOptions['corners']): Place {
	const [a, b, c, d] = corners;
	const at = middle(middle(a, b), middle(c, d));
	const unit = (v: number[]) => {
		const l = Math.hypot(...v) || 1;
		return v.map((n) => n / l) as [number, number, number];
	};
	const cross = (p: number[], q: number[]) =>
		[
			(p[1] as number) * (q[2] as number) - (p[2] as number) * (q[1] as number),
			(p[2] as number) * (q[0] as number) - (p[0] as number) * (q[2] as number),
			(p[0] as number) * (q[1] as number) - (p[1] as number) * (q[0] as number),
		] as [number, number, number];
	const x = unit(
		[0, 1, 2].map((k) => (b[k] as number) + (c[k] as number) - (a[k] as number) - (d[k] as number)),
	);
	const up = [0, 1, 2].map(
		(k) => (a[k] as number) + (b[k] as number) - (c[k] as number) - (d[k] as number),
	);
	const z = unit(cross(x, up));
	const y = cross(z, x);
	// The quaternion of the matrix whose columns are x, y and z.
	const w = Math.sqrt(Math.max(0, 1 + x[0] + y[1] + z[2])) / 2;
	const q =
		w > 1e-3
			? [(y[2] - z[1]) / (4 * w), (z[0] - x[2]) / (4 * w), (x[1] - y[0]) / (4 * w), w]
			: x[0] > y[1] && x[0] > z[2]
				? ((r) => [
						r / 2,
						(x[1] + y[0]) / (2 * r),
						(z[0] + x[2]) / (2 * r),
						(y[2] - z[1]) / (2 * r),
					])(Math.sqrt(1 + x[0] - y[1] - z[2]))
				: y[1] > z[2]
					? ((r) => [
							(x[1] + y[0]) / (2 * r),
							r / 2,
							(y[2] + z[1]) / (2 * r),
							(z[0] - x[2]) / (2 * r),
						])(Math.sqrt(1 + y[1] - x[0] - z[2]))
					: ((r) => [
							(z[0] + x[2]) / (2 * r),
							(y[2] + z[1]) / (2 * r),
							r / 2,
							(x[1] - y[0]) / (2 * r),
						])(Math.sqrt(1 + z[2] - x[0] - y[1]));
	return Float32Array.of(...at, ...q, 1, 1, 1);
}

/** A world place in the space of a place that has no scale. */
function inside(place: Place, p: Point): Point {
	const [x, y, z, w] = [
		-(place[3] as number),
		-(place[4] as number),
		-(place[5] as number),
		place[6] as number,
	];
	const v = [
		p[0] - (place[0] as number),
		p[1] - (place[1] as number),
		p[2] - (place[2] as number),
	] as const;
	const t = [
		2 * (y * v[2] - z * v[1]),
		2 * (z * v[0] - x * v[2]),
		2 * (x * v[1] - y * v[0]),
	] as const;
	return [
		v[0] + w * t[0] + y * t[2] - z * t[1],
		v[1] + w * t[1] + z * t[0] - x * t[2],
		v[2] + w * t[2] + x * t[1] - y * t[0],
	];
}

/** One mesh of its own for a piece that the solver moves. */
interface SolvedSlot {
	mesh: MeshGeometry;
	batch: InstanceBatch;
	index: number;
	/** The piece in the slot, or -1, as the last answer gave it. */
	piece: number;
	offsets: Float32Array;
	changes: Int16Array;
	turns: Int16Array;
}

type ClothMaterial = ReturnType<typeof makeMaterial>;

/** The pieces of one maker's call. */
interface Group {
	shape: Shape;
	exposure: number;
	material: ClothMaterial;
	far: InstanceBatch;
	places: Place[];
	first: number;
	slots: SolvedSlot[];
	rows: Float32Array;
	/** What carries the pieces: an awning's bars, or a sheet's line and pegs. */
	frame: InstanceBatch | undefined;
	hung: InstanceBatch[];
	hungAt: { places: Float32Array; turns: Float32Array }[];
	move: (anchors: Moves, k: number) => Place;
	dead: boolean;
}

interface Collider {
	kind: number;
	/** Two vectors and a radius. */
	values: Float32Array;
	index: number;
	dead: boolean;
}

/** The material of one maker's call, which its far and its near meshes share. */
function makeMaterial(
	ctx: SketchContext,
	look: ClothLook,
	shape: Shape,
	sway: number,
	texture: Texture,
	weave: Texture,
) {
	const through = look.through ?? 0.35;
	return ctx.materials.shader({
		wgsl: clothShader,
		color: look.color ?? '#ffffff',
		roughness: look.roughness ?? 0.9,
		specularIntensity: 0.3,
		doubleSided: true,
		contactShadows: false,
		...(through > 0 && { diffuseTransmission: through }),
		swayDistance: look.swayDistance ?? sway,
		textures: { cloth: texture, weave },
		uniforms: {
			alpha: 0,
			lastAlpha: 0,
			flies: shape.flies ? 1 : 0,
			along: shape.along,
			across: shape.across,
			span: shape.span,
			ripple: shape.ripple,
			swing: shape.swing,
			rope: shape.columns === 0 && shape.triangles.length === 0 ? 1 : 0,
			size: shape.size,
		},
	});
}

/** The numbers of a mesh that draws a shape at rest, with room for the solver's where asked. */
function meshOf(ctx: SketchContext, shape: Shape, solved: boolean): MeshGeometry {
	const count = vertexCount(shape);
	const positions = new Float32Array(count * 3);
	const uvs1 = new Float32Array(count * 2);
	const colors = new Uint8Array(count * 4);
	const normals = new Float32Array(count * 3);
	for (let v = 0; v < count; v++) {
		const bend = shape.looks.subarray(v * L.BEND, v * L.BEND + L.BEND);
		for (let c = 0; c < 3; c++)
			positions[v * 3 + c] = shape.vertices[v * L.VERTEX + 3 + c] as number;
		uvs1.set([bend[0] as number, bend[1] as number], v * 2);
		colors.set(
			[
				Math.round(Math.min(1, bend[3] as number) * 255),
				Math.round(((bend[2] as number) / shape.swing) * 255),
				0,
				255,
			],
			v * 4,
		);
		const [z, y] = [
			shape.vertices[v * L.VERTEX + 1] as number,
			shape.vertices[v * L.VERTEX + 2] as number,
		];
		if (z !== 0 || y !== 0) {
			const l = Math.hypot(z, y);
			normals.set([0, y / l, z / l], v * 3);
		}
	}
	// The triangles of cloth give their points the rest of the normals.
	const { indices } = shape;
	for (let t = 0; t < indices.length; t += 3) {
		const at = [indices[t], indices[t + 1], indices[t + 2]].map((v) => (v as number) * 3) as [
			number,
			number,
			number,
		];
		if (shape.vertices[(at[0] / 3) * L.VERTEX + 1] || shape.vertices[(at[0] / 3) * L.VERTEX + 2])
			continue;
		const p = (k: number, c: number) => positions[k + c] as number;
		const e = [0, 1, 2].map((c) => p(at[1], c) - p(at[0], c)) as [number, number, number];
		const f = [0, 1, 2].map((c) => p(at[2], c) - p(at[0], c)) as [number, number, number];
		const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
		for (const k of at)
			for (let c = 0; c < 3; c++) normals[k + c] = (normals[k + c] as number) + (n[c] as number);
	}
	const turns = new Int16Array(count * 3);
	for (let v = 0; v < count; v++) {
		const n = normals.subarray(v * 3, v * 3 + 3);
		const l = Math.hypot(...n) || 1;
		for (let c = 0; c < 3; c++) turns[v * 3 + c] = Math.round(((n[c] as number) / l) * 32767);
	}
	return ctx.geometry.fromArrays({
		positions,
		normals: turns,
		uvs: shape.uvs,
		uvs1,
		colors,
		indices,
		...(solved && { targets: new Float32Array(count * 4), tangents: new Int16Array(count * 4) }),
		levels: false,
	} as Parameters<SketchContext['geometry']['fromArrays']>[0]);
}

const LOOK: Rules = {
	color: 'any',
	map: 'any',
	colors: 'list',
	through: 'share',
	roughness: 'share',
	mass: 'positive',
	stiffness: 'share',
	ripple: 'number',
	exposure: 'share',
	swayDistance: 'positive',
	castShadows: 'boolean',
};

/**
 * Makes the cloth of a sketch. Make it once in the setup, then the pieces, and call its `update`
 * in every frame.
 *
 * @category api/cloth
 */
export function createCloth(ctx: SketchContext, options: ClothOptions): Cloth {
	checkOptions('createCloth', options, { camera: 'any', wind: 'any', air: 'any' }, ['camera']);
	const { scene, time } = ctx;
	const host = new FeatureHost({
		quality: ctx.quality,
		tier: ctx.engine.capabilities.tier,
		page: ctx.page,
		namespace: NAMESPACE,
	});
	/** The GPU bytes that the pieces' meshes hold. */
	let meshBytes = 0;
	const feature = host.add(clothFeature(() => meshBytes));
	const setting = (name: 'solved' | 'substeps' | 'reach' | 'swayDistance') =>
		feature.settings[name] as number;
	const groups: Group[] = [];
	const colliders: Collider[] = [];
	/** The moves since the last request, in the block's own form. */
	let moves = new Float32Array(L.MOVE * 32);
	let moveCount = 0;
	let block: Float32Array = new Float32Array(0);
	/** The room that the block holds for moves. */
	let moveRoom = 32;
	/** True when a piece or a collider came or went since the block was laid out. */
	let stale = true;
	let inFlight = false;
	let stopped = false;
	/** The step that the block stands at, and the one that the newest frame wants. */
	let step = Number.NaN;
	let wanted = 0;
	let shownStep = 0;
	/** How many frames the last answers took, and the frames since the last request. */
	let ahead = 1;
	let waited = 0;
	const world = new Float64Array(16);
	const shared = typeof SharedArrayBuffer !== 'undefined';
	const white = ctx.textures.fromData({
		width: 1,
		height: 1,
		data: new Uint8Array([255, 255, 255, 255]),
	});

	const weave = ctx.textures.fromData(weaveOf());

	const guard = (group: Group) => {
		if (group.dead || stopped)
			throw clothError(DESTROYED, 'this piece was destroyed. Make a new one with its maker.');
	};

	/** Lays the block out again for the pieces that live now, and keeps the state of the old ones. */
	const layOut = () => {
		stale = false;
		const old = block;
		const live = groups.filter((g) => !g.dead);
		const pieces = live.reduce((n, g) => n + g.places.length, 0);
		const slots = live.reduce((n, g) => n + g.slots.length, 0);
		const solids = colliders.filter((c) => !c.dead);
		let at = L.HEADER;
		const take = (floats: number) => {
			const from = at;
			at += floats;
			return from;
		};
		const patternAt = take(live.length * L.PATTERN);
		const shapes = live.map((g) => take(shapeFloats(g.shape)));
		const liveAt = at;
		const pieceAt = take(pieces * L.PIECE);
		const slotAt = take(slots * L.SLOT);
		const colliderAt = take(solids.length * L.COLLIDER);
		const moveAt = take(moveRoom * L.MOVE);
		const rowAt = take(pieces * 4);
		const hangAt = live.map((g) => take(g.places.length * g.shape.hangs.length * 7));
		const states = live.flatMap((g) => g.slots.map(() => take(pointCount(g.shape) * L.POINT)));
		const offsets = live.flatMap((g) => g.slots.map(() => take(vertexCount(g.shape) * 4)));
		const shorts = live.flatMap((g) =>
			g.slots.map(() => take(Math.ceil((vertexCount(g.shape) * 7) / 2))),
		);
		block = shared ? new Float32Array(new SharedArrayBuffer(at * 4)) : new Float32Array(at);
		const h = block;
		h[L.H_PIECES] = pieces;
		h[L.H_SLOTS] = slots;
		h[L.H_COLLIDERS] = solids.length;
		h[L.H_PATTERN_AT] = patternAt;
		h[L.H_PIECE_AT] = pieceAt;
		h[L.H_SLOT_AT] = slotAt;
		h[L.H_COLLIDER_AT] = colliderAt;
		h[L.H_MOVE_AT] = moveAt;
		h[L.H_LIVE_AT] = liveAt;
		h[L.H_ROW_AT] = rowAt;
		solids.forEach((c, k) => {
			c.index = k;
			const to = colliderAt + k * L.COLLIDER;
			h[to] = c.kind;
			h.set(c.values, to + 1);
			h.set(c.values, to + 8);
		});
		let piece = 0;
		let slot = 0;
		const numbers = new Map<number, number>();
		live.forEach((g, n) => {
			const s = g.shape;
			const p = patternAt + n * L.PATTERN;
			let list = shapes[n] as number;
			const put = (values: ArrayLike<number>) => {
				const from = list;
				h.set(values, from);
				list += values.length;
				return from;
			};
			h[p + L.P_KIND] = s.flies ? 1 : 0;
			h[p + L.P_POINTS] = pointCount(s);
			h[p + L.P_REST_AT] = put(s.rest);
			h[p + L.P_BEND_AT] = put(s.bends);
			h[p + L.P_LINKS] = linkCount(s);
			h[p + L.P_LINK_AT] = put(s.links);
			h[p + L.P_TRIANGLES] = triangleCount(s);
			h[p + L.P_TRIANGLE_AT] = put(s.triangles);
			h[p + L.P_VERTICES] = vertexCount(s);
			h[p + L.P_VERTEX_AT] = put(s.vertices);
			h[p + L.P_HANGS] = s.hangs.length;
			h[p + L.P_HANG_AT] = put(s.hangs);
			h[p + L.P_LENGTH] = s.span;
			h[p + L.P_MASS] = s.mass;
			h[p + L.P_RIPPLE] = s.ripple;
			h[p + L.P_WAVE_ACROSS] = s.across;
			h[p + L.P_WAVE_ALONG] = s.along;
			h.set(s.center, p + L.P_CENTER);
			h[p + L.P_RADIUS] = s.radius;
			h[p + L.P_ROPE] = s.rope;
			h[p + L.P_EDGE_ON] = s.edgeOn;
			h[p + L.P_ROPE_AREA] = s.ropeArea;
			h[p + L.P_COLUMNS] = s.columns;
			h[p + L.P_EXPOSURE] = g.exposure;
			h[p + L.P_GAP] = s.gap;
			h[p + L.P_SKEW] = s.skew;
			h.set(s.folds, p + L.P_FOLD_ACROSS);
			h[p + L.P_DOUBLES] = s.doubles;
			h[p + L.P_EDGE_ROW] = s.edgeRow;
			h[p + L.P_SCALLOPS] = s.scallops;
			const before = g.first;
			g.first = piece;
			g.hungAt = [];
			g.places.forEach((place, k) => {
				const to = pieceAt + piece * L.PIECE;
				if (before >= 0) {
					numbers.set(before + k, piece);
					const from = (old[L.H_PIECE_AT] as number) + (before + k) * L.PIECE;
					h.set(old.subarray(from, from + L.PIECE), to);
					const held = h[to + L.C_SLOT] as number;
					if (held >= 0) h[to + L.C_SLOT] = held - (g.slots[0] as SolvedSlot).index + slot;
				} else {
					h.set(place, to + L.C_PLACE);
					h.set(place, to + L.C_PLACE_BEFORE);
					h[to + L.C_SLOT] = -1;
					// Pieces of one look start at their own point of the ripples.
					h[to + L.C_SWAY + 4] = (piece * 7.3) % (20 * Math.PI);
				}
				h[to + L.C_PATTERN] = n;
				h[to + L.C_SLOT_FIRST] = slot;
				h[to + L.C_SLOTS] = g.slots.length;
				h[to + L.C_ALIVE] = 1;
				const count = s.hangs.length;
				if (count > 0) {
					const from = (hangAt[n] as number) + k * count * 7;
					h[to + L.C_HANG_AT] = from;
					g.hungAt.push({
						places: h.subarray(from, from + count * 3),
						turns: h.subarray(from + count * 3, from + count * 7),
					});
				}
				piece++;
			});
			g.rows = h.subarray(rowAt + g.first * 4, rowAt + piece * 4);
			for (const own of g.slots) {
				const to = slotAt + slot * L.SLOT;
				const state = states[slot] as number;
				const offset = offsets[slot] as number;
				const short = shorts[slot] as number;
				if (before >= 0) {
					const from = (old[L.H_SLOT_AT] as number) + own.index * L.SLOT;
					h.set(old.subarray(from, from + L.SLOT), to);
					const held = h[to + L.S_PIECE] as number;
					if (held >= 0) h[to + L.S_PIECE] = held - before + g.first;
					const points = old[from + L.S_POINT_AT] as number;
					h.set(old.subarray(points, points + pointCount(s) * L.POINT), state);
				} else {
					h[to + L.S_PIECE] = -1;
				}
				h[to + L.S_PATTERN] = n;
				h[to + L.S_POINT_AT] = state;
				h[to + L.S_OFFSET_AT] = offset;
				h[to + L.S_SHORT_AT] = short;
				const vertices = vertexCount(s);
				own.offsets = h.subarray(offset, offset + vertices * 4);
				own.changes = new Int16Array(h.buffer, h.byteOffset + short * 4, vertices * 4);
				own.turns = new Int16Array(h.buffer, h.byteOffset + short * 4 + vertices * 8, vertices * 3);
				own.index = slot++;
			}
		});
		// The moves that wait name the pieces by their old numbers.
		for (let at = 0; at < moveCount * L.MOVE; at += L.MOVE) {
			// The block already holds each collider's newest place.
			if (moves[at] === L.MOVE_COLLIDER) moves[at] = L.MOVE_NONE;
			if (moves[at] !== L.MOVE_PIECE) continue;
			const now = numbers.get(moves[at + 1] as number);
			if (now === undefined) moves[at] = L.MOVE_NONE;
			else moves[at + 1] = now;
		}
	};

	/** Sets the time between the shape that the meshes hold and the frame that shows them. */
	const setClock = () => {
		const alpha = Math.min(1.5, Math.max(-1, time.now * RATE - shownStep + 1));
		const last = Math.max(-1.5, alpha - time.dt * RATE);
		for (const g of groups) {
			if (g.dead) continue;
			g.material.setUniform('alpha', alpha);
			g.material.setUniform('lastAlpha', last);
		}
	};

	/** Shows an answer: the solved shapes in their meshes and the rows in their batches. */
	const show = () => {
		shownStep = step;
		for (const g of groups) {
			if (g.dead || g.first < 0) continue;
			(g.far.values as Float32Array).set(g.rows);
			g.hung.forEach((batch, k) => {
				const from = g.hungAt[k];
				if (!from) return;
				batch.positions.set(from.places);
				batch.rotations.set(from.turns);
			});
			for (const slot of g.slots) {
				const piece = block[
					(block[L.H_SLOT_AT] as number) + slot.index * L.SLOT + L.S_PIECE
				] as number;
				if (piece >= 0) {
					slot.mesh.updateVertices('targets', slot.offsets);
					slot.mesh.updateVertices('tangents', slot.changes);
					slot.mesh.updateVertices('normals', slot.turns);
					stand(slot.batch, 0, g.places[piece - g.first] as Place);
				}
				if (piece !== slot.piece) {
					slot.piece = piece;
					(slot.batch.values as Float32Array)[3] = piece >= 0 ? L.ROW_SOLVED : L.ROW_HIDDEN;
				}
			}
		}
		setClock();
	};

	const stand = (batch: InstanceBatch, row: number, place: Place) => {
		const { positions, rotations, scales } = batch;
		for (let c = 0; c < 3; c++) {
			positions[row * 3 + c] = place[c] as number;
			scales[row * 3 + c] = place[7 + c] as number;
		}
		for (let c = 0; c < 4; c++) rotations[row * 4 + c] = place[3 + c] as number;
	};

	/** Writes the air into the header: the wind add-on's settings, or the page's own plain ones. */
	const writeAir = (at: number) => {
		const h = block;
		const air = options.wind?.field.air;
		if (air) {
			const [speed, heading, ground, seed] = air.base as unknown as number[];
			h.set([speed, heading, ground, seed] as number[], at);
			h.set(air.gust as unknown as number[], at + 4);
			h.set((air.swirl as unknown as number[]).slice(0, 3), at + 8);
			h[at + 11] = 6;
			h.set(air.surge as unknown as number[], at + 13);
			// The gust that a page sent takes the ring's last slot.
			h.set(air.sent as unknown as number[], at + 17 + 12);
			return;
		}
		const plain = options.air ?? {};
		const gust = plain.gust ?? 1.5;
		h.set(
			[
				plain.speed ?? 4,
				plain.heading ?? 0,
				0.5,
				3,
				gust,
				14,
				2,
				6,
				gust,
				0.08,
				1.2,
				6,
				0,
				0,
				13,
				4.5,
				1.2,
			],
			at,
		);
	};

	/** Sends the steps up to the one that the newest frame wants. */
	const send = () => {
		if (moveCount > moveRoom) {
			moveRoom = moveCount * 2;
			stale = true;
		}
		if (stale) layOut();
		const h = block;
		const most = time.held ? HELD_STEPS : LIVE_STEPS;
		if (Number.isNaN(step)) step = wanted - WARM_STEPS;
		// A clock that jumped, as after a long stall, leaves the lost steps out.
		else if (wanted - step > most) step = wanted - most;
		h[L.H_STEP] = step;
		h[L.H_STEPS] = wanted - step;
		h[L.H_SUBSTEPS] = setting('substeps');
		h[L.H_BUDGET] = setting('solved');
		h[L.H_REACH] = setting('reach');
		h.set(moves.subarray(0, moveCount * L.MOVE), h[L.H_MOVE_AT] as number);
		h[L.H_MOVES] = moveCount;
		moveCount = 0;
		options.camera.getWorldMatrix(world);
		for (let c = 0; c < 3; c++) {
			h[L.H_CAMERA + c] = world[12 + c] as number;
			h[L.H_FORWARD + c] = -(world[8 + c] as number);
		}
		const { width, height } = ctx.engine.viewport;
		const fov = (options.camera as { fov?: number }).fov;
		const tall = fov === undefined ? 1 : Math.tan((fov * Math.PI) / 360);
		h[L.H_CONE] = 1 / Math.sqrt(1 + tall * tall * (1 + (width / Math.max(1, height)) ** 2));
		writeAir(L.H_AIR);
		step = wanted;
		inFlight = true;
		waited = 0;
		runTask<Float32Array | null>(
			CLOTH_TASK,
			block,
			shared ? [] : [block.buffer as ArrayBuffer],
		).then(answered, failed);
	};

	const answered = (answer: Float32Array | null) => {
		inFlight = false;
		if (stopped) return;
		if (answer) {
			// A block that a worker gave back lies in new memory, so every view of it is made again.
			const { buffer } = answer;
			block = answer;
			for (const g of groups) {
				if (g.dead || g.first < 0) continue;
				const own = (view: Float32Array) => new Float32Array(buffer, view.byteOffset, view.length);
				g.rows = own(g.rows);
				for (const hung of g.hungAt) {
					hung.places = own(hung.places);
					hung.turns = own(hung.turns);
				}
				for (const slot of g.slots) {
					slot.offsets = own(slot.offsets);
					slot.changes = new Int16Array(buffer, slot.changes.byteOffset, slot.changes.length);
					slot.turns = new Int16Array(buffer, slot.turns.byteOffset, slot.turns.length);
				}
			}
		}
		show();
		ahead = Math.min(MOST_AHEAD, Math.max(1, waited));
		if (wanted > step || stale) send();
	};

	const failed = (error: unknown) => {
		inFlight = false;
		stopped = true;
		console.error(`the cloth stopped: ${error instanceof Error ? error.message : String(error)}`);
	};

	const record = (kind: number, index: number, values: ArrayLike<number>) => {
		if ((moveCount + 1) * L.MOVE > moves.length) {
			const wider = new Float32Array(moves.length * 2);
			wider.set(moves);
			moves = wider;
		}
		const at = moveCount++ * L.MOVE;
		moves[at] = kind;
		moves[at + 1] = index;
		moves[at + 2] = Math.ceil(time.now * RATE - 1e-6);
		moves.set(values, at + 3);
	};

	/** A texture of colors side by side, one texel each. */
	const stripes = (colors: readonly ColorInput[], count: number): Texture => {
		const data = new Uint8Array(count * 4);
		for (let k = 0; k < count; k++) data.set(bytes(colors[k % colors.length] as ColorInput), k * 4);
		return ctx.textures.fromData({ width: count, height: 1, data, filter: 'nearest' });
	};

	const add = (
		look: ClothLook & { stripes?: number },
		shapes: { near: Shape; far: Shape },
		places: Place[],
		move: Group['move'],
		{ hanging, frame }: { hanging?: Hanging | undefined; frame?: InstanceBatch | undefined } = {},
	): ClothPiece => {
		const { near, far } = shapes;
		const texture =
			look.map ?? (look.colors ? stripes(look.colors, look.stripes ?? look.colors.length) : white);
		const material = makeMaterial(ctx, look, near, setting('swayDistance'), texture, weave);
		const castShadows = look.castShadows ?? true;
		const draws = {
			material,
			values: true,
			dynamic: true,
			castShadows,
			receiveShadows: true,
		} as const;
		// The bend moves a point no farther than the piece's own size from its place at rest.
		const reach = near.radius * 2 + Math.hypot(...near.center);
		const batch = scene.createInstances(meshOf(ctx, far, false), places.length, draws);
		batch.setBoundingRadius(reach);
		const group: Group = {
			shape: near,
			exposure: look.exposure ?? 1,
			material,
			far: batch,
			places,
			first: -1,
			slots: Array.from({ length: Math.min(places.length, MOST_SOLVED) }, () => {
				const mesh = meshOf(ctx, near, true);
				const own = scene.createInstances(mesh, 1, draws);
				own.setBoundingRadius(reach);
				(own.values as Float32Array)[3] = L.ROW_HIDDEN;
				const empty = new Int16Array(0);
				return {
					mesh,
					batch: own,
					index: 0,
					piece: -1,
					offsets: new Float32Array(0),
					changes: empty,
					turns: empty,
				};
			}),
			rows: new Float32Array(0),
			frame,
			hung: hanging
				? places.map(() =>
						scene.createInstances(hanging.mesh, hanging.count, {
							material: hanging.material,
							dynamic: true,
							castShadows,
							receiveShadows: true,
						}),
					)
				: [],
			hungAt: [],
			move,
			dead: false,
		};
		places.forEach((place, row) => {
			stand(batch, row, place);
			if (frame) stand(frame, row, place);
		});
		groups.push(group);
		stale = true;
		meshBytes += vertexCount(far) * VERTEX_BYTES;
		meshBytes += group.slots.length * vertexCount(near) * (VERTEX_BYTES + SOLVED_BYTES);
		feature.refresh();
		return {
			move(anchors, k = 0) {
				guard(group);
				const to = group.places[k];
				if (!to)
					throw clothError(
						DESTROYED,
						`move() got the index ${k}; this call made ${places.length} piece(s).`,
					);
				to.set(group.move(anchors, k));
				stand(batch, k, to);
				if (frame) stand(frame, k, to);
				if (group.first >= 0) record(L.MOVE_PIECE, group.first + k, to);
			},
			destroy() {
				if (group.dead) return;
				group.dead = true;
				stale = true;
				batch.destroy();
				frame?.destroy();
				for (const slot of group.slots) slot.batch.destroy();
				for (const hung of group.hung) hung.destroy();
			},
		};
	};

	/** The rigid mesh that carries a call's pieces, or nothing where the page draws its own. */
	const carrier = (
		mesh: ReturnType<typeof awningFrame>,
		color: ColorInput | false,
		finish: { roughness: number; metalness: number },
		count: number,
		look: ClothLook,
	): InstanceBatch | undefined =>
		color === false
			? undefined
			: scene.createInstances(ctx.geometry.fromArrays({ ...mesh, levels: false }), count, {
					material: ctx.materials.standard({ color, ...finish, vertexColors: true }),
					dynamic: true,
					castShadows: look.castShadows ?? true,
					receiveShadows: true,
				});

	const list = (at: Point | readonly Point[]): readonly Point[] =>
		typeof at[0] === 'number' ? [at as Point] : (at as readonly Point[]);
	const stuff = (look: ClothLook, own: Stuff): Stuff => ({
		mass: look.mass ?? own.mass,
		stiffness: look.stiffness ?? own.stiffness,
		ripple: own.ripple * (look.ripple ?? 1),
	});

	return {
		flag(o) {
			checkOptions('flag', o, { ...LOOK, at: 'places', size: 'size' }, ['at']);
			const size = o.size ?? [1.5, 1];
			const own = stuff(o, { mass: 0.12, stiffness: 0.3, ripple: 0.11 });
			return add(
				o,
				{ near: cutFlag(size, own, true), far: cutFlag(size, own, false) },
				list(o.at).map((at) => placeAt(at, 0)),
				(to) => placeAt(to.at as Point, to.heading ?? 0),
			);
		},
		awning(o) {
			checkOptions(
				'awning',
				o,
				{
					...LOOK,
					at: 'places',
					heading: 'numbers',
					width: 'positive',
					depth: 'positive',
					drop: 'number',
					valance: 'number',
					edge: 'edge',
					stripes: 'positive',
					frame: 'any',
				},
				['at', 'width', 'depth'],
			);
			const size = {
				width: o.width,
				depth: o.depth,
				drop: o.drop ?? o.depth * 0.4,
				valance: o.valance ?? 0.24,
				scallops: o.edge === 'straight' ? 0 : (o.stripes ?? 9),
			};
			const own = stuff(o, { mass: 0.3, stiffness: 0.7, ripple: 0.16 });
			const heading = (k: number) =>
				typeof o.heading === 'number' ? o.heading : (o.heading?.[k] ?? 0);
			const places = list(o.at).map((at, k) => placeAt(at, heading(k)));
			const frame = carrier(
				awningFrame(size),
				o.frame ?? '#9aa0a4',
				{ roughness: 0.45, metalness: 0.35 },
				places.length,
				o,
			);
			return add(
				{ stripes: 9, through: 0.45, ...o },
				{ near: cutAwning(size, own, true), far: cutAwning(size, own, false) },
				places,
				(to, k) => placeAt(to.at as Point, to.heading ?? heading(k)),
				{ frame },
			);
		},
		sheet(o) {
			checkOptions(
				'sheet',
				o,
				{ ...LOOK, corners: 'corners', pins: 'pins', stripes: 'positive', pegs: 'any' },
				['corners'],
			);
			const frame = sheetFrame(o.corners);
			const corners = o.corners.map((p) => inside(frame, p)) as unknown as SheetOptions['corners'];
			const own = stuff(o, { mass: 0.36, stiffness: 0.3, ripple: 0.05 });
			const size = { corners, pins: o.pins ?? 'top' } as const;
			const shape = (fine: boolean) => cutSheet(size, own, fine);
			const pegs =
				size.pins === 'top'
					? carrier(sheetPegs(corners), o.pegs ?? '#b08a5a', { roughness: 0.8, metalness: 0 }, 1, o)
					: undefined;
			return add(
				o,
				{ near: shape(true), far: shape(false) },
				[frame],
				(to) => sheetFrame(to.corners as SheetOptions['corners']),
				{ frame: pegs },
			);
		},
		bunting(o) {
			checkOptions(
				'bunting',
				o,
				{
					...LOOK,
					from: 'place',
					to: 'place',
					sag: 'number',
					pennants: 'positive',
					drop: 'positive',
				},
				['from', 'to'],
			);
			const { run, rise, length, turn } = toward(o.from, o.to);
			const pennants = Math.round(o.pennants ?? Math.max(1, length / 0.3));
			const own = stuff(o, { mass: 0.12, stiffness: 0.5, ripple: 0.12 });
			const shape = cutBunting(
				{
					length: run,
					rise,
					sag: o.sag ?? length * 0.06,
					radius: 0.006,
					pennants,
					drop: o.drop ?? 0.3,
				},
				own,
			);
			return add(
				{ stripes: pennants, ...o },
				{ near: shape, far: shape },
				[placeAt(middle(o.from, o.to), turn)],
				strung(run, rise),
			);
		},
		rope(o) {
			checkOptions(
				'rope',
				o,
				{
					color: 'any',
					roughness: 'share',
					exposure: 'share',
					swayDistance: 'positive',
					castShadows: 'boolean',
					from: 'place',
					to: 'place',
					sag: 'number',
					radius: 'positive',
					hang: 'any',
				},
				['from', 'to'],
			);
			const { run, rise, length, turn } = toward(o.from, o.to);
			const own = { mass: 0.2, stiffness: 0.3, ripple: 0 };
			const size = {
				length: run,
				rise,
				sag: o.sag ?? length * 0.06,
				radius: o.radius ?? 0.012,
				hangs: o.hang?.count ?? 0,
			};
			return add(
				{ color: '#6b5a40', through: 0, ...o },
				{ near: cutRope(size, own, true), far: cutRope(size, own, false) },
				[placeAt(middle(o.from, o.to), turn)],
				strung(run, rise),
				{ hanging: o.hang },
			);
		},
		collider(shape) {
			const read = (s: ColliderShape): { kind: number; values: Float32Array } => {
				if ('sphere' in s)
					return { kind: 1, values: Float32Array.of(...s.sphere.at, 0, 0, 0, s.sphere.radius) };
				if ('capsule' in s) {
					const { from, to, radius } = s.capsule;
					return {
						kind: 2,
						values: Float32Array.of(
							...from,
							to[0] - from[0],
							to[1] - from[1],
							to[2] - from[2],
							radius,
						),
					};
				}
				const { at, normal } = s.plane;
				const l = Math.hypot(...normal) || 1;
				return {
					kind: 3,
					values: Float32Array.of(...at, normal[0] / l, normal[1] / l, normal[2] / l, 0),
				};
			};
			checkOptions('collider', shape, { sphere: 'any', capsule: 'any', plane: 'any' }, []);
			const own: Collider = { ...read(shape), index: -1, dead: false };
			colliders.push(own);
			stale = true;
			return {
				move(to) {
					if (own.dead) throw clothError(DESTROYED, 'this collider was destroyed. Make a new one.');
					own.values.set(read(to).values);
					if (own.index >= 0) record(L.MOVE_COLLIDER, own.index, own.values);
				},
				destroy() {
					own.dead = true;
					stale = true;
				},
			};
		},
		update() {
			if (stopped || groups.length === 0) return;
			waited++;
			// A held frame draws the answer that settles before it, so it asks for its own time.
			const lead = time.held ? 0 : Math.min(ahead * time.dt, 0.1);
			wanted = Math.ceil((time.now + lead) * RATE - 1e-6);
			setClock();
			if (!inFlight && (wanted > step || stale || Number.isNaN(step))) send();
		},
		destroy() {
			stopped = true;
			host.destroy();
			for (const g of groups) {
				if (g.dead) continue;
				g.dead = true;
				g.far.destroy();
				g.frame?.destroy();
				for (const slot of g.slots) slot.batch.destroy();
				for (const hung of g.hung) hung.destroy();
			}
		},
	};
}

/** The texels on a side of the weave's texture, and the threads that cross them. */
const WEAVE_TEXELS = 128;
const WEAVE_THREADS = 32;

/**
 * A plain weave that repeats: each thread goes over the next one and under the one after it, and
 * no two threads are quite as thick or as light. It holds the slope of the threads and their shade.
 */
function weaveOf() {
	// The threads' own fixed numbers leave the sketch's random numbers alone.
	const thread = (seed: number) =>
		Array.from({ length: WEAVE_THREADS }, (_, k) => {
			const x = Math.sin((k + 1) * 12.9898 + seed) * 43758.5453;
			return x - Math.floor(x);
		});
	const [warp, weft] = [thread(1), thread(2)];
	const wide = WEAVE_TEXELS / WEAVE_THREADS;
	const height = new Float32Array(WEAVE_TEXELS * WEAVE_TEXELS);
	const data = new Uint8Array(WEAVE_TEXELS * WEAVE_TEXELS * 4);
	for (let y = 0; y < WEAVE_TEXELS; y++)
		for (let x = 0; x < WEAVE_TEXELS; x++) {
			const [i, j] = [Math.floor(x / wide), Math.floor(y / wide)];
			const [u, v] = [(x + 0.5) / wide - i, (y + 0.5) / wide - j];
			// The thread on top is round across its own width and arches along its length.
			const over = (i + j) % 2 === 0;
			const [side, along] = over ? [u, v] : [v, u];
			const own = (over ? warp[i] : weft[j]) as number;
			const at = y * WEAVE_TEXELS + x;
			height[at] =
				Math.sin(Math.PI * side) * (0.7 + 0.3 * Math.sin(Math.PI * along)) * (0.75 + 0.5 * own);
			data[at * 4 + 2] = Math.round(
				255 * (0.34 + 0.12 * own + 0.35 * Math.min(1, height[at] as number)),
			);
			data[at * 4 + 3] = 255;
		}
	const get = (x: number, y: number) =>
		height[
			((y + WEAVE_TEXELS) % WEAVE_TEXELS) * WEAVE_TEXELS + ((x + WEAVE_TEXELS) % WEAVE_TEXELS)
		] as number;
	for (let y = 0; y < WEAVE_TEXELS; y++)
		for (let x = 0; x < WEAVE_TEXELS; x++) {
			const at = (y * WEAVE_TEXELS + x) * 4;
			const slope = (rise: number) =>
				Math.round(127.5 + 127.5 * Math.max(-1, Math.min(1, rise * 0.7)));
			data[at] = slope(get(x + 1, y) - get(x - 1, y));
			data[at + 1] = slope(get(x, y + 1) - get(x, y - 1));
		}
	return {
		width: WEAVE_TEXELS,
		height: WEAVE_TEXELS,
		data,
		colorSpace: 'linear',
		mipmaps: true,
		wrap: 'repeat',
		anisotropy: 4,
	} as const;
}

/** How a line that hangs between two places follows them: its turn, its tilt and its size. */
function strung(run: number, rise: number): Group['move'] {
	const length = Math.hypot(run, rise);
	const slope = Math.atan2(rise, run);
	return (to) => {
		const [from, end] = [to.from as Point, to.to as Point];
		const now = toward(from, end);
		return placeAt(
			middle(from, end),
			now.turn,
			now.length / length,
			Math.atan2(now.rise, now.run) - slope,
		);
	};
}

/** A color's four bytes. */
function bytes(color: ColorInput): [number, number, number, number] {
	if (typeof color === 'string') {
		const hex = color.replace('#', '');
		const wide = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
		const n = Number.parseInt(wide, 16);
		return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
	}
	if (typeof color === 'number') return [(color >> 16) & 255, (color >> 8) & 255, color & 255, 255];
	const [r, g, b] = color as unknown as [number, number, number];
	const byte = (x: number) =>
		Math.round(
			255 * Math.min(1, Math.max(0, x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)),
		);
	return [byte(r), byte(g), byte(b), 255];
}
