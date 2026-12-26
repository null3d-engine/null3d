// Debug drawing for development builds. Each call adds the lines of its shape to the frame's points
// in engine memory, two points per line, each a 64-bit position and an sRGB color. Before the frame
// records, the runner calls flush, which hands the points to the core. The core draws them over
// the camera's view and forgets them after that frame.
//
// Shapes that follow an object, its axes, a camera's frustum or an animated object's skeleton, wait
// for the flush too. By then the frame's transform update and animation step have run, so they take
// the object's place and pose in the frame they draw in and never trail it. Each reads the object's
// transform through the core, as getWorldPosition does, and a skeleton its skinning matrices.
//
// The arrays grow by doubling, up to a frame's limit, so steady frames make no new arrays.
//
// Debug views switch the core's shading of every mesh, which development builds alone draw.

import { EngineError } from '../errors/engine-error';
import * as C from '../generated/core';
import type { DebugShaderName } from '../gpu/debug-shaders';
import { linearToSrgb } from '../math/color';
import { hexValue, invalidColor } from '../math/hex';
import type { Vec3Like } from '../math/types';
import { activateAddonDebugView, hasAddonDebugView } from '../scene/addon-debug-views';
import { type ColorInput, isComponent } from '../scene/color';
import type { CoreMemory, ViewHolder } from '../scene/memory';
import {
	type Camera,
	type DirectionalLight,
	Mesh,
	Object3D,
	type OrthographicCamera,
	type PerspectiveCamera,
	type Scene,
} from '../scene/scene';
import type {
	DebugGridOptions,
	DebugLightOptions,
	DebugMetalEnvironment,
	DebugStartOptions,
	DebugViewName,
	PixelProbe,
} from './debug';
import { type DebugHost, RELEASE_PROBE_MESSAGE, SketchDebug } from './sketch-debug';
import { ENGINE_DEBUG_VIEWS, METAL_ENVIRONMENT_LIST } from './view-names';

declare const __NULL3D_DEV__: boolean | undefined;

/**
 * Whether this is a development build. The build's constant gates the probe's import itself, so a
 * release build's graph holds no file to load. A module that reads a shared constant folds it away
 * only after the import is seen, which leaves the file in the graph.
 */
const DEV_BUILD: boolean = typeof __NULL3D_DEV__ === 'undefined' || __NULL3D_DEV__;

/** The points that the arrays first make room for: 2,048 lines. */
const FIRST_POINTS = 4096;
/** The most points that one frame draws: 131,072 lines. */
export const MAX_POINTS = 1 << 18;
/** The segments of each circle of a sphere. */
const CIRCLE_SEGMENTS = 32;
/** How long an arrow's head is, as a share of the arrow's length. */
const HEAD_LENGTH = 0.2;
/** How far each side of an arrow's head reaches from the shaft, as a share of the head's length. */
const HEAD_RADIUS = 0.3;

/** Packed colors: red in the lowest byte, then green, blue and an opaque alpha. */
const YELLOW = 0xff00ffff;
const ORANGE = 0xff00aaff;
const GRID_GRAY = 0xff888888;
const GRID_CENTER_GRAY = 0xff444444;
/** The colors of the x, y and z axes: red, green and blue. */
const AXIS_COLORS = [0xff0000ff, 0xff00ff00, 0xffff0000] as const;

/** The kinds of shape that follow an object. */
const AXES = 0;
const FRUSTUM = 1;
/** A directional light, drawn where the light is, or at a place that the call gave. */
const LIGHT = 2;
const LIGHT_AT = 3;
/** The skeleton of an animated object, in the colors of three.js's `SkeletonHelper`. */
const SKELETON = 4;
/** The most culling spheres that one frame draws, so a forest of copies does not fill the frame. */
const MAX_CULL_SPHERES = 128;
/** The color of a culling sphere. */
const CULL_SPHERE_COLOR = 0xffffff;
/** The color that outlines the object that the inspector selected, as an sRGB hex color. */
const HIGHLIGHT_COLOR = 0x00ffff;

/** The color of a skeleton line's joint end and parent end: blue and green, as three.js's. */
const JOINT_BLUE = 0xffff0000;
const PARENT_GREEN = 0xff00ff00;
/** The value of a skeleton shape that draws each line in the two colors. */
const TWO_COLORS = -1;

/** Cosines and sines around a circle, one pair per segment boundary, the first one repeated last. */
const CIRCLE = new Float64Array(2 * (CIRCLE_SEGMENTS + 1));
for (let s = 0; s <= CIRCLE_SEGMENTS; s++) {
	const angle = (2 * Math.PI * s) / CIRCLE_SEGMENTS;
	CIRCLE[2 * s] = Math.cos(angle);
	CIRCLE[2 * s + 1] = Math.sin(angle);
}

/** One sRGB component from 0 to 1 as a byte. */
const toByte = (c: number) => Math.round(Math.min(1, Math.max(0, c)) * 255);

/** A linear color as a line's packed sRGB color, opaque. */
const packLinear = (r: number, g: number, b: number): number =>
	toByte(linearToSrgb(r)) +
	toByte(linearToSrgb(g)) * 0x100 +
	toByte(linearToSrgb(b)) * 0x10000 +
	0xff000000;

/**
 * A color as the core stores it for a line's point, packed into one number. It throws E1204 for a
 * color that material colors do not take either.
 */
export function packedColor(color: ColorInput, call: string): number {
	if (typeof color === 'string' || typeof color === 'number') {
		const value = hexValue(color);
		if (value < 0) throw invalidColor(color, call, 1);
		return ((value >> 16) & 255) + (value & 0xff00) + (value & 255) * 0x10000 + 0xff000000;
	}
	if (
		color?.length === 3 &&
		isComponent(color[0]) &&
		isComponent(color[1]) &&
		isComponent(color[2])
	)
		return packLinear(color[0], color[1], color[2]);
	throw invalidColor(color, call, 1);
}

