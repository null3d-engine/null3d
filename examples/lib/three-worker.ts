// The three.js half of every comparison, as it runs in its one worker with an OffscreenCanvas. A
// comparison's three.ts builds its scene and calls `runThreeWorker`, which does the rest:
//
// - It starts WebGPURenderer from `three/webgpu` on the backend of the page's GPU path: WebGPU, or
//   WebGL 2 through `forceWebGL`. It asks for the high-performance GPU and 4x MSAA. On WebGPU it
//   draws through the drawing pipeline that the page names: the standard one, the meshlet
//   pipeline, or the meshlet pipeline with the visibility buffer.
// - It draws each effect with three.js's own technique for the look that the scene describes: the
//   render pipeline runs the GTAO node, the bloom node, the output transform and the 3D LUT node.
//   The environment is three.js's RoomEnvironment or its sky through PMREMGenerator. Height fog
//   has no class in three.js, so the worker gives the scene the formula of null3D's fog as a fog
//   node. A comparison that sets a lens grade gets a node on the linear color before the bloom, as
//   null3D's custom effects run.
// - Each frame runs the simulation steps that fell due, as null3D's fixed steps do, poses the
//   scene and draws it, and records the frame's interval and CPU time in rings that allocate
//   nothing. The page asks for measurements and, while its stats panel is open, for the figures
//   that the panel shows, which three.js's `renderer.info` counts.

import type * as ThreeModule from 'three/webgpu';
import { FixedClock, type GradeTable, type Hex, type ThreePipeline } from './compare-scene';
import type { LensSettings } from './lens';
import { makeLensNode } from './lens-three';
import type { FromThree, ThreeFigures, ThreeStart, ToThree } from './three-protocol';

/** The three.js version that the comparisons pin. */
export const THREE_VERSION = '0.187.0';

/** The build of three.js that a scene's objects come from. */
export type Three = typeof ThreeModule;

/** The settings of three.js's `Sky`, which null3D's generated sky takes by the same names. */
export interface ThreeSky {
	sunPosition: readonly [number, number, number];
	turbidity: number;
	rayleigh: number;
	mieCoefficient: number;
	mieDirectionalG: number;
	/** The clouds, three.js's defaults where left out. */
	cloudCoverage?: number;
	cloudDensity?: number;
	cloudElevation?: number;
	/** The size of the clouds' pattern, three.js's default when left out. */
	cloudScale?: number;
	/**
	 * The factor of the sky's color where it shows behind the scene, 1 when left out. Its light on
	 * the scene stays whole, and the look's `environmentIntensity` scales that.
	 */
	shown?: number;
}

/** A sun: a directional light whose shadows fall in cascades over the camera's view. */
export interface ThreeSun {
	/** The direction that the light travels. */
	direction: readonly [number, number, number];
	color: Hex;
	intensity: number;
	cascades: number;
	/** Meters from the camera that the cascades cover. */
	distance: number;
	mapSize: number;
}

/** The look that the worker draws around a scene, from the scene's shared description. */
export interface ThreeLook {
	exposure: number;
	environmentIntensity: number;
	/**
	 * The background and the environment light: three.js's `RoomEnvironment` by default, or its
	 * `SkyMesh` as the background with the sky's light through PMREMGenerator.
	 */
	sky?: ThreeSky;
	/** A sun with cascaded shadows through three.js's CSM shadow node. */
	sun?: ThreeSun;
	/**
	 * Height fog. It also scatters a light toward the camera, as null3D's fog does: brightest
	 * toward the light, by an amount and a power.
	 */
	fog: {
		color: Hex;
		density: number;
		height: number;
		heightFalloff: number;
		/** How much of the sun's light the fog scatters toward the camera, and how tightly. */
		sunGlow?: number;
		sunGlowExponent?: number;
		/**
		 * The glow toward a light that is not the look's sun, such as a moon that the scene casts
		 * itself: its direction of travel, and its linear color times its intensity.
		 */
		glow?: {
			amount: number;
			exponent: number;
			direction: readonly [number, number, number];
			color: readonly [number, number, number];
		};
	};
	/** UnrealBloomPass's settings, which the bloom node takes as its port does. */
	bloom: { threshold: number; strength: number; radius: number };
	/** Ambient occlusion's search radius in meters, and its targets' share of the render size. */
	ao: { radius: number; scale: number };
	grade: GradeTable;
	/**
	 * A lens grade on the linear color, before bloom and tone mapping, as null3D's custom effects run.
	 * Absent leaves the frame ungraded by it.
	 */
	lens?: LensSettings;
}

/** A built scene, ready to step and draw. */
export interface ThreeSceneBuild {
	scene: ThreeModule.Scene;
	camera: ThreeModule.PerspectiveCamera;
	look: ThreeLook;
	/** Shows `count` of the scene, in the scene's own unit. */
	setCount(count: number): void;
	/** Runs one simulation step. */
	step(): void;
	/** Writes every moving object and the camera for simulation time `seconds`. Allocates nothing. */
	pose(seconds: number): void;
}

