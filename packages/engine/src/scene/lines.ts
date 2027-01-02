// Lines: line segments of any width, drawn in batches. A line batch is an instance batch in the
// engine core that owns points and draws one row per segment between two of them. The core packs
// each segment into its row's world matrix, so segments cull, sort and draw as other rows do, and
// the line shaders turn each one into a quad with round ends, as three.js's Line2 draws it.
//
// `scene.createLines` imports this module the first time, so a page without lines downloads none
// of it. Like the sprite code, it imports no engine module but constants and types. The bundler
// would move a module that it shares with its thread's first file into a file of its own, which
// every page would then download at its start. So the scene checks the options, and hands this
// module the engine's geometry and materials, and the checks of later calls.

import * as C from '../generated/core';
import { DEV } from '../shared/dev';
import type { ColorInput } from './color';
import type { CoreMemory, ViewHolder } from './memory';
import type {
	ObjectEventHandler,
	ObjectEventType,
	PointerListeners,
	PointerRows,
	PointerTarget,
} from './pointer-events';
import type {
	Blending,
	Geometry,
	Material,
	MaterialFeatures,
	MaterialOptions,
	Materials,
	MeshGeometry,
	StandardValues,
} from './resources';
import type { Vec3 } from './scene';

/**
 * Which points each segment joins. With `segments`, each pair of points makes a segment. With
 * `strip`, every point joins the next. With `loop`, the last point also joins the first.
 *
 * @category api/lines
 */
export type LineMode = 'segments' | 'strip' | 'loop';

/**
 * The values of a line batch's material, which `lines.material.set` changes at any time. The dash
 * values act on dashed lines. The metalness, roughness and emissive values act on lit lines, as a
 * standard material takes them.
 *
 * @category api/lines
 */
export interface LineValues
	extends Omit<MaterialOptions, 'alphaCutoff'>,
		Pick<StandardValues, 'metalness' | 'roughness' | 'emissive' | 'emissiveIntensity'> {
	/**
	 * The color of the lines: a hex string or a number in sRGB, or three linear components. They run
	 * from 0 to 65504, and from 0 to 1 for `lit` lines, whose color reflects light.
	 */
	color?: ColorInput;
	/** The length of each dash, along the line. The default is 1. */
	dashSize?: number;
	/** The length of each gap between dashes. The default is 1. */
	gapSize?: number;
	/** A factor of the line's length, which the dash and gap sizes measure. The default is 1. */
	dashScale?: number;
	/** How far along the line the dashes start, which moves them when it changes. The default is 0. */
	dashOffset?: number;
}

/**
 * Options of `scene.createLines`. The look of the lines takes the options of an unlit material.
 *
 * @category api/lines
 */
export interface LineOptions
	extends LineValues,
		Pick<MaterialFeatures, 'fog' | 'depthWrite' | 'depthTest' | 'depthBias'> {
	/**
	 * With the `blend` alpha mode, how the lines meet what lies behind them: `'normal'`,
	 * `'additive'` or `'multiply'`. Lines do not take the `'weighted'` blending. The default is
	 * `normal`.
	 */
	blending?: Exclude<Blending, 'weighted'>;
	/**
	 * The points: 3 numbers each. Their number is the batch's capacity, which never changes, and
	 * `lines.positions` holds them after the call.
	 */
	positions: ArrayLike<number>;
	/**
	 * Linear RGB colors, 3 numbers per point, which multiply `color`. A segment takes the color of
	 * each end and blends from one to the other. The default is white.
	 */
	colors?: ArrayLike<number>;
	/** Which points each segment joins. The default is `strip`. */
	mode?: LineMode;
	/** The width of the lines: CSS pixels, or world units with `worldUnits`. The default is 1. */
	width?: number;
	/**
	 * True gives the width in world units, so far lines look thinner. False gives it in CSS pixels,
	 * so every line keeps its width on screen. The default is false.
	 */
	worldUnits?: boolean;
	/** Draws the lines as dashes, which `dashSize`, `gapSize` and the other dash values shape. */
	dashed?: boolean;
	/**
	 * Lights the lines as a standard material lights a surface that faces the camera: the sun, the
	 * point and spot lights and the ambient light shade them. False draws the color as it is,
	 * whatever the lights. The default is false.
	 */
	lit?: boolean;
	/** Every point updates and uploads every frame; a static batch updates points marked dirty only. */
	dynamic?: boolean;
	/** The layers every segment is on, as a 32-bit mask. The default, 1, is layer 0. */
	layers?: number;
	/**
	 * The point that every point's position is relative to, as an instance batch's `origin`. The
	 * default is (0, 0, 0). Lines near it keep the precision of 32-bit floats at any distance from
	 * the world's origin.
	 */
	origin?: Vec3;
	/** How the lines use their opacity. The default is `opaque`. */
	alphaMode?: 'opaque' | 'blend';
}

/** What a line batch's segment mesh and material are made with: the engine's objects. */
export interface LineMakers {
	geometry: Geometry;
	materials: Materials;
}