/** The core's code of one of the engine's own debug views, or undefined for another name. */
function viewCode(view: string): number | undefined {
	switch (view) {
		case 'lit':
			return C.DEBUG_VIEW_LIT;
		case 'normals':
			return C.DEBUG_VIEW_NORMALS;
		case 'depth':
			return C.DEBUG_VIEW_DEPTH;
		case 'overdraw':
			return C.DEBUG_VIEW_OVERDRAW;
		case 'wireframe':
			return C.DEBUG_VIEW_WIREFRAME;
		case 'shadows':
			return C.DEBUG_VIEW_SHADOWS;
		case 'shadows-local':
			return C.DEBUG_VIEW_SHADOWS_LOCAL;
		case 'motion':
			return C.DEBUG_VIEW_MOTION;
		case 'levels':
			return C.DEBUG_VIEW_LEVELS;
		case 'lightmap':
			return C.DEBUG_VIEW_LIGHT_MAP;
		case 'lightmap-direction':
			return C.DEBUG_VIEW_LIGHT_MAP_DIRECTION;
		case 'lightmap-zero':
			return C.DEBUG_VIEW_LIGHT_MAP_ZERO;
		case 'lightmap-weight':
			return C.DEBUG_VIEW_LIGHT_MAP_WEIGHT;
		case 'environment-share':
			return C.DEBUG_VIEW_ENVIRONMENT_SHARE;
		default:
			return undefined;
	}
}

/** The debug shaders that draw the core's view `code`, as the shader manifest names them. */
function shadersOf(code: number): readonly DebugShaderName[] {
	switch (code) {
		case C.DEBUG_VIEW_LIT:
			return [];
		case C.DEBUG_VIEW_MOTION:
			return ['motion_view'];
		case C.DEBUG_VIEW_LIGHT_MAP:
		case C.DEBUG_VIEW_LIGHT_MAP_DIRECTION:
		case C.DEBUG_VIEW_LIGHT_MAP_ZERO:
			return ['light_map_view', 'light_map_view_maps'];
		// A surface that the standard material does not shade draws the light-map views' marker.
		case C.DEBUG_VIEW_LIGHT_MAP_WEIGHT:
		case C.DEBUG_VIEW_ENVIRONMENT_SHARE:
		case C.DEBUG_VIEW_SHADING_NORMAL:
			return ['debug_lit_channel', 'debug_lit_channel_maps', 'light_map_view'];
		default:
			return ['debug_view'];
	}
}

/** The most seconds that a view waits for its shaders, which a development server can leave unanswered. */
const SHADER_SECONDS = 30;

/** The error for a view that the engine does not show, because of `failure`. */
const debugShaderError = (failure: string): EngineError =>
	new EngineError('E1451', `${failure}. The engine keeps the view from before.`);

/** The bits of the debug switches that give every metal's share of the environment's light. */
const METAL_ENVIRONMENT = C.DEBUG_ROWS_METAL_ENVIRONMENT_OFF | C.DEBUG_ROWS_METAL_ENVIRONMENT_ON;

/** The core's bits for `debug.metalEnvironment`'s mode, or undefined for another value. */
function metalEnvironmentBits(mode: string): number | undefined {
	switch (mode) {
		case 'material':
			return 0;
		case 'off':
			return C.DEBUG_ROWS_METAL_ENVIRONMENT_OFF;
		case 'on':
			return C.DEBUG_ROWS_METAL_ENVIRONMENT_ON;
		default:
			return undefined;
	}
}

export class DebugDraw extends SketchDebug implements ViewHolder {
	private positions: Float64Array<ArrayBufferLike> = new Float64Array(0);
	private colors: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
	/** The points the arrays have room for. */
	private capacity = 0;
	/** The points written for the next frame. */
	private points = 0;
	/** The points that the last frame which ran the sketch's update handed to the core. */
	private updated = 0;
	/** The memory generation of the arrays' views. */
	private generation = -1;
	private warned = false;
	/** The shapes that follow objects, which the next flush draws. */
	private followedCount = 0;
	private readonly followed: (Object3D | undefined)[] = [];
	private readonly followedKinds: number[] = [];
	/** An axes shape's size, or a frustum's, a light's or a skeleton's color. */
	private readonly followedValues: number[] = [];
	/** A light's size, and the place that its call gave: 4 numbers per shape. */
	private readonly followedLights: number[] = [];
	/** An object's world matrix: rows of a 3 x 4 matrix, with the translation in 64 bits. */
	private readonly matrix = new Float64Array(C.CORE_MATRIX_FLOATS);
	/** The center of a culling sphere, which the levels view draws. */
	private readonly sphereCenter = new Float64Array(3);
	/** The culling spheres drawn in this frame. */
	private spheresDrawn = 0;
	/** Visits each level mesh for the culling spheres, made once so a frame allocates nothing. */
	private readonly visitCullingSphere = (object: Mesh): boolean => this.drawCullingSphere(object);
	/**
	 * Corners in world space: a frustum's near plane's four, then its far plane's, or a light's
	 * square's four.
	 */
	private readonly corners = new Float64Array(24);
	/** Two unit vectors at right angles to a direction and to each other, from `across`. */
	private readonly sides = new Float64Array(6);
	/** True while the culling spheres of the meshes with levels draw. */
	private cullingSpheresWanted = false;
	/** The object that the inspector selected, which each frame outlines. */
	private highlighted: Object3D | undefined;
	/** The direction a drawn light's light travels. */
	private readonly direction = new Float64Array(3);
	/** What the debug switches force in the material rows that the GPU reads, as the core's bits. */
	private rowSwitches = 0;
	/** The view that the sketch last set, which the pixel probe gives back after its channels. */
	private activeView: DebugViewName = 'lit';
	/** The core's code of the view that it draws. */
	private coreView: number = C.DEBUG_VIEW_LIT;
	/** The debug shaders that the thread that draws holds. */
	private readonly shaders = new Set<string>();
	/** The load of the shaders that the view asked for last needs, until it ends. */
	private viewLoad: Promise<void> | undefined;
	/** The code of the view that loads, and what runs once it shows. */
	private loadingView: { readonly code: number; shown?: () => void } | undefined;
	/** Ends the wait of that load without its answer, for `reason`. */
	private endWait: ((reason: string) => void) | undefined;
	/** True once the sketch has ended, when no view loads any more. */
	private ended = false;
	/** True from a change of the core's debug view until a frame records with it. */
	private viewChanged = false;
	/** Why the view that the sketch asked for last does not show, when its shaders did not load. */
	private viewError: EngineError | undefined;

