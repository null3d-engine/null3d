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
import { BAD_OPTION, clothError, DESTROYED, NAMESPACE, SECOND } from './namespace';
import {
	checkApart,
	checkArea,
	checkHeadings,
	checkMove,
	checkOptions,
	type Rules,
} from './options';
import {
	awningFrame,
	cutAwning,
	cutBunting,
	cutFlag,
	cutRope,
	cutSheet,
	type Point,
	pointCount,
	type Shape,
	STUFFS,
	type Stuff,
	shapeFloats,
	sheetPegs,
	vertexCount,
	writeShape,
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
	/** The mass of a square meter, in kilograms. The default is the maker's own. */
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
	/**
	 * The distance from the camera past which the piece's shadow keeps still, in meters. The default
	 * is the preset's at the time that the piece is made, and a later preset leaves it as it is.
	 */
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
	/**
	 * How far the middle of the line hangs below its ends, in meters. The least is
	 * half a percent of the length, and more for a line that is long or has many pieces.
	 */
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
	/** The height of the cloth that hangs from the front bar, in meters. The default is 0.24. */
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
	/**
	 * How far the middle of the rope hangs below its ends, in meters. The least is
	 * half a percent of the length, and more for a line that is long or has many pieces.
	 */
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
	 * weight, and a piece that jumps takes its cloth along whole. A sheet takes its middle and its turn
	 * from the new corners, and keeps its shape. `index` picks the piece of a list. Call it in
	 * `onUpdate`, before `cloth.update()`.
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
	/** Moves the collider, which keeps its kind of shape. Call it in `onUpdate`, before `cloth.update()`. */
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
/** The GPU bytes of a vertex. */
const VERTEX_BYTES = 62;
/** The steps that the cloth runs before the sketch's first frame, so nothing starts at rest. */
const WARM_STEPS = 45;
/** The most steps that a live frame catches up, and a held one. */
const LIVE_STEPS = 6;
const HELD_STEPS = 300;
/** The most frames ahead that a request aims, when the workers answer late. */
const MOST_AHEAD = 3;
/** The fastest that a piece moves, in meters a second, and the least that two frames' turns share. A
 * piece that goes past either one jumped, and does not go on that way. */
const FASTEST = 40;
const LEAST_TURNED = 0.9;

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
	/** The piece of the call in the slot, or -1, as the last answer gave it. */
	piece: number;
	offsets: Float32Array;
	changes: Int16Array;
	turns: Int16Array;
	/** Where the block holds the offsets, and the changes with the turns after them. */
	offsetAt: number;
	shortAt: number;
}

type ClothMaterial = ReturnType<typeof makeMaterial>;

/** Where a piece or a collider was at its last two moves, and when. */
interface Track {
	now: Float32Array;
	was: Float32Array;
	time: number;
	wasTime: number;
	/** True until a request has told the solver that it stands still. */
	moving: boolean;
}

const track = (now: Float32Array): Track => ({
	now,
	was: now.slice(),
	time: Number.NEGATIVE_INFINITY,
	wasTime: Number.NEGATIVE_INFINITY,
	moving: false,
});

/** What hangs from one piece. */
interface Hung {
	batch: InstanceBatch;
	/** The places at the last answer's three steps, in the piece's own space. */
	places: Float32Array;
	/** Where the block holds the next answer's. */
	next: Float32Array;
	at: number;
}

/** The rigid mesh that carries a call's pieces, and what it is made of, its batch first. */
interface Carrier {
	batch: InstanceBatch;
	own: { destroy(): void }[];
}

/** The pieces of one maker's call. */
interface Group {
	shape: Shape;
	exposure: number;
	material: ClothMaterial;
	far: InstanceBatch;
	places: Track[];
	first: number;
	slots: SolvedSlot[];
	rows: Float32Array;
	rowAt: number;
	hung: Hung[];
	/** What the call made, the batches first. */
	own: { destroy(): void }[];
	meshBytes: number;
	move: (anchors: Moves, k: number) => Place;
	dead: boolean;
}

