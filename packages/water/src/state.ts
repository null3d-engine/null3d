// The water state grid: a small world-anchored field that keeps short ripples, wakes and drifting
// foam from frame to frame. One history pass steps the damped wave equation and advects the foam;
// objects push the field through a compact list, and a surface reads the pass's texture for slopes
// and foam. The compute shader runs on WebGPU and in compatibility mode, and a fragment form runs
// the same solver on WebGL2.
import {
	defineFeature,
	FeatureHost,
	type FeatureSetting,
	type RenderPass,
	type SketchContext,
	type Texture,
} from '@null3d/engine';
import { NAMESPACE } from './namespace';
import stateFallbackShader from './state.fallback.wgsl';
import stateShader from './state.wgsl';

/**
 * The most pushes one frame can give the grid.
 *
 * @category api/water
 */
export const MAX_PUSHES = 256;
/** The texels across the push texture: two for each push. */
const PUSH_TEXELS = MAX_PUSHES * 2;
/** The flow map's texels along each side. */
const FLOW_SIDE = 64;
/** The default timestep of one solver run, in seconds. */
export const STATE_DT = 1 / 60;
/** The most sketch time, in seconds, that a held or long frame advances the solver. */
export const MAX_STATE_SECONDS = 10;
/** The long-side texels of an unset grid at each preset, from Low to Ultra. */
export const STATE_GRID_SIDE = [64, 128, 192, 256] as const;
/** The same on WebGL2, where a run costs more. */
export const STATE_GRID_SIDE_WEBGL2 = [64, 96, 128, 192] as const;
/** The most live runs that one frame records at each preset, from Low to Ultra. */
export const STATE_STEPS = [2, 3, 4, 5] as const;
/** The same on WebGL2, where a run costs more. */
export const STATE_STEPS_WEBGL2 = [2, 2, 3, 4] as const;
/** The grid's budget in ms a frame at each preset, from Low to Ultra. */
export const STATE_BUDGET_MS = [0.3, 0.6, 1.0, 1.5] as const;
/** The least share of its budget that the governor gives the grid. */
export const STATE_BUDGET_MIN = 0.25;
/** The presets in the order that the settings' rows give them. */
const PRESETS = ['low', 'medium', 'high', 'ultra'] as const;

/**
 * True when the device draws into a 16-bit float texture, which the grid needs. A WebGL2 device
 * keeps the grid only when the engine's own probe drew into `rgba16f` and read the pixels back,
 * which `hdr` reports.
 */
export function holdsState(capabilities: {
	readonly tier: string;
	readonly hdr: boolean;
}): boolean {
	return capabilities.tier !== 'webgl2' || capabilities.hdr;
}
/** The default speed of a ripple across the grid, in meters a second. */
export const STATE_SPEED = 1.2;
/** The default damping of the wave's velocity, in each second. */
export const STATE_DAMPING = 0.8;
/** The default seconds over which foam halves when nothing feeds it. */
export const STATE_FOAM_LIFE = 6;
/** The freshest foam share below which a push leaves the age alone. */
const FRESH = 0.01;

/**
 * A current that the state grid advects foam along, in meters a second.
 *
 * @category api/water
 */
export interface WaterStateFlow {
	/** Writes the current at a point into `out`, as velocities along x and z. */
	currentAt(x: number, z: number, out: [x: number, z: number]): void;
}

/**
 * Options of `createWaterState`.
 *
 * @category api/water
 */
export interface WaterStateOptions {
	/** The world point that the grid's first corner covers, as [x, z] in meters. */
	readonly origin: readonly [x: number, z: number];
	/** The world size that the grid covers, as [x, z] in meters. */
	readonly size: readonly [x: number, z: number];
	/**
	 * The grid's texels along x, fixed for the life of the grid. Without it, the quality preset chooses
	 * the grid's long side and the box's aspect sets the other side.
	 */
	readonly width?: number;
	/**
	 * The grid's texels along z, fixed for the life of the grid. Without it, the quality preset chooses
	 * the grid's long side and the box's aspect sets the other side.
	 */
	readonly height?: number;
	/** The speed of a ripple, in meters a second. It is 1.2 by default. */
	readonly speed?: number;
	/** The damping of the wave's velocity, in each second. It is 0.8 by default. */
	readonly damping?: number;
	/** The seconds over which foam halves when nothing feeds it. It is 6 by default. */
	readonly foamLife?: number;
	/** A current that carries foam downstream. Without one, foam stays where it was made. */
	readonly flow?: WaterStateFlow;
	/** The seconds that one solver run advances. It is 1/60 by default. */
	readonly dt?: number;
	/**
	 * The most runs that one drawn frame records while it is live. Without it, the quality preset
	 * gives the cap and the governor may lower it.
	 */
	readonly steps?: number;
}