	constructor(
		private readonly core: CoreMemory,
		host: DebugHost,
		private readonly scene: Scene,
	) {
		super(host);
		core.holdViews(this);
	}

	/**
	 * True while one of the core's debug views replaces the lit picture. Such a view draws no
	 * screen-space bounce light.
	 */
	get showsCoreView(): boolean {
		return this.coreView !== C.DEBUG_VIEW_LIT;
	}

	/** Forgets the arrays' views, which the next point makes again. */
	dropViews(): void {
		this.generation = -1;
		this.positions = new Float64Array(0);
		this.colors = new Uint32Array(0);
	}

	view(view: DebugViewName): void {
		if (this.applyView(view)) return;
		throw new EngineError(
			'E1213',
			`debug.view() got ${JSON.stringify(view)}, which is not one of the engine's views (${ENGINE_DEBUG_VIEWS.map((name) => `'${name}'`).join(', ')}), and no add-on feature registers a view with that name.`,
		);
	}

	/**
	 * Sets the view that the page's `?view` switch asks for, without throwing for a name that no
	 * feature has registered yet: an add-on that registers it later starts it.
	 */
	requestView(view: string): void {
		if (this.applyView(view)) return;
		// Store the name, so a feature that registers it during the sketch's setup starts it. The
		// engine's own view must not stay set under an add-on's view, as when one is registered now.
		this.setView(C.DEBUG_VIEW_LIT);
		activateAddonDebugView(view);
		this.activeView = view;
	}

	/**
	 * Reads what the frame shows at a point, in a development build: the light map's radiance and
	 * direction, the weight and the environment's share that the lit channels draw, the shading
	 * normal, the light around the surface and the frame's pixel. The probe draws the lit channels
	 * for a few frames while it reads them, and then gives the sketch's view back.
	 */
	async probePixel(x: number, y: number): Promise<PixelProbe> {
		if (!Number.isFinite(x) || !Number.isFinite(y))
			throw new EngineError(
				'E1203',
				`debug.probePixel() got ${x} and ${y}, which take finite numbers.`,
			);
		const read = this.host.probePixel;
		if (read === undefined) throw new EngineError('E1213', RELEASE_PROBE_MESSAGE);
		// The probe's statistics load with its first call, so a release build and a page that never
		// probes download neither. The development constant stays in the condition, so a release
		// build leaves the import and the file it would load out.
		const probe = DEV_BUILD ? await import('./probe') : undefined;
		if (probe === undefined) throw new EngineError('E1213', RELEASE_PROBE_MESSAGE);
		const runProbe = probe.probePixel;
		// A view that still loads becomes the current one first, so the probe gives that one back.
		while (this.viewLoad) await this.viewLoad;
		const saved = this.activeView;
		try {
			return await runProbe(this.scene, x, y, {
				// An earlier probe may have left a channel frame in the pipeline, so the first read
				// draws the view that the probe before it showed. The second draws the current view.
				final: async () => {
					await read(x, y);
					return read(x, y);
				},
				channel: async (code) => {
					// The frame loop may have taken a frame before the switch reached the renderer, so
					// the first read draws the view before it. The second draws the channel.
					this.setView(code);
					await this.viewLoad;
					if (this.viewError) throw this.viewError;
					await read(x, y);
					return read(x, y);
				},
			});
		} finally {
			// A view that an add-on registered and then dropped cannot come back, so the materials
			// draw rather than leave a channel showing.
			if (!this.applyView(saved)) this.setView(C.DEBUG_VIEW_LIT);
		}
	}

	/** Starts the page's debug switches, before the sketch's setup. */
	start({ view, lightMaps, lightMapDirections, metalEnvironment }: DebugStartOptions): void {
		if (view !== undefined) this.requestView(view);
		if (lightMaps !== undefined) this.lightMaps(lightMaps);
		if (lightMapDirections !== undefined) this.lightMapDirections(lightMapDirections);
		if (metalEnvironment !== undefined) this.metalEnvironment(metalEnvironment);
	}

	lightMaps(on = true): void {
		this.switchRows('lightMaps', C.DEBUG_ROWS_NO_LIGHT_MAPS, on);
	}

	lightMapDirections(on = true): void {
		this.switchRows('lightMapDirections', C.DEBUG_ROWS_NO_LIGHT_MAP_DIRECTIONS, on);
	}

	metalEnvironment(mode: DebugMetalEnvironment): void {
		const bits = metalEnvironmentBits(mode);
		if (bits === undefined)
			throw new EngineError(
				'E1213',
				`debug.metalEnvironment() got ${JSON.stringify(mode)}, which is not ${METAL_ENVIRONMENT_LIST}.`,
			);
		this.setRows((this.rowSwitches & ~METAL_ENVIRONMENT) | bits);
	}