/** What a scene's build gets. */
export interface ThreeBuildContext {
	three: Three;
	options: ThreeStart;
	/** The texture anisotropy that the renderer offers, at most 8, as null3D's preset caps it. */
	anisotropy: number;
	/** The renderer, for scenes that set up its lighting or shadows. */
	renderer: ThreeModule.WebGPURenderer;
}

export type ThreeBuilder = (
	context: ThreeBuildContext,
) => ThreeSceneBuild | Promise<ThreeSceneBuild>;

/** Samples per pixel: what `antialias: true` gives a canvas, and what null3D's MSAA draws. */
const MSAA_SAMPLES = 4;
/**
 * The bloom node spreads a third of UnrealBloomPass's light at the same strength, with the same
 * spread (the port skill's bloom mapping), so it takes this many times the strength.
 */
const BLOOM_NODE_STRENGTH = 3;
/** Frames that the rings keep: over 30 seconds at 240 frames per second. */
const RING = 8192;
/** How often the page gets the frame rate, and the panel's figures while it is open. */
const REPORT_MS = 250;
/** The window of frames that each report means over. */
const WINDOW_MS = 500;
/** Frames that a live run draws at its start, so that every GPU program its frames use is built. */
const WARM_FRAMES = 2;
/** The longest that a live run's start waits for the GPU to finish its first frames. */
const WARM_LIMIT_MS = 60_000;
/** How often the fence wait asks again whether the GPU has finished the submitted work. */
const FENCE_POLL_MS = 16;
/**
 * The meshlet pipelines' settings. Occlusion culling stays on, as null3D culls by occlusion at its
 * fixed preset. No copy drops out for its size on the screen. A threshold of no error keeps every
 * mesh at its full detail, since the null3D half draws the comparison's meshes whole.
 */
const MESHLET_SETTINGS = {
	occlusionCulling: true,
	minScreenRadius: 0,
	coarseScreenRadius: 0,
	lodThreshold: 0,
	shadowLodThreshold: 0,
} as const;

/** The renderer as the page names it: the backend, and the drawing pipeline where it is not the standard one. */
function rendererName(options: ThreeStart): string {
	if (options.gpu === 'webgl2') return 'WebGPURenderer, WebGL 2';
	const pipelines: Record<ThreePipeline, string> = {
		standard: '',
		meshlets: ', meshlets',
		visibility: ', visibility buffer',
	};
	return `WebGPURenderer, WebGPU${pipelines[options.pipeline]}`;
}

/**
 * Makes sky objects with the look's settings: the background, with the sun's disc, or the sky
 * that lights the scene, without it.
 */
async function skyMaker(sky: ThreeSky): Promise<(background: boolean) => ThreeModule.Object3D> {
	const [sx, sy, sz] = sky.sunPosition;
	const given = {
		turbidity: sky.turbidity,
		rayleigh: sky.rayleigh,
		mieCoefficient: sky.mieCoefficient,
		mieDirectionalG: sky.mieDirectionalG,
		cloudCoverage: sky.cloudCoverage,
		cloudDensity: sky.cloudDensity,
		cloudElevation: sky.cloudElevation,
		cloudScale: sky.cloudScale ?? 0.0002,
	};
	const settings = Object.entries(given).filter(
		(entry): entry is [keyof typeof given, number] => entry[1] !== undefined,
	);
	const shown = sky.shown ?? 1;
	const { SkyMesh } = await import('three/addons/objects/SkyMesh.js');
	return (background) => {
		const mesh = new SkyMesh();
		mesh.scale.setScalar(10_000);
		const uniforms = mesh as unknown as Record<keyof typeof given, { value: number }>;
		for (const [name, value] of settings) uniforms[name].value = value;
		mesh.sunPosition.value.set(sx, sy, sz);
		mesh.showSunDisc.value = background ? 1 : 0;
		if (background && shown !== 1) {
			const material = mesh.material as unknown as { colorNode: { mul(k: number): unknown } };
			material.colorNode = material.colorNode.mul(shown) as typeof material.colorNode;
		}
		return mesh;
	};
}

type Renderer = ThreeModule.WebGPURenderer;

/** A drawing pipeline that counts what it draws itself, since its indirect draws skip `info`. */
interface CountingPipeline {
	readonly info: { clusters: number; triangles: number };
}

/** The part of WebGPURenderer's backend that draws one render object, and its stored data. */
interface IndirectBackend {
	draw(
		renderObject: { object: ThreeModule.Object3D; pipeline: object; getIndirect(): unknown },
		info: unknown,
	): void;
	get(key: object): { error?: boolean };
}

/** The parts of WebGPURenderer's backend that can tell when the GPU has finished its work. */
interface FinishingBackend {
	device?: { queue: { onSubmittedWorkDone(): Promise<unknown> } };
	gl?: WebGL2RenderingContext;
}