interface Collider {
	kind: number;
	/** Two vectors and a radius. */
	place: Track;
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
		// The light that comes through takes the cloth's color too.
		...(through > 0 && {
			diffuseTransmission: through,
			diffuseTransmissionColor: look.color ?? '#ffffff',
		}),
		swayDistance: look.swayDistance ?? sway,
		textures: { cloth: texture, weave },
		uniforms: {
			alpha: [0, 0],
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

/**
 * The numbers of a mesh that draws a shape at rest, with room for the solver's. The two kinds of mesh
 * share one shader, which reads that room, and a mesh without it draws nothing.
 */
function meshOf(ctx: SketchContext, shape: Shape): MeshGeometry {
	const count = vertexCount(shape);
	const positions = new Float32Array(count * 3);
	const uvs1 = new Float32Array(count * 2);
	const colors = new Uint8Array(count * 4);
	const curved = shape.normals.length > 0;
	const normals = curved ? shape.normals.slice() : new Float32Array(count * 3);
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
	for (let t = 0; t < indices.length && !curved; t += 3) {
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
		targets: new Float32Array(count * 4),
		tangents: new Int16Array(count * 4),
		levels: false,
	} as Parameters<SketchContext['geometry']['fromArrays']>[0]);
}

const LOOK: Rules = {
	color: 'color',
	map: 'texture',
	colors: 'colors',
	through: 'share',
	roughness: 'share',
	mass: 'positive',
	stiffness: 'share',
	ripple: 'number',
	exposure: 'share',
	swayDistance: 'positive',
	castShadows: 'boolean',
};

const COLLIDERS = {
	sphere: { at: 'place', radius: 'positive' },
	capsule: { from: 'place', to: 'place', radius: 'positive' },
	plane: { at: 'place', normal: 'place' },
} as const satisfies Record<string, Rules>;

/** What each maker's `move` takes. */
const PLACED: Rules = { at: 'place', heading: 'finite' };
const LINE: Rules = { from: 'place', to: 'place' };
const CORNERS: Rules = { corners: 'corners' };

/** The most vertices that the numbers of a mesh's triangles can name. */
const MOST_VERTICES = 65_535;

/** The scenes that have a cloth. */
const clothed = new WeakSet<object>();

/**
 * Makes the cloth of a sketch. Make it once in the setup, then the pieces, and call its `update`
 * in every frame.
 *
 * @category api/cloth
 */
export function createCloth(ctx: SketchContext, options: ClothOptions): Cloth {
	const needs = { camera: 'camera', wind: 'wind', air: 'object' } as const;
	checkOptions('createCloth', options, needs, ['camera']);
	const airs = { speed: 'number', heading: 'finite', gust: 'number' } as const;
	checkOptions('createCloth air', options.air ?? {}, airs, []);
	const { scene, time } = ctx;
	if (clothed.has(scene))
		throw clothError(
			SECOND,
			'this sketch has a cloth already. Make every piece with the one that createCloth gave, or destroy it first.',
		);
	clothed.add(scene);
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
	let block: Float32Array = new Float32Array(0);
	/** True when a piece or a collider came or went since the block was laid out. */
	let stale = true;
	let inFlight = false;
	/** True once the solver failed or the page destroyed the cloth, so no answer comes. */
	let stopped = false;
	let destroyed = false;
	/** The step that the block stands at, and the one that the newest frame wants. */
	let step = Number.NaN;
	let wanted = 0;
	let shownStep = 0;
	/** How many frames the last answers took, and the frames since the last request. */
	let ahead = 1;
	let waited = 0;
	const world = new Float64Array(16);
	const shared = typeof SharedArrayBuffer !== 'undefined';
	const whiteTexel = new Uint8Array([255, 255, 255, 255]);
	const white = ctx.textures.fromData({
		width: 1,
		height: 1,
		data: whiteTexel,
		remake: () => whiteTexel,
	});

	const weave = ctx.textures.fromData({ ...weaveOf(), remake: () => weaveOf().data });

	const guard = (call: string) => {
		if (destroyed)
			throw clothError(DESTROYED, `${call}() was called after cloth.destroy(). Make a new cloth.`);
	};

	/** Lays the block out again for the pieces that live now, and keeps the state of the old ones. */
	const layOut = () => {
		stale = false;
		const old = block;
		keepLive(groups);
		keepLive(colliders);
		const pieces = groups.reduce((n, g) => n + g.places.length, 0);
		const slots = groups.reduce((n, g) => n + g.slots.length, 0);
		let at = L.HEADER;
		const take = (floats: number) => {
			const from = at;
			at += floats;
			return from;
		};
		const patternAt = take(groups.length * L.PATTERN);
		const shapes = groups.map((g) => take(shapeFloats(g.shape)));
		const liveAt = at;
		const pieceAt = take(pieces * L.PIECE);
		const slotAt = take(slots * L.SLOT);
		const colliderAt = take(colliders.length * L.COLLIDER);
		const moveAt = take((pieces + colliders.length) * L.MOVE);
		const rowAt = take(pieces * 4);
		const hangAt = groups.map((g) => take(g.places.length * g.shape.hangs.length * L.HANG));
		const states = groups.flatMap((g) => g.slots.map(() => take(pointCount(g.shape) * L.POINT)));
		const offsets = groups.flatMap((g) => g.slots.map(() => take(vertexCount(g.shape) * 4)));
		const shorts = groups.flatMap((g) =>
			g.slots.map(() => take(Math.ceil((vertexCount(g.shape) * 7) / 2))),
		);
		block = shared ? new Float32Array(new SharedArrayBuffer(at * 4)) : new Float32Array(at);
		const h = block;
		h[L.H_PIECES] = pieces;
		h[L.H_SLOTS] = slots;
		h[L.H_COLLIDERS] = colliders.length;
		h[L.H_PATTERN_AT] = patternAt;
		h[L.H_PIECE_AT] = pieceAt;
		h[L.H_SLOT_AT] = slotAt;
		h[L.H_COLLIDER_AT] = colliderAt;
		h[L.H_MOVE_AT] = moveAt;
		h[L.H_LIVE_AT] = liveAt;
		h[L.H_ROW_AT] = rowAt;
		colliders.forEach((c, k) => {
			const to = colliderAt + k * L.COLLIDER;
			if (c.index >= 0) {
				const from = (old[L.H_COLLIDER_AT] as number) + c.index * L.COLLIDER;
				h.set(old.subarray(from, from + L.COLLIDER), to);
			} else {
				h[to] = c.kind;
				h.set(c.place.now, to + 1);
				h.set(c.place.now, to + 8);
			}
			c.index = k;
		});
		let piece = 0;
		let slot = 0;
		groups.forEach((g, n) => {
			const s = g.shape;
			const p = patternAt + n * L.PATTERN;
			writeShape(h, p, shapes[n] as number, s, g.exposure);
			const before = g.first;
			g.first = piece;
			g.places.forEach((place, k) => {
				const to = pieceAt + piece * L.PIECE;
				if (before >= 0) {
					const from = (old[L.H_PIECE_AT] as number) + (before + k) * L.PIECE;
					h.set(old.subarray(from, from + L.PIECE), to);
					const held = h[to + L.C_SLOT] as number;
					if (held >= 0) h[to + L.C_SLOT] = held - (g.slots[0] as SolvedSlot).index + slot;
				} else {
					h.set(place.now, to + L.C_PLACE);
					h.set(place.now, to + L.C_PLACE_BEFORE);
					h[to + L.C_SLOT] = -1;
					// Pieces of one look start at their own point of the ripples.
					h[to + L.C_SWAY + 4] = (piece * 7.3) % (20 * Math.PI);
				}
				h[to + L.C_PATTERN] = n;
				h[to + L.C_SLOT_FIRST] = slot;
				h[to + L.C_SLOTS] = g.slots.length;
				h[to + L.C_ALIVE] = 1;
				const hung = g.hung[k];
				if (hung) {
					const from = (hangAt[n] as number) + k * hung.places.length;
					h[to + L.C_HANG_AT] = from;
					hung.at = from;
					h.set(hung.places, from);
				}
				piece++;
			});
			g.rowAt = rowAt + g.first * 4;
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
				own.offsetAt = offset;
				own.shortAt = short;
				own.index = slot++;
			}
		});
		view();
	};

