// The wind add-on's field: one grid of air that follows the camera, filled by a compute pass on
// WebGPU and by its fragment form on WebGL2, and sampled by plants, flags and smoke with one
// texture read. A page makes the wind once, sets its base wind, sends gusts and pushes the air.
import {
	type Camera,
	defineFeature,
	type EngineCapabilities,
	FeatureHost,
	type FeatureValue,
	type SketchContext,
	type Texture,
} from '@null3d/engine';
import {
	airPace,
	analyticVelocity,
	createPushRing,
	createReading,
	defaultFieldState,
	type FieldState,
	type Push,
	RING_SLOTS,
	steadyVelocity,
	type WindReading,
	writeReading,
} from './analytic';
import { WindProbes } from './field';
import { ASK_NUMBERS, ASK_PUSH_RADIUS, ASK_TIME, SLOT_FLOATS } from './field-layout';
import fallbackShader from './grid.fallback.wgsl';
import gridShader from './grid.wgsl';
import { roundHalves, roundToHalf } from './half';
import { startWindMath, windMath } from './math-wasm';
import { NAMESPACE } from './namespace';

/**
 * What a page gives the wind, at the start or later.
 *
 * @category api/wind
 */
export interface WindOptions {
	/**
	 * The camera whose ground place the box follows. The field is centered on it in every frame. It
	 * follows a camera under a parent, such as one on a boat, when `update` runs in `onLateUpdate`.
	 */
	camera: Camera;
	/**
	 * The box's width across the ground, in meters. Zero keeps no grid, so every reader works the
	 * air out from the steady field.
	 */
	box?: number;
	/**
	 * The grid's texels across each way. A page that gives it keeps it; otherwise the preset's
	 * `windGrid` row sets it, and 0 keeps no grid.
	 */
	grid?: number;
	/** The air's settings: its speed, heading, gust, push, swirl and long gusts. */
	air?: Partial<FieldState>;
}

/**
 * The field that a reader samples: a texture of the air, and the box it covers.
 *
 * @category api/wind
 */
export interface WindField {
	/**
	 * The texture. A reader declares it as `var wind: texture_2d_array<f32>;` and samples it
	 * through the sampling function, which gives the air back: the wind across the ground, the
	 * wind's rise, which is zero while the field is flat, and how fast the air moves. The grid keeps its state
	 * in the texture's own numbers, so a reader does not decode them itself.
	 *
	 * A preset change that changes the grid makes a new texture, and `size` is 0 on a preset that
	 * keeps no grid. So compare this with the texture that the material has, once in each frame. When
	 * it differs, give the material both: `material.setMaps({ wind: field.texture })` and
	 * `material.setUniform('size', field.size)`, by the names that your WGSL declares. The old texture
	 * lives until the next `wind.update()`, so a reader may do this before or after the update. Where
	 * the page has as many passes or views as the engine takes, the new grid comes one update later,
	 * after the old pass goes. A page that had no grid before the change, such as one that started at
	 * Low, has no pass to give up: the field then keeps the steady air, with `size` 0, until a later
	 * preset change makes the grid again. Until then a reader takes the steady air.
	 */
	readonly texture: Texture;
	/** The box's near corner across the ground, in meters: x and z. */
	readonly origin: [number, number];
	/**
	 * The box's width across the ground, in meters, or zero on a device that keeps no grid. A
	 * reader that is given zero works out the air from `air` everywhere. That is the steady field
	 * which the grid's edge and the far field hold where a device keeps one.
	 */
	readonly size: number;
	/**
	 * The steady settings that a reader works out beyond the box. Give them to a material as the
	 * sampling function's five vectors, and give them again when `setBase`, `setSurges` or the air
	 * changes. The fourth holds the gust that the page sent last, and the fifth the long gusts,
	 * which a reader adds over the grid's air too.
	 */
	readonly air: WindReading;
	/**
	 * The steady air at a ground place, in meters a second, written into `out` as x and z. `place`
	 * holds x, z and the sketch time. A shader works out the same numbers from `air`, so a page can
	 * follow a surface that a shader moves by the steady field. It holds no push and no wake.
	 */
	steadyAt(place: ArrayLike<number>, out: { [index: number]: number }): void;
	/**
	 * The most that the air may do now at any place, written into `out`: its top speed in meters a
	 * second, then how fast it may change, in meters a second each second. It rises while a long
	 * gust comes and goes, and falls in the calm between two. A material that bends in the wind
	 * turns it into the most that its vertices move in a second and gives that to
	 * `material.setSwaySpeed`, so the far shadow maps draw again only when a shadow has moved far
	 * enough to see.
	 *
	 * @param spring The plant's own swing after a long gust, in hertz, or 0 for one that follows the
	 *   air alone.
	 * @param damping The share of the damping that would stop that swing at once.
	 * @param out The two numbers.
	 */
	pace(spring: number, damping: number, out: { [index: number]: number }): void;
}