/** The parts of a WebGL 2 context that the fence wait uses. */
export interface FenceContext {
	fenceSync(condition: number, flags: number): object | null;
	clientWaitSync(sync: object, flags: number, timeout: number): number;
	deleteSync(sync: object | null): void;
	flush(): void;
	readonly SYNC_GPU_COMMANDS_COMPLETE: number;
	readonly TIMEOUT_EXPIRED: number;
}

/**
 * Waits until a WebGL 2 fence signals, or the limit passes. The poll stops at the limit, so a fence
 * that never signals leaves no timer alive after the wait.
 */
export async function waitForFence(gl: FenceContext, limitMs: number): Promise<void> {
	const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
	if (!sync) return;
	gl.flush();
	const deadline = performance.now() + limitMs;
	try {
		while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) {
			const left = deadline - performance.now();
			if (left <= 0) return;
			await new Promise((resolve) => setTimeout(resolve, Math.min(FENCE_POLL_MS, left)));
		}
	} finally {
		gl.deleteSync(sync);
	}
}

/**
 * Draws a live run's first frames, then waits for the GPU to finish them. The wait starts after
 * the frames, so it covers the work that they submitted.
 */
export async function warmUpFrames(draw: () => void, finished: () => Promise<void>): Promise<void> {
	for (let i = 0; i < WARM_FRAMES; i++) draw();
	await finished();
}

/** Resolves once the work does or the limit passes, whichever comes first; clears the limit's timer. */
function untilLimit(work: Promise<unknown>, limitMs: number): Promise<void> {
	let limit: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<void>((resolve) => {
		limit = setTimeout(resolve, limitMs);
	});
	return Promise.race([work.then(() => {}), timeout]).finally(() => clearTimeout(limit));
}

/**
 * Waits until the GPU has finished the work submitted so far: WebGPU's queue, or a WebGL 2 fence.
 * A driver compiles each GPU program at its first use inside that work, which takes seconds while
 * its program cache is cold. Either path ends at the limit. A backend with neither fails the
 * start, so a three.js upgrade that moves them cannot disable the wait without a word.
 */
export async function gpuFinished(
	renderer: { readonly backend: unknown },
	limitMs: number,
): Promise<void> {
	const { device, gl } = renderer.backend as FinishingBackend;
	if (device) {
		await untilLimit(device.queue.onSubmittedWorkDone(), limitMs);
		return;
	}
	if (!gl)
		throw new Error(
			'three.js names neither a GPU queue nor a WebGL 2 context, so it cannot wait for its first frames.',
		);
	await waitForFence(gl, limitMs);
}

/** Times the GPU's work of the frames that it samples, after each frame's render calls. */
interface GpuTimer {
	after(): void;
}

/** Draws one frame with the effects, and follows the canvas's size. */
interface Drawer {
	render(): void;
	setSize(width: number, height: number, pixelRatio: number): void;
	/** Moves a time-dependent effect to the frame's simulation time, for a repeatable held frame. */
	setTime?(seconds: number): void;
}

/** Frame records in rings: time, interval, CPU time, the scene's code and the render calls. */
class FrameRings {
	readonly time = new Float64Array(RING);
	readonly interval = new Float64Array(RING);
	readonly busy = new Float64Array(RING);
	readonly code = new Float64Array(RING);
	readonly render = new Float64Array(RING);
	readonly gpuTime = new Float64Array(RING);
	readonly gpu = new Float64Array(RING);
	next = 0;
	size = 0;
	gpuNext = 0;
	gpuSize = 0;

	add(time: number, interval: number, busy: number, code: number, render: number): void {
		const i = this.next;
		this.time[i] = time;
		this.interval[i] = interval;
		this.busy[i] = busy;
		this.code[i] = code;
		this.render[i] = render;
		this.next = (i + 1) % RING;
		if (this.size < RING) this.size++;
	}

	addGpu(time: number, ms: number): void {
		this.gpuTime[this.gpuNext] = time;
		this.gpu[this.gpuNext] = ms;
		this.gpuNext = (this.gpuNext + 1) % RING;
		if (this.gpuSize < RING) this.gpuSize++;
	}

	/** Means of the frames since `since`: frames, frames per second, and the CPU times. */
	window(since: number, out: Float64Array): void {
		let frames = 0;
		let interval = 0;
		let busy = 0;
		let code = 0;
		let render = 0;
		for (let k = 1; k <= this.size; k++) {
			const i = (this.next - k + RING) % RING;
			if ((this.time[i] as number) < since) break;
			frames++;
			interval += this.interval[i] as number;
			busy += this.busy[i] as number;
			code += this.code[i] as number;
			render += this.render[i] as number;
		}
		let gpu = 0;
		let gpuFrames = 0;
		for (let k = 1; k <= this.gpuSize; k++) {
			const i = (this.gpuNext - k + RING) % RING;
			if ((this.gpuTime[i] as number) < since - WINDOW_MS) break;
			gpu += this.gpu[i] as number;
			gpuFrames++;
		}
		out[0] = frames;
		out[1] = interval > 0 ? (frames * 1000) / interval : 0;
		out[2] = frames > 0 ? busy / frames : 0;
		out[3] = frames > 0 ? code / frames : 0;
		out[4] = frames > 0 ? render / frames : 0;
		out[5] = gpuFrames > 0 ? gpu / gpuFrames : -1;
	}
}