	/** Makes each piece's views of the block, which lies in new memory after a layout and after each
	 * answer on a page with no shared memory. */
	const view = () => {
		const { buffer } = block;
		for (const g of groups) {
			if (g.dead || g.first < 0) continue;
			g.rows = new Float32Array(buffer, g.rowAt * 4, g.places.length * 4);
			for (const hung of g.hung)
				hung.next = new Float32Array(buffer, hung.at * 4, hung.places.length);
			const vertices = vertexCount(g.shape);
			for (const slot of g.slots) {
				slot.offsets = new Float32Array(buffer, slot.offsetAt * 4, vertices * 4);
				slot.changes = new Int16Array(buffer, slot.shortAt * 4, vertices * 4);
				slot.turns = new Int16Array(buffer, slot.shortAt * 4 + vertices * 8, vertices * 3);
			}
		}
	};

	/** The time between the solved shapes, for the frame that is drawn and for the frame before it. */
	const alpha: [number, number] = [0.5, 0.5];

	/** Sets the time between the shape that the meshes hold and the frame that shows them. */
	const setClock = () => {
		alpha[0] = Math.min(1.5, Math.max(-1, time.now * RATE - shownStep + 1));
		alpha[1] = Math.max(-1.5, alpha[0] - time.dt * RATE);
		// By index: a loop over a list's values makes an object for its place in the list.
		for (let n = 0; n < groups.length; n++) {
			const g = groups[n] as Group;
			if (g.dead) continue;
			g.material.setUniform('alpha', alpha);
			for (let k = 0; k < g.hung.length; k++) pose(g, k);
		}
	};