	/**
	 * The load of the shaders of the view that the sketch asked for last, or undefined when none
	 * runs. The frames until then draw the view before it, and so do the next ones when it fails.
	 */
	get viewLoading(): Promise<void> | undefined {
		return this.viewLoad;
	}

	/** True while the view that the sketch asked for last does not show, as it loads or failed to. */
	get viewMissing(): boolean {
		return this.viewLoad !== undefined || this.viewError !== undefined;
	}

	/** Why the view that the sketch asked for last does not show, or undefined when it shows. */
	get viewFailed(): EngineError | undefined {
		return this.viewError;
	}

	/**
	 * Sets the core's debug view, which the next recorded frame draws, and then runs `shown`. A view
	 * whose shaders the thread that draws lacks waits for them first. When they do not load, the
	 * view stays as it is and the error is reported. A later call for the view asks for them again,
	 * and a call for the view that still loads leaves that load and its time limit as they are.
	 */
	private setView(code: number, shown?: () => void): void {
		if (this.ended) return;
		if (this.viewLoad && this.loadingView?.code === code) {
			if (shown) this.loadingView.shown = shown;
			return;
		}
		this.endWait?.('a later view replaced it');
		const missing = shadersOf(code).filter((name) => !this.shaders.has(name));
		const load = this.host.loadDebugShaders;
		this.viewError = undefined;
		if (missing.length === 0 || load === undefined) {
			this.viewLoad = undefined;
			this.showView(code, shown);
			return;
		}
		const view = { code, shown };
		const loading = this.answered(load(missing)).then((failure) => {
			if (failure === undefined) for (const name of missing) this.shaders.add(name);
			// A later call replaced this one.
			if (this.viewLoad !== loading) return;
			this.viewLoad = undefined;
			if (failure === undefined) {
				this.showView(code, view.shown);
				return;
			}
			this.viewError = debugShaderError(failure);
			this.host.failed?.(this.viewError);
		});
		this.viewLoad = loading;
		this.loadingView = view;
	}

	/** The answer of `load`, or why there is none when the wait for it ends first. */
	private answered(load: Promise<string | undefined>): Promise<string | undefined> {
		return new Promise((resolve) => {
			const end = (failure: string | undefined) => {
				clearTimeout(timer);
				if (this.endWait === end) this.endWait = undefined;
				resolve(failure);
			};
			const timer = setTimeout(
				end,
				SHADER_SECONDS * 1000,
				`the shader file of the debug view did not arrive within ${SHADER_SECONDS} seconds`,
			);
			this.endWait = end;
			void load.then(end);
		});
	}

	/** Ends the load of a view, as the sketch ends. Its answer then changes and reports nothing. */
	end(): void {
		this.ended = true;
		this.viewLoad = undefined;
		this.endWait?.('the sketch ended');
	}

	private showView(code: number, shown?: () => void): void {
		if (code !== this.coreView) this.viewChanged = true;
		this.coreView = code;
		this.core.glue.setDebugView(code);
		shown?.();
	}

	/** True once after each change of the debug view, for the frame that first draws the new one. */
	takeViewChange(): boolean {
		const changed = this.viewChanged;
		this.viewChanged = false;
		return changed;
	}

	/** Clears switch `bit` of the material rows for `on`, or sets it for false, for `call`. */
	private switchRows(call: string, bit: number, on: boolean): void {
		if (typeof on !== 'boolean')
			throw new EngineError(
				'E1213',
				`debug.${call}() got ${JSON.stringify(on)}, which is not true or false.`,
			);
		this.setRows(on ? this.rowSwitches & ~bit : this.rowSwitches | bit);
	}

	/** Hands the core every switch of the material rows. */
	private setRows(bits: number): void {
		this.rowSwitches = bits;
		this.core.glue.setDebugRows(bits);
	}

	/** True when `view` is one that the sketch may set, and it is now the active view. */
	private applyView(view: string): boolean {
		const code = viewCode(view);
		if (code !== undefined) {
			this.setView(code, () => {
				activateAddonDebugView(undefined);
				this.activeView = view as DebugViewName;
			});
			return true;
		}
		if (!hasAddonDebugView(view)) return false;
		// An add-on draws its own view, so the engine's view must not stay set under it.
		this.setView(C.DEBUG_VIEW_LIT);
		activateAddonDebugView(view);
		this.activeView = view as DebugViewName;
		return true;
	}

	shadowCamera(camera?: Camera): void {
		this.scene.setShadowCamera(camera);
	}

	cullingSpheres(show = true): void {
		this.cullingSpheresWanted = show;
		// With the switch off, no later frame visits a sphere, so the last frame's count would
		// outlive the switch.
		if (!show) this.spheresDrawn = 0;
	}

	/** Outlines `object` in each frame until another call changes it, or clears it with undefined. */
	highlight(object: Object3D | undefined): void {
		this.highlighted = object;
	}

	cullingSpheresDrawn(): number {
		return this.spheresDrawn;
	}

	line(from: Vec3Like, to: Vec3Like, color?: ColorInput): void {
		const c = color === undefined ? YELLOW : packedColor(color, 'debug.line');
		if (!this.room(2)) return;
		this.segment(
			from[0] as number,
			from[1] as number,
			from[2] as number,
			to[0] as number,
			to[1] as number,
			to[2] as number,
			c,
		);
	}