/**
 * Frames whose render calls drew anything, and the time of the last one. While three.js cannot draw
 * the scene, such as while it builds its shaders, its render calls return at once and draw nothing.
 * Such frames are not frames of the scene, and a frame rate of them would look like the display's.
 */
export class DrawnFrames {
	count = 0;
	private last = -Infinity;

	/** Notes a frame that ended at `time` with `drawCalls` draws. */
	note(drawCalls: number, time: number): void {
		if (drawCalls <= 0) return;
		this.count++;
		this.last = time;
	}

	/** True when a frame drew at `time` or later. */
	since(time: number): boolean {
		return this.last >= time;
	}
}

/**
 * A measurement's figures from the frame rings' means, or no frames and a frame rate of 0 when no
 * frame of the measurement drew.
 */
export function measuredFigures(means: Float64Array, drew: boolean) {
	const frames = drew ? (means[0] as number) : 0;
	return {
		frames,
		fps: drew ? (means[1] as number) : 0,
		cpuMs: frames ? (means[2] as number) : null,
		codeMs: frames ? (means[3] as number) : null,
		renderMs: frames ? (means[4] as number) : null,
	};
}

class ThreeRuntime {
	private renderer: Renderer | null = null;
	private build: ThreeSceneBuild | null = null;
	private drawer: Drawer | null = null;
	private readonly clock = new FixedClock();
	private readonly rings = new FrameRings();
	private readonly means = new Float64Array(6);
	private lastTime = -1;
	private sampling = false;
	private reportTimer: ReturnType<typeof setInterval> | null = null;
	/** Instances drawn in the frame, from three.js's own count of each draw. */
	private objects = 0;
	private readonly drawn = new DrawnFrames();
	private gpuTimer: GpuTimer | null = null;
	/** The meshlet pipeline that draws the scene, whose indirect draws `info` does not count. */
	private meshlets: CountingPipeline | null = null;

	constructor(
		private readonly canvas: OffscreenCanvas,
		private readonly options: ThreeStart,
		private readonly post: (message: FromThree, transfer?: Transferable[]) => void,
		private readonly builder: ThreeBuilder,
	) {}

	async start(): Promise<void> {
		const { options } = this;
		const three = await import('three/webgpu');
		const renderer = await this.makeRenderer(three);
		this.renderer = renderer;
		renderer.setPixelRatio(options.pixelRatio);
		renderer.setSize(options.width, options.height, false);
		renderer.outputColorSpace = three.SRGBColorSpace;
		renderer.shadowMap.enabled = options.effects.shadows;
		renderer.shadowMap.type = three.PCFShadowMap;
		const anisotropy = Math.min(8, renderer.getMaxAnisotropy());
		const build = await this.builder({ three, options, anisotropy, renderer });
		this.build = build;
		const { look, scene, camera } = build;
		renderer.toneMapping = three.AgXToneMapping;
		renderer.toneMappingExposure = look.exposure;
		camera.aspect = options.width / options.height;
		camera.updateProjectionMatrix();
		await this.addEnvironment(three, scene, look);
		if (look.sun) await this.addSun(three, scene, look.sun);
		if (options.effects.fog) await this.addFog(three, scene, look);
		// Post-processing draws count too, so the counts reset once a frame, not once a draw.
		renderer.info.autoReset = false;
		const info = renderer.info;
		const update = info.update.bind(info);
		info.update = (object, count, instanceCount) => {
			this.objects += instanceCount > 0 ? instanceCount : 1;
			update(object, count, instanceCount);
		};
		// The backend leaves indirect draws out of the counts, and the meshlet pipelines draw only
		// through them: each one that draws counts as a draw call here, and the pipeline counts the
		// triangles itself.
		if (this.meshlets) {
			const backend = renderer.backend as unknown as IndirectBackend;
			const draw = backend.draw.bind(backend);
			backend.draw = (renderObject, drawInfo) => {
				draw(renderObject, drawInfo);
				if (
					renderObject.getIndirect() !== null &&
					backend.get(renderObject.pipeline).error !== true
				)
					update(renderObject.object, 0, 0);
			};
		}
		this.drawer = await makeDrawer(three, renderer, build, options);
		const skipped = this.clock.skipTo(options.hold ?? 0);
		for (let i = 0; i < skipped; i++) build.step();
		build.pose(this.clock.time);
		this.drawer.setTime?.(this.clock.time);
		// Build every GPU program before the first frame, so none builds during a measurement. A
		// meshlet pipeline builds its meshlets here too.
		await renderer.compileAsync(scene, camera);
		// compileAsync leaves out the programs of the passes that a frame adds, and the driver builds
		// each program on the GPU at its first use. A live run draws its first frames and waits for
		// the GPU to finish them before it reports its start, so the page measures frames that flow.
		if (options.hold === null) await this.warmUp(renderer);
		this.gpuTimer = options.gpuTimer ? this.makeGpuTimer(renderer) : null;
		this.post({
			type: 'started',
			renderer: rendererName(options),
			version: `three.js ${THREE_VERSION}`,
			gpuTimer: this.gpuTimer !== null,
		});
		if (options.hold !== null) {
			await this.hold(three, renderer);
			return;
		}
		this.reportTimer = setInterval(() => this.report(), REPORT_MS);
		renderer.setAnimationLoop(this.onFrame);
	}