	/** Moves what hangs from a piece along the curve that the shader draws its rope on. */
	const pose = (group: Group, k: number) => {
		const { batch, places } = group.hung[k] as Hung;
		const { positions, rotations } = batch;
		const now = (group.places[k] as Track).now;
		const rows = group.far.values as Float32Array;
		const t = alpha[0];
		// What hangs leans with the piece: the turn that takes straight down to the lean.
		const x = leanAt(rows[k * 4] as number, t);
		const z = leanAt(rows[k * 4 + 1] as number, t);
		const lean = Math.min(1, x * x + z * z);
		const half = Math.sqrt(0.5 * (1 - Math.sqrt(1 - 0.6 * lean)));
		const side = half / Math.max(1e-6, Math.sqrt(lean));
		const w = Math.sqrt(1 - half * half);
		const qx = now[3] as number;
		const qy = now[4] as number;
		const qz = now[5] as number;
		const qw = now[6] as number;
		for (let h = 0; h < batch.count; h++) {
			const at = h * L.HANG;
			for (let c = 0; c < 3; c++) {
				const a = places[at + c] as number;
				const b = places[at + 3 + c] as number;
				const turn = (places[at + 6 + c] as number) - b - (b - a);
				spot[c] = ((a + b) / 2 + t * (b - a + 0.5 * t * turn)) * (now[7 + c] as number);
			}
			const [px, py, pz] = [spot[0] as number, spot[1] as number, spot[2] as number];
			const ux = 2 * (qy * pz - qz * py);
			const uy = 2 * (qz * px - qx * pz);
			const uz = 2 * (qx * py - qy * px);
			positions[h * 3] = (now[0] as number) + px + qw * ux + qy * uz - qz * uy;
			positions[h * 3 + 1] = (now[1] as number) + py + qw * uy + qz * ux - qx * uz;
			positions[h * 3 + 2] = (now[2] as number) + pz + qw * uz + qx * uy - qy * ux;
			const tx = -side * z;
			const tz = side * x;
			rotations[h * 4] = qw * tx + qx * w + qy * tz;
			rotations[h * 4 + 1] = qy * w + qz * tx - qx * tz;
			rotations[h * 4 + 2] = qw * tz + qz * w - qy * tx;
			rotations[h * 4 + 3] = qw * w - qx * tx - qz * tz;
		}
	};
	const spot = new Float64Array(3);

	/** The speed of the fastest point of a call's pieces, in meters a second. */
	const fastest = (group: Group): number => {
		const from = (block[L.H_PIECE_AT] as number) + group.first * L.PIECE + L.C_FASTEST;
		let most = 0;
		for (let k = 0; k < group.places.length; k++)
			most = Math.max(most, block[from + k * L.PIECE] as number);
		return most;
	};