	box(min: Vec3Like, max: Vec3Like, color?: ColorInput): void {
		const c = color === undefined ? YELLOW : packedColor(color, 'debug.box');
		if (!this.room(24)) return;
		const x0 = min[0] as number;
		const y0 = min[1] as number;
		const z0 = min[2] as number;
		const x1 = max[0] as number;
		const y1 = max[1] as number;
		const z1 = max[2] as number;
		// Four edges along each axis, one from each corner of the face across from it.
		for (let k = 0; k < 4; k++) {
			const low = (k & 1) === 0;
			const near = (k & 2) === 0;
			this.segment(x0, low ? y0 : y1, near ? z0 : z1, x1, low ? y0 : y1, near ? z0 : z1, c);
			this.segment(low ? x0 : x1, y0, near ? z0 : z1, low ? x0 : x1, y1, near ? z0 : z1, c);
			this.segment(low ? x0 : x1, near ? y0 : y1, z0, low ? x0 : x1, near ? y0 : y1, z1, c);
		}
	}

	sphere(center: Vec3Like, radius: number, color?: ColorInput): void {
		const c = color === undefined ? YELLOW : packedColor(color, 'debug.sphere');
		if (!this.room(6 * CIRCLE_SEGMENTS)) return;
		const x = center[0] as number;
		const y = center[1] as number;
		const z = center[2] as number;
		for (let s = 0; s < CIRCLE_SEGMENTS; s++) {
			const c0 = (CIRCLE[2 * s] as number) * radius;
			const s0 = (CIRCLE[2 * s + 1] as number) * radius;
			const c1 = (CIRCLE[2 * s + 2] as number) * radius;
			const s1 = (CIRCLE[2 * s + 3] as number) * radius;
			this.segment(x + c0, y + s0, z, x + c1, y + s1, z, c);
			this.segment(x + c0, y, z + s0, x + c1, y, z + s1, c);
			this.segment(x, y + c0, z + s0, x, y + c1, z + s1, c);
		}
	}

	arrow(origin: Vec3Like, direction: Vec3Like, length = 1, color?: ColorInput): void {
		const c = color === undefined ? YELLOW : packedColor(color, 'debug.arrow');
		this.arrowFrom(
			origin[0] as number,
			origin[1] as number,
			origin[2] as number,
			direction,
			length,
			c,
		);
	}

	axes(target: Object3D | Vec3Like, size = 1): void {
		if (target instanceof Object3D) {
			this.follow(AXES, target, size);
			return;
		}
		// The world's own axes: a matrix with no rotation, at the position.
		const m = this.matrix;
		m.fill(0);
		m[0] = 1;
		m[5] = 1;
		m[10] = 1;
		m[3] = target[0] as number;
		m[7] = target[1] as number;
		m[11] = target[2] as number;
		this.drawAxes(size);
	}

	grid(size = 10, divisions = 10, options?: DebugGridOptions): void {
		const color = options?.color;
		const centerColor = options?.centerColor;
		const c = color === undefined ? GRID_GRAY : packedColor(color, 'debug.grid');
		const middle =
			centerColor === undefined ? GRID_CENTER_GRAY : packedColor(centerColor, 'debug.grid');
		const cells = Math.floor(divisions);
		if (!(cells >= 1) || !this.room(4 * (cells + 1))) return;
		const center = options?.center;
		const x = center ? (center[0] as number) : 0;
		const y = center ? (center[1] as number) : 0;
		const z = center ? (center[2] as number) : 0;
		const half = size / 2;
		// As three.js's GridHelper: one line along each axis at every step, and the two through the
		// center, where an even number of cells has them, in the center color.
		for (let i = 0; i <= cells; i++) {
			const k = -half + (i * size) / cells;
			const lineColor = 2 * i === cells ? middle : c;
			this.segment(x - half, y, z + k, x + half, y, z + k, lineColor);
			this.segment(x + k, y, z - half, x + k, y, z + half, lineColor);
		}
	}

	frustum(camera: Camera, color?: ColorInput): void {
		const c = color === undefined ? ORANGE : packedColor(color, 'debug.frustum');
		this.follow(FRUSTUM, camera, c);
	}

	light(light: DirectionalLight, options?: DebugLightOptions): void {
		const color = options?.color;
		const c = color === undefined ? lightColor(light) : packedColor(color, 'debug.light');
		const position = options?.position;
		const at = this.followedCount * 4;
		this.follow(position ? LIGHT_AT : LIGHT, light, c);
		const place = this.followedLights;
		place[at] = options?.size ?? 1;
		place[at + 1] = position ? (position[0] as number) : 0;
		place[at + 2] = position ? (position[1] as number) : 0;
		place[at + 3] = position ? (position[2] as number) : 0;
	}

	/**
	 * Draws the shapes that follow objects, from their places in this frame, then hands the frame's
	 * points to the core for the frame that records next. `width` and `height` give the canvas,
	 * whose shape a camera's frustum takes.
	 *
	 * Without `update`, the frame ran none of the sketch's code, as the frame that a hold draws after
	 * its held frame does. The update draws its lines again in each frame, so such a frame draws the
	 * last update's lines, which the arrays keep until new lines are written. Setup frames come before
	 * any update, so they draw only the lines written since the frame before.
	 */
	flush(width: number, height: number, update = true): void {
		if (
			!update &&
			this.updated > 0 &&
			this.points === 0 &&
			this.followedCount === 0 &&
			this.highlighted === undefined
		) {
			this.core.check(
				this.core.glue.drawDebugLines(this.updated),
				'debug drawing',
				undefined,
				true,
			);
			return;
		}
		for (let k = 0; k < this.followedCount; k++) {
			const object = this.followed[k] as Object3D;
			this.followed[k] = undefined;
			// An object destroyed after the call is gone from the core by now.
			if (object.destroyedFrame !== -1) continue;
			if (this.core.readWorldMatrix(object.handle, this.matrix) !== 0) continue;
			const value = this.followedValues[k] as number;
			const kind = this.followedKinds[k];
			if (kind === FRUSTUM)
				this.drawFrustum(object as PerspectiveCamera | OrthographicCamera, width / height, value);
			else if (kind === AXES) this.drawAxes(value);
			else if (kind === SKELETON) this.drawSkeleton(object, value);
			else this.drawLight(k, kind === LIGHT_AT, value);
		}
		this.followedCount = 0;
		if (this.cullingSpheresWanted) this.drawCullingSpheres();
		this.drawHighlight();
		const points = this.points;
		// Lines written outside an update overwrite the last update's, so none stay to draw again.
		this.updated = update ? points : 0;
		if (points === 0) return;
		this.points = 0;
		this.core.check(this.core.glue.drawDebugLines(points), 'debug drawing', undefined, true);
	}