	/**
	 * WebGPURenderer on the page's GPU path, with the drawing pipeline that the page names. The
	 * page measures one path, so a renderer that falls back to the other path is an error.
	 */
	private async makeRenderer(three: Three): Promise<Renderer> {
		const { canvas, options } = this;
		const webgpu = options.gpu === 'webgpu';
		const pipeline = webgpu ? options.pipeline : 'standard';
		// The meshlet pipeline sizes its culling buffers up to the largest storage binding, so a
		// meshlet run asks for the adapter's own limits.
		const adapter =
			pipeline === 'standard'
				? null
				: await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
		const renderer = new three.WebGPURenderer({
			canvas: canvas as unknown as HTMLCanvasElement,
			antialias: true,
			powerPreference: 'high-performance',
			forceWebGL: !webgpu,
			trackTimestamp: options.gpuTimer,
			...(adapter && {
				requiredLimits: {
					maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
					maxBufferSize: adapter.limits.maxBufferSize,
				},
			}),
		});
		await renderer.init();
		const onWebGPU = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
		if (webgpu && !onWebGPU)
			throw new Error('three.js could not start WebGPU here. Add ?gpu=webgl2 to the address.');
		// A program that fails to build draws nothing, and so does a pipeline that the GPU refuses.
		// The page hears why, and the console still does.
		renderer.debug.onShaderError = (gl: WebGL2RenderingContext, program: WebGLProgram) => {
			const message = `three.js could not link a shader program (WebGL error ${gl.getError()}): ${
				gl.getProgramInfoLog(program)?.trim() || 'the driver gave no log'
			}`;
			console.error(message);
			this.post({ type: 'failure', message });
		};
		// The backend reports an uncaptured GPU error as an object of its API, type and message,
		// though the type declarations give the hook a string.
		renderer.onError = ((error: { api: string; type: string; message?: string }) => {
			const message = `three.js met a ${error.api} ${error.type} error${error.message ? `: ${error.message}` : ''}`;
			console.error(message);
			this.post({ type: 'failure', message });
		}) as unknown as Renderer['onError'];
		if (pipeline !== 'standard') {
			const drawing =
				pipeline === 'meshlets'
					? new (
							await import('three/addons/pipelines/MeshletDrawingPipeline.js')
						).MeshletDrawingPipeline(MESHLET_SETTINGS)
					: new (
							await import('three/addons/pipelines/VisibilityBufferDrawingPipeline.js')
						).VisibilityBufferDrawingPipeline(MESHLET_SETTINGS);
			renderer.drawingPipeline = drawing;
			this.meshlets = drawing;
		}
		return renderer;
	}

	/**
	 * The environment, prefiltered by PMREMGenerator: the room, or the sky. A sky is the background
	 * too, as three.js's sky examples draw it with `SkyMesh`. The sky's light leaves out the sun's
	 * disc, whose light the sun gives.
	 */
	private async addEnvironment(three: Three, scene: ThreeModule.Scene, look: ThreeLook) {
		const renderer = this.renderer as Renderer;
		const pmrem = new three.PMREMGenerator(renderer);
		if (look.sky) {
			const makeSky = await skyMaker(look.sky);
			scene.add(makeSky(true));
			const lightScene = new three.Scene();
			lightScene.add(makeSky(false));
			scene.environment = pmrem.fromScene(lightScene).texture;
		} else {
			const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');
			scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
		}
		scene.environmentIntensity = look.environmentIntensity;
		pmrem.dispose();
	}