/**
 * The long gusts that `setSurges` turns on.
 *
 * @category api/wind
 */
export interface WindSurges {
	/** How much a gust adds to the wind at its height, in meters a second. */
	strength: number;
	/**
	 * The time from one gust to the next, in seconds. Each gust starts at a random moment of its
	 * own slot of this length, so the calm between two gusts varies. The default is 13.
	 */
	every?: number;
	/** How long a gust holds its strength, in seconds, up to 30% more or less. The default is 4.5. */
	hold?: number;
	/**
	 * How far a gust's heading may turn from the wind's heading, in radians. The gusts turn to the
	 * two sides of the wind in turn, each by a random share of this from about a third to all of
	 * it, so each gust blows from a new direction. The default is 1.2, about 70 degrees.
	 */
	turn?: number;
}

/**
 * The wind that a page reads and drives.
 *
 * @category api/wind
 */
export interface Wind {
	/** The field that a plant, a flag or a smoke card samples. */
	readonly field: WindField;
	/** Sets the steady wind: its speed in meters a second and its heading in radians. */
	setBase(speed: number, heading: number): void;
	/**
	 * Sends a gust of `strength` from a ground place, whose wave then travels along the heading, so
	 * the air turns as it passes over the scene.
	 */
	gust(at: readonly [number, number], strength?: number): void;
	/** Pushes the air about a ground place, as a body moving through it does. */
	push(at: readonly [number, number], strength?: number): void;
	/**
	 * Turns the long gusts on, or off with `null`. A gust rises over about a second, blows hard
	 * along a heading of its own for a few seconds while its strength pulses, and falls back to the
	 * base wind; the next gust comes from another heading after a calm. A gust blows the same at
	 * every place, so the whole scene bends together. Its times and headings come from the air's
	 * seed and the sketch time, so a held frame at a given time always shows the same gust. A
	 * setting left out takes the value that the field was made with: the `air` option's, or the
	 * default.
	 */
	setSurges(surges: WindSurges | null): void;
	/**
	 * The air at a world place, in meters a second, written into `out`, from the analytic field that
	 * the solver pulls the air toward and the pushes and the gust it injects. The solved air itself
	 * is on the GPU, so a page's own motion follows the forces rather than the wakes.
	 *
	 * A page whose add-on module has loaded answers from its Rust form. Before that module loads, and
	 * in a test that reads the source from a file address, the TypeScript form answers the same
	 * numbers. A frame can use it for a level, such as a sound bed, and a test or a read outside a
	 * frame can use it too. A page that moves its own objects with the solved air asks `read`
	 * instead, whose work runs in a job worker.
	 */
	sample(x: number, y: number, z: number, out: [number, number, number]): [number, number, number];
	/**
	 * The feature's settings, as the preset and the frame-budget governor resolve them now: the step
	 * interval, the pressure steps and the grid. The object stays the same and its values change in
	 * place, so read it in a frame without allocating.
	 */
	readonly settings: Readonly<Record<string, FeatureValue>>;
	/**
	 * The field's budget, as the preset and the frame-budget governor leave it. The object stays the
	 * same, so read it in a frame without allocating.
	 */
	readonly budget: {
		/** The time in ms that the field may take in a frame at this preset. */
		readonly ms: number;
		/** The share of full quality that the governor gives the field, from its floor to 1. */
		readonly scale: number;
		/** The time in ms that the field may take in a frame now. */
		readonly allowedMs: number;
	};
	/**
	 * Asks a job worker for the air at each place in `points`, three numbers a place across the
	 * ground, and puts the velocities in `out`, three numbers a place. The answer lands before the
	 * next frame's update, so a page reads it in its next `onUpdate`. One call takes up to 5,400
	 * places; split a larger set across frames. Throws E2400 to E2402 for a call out of range.
	 */
	read(points: Float32Array, out: Float32Array): void;
	/**
	 * Places the box about the camera, runs the steps that the sketch time owes and sends the
	 * values to the GPU. Call once in each frame. For a camera under a parent, call it in
	 * `onLateUpdate`: in `onUpdate` the box follows such a camera one frame behind.
	 */
	update(): void;
	/** Removes the pass and its texture. */
	destroy(): void;
}