/** The checks of a line batch's later calls, which the scene gives, as this module has no errors. */
export interface LineChecks {
	/** Throws for a width that is not a positive finite number. */
	width(width: number, call: string): void;
	/** Throws for a value of `values` that the material does not take. */
	values(values: LineValues, call: string): void;
}

/**
 * The segment mesh: three.js's segment geometry, two corners at each end and two more at each end's
 * cap, with each corner coded as a point within one unit of the origin. x gives the side of the
 * line, and y the end, with the caps at -0.8 and 0.8.
 */
function segmentMesh(geometry: Geometry): MeshGeometry {
	const ends = [0.8, 0.2, -0.2, -0.8];
	const positions = new Float32Array(ends.flatMap((y) => [-0.6, y, 0, 0.6, y, 0]));
	return geometry.fromArrays({
		positions,
		// Every mesh has normals. The line shaders read none, so the mesh faces +z.
		normals: new Float32Array(ends.flatMap(() => [0, 0, 1, 0, 0, 1])),
		indices: [0, 2, 1, 2, 3, 1, 2, 4, 3, 4, 5, 3, 4, 6, 5, 6, 7, 5],
	});
}

/** The core's code of each mode. */
const MODES: Readonly<Record<LineMode, number>> = {
	segments: C.LINE_MODE_SEGMENTS,
	strip: C.LINE_MODE_STRIP,
	loop: C.LINE_MODE_LOOP,
};

/** The core's code of a mode that the scene has checked. */
export function modeCode(mode: LineMode | undefined): number {
	return MODES[mode ?? 'strip'];
}

/** True when `values` sets any of the standard values that the base material takes. */
function hasBase(values: LineValues): boolean {
	return (
		values.color !== undefined ||
		values.opacity !== undefined ||
		values.metalness !== undefined ||
		values.roughness !== undefined ||
		values.emissive !== undefined ||
		values.emissiveIntensity !== undefined
	);
}

/** The dash values with their defaults, as three.js's `LineMaterial` has them. */
const DASH_DEFAULTS = [1, 1, 1, 0] as const;

/**
 * Where a line's dash values start in the material's custom values: the fourth texel. A standard
 * material's displacement map keeps its values in the first three, which every material's row
 * holds, so the dashes take the texel after them.
 */
const DASH_VALUES_AT = 12;

/**
 * A line batch's material: its color and opacity, as a material's `set` takes them, and its dash
 * values.
 *
 * @category api/lines
 */
export class LineMaterial {
	/** The dash size, gap size, dash scale and dash offset that the core has. */
	private readonly dash = Float64Array.from(DASH_DEFAULTS);

	/** @internal */
	constructor(
		private readonly core: CoreMemory,
		/** @internal */ readonly base: Material<LineValues>,
		private readonly checks: LineChecks,
	) {}

	/** @internal */
	get id(): number {
		return this.base.id;
	}

	/**
	 * Changes the values that it gets and keeps the others. Every segment of the batch changes with
	 * them. It allocates nothing, so a sketch can change the color or the dashes in every frame.
	 */
	set(values: LineValues): void {
		const call = 'lines.material.set';
		this.checks.values(values, call);
		if (hasBase(values)) this.base.set(values);
		if (this.take(values)) this.write(call);
	}

	/** @internal Keeps the dash values of `values` that are set, and says whether any is. */
	take(values: LineValues): boolean {
		const { dash } = this;
		const { dashSize, gapSize, dashScale, dashOffset } = values;
		let given = false;
		if (dashSize !== undefined) {
			dash[0] = dashSize;
			given = true;
		}
		if (gapSize !== undefined) {
			dash[1] = gapSize;
			given = true;
		}
		if (dashScale !== undefined) {
			dash[2] = dashScale;
			given = true;
		}
		if (dashOffset !== undefined) {
			dash[3] = dashOffset;
			given = true;
		}
		return given;
	}

	/** @internal Writes the dash values into the material's custom values, where the line shaders read them. */
	write(call: string): void {
		const { core } = this;
		core.callValues().set(this.dash);
		core.check(core.glue.setMaterialValues(this.id, DASH_VALUES_AT, 4), call, undefined, true);
	}
}

/** The parts of a line batch that the scene makes for it. */
export interface LineParts {
	/** The segment mesh, which every line batch shares. */
	mesh: MeshGeometry;
	material: LineMaterial;
}

/**
 * Makes a batch's material from the options of `scene.createLines`, which the scene has checked,
 * and returns it with the segment mesh, which `mesh` holds once it is made.
 */
export function lineParts(
	{ geometry, materials }: LineMakers,
	core: CoreMemory,
	mesh: MeshGeometry | undefined,
	options: LineOptions,
	checks: LineChecks,
	call: string,
): LineParts {
	const base = materials.create<LineValues>(
		options.lit ? C.SHADING_LINE_LIT : C.SHADING_LINE,
		{
			...options,
			alphaMode: options.alphaMode ?? 'opaque',
			doubleSided: true,
			vertexColors: false,
		},
		`${call}.material`,
	);
	const material = new LineMaterial(core, base, checks);
	material.take(options);
	material.write(call);
	return { mesh: mesh ?? segmentMesh(geometry), material };
}