/**
 * One push that an object gives the water.
 *
 * @category api/water
 */
export interface WaterPush {
	/** The x of the push's middle, in meters. */
	readonly x: number;
	/** The z of the push's middle, in meters. */
	readonly z: number;
	/** The radius that the push reaches, in meters. */
	readonly radius: number;
	/**
	 * The acceleration that a steady push gives the surface upward at its middle, in meters a second
	 * squared. An impulse takes the velocity jump in meters a second instead.
	 */
	readonly strength: number;
	/** How much foam the push feeds, from 0 to 1. It is 0 by default. */
	readonly foam?: number;
	/**
	 * True for a one-frame impulse, such as a fish rising or a drop landing. Its `strength` is a
	 * velocity jump in meters a second, and the frame divides it across its runs.
	 */
	readonly impulse?: boolean;
}

/**
 * The state grid that `createWaterState` made.
 *
 * @category api/water
 */
export interface WaterState {
	/** The grid's texels along x now, or 0 on a device that keeps no grid. */
	readonly width: number;
	/** The grid's texels along z now, or 0 on a device that keeps no grid. */
	readonly height: number;
	/** The world point that the grid's first corner covers, as [x, z] in meters. */
	readonly origin: readonly [x: number, z: number];
	/** The world size that the grid covers, as [x, z] in meters, or zero on a device that keeps no grid. */
	readonly size: readonly [x: number, z: number];
	/** The meters that one texel covers, as [x, z]. */
	readonly cell: readonly [x: number, z: number];
	/** The state texture, which a surface material samples. */
	readonly texture: Texture;
	/** The pass that steps the grid, or undefined on a device that keeps no grid. */
	readonly pass: RenderPass | undefined;
	/** The solver runs that the grid has recorded since it was made. */
	readonly runs: number;
	/** Adds one push for the next `update`. More than 256 in a frame throws. */
	push(push: WaterPush): void;
	/** Drops the pushes that have not yet reached the grid. */
	clearPushes(): void;
	/**
	 * Sets the most runs that one drawn live frame records, where 0 pauses the solver. Held frames
	 * still run the time they owe.
	 */
	setSteps(steps: number): void;
	/** Switches the solver pass on or off. A stopped grid keeps the state and the texture it last wrote. */
	setEnabled(on: boolean): void;
	/** Sends this frame's pushes and settings to the pass. Call once in every frame before drawing. */
	update(): void;
	/** Removes the pass and the textures that the grid made. */
	destroy(): void;
}

/**
 * Whether an option gives a state grid that a page made, rather than the options to make one.
 *
 * @internal
 */
export function isWaterState(value: WaterState | WaterStateOptions): value is WaterState {
	return 'texture' in value && 'pass' in value && 'push' in value;
}

/** The passes that the add-on made, so that each one names a pass and an output of its own. */
let states = 0;

/** An error that names the add-on and the state grid. */
function stateError(detail: string): Error {
	return new Error(`@null3d/water: ${detail}`);
}

/** Checks a finite number of at least `least`, or throws. */
function finiteAtLeast(value: number, least: number, name: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < least)
		throw stateError(`the state grid's ${name} must be a finite number of at least ${least}`);
	return value;
}

/** Checks a finite number, or throws. */
function finite(value: number, name: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value))
		throw stateError(`the state grid's ${name} must be a finite number`);
	return value;
}

/** One push as the solver takes it, with its acceleration already worked out. */
export interface StatePushStep {
	readonly x: number;
	readonly z: number;
	readonly radius: number;
	readonly accel: number;
	readonly foam: number;
}

/** The settings of one solver run, which the CPU reference mirrors. */
export interface StateSettings {
	readonly origin: readonly [x: number, z: number];
	readonly size: readonly [x: number, z: number];
	readonly width: number;
	readonly height: number;
	readonly dt: number;
	readonly speed: number;
	readonly damping: number;
	readonly foamDecay: number;
}