	skeleton(object: Object3D, color?: ColorInput): void {
		const c = color === undefined ? TWO_COLORS : packedColor(color, 'debug.skeleton');
		this.follow(SKELETON, object, c);
	}

	/**
	 * Draws the bounding sphere that culling tests for each of the first objects whose mesh has
	 * levels of detail, from the object's world matrix and the mesh's own sphere.
	 */
	private drawCullingSpheres(): void {
		this.spheresDrawn = 0;
		this.scene.forEachLevelMesh(this.visitCullingSphere);
	}

	/** Draws the culling sphere of one object whose mesh has levels, or passes the limit. */
	private drawCullingSphere(object: Mesh): boolean {
		if (this.spheresDrawn >= MAX_CULL_SPHERES) return false;
		const mesh = object.mesh;
		if (mesh === undefined || this.core.readWorldMatrix(object.handle, this.matrix) !== 0)
			return true;
		const m = this.matrix;
		// The largest axis scale of the world matrix, as the culling shader reads it.
		const scale = Math.max(
			Math.hypot(m[0] as number, m[4] as number, m[8] as number),
			Math.hypot(m[1] as number, m[5] as number, m[9] as number),
			Math.hypot(m[2] as number, m[6] as number, m[10] as number),
		);
		// The matrix moves the mesh's bounding center, as the culling does.
		const center = this.sphereCenter;
		const [cx, cy, cz] = mesh.center;
		for (let r = 0; r < 3; r++)
			center[r] =
				(m[r * 4] as number) * cx +
				(m[r * 4 + 1] as number) * cy +
				(m[r * 4 + 2] as number) * cz +
				(m[r * 4 + 3] as number);
		// Only a sphere whose lines reached the buffer counts, so a full buffer reports none drawn
		// rather than a count that the frame never wrote.
		const before = this.points;
		this.sphere(center, mesh.radius * scale, CULL_SPHERE_COLOR);
		if (this.points > before) this.spheresDrawn += 1;
		return true;
	}

	/**
	 * Outlines the object that the inspector selected: its bounding sphere when it draws a mesh,
	 * or a small box at its place otherwise.
	 */
	private drawHighlight(): void {
		const object = this.highlighted;
		if (object === undefined) return;
		if (object.destroyedFrame !== -1) {
			this.highlighted = undefined;
			return;
		}
		if (this.core.readWorldMatrix(object.handle, this.matrix) !== 0) return;
		const m = this.matrix;
		if (object instanceof Mesh && object.mesh !== undefined) {
			const scale = Math.max(
				Math.hypot(m[0] as number, m[4] as number, m[8] as number),
				Math.hypot(m[1] as number, m[5] as number, m[9] as number),
				Math.hypot(m[2] as number, m[6] as number, m[10] as number),
			);
			const center = this.sphereCenter;
			const [cx, cy, cz] = object.mesh.center;
			for (let r = 0; r < 3; r++)
				center[r] =
					(m[r * 4] as number) * cx +
					(m[r * 4 + 1] as number) * cy +
					(m[r * 4 + 2] as number) * cz +
					(m[r * 4 + 3] as number);
			this.sphere(center, object.mesh.radius * scale, HIGHLIGHT_COLOR);
			return;
		}
		const half = 0.35;
		const x = m[3] as number;
		const y = m[7] as number;
		const z = m[11] as number;
		this.box([x - half, y - half, z - half], [x + half, y + half, z + half], HIGHLIGHT_COLOR);
	}

	/**
	 * The skeleton of the animated object whose world matrix the flush just read: a line from each
	 * joint of its skins to its parent joint, where the last animation step posed them.
	 */
	private drawSkeleton(object: Object3D, color: number): void {
		const animator = object.animation;
		if (animator === undefined || animator.instance === 0) return;
		const { rig } = animator;
		const { bones, parents, bindPlaces } = rig;
		const joints = parents.length;
		let lines = 0;
		for (let j = 0; j < joints; j++) if (bones[j] && bones[parents[j] as number]) lines++;
		// Room first: growing the points can move engine memory, which the matrices are a view of.
		if (lines === 0 || !this.room(lines * 2)) return;
		const skin = animator.matrices();
		const place = this.corners;
		for (let j = 0; j < joints; j++) {
			const parent = parents[j] as number;
			if (!bones[j] || !bones[parent]) continue;
			this.jointPlace(skin, bindPlaces, j, 0);
			this.jointPlace(skin, bindPlaces, parent, 3);
			const near = color === TWO_COLORS ? JOINT_BLUE : color;
			const far = color === TWO_COLORS ? PARENT_GREEN : color;
			this.segment(
				place[0] as number,
				place[1] as number,
				place[2] as number,
				place[3] as number,
				place[4] as number,
				place[5] as number,
				near,
				far,
			);
		}
	}