/** The presets in the order that a setting's row gives them. */
const PRESETS = ['low', 'medium', 'high', 'ultra'] as const;
/**
 * The time between field steps at each preset, in ms. Low keeps no grid of its own, so its value
 * steps only a grid that a page names, at the slowest rate of any row.
 */
const STEP_MS = [66, 33, 33, 16] as const;
/** The same on WebGL2, where a run costs far more. */
const STEP_MS_WEBGL2 = [66, 66, 66, 66] as const;
/**
 * The pressure iterations of one cycle at each preset. Low's value, like its step, serves only a
 * grid that a page names.
 */
const PRESSURE_ROW = [8, 16, 24, 40] as const;
/**
 * The grid's texels across each way at each preset. Low keeps no grid and reads the steady field,
 * so a phone pays nothing for the field. High and Ultra name the flat sizes that stand in for the
 * layered and volume grids until the solver builds them.
 */
const GRID_ROW = [0, 64, 128, 256] as const;
/** The field's own budget per frame at each preset, in ms, from M3-V14's figures. */
const BUDGET_MS = [0.5, 1.2, 4.9, 6.25] as const;
/** The least share of full quality that the governor gives the field, so it always keeps moving. */
const BUDGET_MIN = 0.25;
/**
 * The divisor that keeps the ground's share below one while the pressure count fills the whole
 * part of the same value. The grid multiplies the fraction by it to give the ground back, so the
 * two must agree.
 */
export const GROUND_PACK = 100;

/**
 * The most air that a held frame runs, in seconds. The first frame that a held page draws runs the
 * air of the whole hold, up to this much, so a held picture carries the air that the hold built.
 */
export const MAX_AIR_SECONDS = 10;
/**
 * The longest frame, in seconds, whose air a live frame always runs in full. A live frame runs at
 * most the cycles that a frame this long can owe at the field's step, and drops the rest. A device
 * that holds the preset check's target draws frames shorter than this, apart from a hitch, since
 * the check moves a device this far below its target straight to Low. Any longer frame, such as a
 * hitch or a slow frame of a page that chose its own preset, runs the same few cycles, so a frame
 * that a slow field makes longer does not owe more air for the next.
 */
export const LIVE_FRAME_SECONDS = 1 / 15;

/**
 * The most cycles that one live frame runs at a step of `stepSeconds`: every cycle that a frame of
 * `LIVE_FRAME_SECONDS` can owe, counting the part of a step that the frame before left over.
 */
export function liveCycles(stepSeconds: number): number {
	return Math.floor(LIVE_FRAME_SECONDS / stepSeconds + 1e-6) + 1;
}

/** How strong a gust is when the page names no strength. */
const GUST = 7;
/** The step of the time at which a gust was sent, in seconds. */
const SENT_STEP = 1 / 64;
/** How strong a push is when the page names no strength. */
const PUSH = 2.5;