/** The foam decay rate for a half-life in seconds. */
export function foamDecayFor(halfLife: number): number {
	return Math.LN2 / halfLife;
}

/** The smooth bump that reaches one at the middle of a push and zero at its edge. */
function bump(distance: number, radius: number): number {
	const t = Math.min(Math.max(1 - distance / Math.max(radius, 1e-3), 0), 1);
	return t * t * (3 - 2 * t);
}

/** The share of the state that survives at a texel, from the border's fade. */
function fadeAt(x: number, y: number, width: number, height: number): number {
	const border = Math.min(x, width - 1 - x, y, height - 1 - y);
	const t = Math.min(Math.max(border / 6, 0), 1);
	return t * t * (3 - 2 * t);
}

/**
 * The solver on this thread, the same steps that the shaders run. A page's reference and a test
 * compare the GPU's state with it; no frame of a scene calls it.
 */
export class StateReference {
	/** The state texels: height, velocity, foam thickness and age, four numbers each. */
	readonly state: Float32Array;
	/** The flow map's texels: vx and vz, four numbers each, or undefined without a flow. */
	private readonly flow: Float32Array | undefined;
	private readonly settings: StateSettings;
	private readonly cellX: number;
	private readonly cellZ: number;
	private readonly foamDecay: number;

	constructor(settings: StateSettings, flow?: Float32Array) {
		this.settings = settings;
		this.state = new Float32Array(settings.width * settings.height * 4);
		this.cellX = settings.size[0] / settings.width;
		this.cellZ = settings.size[1] / settings.height;
		this.foamDecay = settings.foamDecay;
		this.flow = flow;
	}

	/** The flow map's texel data, one 64 by 64 map of red and green velocities. */
	static flowData(
		origin: readonly [x: number, z: number],
		size: readonly [x: number, z: number],
		flow: WaterStateFlow,
	): Float32Array {
		const data = new Float32Array(FLOW_SIDE * FLOW_SIDE * 4);
		const out: [number, number] = [0, 0];
		for (let y = 0; y < FLOW_SIDE; y++)
			for (let x = 0; x < FLOW_SIDE; x++) {
				const wx = origin[0] + ((x + 0.5) / FLOW_SIDE) * size[0];
				const wz = origin[1] + ((y + 0.5) / FLOW_SIDE) * size[1];
				flow.currentAt(wx, wz, out);
				const at = (y * FLOW_SIDE + x) * 4;
				data[at] = Number.isFinite(out[0]) ? out[0] : 0;
				data[at + 1] = Number.isFinite(out[1]) ? out[1] : 0;
			}
		return data;
	}