	/** Shows an answer: the solved shapes in their meshes and the rows in their batches. */
	const show = () => {
		shownStep = step;
		for (const g of groups) {
			if (g.dead || g.first < 0) continue;
			(g.far.values as Float32Array).set(g.rows);
			g.material.setSwaySpeed(0, fastest(g));
			for (const hung of g.hung) hung.places.set(hung.next);
			for (const slot of g.slots) {
				const held = block[
					(block[L.H_SLOT_AT] as number) + slot.index * L.SLOT + L.S_PIECE
				] as number;
				const piece = held < 0 ? -1 : held - g.first;
				if (piece >= 0) {
					slot.mesh.updateVertices('targets', slot.offsets);
					slot.mesh.updateVertices('tangents', slot.changes);
					slot.mesh.updateVertices('normals', slot.turns);
					stand(slot.batch, 0, (g.places[piece] as Track).now);
				}
				if (piece !== slot.piece) {
					slot.piece = piece;
					// A mesh that no piece uses draws no triangle.
					slot.batch.setActiveCount(piece >= 0 ? 1 : 0);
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

	const plain = options.air ?? {};
	/** The page's own plain wind, in the order of the header's air. */
	const plainAir = new Float32Array([
		4, 0, 0.5, 3, 0, 14, 2, 6, 0, 0.08, 1.2, 6, 0, 0, 13, 4.5, 1.2,
	]);

	/** Writes the air into the header: the wind add-on's settings, or the page's own plain ones. */
	const writeAir = (at: number) => {
		const air = options.wind?.field.air;
		if (!air) {
			plainAir[0] = plain.speed ?? 4;
			plainAir[1] = plain.heading ?? 0;
			plainAir[4] = plainAir[8] = plain.gust ?? 1.5;
			block.set(plainAir, at);
			return;
		}
		copy(air.base, at, 4);
		copy(air.gust, at + 4, 4);
		copy(air.swirl, at + 8, 3);
		block[at + 11] = 6;
		copy(air.surge, at + 13, 4);
		// The gust that a page sent takes the ring's last slot.
		copy(air.sent, at + 17 + 12, 4);
	};

	/** Copies numbers into the block, one at a time, so that a frame makes no list. */
	const copy = (from: ArrayLike<number>, at: number, count: number) => {
		for (let k = 0; k < count; k++) block[at + k] = from[k] as number;
	};

	/** Sends the steps up to the one that the newest frame wants. */
	const send = () => {
		if (stale) layOut();
		const h = block;
		const most = time.held ? HELD_STEPS : LIVE_STEPS;
		const first = Number.isNaN(step);
		if (first) step = wanted - WARM_STEPS;
		// A clock that jumped, as after a long stall, leaves the lost steps out.
		const lost = first ? 0 : Math.max(0, wanted - step - most);
		step += lost;
		h[L.H_LOST] = lost;
		h[L.H_STEP] = step;
		h[L.H_STEPS] = wanted - step;
		step = wanted;
		h[L.H_SUBSTEPS] = setting('substeps');
		h[L.H_BUDGET] = setting('solved');
		h[L.H_REACH] = setting('reach');
		h[L.H_MOVES] = 0;
		for (const g of groups)
			for (let k = 0; k < g.places.length; k++)
				record(L.MOVE_PIECE, g.first + k, g.places[k] as Track);
		for (const c of colliders) record(L.MOVE_COLLIDER, c.index, c.place);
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
			block = answer;
			view();
		}
		show();
		ahead = Math.min(MOST_AHEAD, Math.max(1, waited));
		if (wanted > step || stale) send();
	};

	const failed = (error: unknown) => {
		inFlight = false;
		stopped = true;
		console.error(
			`the cloth stopped, and its pieces keep their last shape: ${error instanceof Error ? error.message : String(error)}`,
		);
	};

	/** Keeps a new place of a piece or a collider, and the one of the frame before. */
	const follow = (own: Track, to: Float32Array) => {
		if (time.now !== own.time) {
			own.was.set(own.now);
			own.wasTime = own.time;
			own.time = time.now;
		}
		own.now.set(to);
		own.moving = true;
	};

	/**
	 * Writes where a piece or a collider will be at the step that a request ends at. The step lies a
	 * little after the newest frame, so a mover goes on at the speed of its last two frames. One that
	 * jumps, or that the page moved in no frame since, stays where it is.
	 */
	const record = (kind: number, index: number, own: Track) => {
		if (!own.moving) return;
		const at = (block[L.H_MOVE_AT] as number) + (block[L.H_MOVES] as number) * L.MOVE;
		(block[L.H_MOVES] as number)++;
		block[at] = kind;
		block[at + 1] = index;
		const { now, was } = own;
		copy(now, at + 2, now.length);
		const gone = own.time - own.wasTime;
		const place = kind === L.MOVE_PIECE;
		let turned = 1;
		if (place) {
			turned = 0;
			for (let c = 3; c < 7; c++) turned += (now[c] as number) * (was[c] as number);
		}
		const far = Math.hypot(
			(now[0] as number) - (was[0] as number),
			(now[1] as number) - (was[1] as number),
			(now[2] as number) - (was[2] as number),
		);
		if (
			!(gone > 0 && far <= FASTEST * gone && Math.abs(turned) > LEAST_TURNED) ||
			time.now - own.time > 1.5 * time.dt
		) {
			own.moving = false;
			return;
		}
		const on = (step / RATE - own.time) / gone;
		// Two opposite quaternions are one turn.
		const flip = turned < 0 ? -1 : 1;
		let size = 0;
		for (let c = 0; c < now.length; c++) {
			const isTurn = place && c >= 3 && c < 7;
			const from = (was[c] as number) * (isTurn ? flip : 1);
			const to = (now[c] as number) + ((now[c] as number) - from) * on;
			block[at + 2 + c] = to;
			if (isTurn) size += to * to;
		}
		for (let c = 3; c < 7 && place; c++) (block[at + 2 + c] as number) /= Math.sqrt(size);
	};

	/** A texture of colors side by side, one texel each. */
	const stripes = (colors: readonly ColorInput[], count: number): Texture => {
		const data = new Uint8Array(count * 4);
		for (let k = 0; k < count; k++) data.set(bytes(colors[k % colors.length] as ColorInput), k * 4);
		return ctx.textures.fromData({
			width: count,
			height: 1,
			data,
			remake: () => data,
			filter: 'nearest',
		});
	};

	/** Takes a call's pieces out of the scene, and frees what the call made. */
	const remove = (group: Group) => {
		group.dead = true;
		stale = true;
		meshBytes -= group.meshBytes;
		for (const own of group.own) own.destroy();
	};

	const add = (
		call: string,
		look: ClothLook & { stripes?: number },
		shapes: { near: Shape; far: Shape },
		places: Place[],
		move: Group['move'],
		anchorsOf: Rules,
		{ hanging, frame }: { hanging?: Hanging | undefined; frame?: Carrier | undefined } = {},
	): ClothPiece => {
		const { near, far } = shapes;
		const most = Math.max(vertexCount(near), vertexCount(far));
		if (most > MOST_VERTICES)
			throw clothError(
				BAD_OPTION,
				`${call}() needs ${most} vertices for a piece of this size, and a mesh has at most ${MOST_VERTICES}. ${call === 'bunting' ? 'Give it fewer pennants, or hang two lines' : 'Make several smaller pieces'}.`,
			);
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
		const farMesh = meshOf(ctx, far);
		const batch = scene.createInstances(farMesh, places.length, draws);
		batch.setBoundingRadius(reach);
		const hangs = near.hangs.flatMap((point) => {
			const rest = near.rest.subarray(point * L.REST, point * L.REST + 3);
			return [...rest, ...rest, ...rest];
		});
		const group: Group = {
			shape: near,
			exposure: look.exposure ?? 1,
			material,
			far: batch,
			places: places.map(track),
			first: -1,
			slots: Array.from({ length: Math.min(places.length, MOST_SOLVED) }, () => {
				const mesh = meshOf(ctx, near);
				const own = scene.createInstances(mesh, 1, draws);
				own.setBoundingRadius(reach);
				(own.values as Float32Array)[3] = L.ROW_SOLVED;
				own.setActiveCount(0);
				const empty = new Int16Array(0);
				return {
					mesh,
					batch: own,
					index: 0,
					piece: -1,
					offsets: new Float32Array(0),
					changes: empty,
					turns: empty,
					offsetAt: 0,
					shortAt: 0,
				};
			}),
			rows: new Float32Array(0),
			rowAt: 0,
			hung: hanging
				? places.map(() => ({
						batch: scene.createInstances(hanging.mesh, hanging.count, {
							material: hanging.material,
							dynamic: true,
							castShadows,
							receiveShadows: true,
						}),
						places: new Float32Array(hangs),
						next: new Float32Array(0),
						at: 0,
					}))
				: [],
			own: [],
			meshBytes: 0,
			move,
			dead: false,
		};
		const rows = batch.values as Float32Array;
		places.forEach((place, row) => {
			// Until the first answer, a piece hangs with no lean.
			rows[row * 4] = rows[row * 4 + 1] = NO_LEAN;
			stand(batch, row, place);
			if (frame) stand(frame.batch, row, place);
		});
		// The batches go first: a mesh or a material that a batch still draws cannot go.
		group.own = [
			batch,
			...group.slots.map((slot) => slot.batch),
			...group.hung.map((hung) => hung.batch),
			...(frame?.own ?? []),
			farMesh,
			...group.slots.map((slot) => slot.mesh),
			material,
			...(look.map || texture === white ? [] : [texture]),
		];
		groups.push(group);
		stale = true;
		group.meshBytes = (vertexCount(far) + group.slots.length * vertexCount(near)) * VERTEX_BYTES;
		meshBytes += group.meshBytes;
		feature.refresh();
		return {
			move(anchors, k = 0) {
				guard(`${call} move`);
				if (group.dead)
					throw clothError(DESTROYED, 'this piece was destroyed. Make a new one with its maker.');
				checkMove(`${call} move`, anchors, anchorsOf);
				const to = group.places[k];
				if (!to)
					throw clothError(
						DESTROYED,
						`move() got the index ${k}; this call made ${places.length} piece(s).`,
					);
				follow(to, group.move(anchors, k));
				// The meshes follow their piece in this frame. The solver's answers hold the cloth in the
				// piece's own space, and only bend it.
				stand(batch, k, to.now);
				if (frame) stand(frame.batch, k, to.now);
				for (const slot of group.slots) if (slot.piece === k) stand(slot.batch, 0, to.now);
				if (group.hung[k]) pose(group, k);
			},
			destroy() {
				if (group.dead) return;
				remove(group);
				feature.refresh();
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
	): Carrier | undefined => {
		if (color === false) return undefined;
		const geometry = ctx.geometry.fromArrays({ ...mesh, levels: false });
		const material = ctx.materials.standard({ color, ...finish, vertexColors: true });
		const batch = scene.createInstances(geometry, count, {
			material,
			dynamic: true,
			castShadows: look.castShadows ?? true,
			receiveShadows: true,
		});
		return { batch, own: [batch, geometry, material] };
	};

	const list = (at: Point | readonly Point[]): readonly Point[] =>
		typeof at[0] === 'number' ? [at as Point] : (at as readonly Point[]);
	const stuff = (look: ClothLook, own: Stuff): Stuff => ({
		mass: look.mass ?? own.mass,
		stiffness: look.stiffness ?? own.stiffness,
		ripple: own.ripple * (look.ripple ?? 1),
	});

	return {
		flag(o) {
			guard('flag');
			checkOptions('flag', o, { ...LOOK, at: 'places', size: 'size' }, ['at']);
			const size = o.size ?? [1.5, 1];
			const own = stuff(o, STUFFS.flag);
			return add(
				'flag',
				o,
				{ near: cutFlag(size, own, true), far: cutFlag(size, own, false) },
				list(o.at).map((at) => placeAt(at, 0)),
				(to) => placeAt(to.at as Point, to.heading ?? 0),
				PLACED,
			);
		},
		awning(o) {
			guard('awning');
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
					stripes: 'count',
					frame: 'colorOrNone',
				},
				['at', 'width', 'depth'],
			);
			checkHeadings('awning', o.at, o.heading);
			const size = {
				width: o.width,
				depth: o.depth,
				drop: o.drop ?? o.depth * 0.4,
				valance: o.valance ?? 0.24,
				scallops: o.edge === 'straight' ? 0 : (o.stripes ?? 9),
			};
			const own = stuff(o, STUFFS.awning);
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
				'awning',
				{ stripes: 9, through: 0.45, ...o },
				{ near: cutAwning(size, own, true), far: cutAwning(size, own, false) },
				places,
				(to, k) => placeAt(to.at as Point, to.heading ?? heading(k)),
				PLACED,
				{ frame },
			);
		},
		sheet(o) {
			guard('sheet');
			checkOptions(
				'sheet',
				o,
				{ ...LOOK, corners: 'corners', pins: 'pins', stripes: 'count', pegs: 'colorOrNone' },
				['corners'],
			);
			checkArea('sheet', o.corners);
			const frame = sheetFrame(o.corners);
			const corners = o.corners.map((p) => inside(frame, p)) as unknown as SheetOptions['corners'];
			const own = stuff(o, STUFFS.sheet);
			const size = { corners, pins: o.pins ?? 'top' } as const;
			const shape = (fine: boolean) => cutSheet(size, own, fine);
			const pegs =
				size.pins === 'top'
					? carrier(sheetPegs(corners), o.pegs ?? '#b08a5a', { roughness: 0.8, metalness: 0 }, 1, o)
					: undefined;
			return add(
				'sheet',
				o,
				{ near: shape(true), far: shape(false) },
				[frame],
				(to) => sheetFrame(to.corners as SheetOptions['corners']),
				CORNERS,
				{ frame: pegs },
			);
		},
		bunting(o) {
			guard('bunting');
			checkOptions(
				'bunting',
				o,
				{
					...LOOK,
					from: 'place',
					to: 'place',
					sag: 'number',
					pennants: 'count',
					drop: 'positive',
				},
				['from', 'to'],
			);
			checkApart('bunting', o.from, o.to);
			const { run, rise, length, turn } = toward(o.from, o.to);
			const pennants = o.pennants ?? Math.max(1, Math.round(length / 0.3));
			const own = stuff(o, STUFFS.bunting);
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
				'bunting',
				{ stripes: pennants, ...o },
				{ near: shape, far: shape },
				[placeAt(middle(o.from, o.to), turn)],
				strung(run, rise),
				LINE,
			);
		},
		rope(o) {
			guard('rope');
			checkOptions(
				'rope',
				o,
				{
					color: 'color',
					roughness: 'share',
					exposure: 'share',
					swayDistance: 'positive',
					castShadows: 'boolean',
					from: 'place',
					to: 'place',
					sag: 'number',
					radius: 'positive',
					hang: 'object',
				},
				['from', 'to'],
			);
			if (o.hang)
				checkOptions('rope hang', o.hang, { mesh: 'object', material: 'object', count: 'count' }, [
					'mesh',
					'material',
					'count',
				]);
			checkApart('rope', o.from, o.to);
			const { run, rise, length, turn } = toward(o.from, o.to);
			const own = STUFFS.rope;
			const size = {
				length: run,
				rise,
				sag: o.sag ?? length * 0.06,
				radius: o.radius ?? 0.012,
				hangs: o.hang?.count ?? 0,
			};
			return add(
				'rope',
				{ color: '#6b5a40', through: 0, ...o },
				{ near: cutRope(size, own, true), far: cutRope(size, own, false) },
				[placeAt(middle(o.from, o.to), turn)],
				strung(run, rise),
				LINE,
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
			guard('collider');
			const check = (call: string, s: ColliderShape) => {
				const kinds = { sphere: 'object', capsule: 'object', plane: 'object' } as const;
				checkOptions(call, s, kinds, []);
				const named = Object.entries(s);
				const [name, own] = named[0] ?? [];
				if (named.length !== 1 || !name)
					throw clothError(BAD_OPTION, `${call}() takes one of sphere, capsule and plane.`);
				const parts = COLLIDERS[name as keyof typeof COLLIDERS];
				checkOptions(`${call} ${name}`, own, parts, Object.keys(parts));
			};
			check('collider', shape);
			const { kind, values } = read(shape);
			const own: Collider = { kind, place: track(values), index: -1, dead: false };
			colliders.push(own);
			stale = true;
			return {
				move(to) {
					if (own.dead) throw clothError(DESTROYED, 'this collider was destroyed. Make a new one.');
					check('collider move', to);
					const next = read(to);
					if (next.kind !== kind)
						throw clothError(
							BAD_OPTION,
							'collider move() keeps the kind of shape that it was made as.',
						);
					follow(own.place, next.values);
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
			// The step is not a number before the first request, and no comparison with it holds then.
			if (!inFlight && (!(wanted <= step) || stale)) send();
		},
		destroy() {
			if (destroyed) return;
			destroyed = stopped = true;
			clothed.delete(scene);
			host.destroy();
			for (const g of groups) if (!g.dead) remove(g);
			white.destroy();
			weave.destroy();
		},
	};
}

/** The number that a far piece's row holds for no lean and no change of it. */
const NO_LEAN = 2048 * 4096 + 2048;

/** Takes the destroyed ones out of a list. */
function keepLive(list: { dead: boolean }[]): void {
	for (let k = list.length - 1; k >= 0; k--) if (list[k]?.dead) list.splice(k, 1);
}

/** The lean in a far piece's row at a share of the step, as the shader reads it. */
function leanAt(packed: number, t: number): number {
	const first = Math.floor(packed / 4096);
	const change = (packed - first * 4096 - 2048) / 2047;
	return (first - 2048) / 2047 + change * L.LEAN_SCALE * (t - 1.5);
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
			let x = Math.imul(k + 1, 0x9e3779b1) ^ Math.imul(seed, 0x85ebca6b);
			x = Math.imul(x ^ (x >>> 15), 0xc2b2ae35);
			return ((x ^ (x >>> 13)) >>> 0) / 2 ** 32;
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