	/** The sun, and its cascaded shadows through the CSM shadow node, as three.js's examples cast them. */
	private async addSun(three: Three, scene: ThreeModule.Scene, sun: ThreeSun): Promise<void> {
		const direction = new three.Vector3(...sun.direction).normalize();
		const light = new three.DirectionalLight(sun.color, sun.intensity);
		light.position.copy(direction).multiplyScalar(-100);
		light.target.position.set(0, 0, 0);
		scene.add(light, light.target);
		if (!this.options.effects.shadows) return;
		light.castShadow = true;
		light.shadow.mapSize.set(sun.mapSize, sun.mapSize);
		light.shadow.bias = -0.0003;
		light.shadow.normalBias = 0.03;
		const { CSMShadowNode } = await import('three/addons/csm/CSMShadowNode.js');
		light.shadow.shadowNode = new CSMShadowNode(light, {
			cascades: sun.cascades,
			maxFar: sun.distance,
			mode: 'practical',
			lightMargin: 120,
		});
	}

	/**
	 * Height fog with null3D's formula: exponential with the distance, at a density that thins by
	 * the fog's falloff with height. The factor sums the density along the line of sight, so a view
	 * down into the haze sees more of it than a view across.
	 */
	private async addFog(three: Three, scene: ThreeModule.Scene, look: ThreeLook) {
		const { color, density, height, heightFalloff } = look.fog;
		// The glow toward the sun, or the look's other light, as null3D's fog adds it: the light
		// times the glow, falling away from the light's direction by a power.
		const own = look.fog.glow;
		const glow = own?.amount ?? (look.sun ? (look.fog.sunGlow ?? 0) : 0);
		const glowPower = own?.exponent ?? look.fog.sunGlowExponent ?? 8;
		const toSun = new three.Vector3(...(own?.direction ?? look.sun?.direction ?? [0, -1, 0]))
			.normalize()
			.negate();
		const sunLight = own
			? new three.Color(...own.color)
			: new three.Color(look.sun?.color ?? '#ffffff').multiplyScalar(look.sun?.intensity ?? 0);
		const tsl = await import('three/tsl');
		const ray = tsl.positionWorld.sub(tsl.cameraPosition);
		const climb = ray.y.mul(heightFalloff);
		const ratio = tsl.select(
			climb.abs().lessThan(0.01),
			climb.mul(climb.div(6).sub(0.5)).add(1),
			tsl
				.float(1)
				.sub(tsl.exp(tsl.min(climb.negate(), 40)))
				.div(climb),
		);
		const atCamera = tsl.exp(tsl.cameraPosition.y.sub(height).mul(-heightFalloff));
		const path = ray.length().mul(atCamera).mul(ratio);
		const factor = tsl.float(1).sub(tsl.exp(path.mul(-density)));
		const facing = tsl.max(tsl.dot(ray.normalize(), tsl.vec3(toSun.x, toSun.y, toSun.z)), 0);
		const shine = tsl.pow(facing, glowPower).mul(glow);
		const base = new three.Color(color);
		const tint = tsl
			.vec3(base.r, base.g, base.b)
			.add(tsl.vec3(sunLight.r, sunLight.g, sunLight.b).mul(shine));
		scene.fogNode = tsl.fog(tint, factor);
	}

	/** Draws the first frames and waits for the GPU to finish them, for at most a set time. */
	private async warmUp(renderer: Renderer): Promise<void> {
		const drawer = this.drawer as Drawer;
		await warmUpFrames(
			() => drawer.render(),
			() => gpuFinished(renderer, WARM_LIMIT_MS),
		);
	}

	private readonly onFrame = (time: number): void => {
		const renderer = this.renderer;
		const build = this.build;
		const drawer = this.drawer;
		if (!renderer || !build || !drawer) return;
		const start = performance.now();
		const interval = this.lastTime < 0 ? 0 : time - this.lastTime;
		this.lastTime = time;
		const steps = this.clock.advance(interval / 1000);
		for (let i = 0; i < steps; i++) build.step();
		build.pose(this.clock.time);
		drawer.setTime?.(this.clock.time);
		const posed = performance.now();
		renderer.info.reset();
		this.objects = 0;
		drawer.render();
		this.gpuTimer?.after();
		const end = performance.now();
		const drawnBefore = this.drawn.count;
		this.drawn.note(renderer.info.render.drawCalls, end);
		if (drawnBefore === 0 && this.drawn.count > 0) this.post({ type: 'drawn' });
		if (interval > 0) this.rings.add(time, interval, end - start, posed - start, end - posed);
	};

	/**
	 * A GPU timer from WebGPURenderer's own timestamps: WebGPU's timestamp queries, or WebGL 2's
	 * timer queries. Null where the backend offers neither.
	 */
	private makeGpuTimer(renderer: Renderer): GpuTimer | null {
		if (!renderer.hasFeature('timestamp-query')) return null;
		let asking = false;
		let frames = 0;
		const after = () => {
			frames++;
			if (asking) return;
			asking = true;
			const counted = frames;
			frames = 0;
			renderer
				.resolveTimestampsAsync('render')
				.then((ms) => {
					if (this.sampling && typeof ms === 'number' && ms > 0)
						this.rings.addGpu(performance.now(), ms / counted);
				})
				.catch(() => {})
				.finally(() => {
					asking = false;
				});
		};
		return { after };
	}