/**
 * True when the device draws into a 16-bit float texture, which the grid needs. Every WebGPU path
 * does. A WebGL2 device keeps the grid only when the engine's own probe drew into `rgba16f` and read
 * the pixels back, which `hdr` reports. A device that advertises the extensions but fails that probe
 * keeps no grid, and its readers work the air out from the steady field instead, so a plant still
 * moves there.
 */
export function holdsField(capabilities: Pick<EngineCapabilities, 'tier' | 'hdr'>): boolean {
	return capabilities.tier !== 'webgl2' || capabilities.hdr;
}

/**
 * A long gust's setting as every reader holds it: rounded to half precision, and zero when it is
 * negative or not a number, so a bad value turns the gusts off rather than breaking the readers.
 */
function surgeSetting(value: number): number {
	return value > 0 ? roundToHalf(value) : 0;
}

/**
 * Makes the air in a scene: the field, the pass that fills it, and the calls that a page uses to
 * set the wind, send a gust and push the air.
 *
 * @category api/wind
 */
export function createWind(ctx: SketchContext, options: WindOptions): Wind {
	startWindMath();
	const { camera } = options;
	const box = options.box ?? 128;
	const air: FieldState = { ...defaultFieldState(), ...options.air };
	// The plants, the grass and the water read the settings from a half-float texture. The field
	// keeps the same rounded values, so the worker, the particles, `sample` and `steadyAt` keep step
	// with them for hours.
	for (const key of Object.keys(air) as (keyof FieldState)[]) air[key] = roundToHalf(air[key]);
	air.surgeEvery = surgeSetting(air.surgeEvery);
	air.surgeHold = surgeSetting(air.surgeHold);
	air.surgeTurn = surgeSetting(air.surgeTurn);
	/** The long gusts' timing as the page made the field, which a setting left out of a call takes. */
	const made = { every: air.surgeEvery, hold: air.surgeHold, turn: air.surgeTurn };
	const pushes = createPushRing();
	/** The base wind's speed and heading while they are rounded, so that a call makes no object. */
	const base = new Float64Array(2);
	/** True until the WebAssembly field has the current settings and ring. */
	let wasmDirty = true;

	// The preset gives the field's step interval, its pressure count and its grid. A page's own
	// grid wins over the preset's.
	const at = PRESETS.indexOf(ctx.quality.preset as (typeof PRESETS)[number]);
	const preset = at < 0 ? 1 : at;
	let stepSeconds =
		((ctx.engine.capabilities.tier === 'webgl2' ? STEP_MS_WEBGL2 : STEP_MS)[preset] ?? 33) / 1000;
	let pressureSteps: number = PRESSURE_ROW[preset] ?? 16;
	// A page that names a grid keeps it: it is the page's own, not the preset's.
	const fixedGrid = options.grid !== undefined;
	let grid = options.grid ?? GRID_ROW[preset] ?? 64;
	let gridDirty = false;
	let stopped = false;

	// The solver runs one fixed step per cycle, and the pass takes eight value vectors: the step and
	// the settings, the ring of pushes and gusts, and the box. A frame sets the runs that the sketch
	// time owes, so the air keeps the same pace whatever the frame rate, up to the most that a frame
	// runs.
	//
	// The air starts when a page makes the wind. A held page's first drawn frame runs the air from
	// then to the held time, up to ten seconds of it, so a held picture carries the air that the
	// hold built. Each frame reads
	// the sketch time from the engine's field, because a helper that answered it would box its
	// fraction on a call that the browser does not inline. The time that the air has run to sits in
	// a typed array, because a fraction written to a closure's variable makes a number object at each
	// write.
	const solved = new Float64Array([ctx.time.now]);
	const cycleSteps = (): number => pressureSteps + 2;
	const owedSteps = (): number => {
		// A held page steps its sketch many times and draws only the frames at the end, so the pass
		// of a step before them never runs. The time stays owed until a frame that draws, which runs
		// the air for the whole hold. A second drawn frame runs only the time since the first. A
		// replay draws only its last frames in the same way.
		if (!ctx.time.drawn) return 0;
		// The sketch time is a sum of frame times, so a frame that owes exactly one step can read a
		// hair under it.
		const owed = Math.floor((ctx.time.now - (solved[0] as number)) / stepSeconds + 1e-6);
		if (owed <= 0) return 0;
		// The engine steps the sketch itself in hold mode and in a replay, so their drawn frame runs
		// the air of the frames before it. A live frame runs at most the live cap's cycles. On a
		// device where a cycle takes longer than its step, each cycle a frame ran would make the next
		// frame longer and owe it more, until every frame ran the most that the clock allows.
		const most = ctx.engine.held
			? Math.max(1, Math.floor(MAX_AIR_SECONDS / stepSeconds + 1e-6))
			: liveCycles(stepSeconds);
		const cycles = Math.min(owed, most);
		// Air that a frame cannot run is dropped, not owed. Crediting only the cycles that ran would
		// leave a debt, and every later frame would pay it.
		solved[0] = owed > most ? ctx.time.now : (solved[0] as number) + cycles * stepSeconds;
		return cycles * cycleSteps();
	};

	const values = new Array<number>(32).fill(0);
	// The ring of pushes and the gust, in the order that the field's job worker reads it. A push
	// writes its own slot where the page sends it, so a frame copies nothing across the ring.
	const ringValues = new Float32Array(RING_SLOTS * SLOT_FLOATS);
	// The push's width and the sketch time reach the ask in this array, whose numbers it reads for
	// itself: a fraction passed as an argument becomes a number object where the browser does not
	// inline the call.
	const askNumbers = new Float64Array(ASK_NUMBERS);
	const place: number[] = [0, 0, 0];
	/**
	 * Reads where the camera stands in the world. A camera on a boat has a position that is relative
	 * to the boat. The world getter gives this frame's place in `onLateUpdate`, and the frame before's
	 * in `onUpdate`. So a camera with no parent, whose own position is the world's, gives that one.
	 */
	const readCamera = (): void => {
		if (camera.getParent()) camera.getWorldPosition(place);
		else camera.getPosition(place);
	};
	const write = (): void => {
		// The first vector holds the solver's step, then the air's settings.
		values[0] = stepSeconds;
		// The ring's slots keep the numbers that the page's pushes gave them.
		values[1] = air.speed;
		values[2] = air.heading;
		// A pass takes eight value vectors and every field of them already has a meaning, so the
		// cycle's pressure count rides in the ground setting's whole part and the ground's share in
		// its fraction. The grid splits the two before it uses them.
		values[3] = pressureSteps + air.ground / GROUND_PACK;
		values[4] = air.gustStrength;
		values[5] = air.gustRadius;
		values[6] = air.gustWave;
		values[7] = air.gustSpeed;
		values[8] = air.swirl;
		values[9] = air.swirlScale;
		values[10] = air.swirlDrift;
		values[11] = air.seed;
		readCamera();
		values[28] = (place[0] as number) - box / 2;
		values[29] = (place[2] as number) - box / 2;
		values[30] = box;
		values[31] = air.pushRadius;
	};

	// Writes the settings and ring into the module's state, once after a change.
	const syncWasm = (math: NonNullable<ReturnType<typeof windMath>>): void => {
		const s = math.state;
		s[0] = air.speed;
		s[1] = air.heading;
		s[2] = air.ground;
		s[3] = air.seed;
		s[4] = air.gustStrength;
		s[5] = air.gustRadius;
		s[6] = air.gustWave;
		s[7] = air.gustSpeed;
		s[8] = air.swirl;
		s[9] = air.swirlScale;
		s[10] = air.swirlDrift;
		s[11] = air.pushRadius;
		s[12] = 0;
		s[13] = air.surgeStrength;
		s[14] = air.surgeEvery;
		s[15] = air.surgeHold;
		s[16] = air.surgeTurn;
		for (let k = 0; k < RING_SLOTS; k++) {
			const slot = pushes.slots[k] as Push;
			const at = 17 + k * SLOT_FLOATS;
			s[at] = slot.x;
			s[at + 1] = slot.z;
			s[at + 2] = slot.strength;
			s[at + 3] = slot.born;
		}
		wasmDirty = false;
	};
	// Copies the solver's values from the module before a pass takes them.
	const copyValues = (source: Float64Array): void => {
		for (let k = 0; k < 32; k++) values[k] = source[k] as number;
	};

	// A device without float targets keeps no grid, so it costs no pass. A reader still samples a
	// texture, which holds the field's neutral black, but its box has no width, so every sample is
	// the steady field that `shaders/field.wgsl` works out. A box of no width asks for the same.
	const holds = box > 0 && holdsField(ctx.engine.capabilities);
	const black = new Uint8Array(4);
	const neutral = ctx.textures.fromData({
		width: 1,
		height: 1,
		depth: 1,
		data: black,
		remake: () => black,
	});
	type Pass = ReturnType<typeof ctx.render.addPass>;
	/** The texture of the grid that the readers sample now. */
	let gridTexture: Texture | undefined;
	/**
	 * The passes that live, by their grids' sizes. Beside the one that runs, a size that a preset
	 * change left stays, switched off, until every reader has had a frame to take the new texture.
	 */
	const grids: { readonly size: number; readonly pass: Pass; readonly texture: Texture }[] = [];

	// Makes the grid's pass at the setting's size, or keeps no grid. The pass keeps two states, so a
	// reader samples the one that the last run wrote. Two passes may live for a frame, and the graph
	// takes each name once, so the size is part of the names.
	const makePass = (): Pass | undefined => {
		gridTexture = undefined;
		if (!holds || grid <= 0) return undefined;
		const held = grids.find((one) => one.size === grid);
		if (held) {
			ctx.render.setPassEnabled(held.pass, true);
			gridTexture = held.texture;
			return held.pass;
		}
		const created = ctx.render.addPass({
			kind: 'compute',
			description: defineFeature({
				name: 'wind',
				frame: 'background',
				kind: 'compute',
				outputs: { [`wind-${grid}`]: { default: 'black' } },
			}),
			wgsl: gridShader,
			fallback: { wgsl: fallbackShader },
			format: 'rgba16float',
			size: [grid, grid],
			history: true,
			steps: cycleSteps(),
			values,
			name: `wind-field-${grid}`,
		});
		gridTexture = ctx.textures.fromPass(created);
		grids.push({ size: grid, pass: created, texture: gridTexture });
		return created;
	};
	let pass = makePass();

	const field: WindField = {
		get texture(): Texture {
			return gridTexture ?? neutral;
		},
		origin: [0, 0],
		get size(): number {
			return gridTexture ? box : 0;
		},
		air: createReading(air),
		steadyAt(place, out) {
			steadyVelocity(air, field.air.sent, place, out);
		},
		pace(spring, damping, out) {
			airPace(air, pushes.slots, ctx.time.now, spring, damping, out);
		},
	};

	// The feature's settings reach the solver here. A change of grid needs a pass of another size,
	// made between frames so a preview of the change never shows a half-made pass: by the next
	// update, or once the frame ends where no update runs, as in the frames that build a heavier
	// preset's shaders during the load.
	const applySettings = (own: Readonly<Record<string, FeatureValue>>): void => {
		stepSeconds = (own.windStepMs as number) / 1000;
		pressureSteps = own.windPressureSteps as number;
		const next = fixedGrid ? grid : (own.windGrid as number);
		if (next !== grid) {
			grid = next;
			gridDirty = true;
			queueMicrotask(() => {
				if (gridDirty && !stopped) rebuild();
			});
		}
	};
	const describe = (): ReturnType<typeof defineFeature> =>
		defineFeature({
			name: 'wind',
			gpu: pass ? { passes: [pass] } : undefined,
			settings: {
				windStepMs: {
					presets: STEP_MS,
					webgl2: STEP_MS_WEBGL2,
					// Every row steps the air, so a cycle always has a step and a pressure solve.
					values: { min: 1, max: 133, whole: true },
					governor: 'double',
				},
				windPressureSteps: {
					presets: PRESSURE_ROW,
					values: { min: 1, max: 80, whole: true },
					governor: 'scale',
				},
				windGrid: {
					// A new size needs a new pass, so a preset change alone moves this row.
					presets: GRID_ROW,
					values: GRID_ROW,
					governor: 'none',
				},
			},
			budget: { presets: BUDGET_MS, min: BUDGET_MIN },
			memory: () => grids.reduce((sum, { size }) => sum + size * size * 2 * 8, 0),
			quality: (_preset, _settings, own) => applySettings(own.settings),
		});
	const host = new FeatureHost({
		quality: ctx.quality,
		tier: ctx.engine.capabilities.tier,
		page: ctx.page,
		namespace: NAMESPACE,
	});
	let feature = host.add(describe());

	// A preset that changes the grid makes the pass again at the new size. The state starts empty, and
	// its first cycle takes the analytic field whole. The new grid owes that cycle at once, so no
	// frame shows still air.
	//
	// The readers sample the old texture until they read `field.texture` again, which they do once in
	// each frame. The old pass therefore stays, switched off, until the next update. So no frame draws
	// with a removed texture, whether a reader comes before or after the wind in the frame, and also
	// where frames without an update follow a change that the engine's calibration makes.
	//
	// A page may have as many passes (E1220) or views (E1501) as the engine takes. The old pass then
	// has to go first. The field shows no grid until the next update, which removes the old pass and
	// makes the new one. So each reader takes the steady air for a frame, and none draws with a
	// removed texture. A page that had no grid before the change has no old pass to give up; the
	// field keeps the steady air until a later preset change makes the grid again, and no frame
	// throws out of the calibration.
	const rebuild = (): void => {
		gridDirty = false;
		if (pass) ctx.render.setPassEnabled(pass, false);
		pass = undefined;
		try {
			pass = makePass();
		} catch (error) {
			const { code } = error as { code?: string };
			if (code !== 'E1220' && code !== 'E1501') throw error;
			// An old pass that is switched off leaves its place free by the next update, so try then.
			gridDirty = grids.length > 0;
		}
		solved[0] = ctx.time.now - stepSeconds;
		host.remove('wind');
		feature = host.add(describe());
		feature.refresh();
	};

	/** Removes the passes that no reader samples any more. */
	const removeLeft = (): void => {
		for (let k = grids.length - 1; k >= 0; k--) {
			const { pass: left } = grids[k] as (typeof grids)[number];
			if (left === pass) continue;
			ctx.render.removePass(left);
			grids.splice(k, 1);
		}
	};

	// The box follows the camera and the pushes fade, so the values go up in every frame.
	const apply = (): void => {
		if (grids.length > (pass ? 1 : 0)) {
			removeLeft();
			// The page's figures count the memory of every pass that lives.
			feature.refresh();
		}
		if (gridDirty) rebuild();
		const math = windMath();
		if (math) {
			if (wasmDirty) syncWasm(math);
			readCamera();
			const { input } = math;
			input[0] = stepSeconds;
			input[1] = pressureSteps;
			input[2] = place[0] as number;
			input[3] = place[2] as number;
			input[4] = box;
			input[5] = air.pushRadius;
			input[6] = ctx.time.now;
			input[7] = solved[0] as number;
			const steps = math.update(ctx.time.drawn ? 1 : 0, ctx.engine.held ? 1 : 0);
			copyValues(math.values);
			solved[0] = math.solved[0] as number;
			if (pass) {
				ctx.render.setPassSteps(pass, steps);
				ctx.render.setPassUniforms(pass, values);
			}
			field.origin[0] = values[28] as number;
			field.origin[1] = values[29] as number;
			return;
		}
		write();
		if (pass) {
			ctx.render.setPassSteps(pass, owedSteps());
			ctx.render.setPassUniforms(pass, values);
		}
		field.origin[0] = values[28] as number;
		field.origin[1] = values[29] as number;
	};
	apply();

	const sample = (
		x: number,
		y: number,
		z: number,
		out: [number, number, number],
	): [number, number, number] => {
		const math = windMath();
		if (math) {
			if (wasmDirty) syncWasm(math);
			const { input } = math;
			input[0] = x;
			input[1] = y;
			input[2] = z;
			input[3] = ctx.time.now;
			math.sample(out);
			return out;
		}
		return analyticVelocity(air, pushes.slots, x, y, z, ctx.time.now, out);
	};

	const probes = new WindProbes();

	// A push takes the next of the three push slots, and a gust takes the slot after them, so a
	// page's pushes never push its gust out. A gust travels from where it was sent, and a push
	// stays there. The frame writes the slot's numbers here rather than passing them into a call,
	// where the browser would box each fraction; they go into the pass's values and into the ring
	// that a job worker reads, so a push copies no slot.
	const turn = (at: readonly [number, number], strength: number, gust: boolean): void => {
		const born = ctx.time.now;
		const index = pushes.take(gust);
		const x = at[0];
		const z = at[1];
		const push = pushes.slots[index] as Push;
		push.x = x;
		push.z = z;
		push.strength = strength;
		push.born = born;
		const slot = index * SLOT_FLOATS;
		ringValues[slot] = x;
		ringValues[slot + 1] = z;
		ringValues[slot + 2] = strength;
		ringValues[slot + 3] = born;
		// The ring follows the pass's first twelve numbers, which are the step and the air's
		// settings.
		const into = 12 + slot;
		wasmDirty = true;
		values[into] = x;
		values[into + 1] = z;
		values[into + 2] = strength;
		values[into + 3] = born;
		// The steady field carries the sent gust too, so a reader that works the air out with no grid
		// sees it travel from where it was sent.
		if (gust) {
			const sent = field.air.sent;
			sent[0] = roundToHalf(x);
			sent[1] = roundToHalf(z);
			sent[2] = roundToHalf(strength);
			// The time goes down to a step that two half floats hold exactly, so no reader's gust starts
			// after the frame that sends it.
			sent[3] = Math.floor(born / SENT_STEP) * SENT_STEP;
		}
	};

	// The handle keeps its budget current, and its figures carry the full time that the preset
	// gave, so the page reads both without asking the engine again.
	const budget = {
		get ms() {
			return feature.stats.budgetMs ?? 0;
		},
		get scale() {
			return feature.budgetScale;
		},
		get allowedMs() {
			return feature.stats.allowedMs ?? 0;
		},
	};

	return {
		field,
		get settings() {
			return feature.settings;
		},
		budget,
		setBase(speed, heading) {
			base[0] = speed;
			base[1] = heading;
			roundHalves(base);
			air.speed = base[0] as number;
			air.heading = base[1] as number;
			wasmDirty = true;
			writeReading(air, field.air);
		},
		setSurges(surges) {
			air.surgeStrength = surgeSetting(surges?.strength ?? 0);
			air.surgeEvery = surgeSetting(surges?.every ?? made.every);
			air.surgeHold = surgeSetting(surges?.hold ?? made.hold);
			air.surgeTurn = surgeSetting(surges?.turn ?? made.turn);
			wasmDirty = true;
			writeReading(air, field.air);
		},
		gust(at, strength = GUST) {
			turn(at, strength, true);
		},
		push(at, strength = PUSH) {
			turn(at, strength, false);
		},
		sample,
		read(points, out) {
			askNumbers[ASK_PUSH_RADIUS] = air.pushRadius;
			askNumbers[ASK_TIME] = ctx.time.now;
			probes.ask(points, out, field.air, ringValues, askNumbers);
		},
		update: apply,
		destroy() {
			stopped = true;
			probes.stop();
			host.destroy();
			for (const one of grids) ctx.render.removePass(one.pass);
			neutral.destroy();
		},
	};
}