	/**
	 * Writes into the corners, from `at`, the world place of a skeleton's joint: its place at bind
	 * time, through its skinning matrix into the object's space, then through the object's world
	 * matrix, which the flush just read.
	 */
	private jointPlace(
		skin: Float32Array,
		bindPlaces: Float64Array,
		joint: number,
		at: number,
	): void {
		const s = joint * 12;
		const x = bindPlaces[joint * 3] as number;
		const y = bindPlaces[joint * 3 + 1] as number;
		const z = bindPlaces[joint * 3 + 2] as number;
		const local = this.direction;
		for (let r = 0; r < 3; r++)
			local[r] =
				(skin[s + r * 4] as number) * x +
				(skin[s + r * 4 + 1] as number) * y +
				(skin[s + r * 4 + 2] as number) * z +
				(skin[s + r * 4 + 3] as number);
		const m = this.matrix;
		const px = local[0] as number;
		const py = local[1] as number;
		const pz = local[2] as number;
		for (let r = 0; r < 3; r++)
			this.corners[at + r] =
				(m[r * 4] as number) * px +
				(m[r * 4 + 1] as number) * py +
				(m[r * 4 + 2] as number) * pz +
				(m[r * 4 + 3] as number);
	}

	/** Keeps a shape that follows an object for the next flush. */
	private follow(kind: number, object: Object3D, value: number): void {
		const k = this.followedCount++;
		this.followed[k] = object;
		this.followedKinds[k] = kind;
		this.followedValues[k] = value;
	}

	/** Axes along the columns of the world matrix that `matrix` holds, from its translation. */
	private drawAxes(size: number): void {
		if (!this.room(6)) return;
		const m = this.matrix;
		const x = m[3] as number;
		const y = m[7] as number;
		const z = m[11] as number;
		for (let axis = 0; axis < 3; axis++) {
			// A column of the matrix's rotation part, which its scale stretches.
			const ax = m[axis] as number;
			const ay = m[4 + axis] as number;
			const az = m[8 + axis] as number;
			const n = Math.sqrt(ax * ax + ay * ay + az * az);
			const k = n > 0 ? size / n : 0;
			this.segment(x, y, z, x + ax * k, y + ay * k, z + az * k, AXIS_COLORS[axis] as number);
		}
	}

	/**
	 * The frustum of the camera whose world matrix the flush just read: its near and far planes,
	 * in the canvas's shape unless an orthographic view has its own, moved by the lens shift, and
	 * the edges between them. A camera looks down its -z axis.
	 */
	private drawFrustum(
		camera: PerspectiveCamera | OrthographicCamera,
		aspect: number,
		color: number,
	): void {
		if (!this.room(24)) return;
		const m = this.matrix;
		const corners = this.corners;
		// Each plane's half width and half height at a depth: they grow from nothing at the camera
		// for a perspective camera, and stay the same at every depth for an orthographic one, whose
		// box can sit off the camera's axis.
		let centerX = 0;
		let centerY = 0;
		let halfWidth = 0;
		let halfHeight = 0;
		let widthSlope = 0;
		let heightSlope = 0;
		if (camera.isOrthographic) {
			const { view } = camera;
			halfHeight = view.height / 2;
			halfWidth = view.width > 0 ? view.width / 2 : halfHeight * aspect;
			centerX = view.centerX;
			centerY = view.centerY;
		} else {
			heightSlope = Math.tan((camera.fov * Math.PI) / 360);
			widthSlope = heightSlope * aspect;
		}
		// A lens shift moves each plane by twice its share of the plane's half sizes.
		const shift = camera.lensShift;
		const shiftX = 2 * shift[0];
		const shiftY = 2 * shift[1];
		for (let k = 0; k < 8; k++) {
			const depth = k < 4 ? camera.near : camera.far;
			const w = halfWidth + depth * widthSlope;
			const h = halfHeight + depth * heightSlope;
			const cx = centerX + shiftX * w + ((k & 3) === 0 || (k & 3) === 3 ? -w : w);
			const cy = centerY + shiftY * h + ((k & 3) < 2 ? -h : h);
			const cz = -depth;
			for (let row = 0; row < 3; row++) {
				const r = row * 4;
				corners[k * 3 + row] =
					(m[r] as number) * cx +
					(m[r + 1] as number) * cy +
					(m[r + 2] as number) * cz +
					(m[r + 3] as number);
			}
		}
		for (let k = 0; k < 4; k++) {
			const next = (k + 1) & 3;
			this.cornerSegment(k, next, color);
			this.cornerSegment(4 + k, 4 + next, color);
			this.cornerSegment(k, 4 + k, color);
		}
	}

	/** A line between two of the corners that `corners` holds. */
	private cornerSegment(a: number, b: number, color: number): void {
		const p = this.corners;
		this.segment(
			p[a * 3] as number,
			p[a * 3 + 1] as number,
			p[a * 3 + 2] as number,
			p[b * 3] as number,
			p[b * 3 + 1] as number,
			p[b * 3 + 2] as number,
			color,
		);
	}