	/** Draws the held frame and reads it back as RGBA8 rows, top row first. */
	private async hold(three: Three, renderer: Renderer): Promise<void> {
		const { width, height } = this.options;
		const drawer = this.drawer as Drawer;
		// The render pipeline encodes its output to sRGB itself, so the target keeps its bytes.
		const target = new three.RenderTarget(width, height, {
			samples: MSAA_SAMPLES,
			colorSpace: three.NoColorSpace,
		});
		renderer.setRenderTarget(target);
		drawer.render();
		renderer.setRenderTarget(null);
		const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
		const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
		// The WebGL 2 backend reads a target's rows from the bottom, as WebGL keeps them.
		const bottomFirst = this.options.gpu !== 'webgpu';
		const pixels = packRows(bytes, width, height, bytes.length / height, bottomFirst);
		target.dispose();
		this.post({ type: 'held', width, height, pixels }, [pixels.buffer]);
	}

	/** Posts the frame rate, and the panel's figures while it is open. */
	private report(): void {
		const renderer = this.renderer;
		if (!renderer) return;
		const means = this.means;
		const now = performance.now();
		this.rings.window(now - WINDOW_MS, means);
		// Frames that drew nothing show no frame rate.
		const { frames, fps } = measuredFigures(means, this.drawn.since(now - WINDOW_MS));
		if (!this.sampling) {
			this.post({ type: 'rate', frames, fps });
			return;
		}
		const info = renderer.info;
		const gpu = means[5] as number;
		const figures: ThreeFigures = {
			frames,
			fps,
			busyMs: means[2] as number,
			codeMs: means[3] as number,
			renderMs: means[4] as number,
			gpuMs: gpu < 0 ? null : gpu,
			drawCalls: info.render.drawCalls,
			// The meshlet pipeline draws its meshlets in indirect draws that `info` does not see, and
			// counts their triangles itself, padding included.
			triangles: info.render.triangles + (this.meshlets?.info.triangles ?? 0),
			objects: this.objects,
			geometries: info.memory.geometries,
			textures: info.memory.textures,
		};
		this.post({ type: 'figures', figures });
	}

	/**
	 * Measures `seconds` of frames from the first frame that draws, after waiting at most as long
	 * for it. A measurement in which no frame draws reports no frames.
	 */
	measure(id: number, seconds: number): void {
		const asked = performance.now();
		const wait = setInterval(() => {
			const now = performance.now();
			if (this.drawn.since(asked)) {
				clearInterval(wait);
				this.measureFrom(id, seconds, now);
			} else if (now - asked >= seconds * 1000) {
				clearInterval(wait);
				this.post({ type: 'measured', id, ...measuredFigures(this.means, false) });
			}
		}, 50);
	}

	private measureFrom(id: number, seconds: number, since: number): void {
		const drawnBefore = this.drawn.count;
		setTimeout(() => {
			const means = this.means;
			this.rings.window(since, means);
			const drew = this.drawn.count > drawnBefore;
			this.post({ type: 'measured', id, ...measuredFigures(means, drew) });
		}, seconds * 1000);
	}

	setCount(count: number): void {
		this.build?.setCount(count);
	}

	setSampling(on: boolean): void {
		this.sampling = on;
	}

	resize(width: number, height: number, pixelRatio: number): void {
		const { renderer, build, drawer } = this;
		if (!renderer || !build || !drawer) return;
		renderer.setPixelRatio(pixelRatio);
		renderer.setSize(width, height, false);
		drawer.setSize(width, height, pixelRatio);
		build.camera.aspect = width / height;
		build.camera.updateProjectionMatrix();
	}

	stop(): void {
		if (this.reportTimer) clearInterval(this.reportTimer);
		this.renderer?.setAnimationLoop(null);
		this.renderer?.dispose();
		this.renderer = null;
		this.build = null;
		this.drawer = null;
	}
}

/** RGBA8 rows, top row first, from rows that may be padded and may start at the bottom. */
function packRows(
	bytes: Uint8Array,
	width: number,
	height: number,
	stride: number,
	bottomFirst: boolean,
): Uint8Array {
	const out = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		const row = bottomFirst ? height - 1 - y : y;
		out.set(bytes.subarray(row * stride, row * stride + width * 4), y * width * 4);
	}
	return out;
}

/** The grading table as a 3D texture of the renderer's build, linearly filtered. */
function gradeTexture(three: Three, grade: GradeTable): ThreeModule.Data3DTexture {
	const texture = new three.Data3DTexture(grade.data, grade.size, grade.size, grade.size);
	texture.format = three.RGBAFormat;
	texture.type = three.UnsignedByteType;
	texture.minFilter = three.LinearFilter;
	texture.magFilter = three.LinearFilter;
	texture.wrapS = texture.wrapT = texture.wrapR = three.ClampToEdgeWrapping;
	texture.unpackAlignment = 1;
	texture.needsUpdate = true;
	return texture;
}