	/** One solve run with the pushes that the step applies. */
	step(pushes: readonly StatePushStep[]): void {
		const { width, height, origin, dt, speed, damping } = this.settings;
		const previous = this.state;
		const next = new Float32Array(previous.length);
		const speed2 = speed * speed;
		const cellX2 = this.cellX * this.cellX;
		const cellZ2 = this.cellZ * this.cellZ;
		const read = (x: number, y: number, c: number): number => {
			const cx = Math.min(Math.max(x, 0), width - 1);
			const cy = Math.min(Math.max(y, 0), height - 1);
			return previous[(cy * width + cx) * 4 + c] as number;
		};
		const flowAt = (p: readonly [number, number]): readonly [number, number] => {
			if (!this.flow) return [0, 0];
			const u = Math.min(
				Math.max(Math.floor(((p[0] - origin[0]) / this.settings.size[0]) * FLOW_SIDE), 0),
				FLOW_SIDE - 1,
			);
			const v = Math.min(
				Math.max(Math.floor(((p[1] - origin[1]) / this.settings.size[1]) * FLOW_SIDE), 0),
				FLOW_SIDE - 1,
			);
			const at = (v * FLOW_SIDE + u) * 4;
			return [this.flow[at] as number, this.flow[at + 1] as number];
		};
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const p0 = origin[0] + (x + 0.5) * this.cellX;
				const p1 = origin[1] + (y + 0.5) * this.cellZ;
				const self = (y * width + x) * 4;
				const h = previous[self] as number;
				const v0 = previous[self + 1] as number;
				const left = read(x - 1, y, 0);
				const right = read(x + 1, y, 0);
				const down = read(x, y - 1, 0);
				const up = read(x, y + 1, 0);
				const lap = (left + right - 2 * h) / cellX2 + (down + up - 2 * h) / cellZ2;
				let accel = 0;
				let source = 0;
				for (let k = 0; k < pushes.length; k++) {
					const push = pushes[k] as StatePushStep;
					const fall = bump(Math.hypot(p0 - push.x, p1 - push.z), push.radius);
					accel += push.accel * fall;
					source = Math.max(source, push.foam * fall);
				}
				let velocity = v0 + (speed2 * lap - damping * v0) * dt + accel * dt;
				let heightValue = h + velocity * dt;
				let foam = previous[self + 2] as number;
				let age = previous[self + 3] as number;
				if (this.flow) {
					const current = flowAt([p0, p1]);
					const sx = x - (current[0] * dt) / this.cellX;
					const sy = y - (current[1] * dt) / this.cellZ;
					const bx = Math.floor(sx);
					const by = Math.floor(sy);
					const fx = sx - bx;
					const fy = sy - by;
					const sample = (c: number): number => {
						const a = read(bx, by, c);
						const b = read(bx + 1, by, c);
						const d = read(bx, by + 1, c);
						const e = read(bx + 1, by + 1, c);
						return a + (b - a) * fx + (d + (e - d) * fx - (a + (b - a) * fx)) * fy;
					};
					foam = sample(2);
					age = sample(3);
				}
				foam = Math.max(foam - this.foamDecay * foam * dt, 0);
				age = Math.min(age + dt, 60);
				if (source > FRESH) {
					foam = Math.max(foam, source);
					age = 0;
				}
				foam = Math.min(Math.max(foam, 0), 1);
				const fade = fadeAt(x, y, width, height);
				heightValue *= fade;
				velocity *= fade;
				foam *= fade;
				next[self] = heightValue;
				next[self + 1] = velocity;
				next[self + 2] = foam;
				next[self + 3] = age;
			}
		this.state.set(next);
	}
}

/**
 * Makes a state grid: a world-anchored field that holds ripples, wakes and foam between frames.
 * The pass runs while a material or another reader shows `texture`.
 *
 * @category api/water
 */