/** The point arrays of a line batch, as views of engine memory. */
interface LinePoints {
	positions: Float32Array;
	colors: Float32Array;
}

/** The point arrays of a line batch that dropped its views, until its next read makes them again. */
const NO_POINTS: LinePoints = { positions: new Float32Array(0), colors: new Float32Array(0) };

/** What a line batch's calls that change points reach in the core: the instance batch's calls. */
export interface LineBatchRows extends PointerRows {
	setActiveCount(count: number): void;
	setLayers(mask: number): void;
	setRenderOrder(order: number): void;
	markDirty(start: number, count: number): void;
	destroy(): void;
}

/**
 * Lines of any width: segments between points, each drawn as a quad with round ends that faces the
 * camera. Write points straight into the typed arrays, as for an instance batch. A dynamic batch
 * updates every segment every frame, and a static batch updates the segments of the points you
 * mark dirty.
 *
 * @category api/lines
 */
export class LineBatch implements ViewHolder {
	private generation = -1;
	private points!: LinePoints;
	/** @internal The batch's pointer event handlers, from its first `on`. */
	pointerListeners: PointerListeners | undefined = undefined;

	/** @internal */
	constructor(
		private readonly core: CoreMemory,
		/** @internal */ readonly id: number,
		/** The number of points: the batch's capacity. */
		readonly count: number,
		/** The lines' material: `set` changes the color, opacity and dashes of every segment. */
		readonly material: LineMaterial,
		private readonly batch: LineBatchRows,
		private readonly checks: LineChecks,
	) {
		core.holdViews(this);
	}

	/** Forgets the point arrays, which the next read makes again. */
	dropViews(): void {
		if (this.generation === -1) return;
		this.generation = -1;
		this.points = NO_POINTS;
	}

	/**
	 * The point arrays, made again after the engine's memory grew. Sketches read points every
	 * frame, so this check creates no closure.
	 */
	private views(): LinePoints {
		if (this.generation !== this.core.generation) this.makeViews();
		return this.points;
	}

	private makeViews(): void {
		const { core, count } = this;
		const address = (field: number) =>
			core.check(core.glue.batchArrays(this.id, field), 'line arrays', 'a line batch');
		this.points = {
			positions: core.f32(address(C.BATCH_FIELD_POSITIONS), count * 3),
			colors: core.f32(address(C.BATCH_FIELD_COLORS), count * 3),
		};
		this.generation = core.generation;
	}

	/** Positions in the world, 3 floats per point. */
	get positions(): Float32Array {
		return this.views().positions;
	}

	/** Linear RGB colors, 3 floats per point, which multiply the material's color. */
	get colors(): Float32Array {
		return this.views().colors;
	}

	/**
	 * Sets the width: CSS pixels, or world units for lines made with `worldUnits`. Every segment
	 * updates and uploads once.
	 */
	setWidth(width: number): void {
		const call = 'lines.setWidth';
		// The check runs only in a development build: a production build makes no call that could
		// turn the fraction into an object.
		if (DEV) this.checks.width(width, call);
		const { core } = this;
		core.callValues()[0] = width;
		core.check(core.glue.setLineWidth(this.id), call, undefined, true);
	}

	/** Draws only the segments between the first `count` points. */
	setActiveCount(count: number): void {
		this.batch.setActiveCount(count);
	}

	/** Puts every segment on the layers of a 32-bit mask. A new mask needs no rebuild. */
	setLayers(mask: number): void {
		this.batch.setLayers(mask);
	}

	/**
	 * Sets where the lines draw among the blended objects, lower first, as `Mesh.setRenderOrder` does
	 * for a mesh. The default is 0. Segments of one order draw farthest first. It allocates nothing.
	 */
	setRenderOrder(order: number): void {
		this.batch.setRenderOrder(order);
	}

	/**
	 * Marks points of a static batch to update and upload, with the segments that use them. On a
	 * dashed line, the segments after them update too, as their distances along the line change.
	 */
	markDirty(start = 0, count = this.count - start): void {
		this.batch.markDirty(start, count);
	}

	/**
	 * Calls `handler` for each pointer event of `type` on a segment of the batch, as `Object3D.on`
	 * does. A ray hits a segment within half its width. The event's `instance` names the segment.
	 */
	on(type: ObjectEventType, handler: ObjectEventHandler): void {
		this.batch.listen(this, type, handler);
	}

	/** Removes a handler that `on` added for events of `type`. */
	off(type: ObjectEventType, handler: ObjectEventHandler): void {
		this.batch.unlisten(this, type, handler);
	}

	/** @internal The frame in which the batch was destroyed, or -1. */
	get destroyedFrame(): number {
		return this.batch.destroyedFrame;
	}

	/** @internal A batch has no parent for its pointer events to go on to. */
	pointerParent(): PointerTarget | null {
		return null;
	}

	/**
	 * Removes the batch and frees its points and its material. Its typed arrays are not valid after
	 * this: another batch can take their memory.
	 */
	destroy(): void {
		this.batch.destroy();
		const { base } = this.material;
		if (base.live) base.destroy();
		this.generation = -1;
	}
}