/**
 * The effects. Every frame draws through them, so the fog and every color stay linear until the
 * output transform applies the curve, as in null3D.
 */
async function makeDrawer(
	three: Three,
	renderer: Renderer,
	build: ThreeSceneBuild,
	options: ThreeStart,
): Promise<Drawer> {
	const { scene, camera, look } = build;
	const { effects } = options;
	const tsl = await import('three/tsl');
	// The scene pass keeps the renderer's MSAA. The GTAO node cannot read a multisampled depth
	// buffer, so ambient occlusion reads a depth and normal pass of its own without MSAA, and its
	// denoised result darkens the ambient light inside the scene pass, as three.js's own ambient
	// occlusion example does.
	const scenePass = tsl.pass(scene, camera);
	let color = scenePass.getTextureNode('output') as unknown as ReturnType<typeof tsl.vec4>;
	if (effects.ao) {
		const { ao } = await import('three/addons/tsl/display/GTAONode.js');
		const { denoise } = await import('three/addons/tsl/display/DenoiseNode.js');
		const prePass = tsl.pass(scene, camera, { samples: 0 });
		prePass.transparent = false;
		prePass.setMRT(tsl.mrt({ output: tsl.packNormalToRGB(tsl.normalView) }));
		prePass.getTexture('output').type = three.UnsignedByteType;
		const depth = prePass.getTextureNode('depth');
		const normal = tsl.sample((uv) => tsl.unpackRGBToNormal(prePass.getTextureNode().sample(uv)));
		const occlusion = ao(depth, normal, camera);
		occlusion.resolutionScale = look.ao.scale;
		occlusion.radius.value = look.ao.radius;
		const smooth = tsl.convertToTexture(denoise(occlusion.getTextureNode(), depth, normal, camera));
		scenePass.contextNode = tsl.builtinAOContext(smooth.sample(tsl.screenUV).r);
	}
	let lens: { setTime(seconds: number): void } | null = null;
	if (effects.lens && look.lens) {
		const made = makeLensNode(tsl, color, look.lens);
		color = made.node as typeof color;
		lens = made;
	}
	if (effects.bloom) {
		const { bloom } = await import('three/addons/tsl/display/BloomNode.js');
		const { strength, radius, threshold } = look.bloom;
		color = color.add(
			bloom(color, strength * BLOOM_NODE_STRENGTH, radius, threshold),
		) as typeof color;
	}
	const pipeline = new three.RenderPipeline(renderer);
	if (effects.grade) {
		const { lut3D } = await import('three/addons/tsl/display/Lut3DNode.js');
		pipeline.outputColorTransform = false;
		pipeline.outputNode = lut3D(
			tsl.renderOutput(color),
			tsl.texture3D(gradeTexture(three, look.grade)),
			look.grade.size,
			tsl.float(1),
		);
	} else pipeline.outputNode = color;
	// The pipeline's pass follows the renderer's size by itself.
	return {
		render: () => pipeline.render(),
		setSize: () => {},
		...(lens && { setTime: (seconds: number) => lens.setTime(seconds) }),
	};
}

/**
 * The side of a comparison that runs three.js: it takes the page's messages and posts its replies.
 * `close` ends the thread it runs on, where it has one of its own.
 */
export function threeHandler(
	builder: ThreeBuilder,
	post: (message: FromThree, transfer?: Transferable[]) => void,
	close: () => void,
): (message: ToThree) => void {
	let runtime: ThreeRuntime | null = null;
	const fail = (error: unknown) =>
		post({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
	return (message) => {
		switch (message.type) {
			case 'start':
				runtime = new ThreeRuntime(message.canvas, message.options, post, builder);
				runtime.start().catch(fail);
				return;
			case 'count':
				runtime?.setCount(message.count);
				return;
			case 'measure':
				runtime?.measure(message.id, message.seconds);
				return;
			case 'sample':
				runtime?.setSampling(message.on);
				return;
			case 'resize':
				runtime?.resize(message.width, message.height, message.pixelRatio);
				return;
			case 'stop':
				runtime?.stop();
				runtime = null;
				close();
				return;
		}
	};
}

/** Runs the worker's side of a comparison with a scene's builder. */
export function runThreeWorker(builder: ThreeBuilder): void {
	const scope = self as unknown as {
		postMessage(message: FromThree, transfer?: Transferable[]): void;
		onmessage: ((event: MessageEvent<ToThree>) => void) | null;
		close(): void;
	};
	const handle = threeHandler(
		builder,
		(reply, transfer) => scope.postMessage(reply, transfer ?? []),
		() => scope.close(),
	);
	scope.onmessage = ({ data }) => handle(data);
}