	/** An arrow from a point in `direction`, `length` meters long, with a head of four lines. */
	/**
	 * Draws the light of followed shape `k` from its world matrix: a square that faces the light,
	 * as three.js's `DirectionalLightHelper` draws one, and an arrow along its -Z axis, the way its
	 * light travels. It stands at the light's place, or at the place its call gave with `given`.
	 */
	private drawLight(k: number, given: boolean, color: number): void {
		const m = this.matrix;
		const place = this.followedLights;
		const size = place[k * 4] as number;
		const x = given ? (place[k * 4 + 1] as number) : (m[3] as number);
		const y = given ? (place[k * 4 + 2] as number) : (m[7] as number);
		const z = given ? (place[k * 4 + 3] as number) : (m[11] as number);
		const d = this.direction;
		d[0] = -(m[2] as number);
		d[1] = -(m[6] as number);
		d[2] = -(m[10] as number);
		const n = Math.sqrt((d[0] as number) ** 2 + (d[1] as number) ** 2 + (d[2] as number) ** 2);
		if (!(n > 0) || !this.room(8)) return;
		const q = this.sides;
		across(q, (d[0] as number) / n, (d[1] as number) / n, (d[2] as number) / n);
		const corners = this.corners;
		const h = size / 2;
		for (let c = 0; c < 4; c++) {
			const a = c === 0 || c === 3 ? -h : h;
			const b = c < 2 ? -h : h;
			for (let axis = 0; axis < 3; axis++) {
				const base = axis === 0 ? x : axis === 1 ? y : z;
				corners[c * 3 + axis] = base + (q[axis] as number) * a + (q[3 + axis] as number) * b;
			}
		}
		for (let c = 0; c < 4; c++) this.cornerSegment(c, (c + 1) & 3, color);
		this.arrowFrom(x, y, z, d, size, color);
	}

	private arrowFrom(
		x: number,
		y: number,
		z: number,
		direction: Vec3Like,
		length: number,
		color: number,
	): void {
		const dx = direction[0] as number;
		const dy = direction[1] as number;
		const dz = direction[2] as number;
		const n = Math.sqrt(dx * dx + dy * dy + dz * dz);
		if (!(n > 0) || !this.room(10)) return;
		const fx = dx / n;
		const fy = dy / n;
		const fz = dz / n;
		const tx = x + fx * length;
		const ty = y + fy * length;
		const tz = z + fz * length;
		this.segment(x, y, z, tx, ty, tz, color);
		const head = length * HEAD_LENGTH;
		const r = head * HEAD_RADIUS;
		const bx = tx - fx * head;
		const by = ty - fy * head;
		const bz = tz - fz * head;
		const q = this.sides;
		across(q, fx, fy, fz);
		// Four lines back from the tip, one to each side of the shaft.
		for (let k = 0; k < 4; k++) {
			const a = k === 0 ? r : k === 1 ? -r : 0;
			const b = k === 2 ? r : k === 3 ? -r : 0;
			this.segment(
				tx,
				ty,
				tz,
				bx + (q[0] as number) * a + (q[3] as number) * b,
				by + (q[1] as number) * a + (q[4] as number) * b,
				bz + (q[2] as number) * a + (q[5] as number) * b,
				color,
			);
		}
	}

	/** Adds a line: two points of one color. */
	private segment(
		ax: number,
		ay: number,
		az: number,
		bx: number,
		by: number,
		bz: number,
		color: number,
		endColor = color,
	): void {
		const i = this.points;
		const p = this.positions;
		p[i * 3] = ax;
		p[i * 3 + 1] = ay;
		p[i * 3 + 2] = az;
		p[i * 3 + 3] = bx;
		p[i * 3 + 4] = by;
		p[i * 3 + 5] = bz;
		this.colors[i] = color;
		this.colors[i + 1] = endColor;
		this.points = i + 2;
	}

	/**
	 * Makes room for `count` more points in this frame, and returns false when the frame is full.
	 * It makes the arrays' views again when the engine's memory grew.
	 */
	private room(count: number): boolean {
		const needed = this.points + count;
		if (needed > this.capacity && !this.grow(needed)) return false;
		if (this.generation !== this.core.generation) this.makeViews();
		return true;
	}

	/** Grows the arrays to hold `needed` points, or warns once and returns false past the limit. */
	private grow(needed: number): boolean {
		if (needed > MAX_POINTS) {
			if (!this.warned) {
				this.warned = true;
				const most = (MAX_POINTS / 2).toLocaleString('en-US');
				console.warn(
					`null3D: a frame draws at most ${most} debug lines. This frame left out the lines after the first ${most}.`,
				);
			}
			return false;
		}
		const capacity = Math.min(MAX_POINTS, Math.max(needed, FIRST_POINTS, this.capacity * 2));
		const { core } = this;
		core.checkGrowth(core.glue.reserveDebugLines(capacity), 'debug drawing', undefined, true);
		this.capacity = capacity;
		this.makeViews();
		return true;
	}

	private makeViews(): void {
		const { core } = this;
		const { glue } = core;
		this.positions = core.f64(
			glue.debugLineArrays(C.DEBUG_LINE_FIELD_POSITIONS),
			this.capacity * 3,
		);
		this.colors = core.u32(glue.debugLineArrays(C.DEBUG_LINE_FIELD_COLORS), this.capacity);
		this.generation = core.generation;
	}
}

/**
 * Writes into `out` two unit vectors at right angles to a unit direction and to each other: the
 * first in elements 0 to 2, the second in 3 to 5.
 */
function across(out: Float64Array, fx: number, fy: number, fz: number): void {
	// The first crosses the direction with the world's up axis, or with x for a direction near up.
	const up = Math.abs(fy) < 0.99;
	const ux = up ? -fz : 0;
	const uy = up ? 0 : fz;
	const uz = up ? fx : -fy;
	const n = Math.sqrt(ux * ux + uy * uy + uz * uz);
	out[0] = ux / n;
	out[1] = uy / n;
	out[2] = uz / n;
	out[3] = fy * (out[2] as number) - fz * (out[1] as number);
	out[4] = fz * (out[0] as number) - fx * (out[2] as number);
	out[5] = fx * (out[1] as number) - fy * (out[0] as number);
}

/** A directional light's color as a line's color: its sRGB color before its intensity. */
function lightColor(light: DirectionalLight): number {
	const c = light.linear;
	return packLinear(c[0] as number, c[1] as number, c[2] as number);
}