export function createWaterState(ctx: SketchContext, options: WaterStateOptions): WaterState {
	const { render, textures } = ctx;
	const origin = options.origin;
	const size = options.size;
	const dt = options.dt ?? STATE_DT;
	const speed = finiteAtLeast(options.speed ?? STATE_SPEED, 0, 'speed');
	const damping = finiteAtLeast(options.damping ?? STATE_DAMPING, 0, 'damping');
	const foamLife = finiteAtLeast(options.foamLife ?? STATE_FOAM_LIFE, 1e-3, 'foam life');
	const explicitSteps = options.steps;
	if (
		explicitSteps !== undefined &&
		(!Number.isInteger(explicitSteps) || explicitSteps < 1 || explicitSteps > 8)
	)
		throw stateError('the state grid needs 1 to 8 runs each frame');
	finiteAtLeast(dt, 1e-5, 'timestep');
	finite(origin[0], 'origin x');
	finite(origin[1], 'origin z');
	if (!(size[0] > 0) || !(size[1] > 0) || !Number.isFinite(size[0]) || !Number.isFinite(size[1]))
		throw stateError('the state grid needs a finite size above 0 in each axis');
	if (
		options.width !== undefined &&
		(!Number.isInteger(options.width) || options.width < 8 || options.width > 512)
	)
		throw stateError('the state grid needs 8 to 512 texels along x');
	if (
		options.height !== undefined &&
		(!Number.isInteger(options.height) || options.height < 8 || options.height > 512)
	)
		throw stateError('the state grid needs 8 to 512 texels along z');
	const fixedGrid = options.width !== undefined || options.height !== undefined;
	/** Clamps a texel count into the grid's allowed range. */
	const clampSide = (count: number): number => Math.min(512, Math.max(8, Math.round(count)));
	/** The texels that a grid with the given long side takes over the box. */
	const gridForSide = (side: number): { width: number; height: number } => {
		if (fixedGrid) {
			const width = options.width ?? clampSide((options.height as number) * (size[0] / size[1]));
			const height = options.height ?? clampSide((options.width as number) * (size[1] / size[0]));
			return { width, height };
		}
		if (size[0] >= size[1])
			return { width: clampSide(side), height: clampSide(side * (size[1] / size[0])) };
		return { width: clampSide(side * (size[0] / size[1])), height: clampSide(side) };
	};
	// The solver's stability holds at the finest grid that the settings can make.
	const finest = gridForSide(fixedGrid ? Math.max(options.width ?? 8, options.height ?? 8) : 256);
	if (speed * dt > 0.6 * Math.min(size[0] / finest.width, size[1] / finest.height))
		throw stateError(
			'the state grid is too fine for its ripple speed and timestep; lower speed, lower dt, or use more texels',
		);
	const capabilities = ctx.engine.capabilities;
	const tier = capabilities.tier;
	const holds = holdsState(capabilities);
	const presetAt = PRESETS.indexOf(ctx.quality.preset as (typeof PRESETS)[number]);
	const preset = presetAt < 0 ? 1 : presetAt;
	const sideRow = tier === 'webgl2' ? STATE_GRID_SIDE_WEBGL2 : STATE_GRID_SIDE;
	const stepRow = tier === 'webgl2' ? STATE_STEPS_WEBGL2 : STATE_STEPS;
	const initial = gridForSide(sideRow[preset] ?? 128);
	let gridWidth = initial.width;
	let gridHeight = initial.height;
	let liveCap = explicitSteps ?? stepRow[preset] ?? 2;
	let capFixed = explicitSteps !== undefined;
	let gridDirty = false;
	let stopped = false;
	let enabled = true;

	const index = ++states;
	const output = `waterState${index}`;
	const passName = `water-state-${index}`;

	// The flow map is made once from the current at setup; a box without one keeps a black texel.
	const flowData =
		holds && options.flow
			? StateReference.flowData(origin, size, options.flow)
			: new Float32Array(4);
	const flowTexture = holds
		? textures.fromData({
				width: options.flow ? FLOW_SIDE : 1,
				height: options.flow ? FLOW_SIDE : 1,
				format: 'rgba16float',
				data: flowData,
				remake: () => flowData,
				colorSpace: 'linear',
				filter: 'nearest',
			})
		: undefined;

	// The push list, two texels a push: normalized place, radius and acceleration, then two spare
	// numbers, foam and an impulse mark.
	const pushData = new Float32Array(PUSH_TEXELS * 4);
	const pushTexture = holds
		? textures.fromData({
				width: PUSH_TEXELS,
				height: 1,
				format: 'rgba16float',
				data: pushData,
				remake: () => pushData,
				colorSpace: 'linear',
				filter: 'nearest',
			})
		: undefined;
	const black = new Uint8Array(4);
	const neutral = holds
		? undefined
		: textures.fromData({
				width: 1,
				height: 1,
				depth: 1,
				data: black,
				remake: () => black,
			});
	const flowBytes = holds ? (options.flow ? FLOW_SIDE * FLOW_SIDE * 8 : 8) : 0;
	const pushBytes = holds ? PUSH_TEXELS * 8 : 0;

	// The pushes that this frame gave, before packing them into the texture.
	const held = new Float32Array(MAX_PUSHES * 6);
	let heldCount = 0;
	let uploaded = 0;
	let runsTotal = 0;

	const values: number[] = new Array(32).fill(0);
	values[0] = origin[0];
	values[1] = origin[1];
	values[2] = size[0];
	values[3] = size[1];
	values[6] = dt;
	values[7] = speed * speed;
	values[8] = damping;
	values[9] = foamDecayFor(foamLife);
	values[10] = options.flow ? 1 : 0;
	const writeCell = (): void => {
		values[4] = size[0] / gridWidth;
		values[5] = size[1] / gridHeight;
	};
	writeCell();

	const makePass = (): RenderPass | undefined => {
		if (!holds) return undefined;
		const created = render.addPass({
			kind: 'compute',
			description: defineFeature({
				name: passName,
				frame: 'background',
				kind: 'compute',
				outputs: { [output]: { default: 'black' } },
			}),
			wgsl: stateShader,
			fallback: { wgsl: stateFallbackShader },
			format: 'rgba16float',
			size: [gridWidth, gridHeight],
			history: true,
			steps: 0,
			values: values.slice(0, 12),
			textures: [flowTexture as Texture, pushTexture as Texture],
			name: passName,
		});
		if (!enabled) render.setPassEnabled(created, false);
		return created;
	};
	let pass = makePass();
	let passTexture: Texture | undefined = pass ? textures.fromPass(pass) : undefined;

	// The simulation follows the sketch's clock with a fixed timestep: elapsed time fills whole
	// runs, held frames run the time of the hold up to a cap, and a live frame runs at most its cap.
	const solved = new Float64Array([ctx.time.now]);
	const owedSteps = (): number => {
		if (!ctx.time.drawn || liveCap <= 0) return 0;
		const now = ctx.time.now;
		const elapsed = now - (solved[0] as number);
		if (!(elapsed > 0)) return 0;
		const owed = Math.floor(elapsed / dt + 1e-6);
		if (owed <= 0) return 0;
		const most = ctx.engine.held ? Math.max(1, Math.floor(MAX_STATE_SECONDS / dt + 1e-6)) : liveCap;
		const runs = Math.min(owed, most);
		solved[0] = owed > most ? now : (solved[0] as number) + runs * dt;
		return runs;
	};

	const fixedSide = Math.max(gridWidth, gridHeight);
	const gridSetting: FeatureSetting = fixedGrid
		? {
				presets: [fixedSide, fixedSide, fixedSide, fixedSide],
				values: { min: 8, max: 512, whole: true },
			}
		: {
				presets: STATE_GRID_SIDE,
				webgl2: STATE_GRID_SIDE_WEBGL2,
				values: { min: 8, max: 512, whole: true },
				governor: 'scale' as const,
			};
	const stepsSetting: FeatureSetting =
		explicitSteps !== undefined
			? {
					presets: [explicitSteps, explicitSteps, explicitSteps, explicitSteps],
					values: { min: 1, max: 8, whole: true },
				}
			: {
					presets: STATE_STEPS,
					webgl2: STATE_STEPS_WEBGL2,
					values: { min: 1, max: 8, whole: true },
					governor: 'scale' as const,
				};

	const applySettings = (
		own: Readonly<{ settings: Readonly<Record<string, number | string | boolean>> }>,
	): void => {
		if (!fixedGrid) {
			const side = own.settings.waterStateGrid as number;
			const next = gridForSide(side);
			if (next.width !== gridWidth || next.height !== gridHeight) {
				gridWidth = next.width;
				gridHeight = next.height;
				writeCell();
				gridDirty = true;
				queueMicrotask(() => {
					if (gridDirty && !stopped) rebuild();
				});
			}
		}
		if (!capFixed) liveCap = own.settings.waterStateSteps as number;
	};
	const describe = (): ReturnType<typeof defineFeature> =>
		defineFeature({
			name: passName,
			gpu: pass ? { passes: [pass] } : undefined,
			settings: {
				waterStateGrid: gridSetting,
				waterStateSteps: stepsSetting,
			},
			budget: { presets: STATE_BUDGET_MS, min: STATE_BUDGET_MIN },
			memory: () =>
				pass ? gridWidth * gridHeight * (tier === 'webgl2' ? 24 : 32) + flowBytes + pushBytes : 0,
			quality: (_preset, _settings, own) => applySettings(own),
		});
	const host = new FeatureHost({
		quality: ctx.quality,
		tier,
		page: ctx.page,
		namespace: NAMESPACE,
	});
	let feature = host.add(describe());

	// A grid size change from the preset or the governor makes the pass again at the new size.
	const rebuild = (): void => {
		gridDirty = false;
		if (!holds || stopped) return;
		if (pass) render.removePass(pass);
		pass = makePass();
		passTexture = pass ? textures.fromPass(pass) : undefined;
		solved[0] = ctx.time.now;
		host.remove(passName);
		feature = host.add(describe());
		feature.refresh();
	};

	/** The impulses at the front of the list that an earlier frame gave, and that wait for a run. */
	let waiting = 0;
	const dropPushes = (): void => {
		heldCount = 0;
		waiting = 0;
	};
	/**
	 * Keeps only the impulses, after a frame that ran no step. A steady push comes again with the next
	 * frame, but an impulse comes once, and a page faster than the solver runs none in most frames.
	 */
	const keepImpulses = (): void => {
		let kept = 0;
		for (let i = 0; i < heldCount; i++) {
			if (held[i * 6 + 5] !== 1) continue;
			held.copyWithin(kept * 6, i * 6, i * 6 + 6);
			kept++;
		}
		heldCount = kept;
		waiting = kept;
	};

	const state: WaterState = {
		get width() {
			return holds ? gridWidth : 0;
		},
		get height() {
			return holds ? gridHeight : 0;
		},
		origin,
		get size() {
			return holds ? size : ([0, 0] as const);
		},
		get cell() {
			return holds ? ([size[0] / gridWidth, size[1] / gridHeight] as const) : ([0, 0] as const);
		},
		get texture() {
			return passTexture ?? (neutral as Texture);
		},
		get pass() {
			return pass;
		},
		get runs() {
			return runsTotal;
		},
		push(push) {
			if (!holds) return;
			// A waiting impulse gives its place to a new push, so a page never sees a full list that its
			// own frame did not fill.
			if (heldCount >= MAX_PUSHES && waiting > 0) {
				held.copyWithin(0, 6, heldCount * 6);
				heldCount--;
				waiting--;
			}
			if (heldCount >= MAX_PUSHES)
				throw stateError(`a frame takes ${MAX_PUSHES} pushes at most, and one more was given`);
			finite(push.x, 'push x');
			finite(push.z, 'push z');
			const radius = finiteAtLeast(push.radius, 1e-3, 'push radius');
			finite(push.strength, 'push strength');
			const foam = push.foam ?? 0;
			if (!(foam >= 0 && foam <= 1))
				throw stateError('a push foam strength must be a number from 0 to 1');
			const at = heldCount * 6;
			held[at] = push.x;
			held[at + 1] = push.z;
			held[at + 2] = radius;
			held[at + 3] = push.strength;
			held[at + 4] = foam;
			held[at + 5] = push.impulse ? 1 : 0;
			heldCount++;
		},
		clearPushes() {
			dropPushes();
		},
		setSteps(next) {
			if (!Number.isInteger(next) || next < 0 || next > 8)
				throw stateError('the state grid takes 0 to 8 runs each frame');
			const was = liveCap;
			liveCap = next;
			capFixed = true;
			if (was <= 0 && next > 0) solved[0] = ctx.time.now;
		},
		setEnabled(on) {
			enabled = Boolean(on);
			if (pass) render.setPassEnabled(pass, enabled);
		},
		update() {
			if (!holds || !pass) {
				dropPushes();
				return;
			}
			if (!ctx.time.drawn) {
				keepImpulses();
				return;
			}
			const now = ctx.time.now;
			if (liveCap <= 0) {
				solved[0] = now;
				dropPushes();
				render.setPassSteps(pass, 0);
				return;
			}
			const steps = owedSteps();
			if (steps === 0) {
				keepImpulses();
				values[11] = 0;
				render.setPassSteps(pass, 0);
				render.setPassUniforms(pass, values);
				return;
			}
			if (heldCount > 0) {
				const impulseScale = 1 / (dt * steps);
				for (let i = 0; i < heldCount; i++) {
					const at = i * 6;
					const impulse = held[at + 5] === 1;
					const target = i * 8;
					// The place rides as a share of the box, so half precision keeps its accuracy far
					// from the world origin.
					pushData[target] = ((held[at] as number) - origin[0]) / size[0];
					pushData[target + 1] = ((held[at + 1] as number) - origin[1]) / size[1];
					pushData[target + 2] = held[at + 2] as number;
					pushData[target + 3] = (held[at + 3] as number) * (impulse ? impulseScale : 1);
					pushData[target + 4] = 0;
					pushData[target + 5] = 0;
					pushData[target + 6] = held[at + 4] as number;
					pushData[target + 7] = impulse ? 1 : 0;
				}
				(pushTexture as Texture).update(pushData);
				uploaded = heldCount;
				dropPushes();
			} else {
				uploaded = 0;
			}
			values[11] = uploaded;
			render.setPassSteps(pass, steps);
			render.setPassUniforms(pass, values);
			runsTotal += steps;
		},
		destroy() {
			stopped = true;
			host.destroy();
			if (pass) render.removePass(pass);
			pushTexture?.destroy();
			flowTexture?.destroy();
			neutral?.destroy();
		},
	};
	return state;
}
