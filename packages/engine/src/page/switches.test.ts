import { describe, expect, it } from 'bun:test';
import { UPSCALE_FINER, UPSCALE_PLAIN, UPSCALE_SMALL } from '../shared/upscale-word';
import {
	debugStartOf,
	ignoredSwitchesWarning,
	jobWorkerCount,
	parseSwitches,
	startSwitches,
	switchNames,
} from './switches';

describe('parseSwitches', () => {
	it('leaves every choice to the engine when the address has no switch', () => {
		expect(parseSwitches('')).toEqual({
			gpu: 'auto',
			threads: true,
			renderOnMain: false,
			sketchThread: undefined,
			latency: undefined,
			copyUploads: false,
			multiDraw: true,
			floatReadback: true,
			depth: undefined,
			compression: undefined,
			parallelCompile: true,
			freshShaders: false,
			freshCheck: false,
			freshBuilds: false,
			twoStep: false,
			wakeByMessage: false,
			displayChecks: true,
			hideMemoryMaximum: false,
			hdr: true,
			hdrDisplay: undefined,
			sceneFormat: undefined,
			half: undefined,
			cells: true,
			prepass: undefined,
			moments: undefined,
			prepassColor: undefined,
			mirrorPrepass: false,
			occlusion: undefined,
			occlusionBuffer: undefined,
			occlusionCheck: true,
			skinning: 'vertex',
			indexInstances: false,
			noVertexTextures: false,
			direct: 'auto',
			shadowDepthBits: 16,
			derivedCache: true,
			fps: undefined,
			targetFps: undefined,
			queue: undefined,
			jobs: undefined,
			join: true,
			memoryMiB: undefined,
			preset: undefined,
			antialias: undefined,
			minPixelRatio: undefined,
			lowestTier: undefined,
			hold: undefined,
			replay: undefined,
			record: false,
			still: true,
			cloudReference: false,
			bench: false,
			shaderTools: false,
			inspect: false,
			view: undefined,
			lightMaps: undefined,
			lightMapDirections: undefined,
			metalEnvironment: undefined,
			stats: undefined,
			permutations: undefined,
			glTiming: undefined,
			gpuSamples: undefined,
			replayDelay: undefined,
			digest: undefined,
			bounceCounts: false,
			loadFrames: undefined,
			upscale: 0,
			leaveOut: undefined,
		});
	});

	it('reads ?digest= as on or fault, and leaves the digests off otherwise', () => {
		expect(parseSwitches('?digest=on').digest).toBe('on');
		expect(parseSwitches('?digest=fault').digest).toBe('fault');
		expect(parseSwitches('?digest=off').digest).toBeUndefined();
	});

	it('reads ?upscale= as a ratio from 1 to 3 in thousandths, with its settings above it', () => {
		expect(parseSwitches('?upscale=1.63').upscale).toBe(1630);
		expect(parseSwitches('?upscale=1.63&upscale-maps=finer').upscale).toBe(1630 + UPSCALE_FINER);
		expect(parseSwitches('?upscale=3&upscale-levels=small').upscale).toBe(3000 + UPSCALE_SMALL);
		expect(parseSwitches('?upscale=1.41&upscale-by=fxaa').upscale).toBe(1410 + UPSCALE_PLAIN);
		for (const word of ['', '0.5', '4', 'on'])
			expect(parseSwitches(`?upscale=${word}`).upscale).toBe(0);
		// The settings alone turn nothing on.
		expect(parseSwitches('?upscale-maps=finer&upscale-levels=small').upscale).toBe(0);
	});

	it('reads ?leave-out= as the kinds of lighting that it names, and drops any other name', () => {
		expect(parseSwitches('?leave-out=local_lights,probes').leaveOut).toEqual([
			'local_lights',
			'probes',
		]);
		expect(parseSwitches('?leave-out=probes,lamps').leaveOut).toEqual(['probes']);
	});

	it('reads ?load-frames= as on or off, and leaves the choice to the engine otherwise', () => {
		expect(parseSwitches('?load-frames=on').loadFrames).toBe(true);
		expect(parseSwitches('?load-frames=off').loadFrames).toBe(false);
		expect(parseSwitches('?load-frames=maybe').loadFrames).toBeUndefined();
	});

	it('sizes the software occlusion buffer with ?occlusion-buffer=, and leaves it to the core otherwise', () => {
		expect(parseSwitches('?occlusion-buffer=384x216').occlusionBuffer).toBe(384 * 216);
		expect(parseSwitches('?occlusion-buffer=256x144').occlusionBuffer).toBe(256 * 144);
		for (const bad of ['384', '384x', 'x216', '384x216x2', '0x216', '2048x1024', 'big'])
			expect(parseSwitches(`?occlusion-buffer=${bad}`).occlusionBuffer).toBeUndefined();
	});

	it("holds GPU occlusion culling's passes on with ?occlusion-check=off, and keeps its check otherwise", () => {
		expect(parseSwitches('?occlusion-check=off').occlusionCheck).toBe(false);
		expect(parseSwitches('?occlusion-check=on').occlusionCheck).toBe(true);
		expect(parseSwitches('').occlusionCheck).toBe(true);
	});

	it('withholds WEBGL_multi_draw with ?multidraw=off, and offers it otherwise', () => {
		expect(parseSwitches('?multidraw=off').multiDraw).toBe(false);
		expect(parseSwitches('?multidraw=on').multiDraw).toBe(true);
		expect(parseSwitches('').multiDraw).toBe(true);
	});

	it('picks how WebGPU skins with ?skinning=, and the vertex shaders otherwise', () => {
		for (const mode of ['vertex', 'compute', 'full', 'skip', 'narrow'] as const)
			expect(parseSwitches(`?skinning=${mode}`).skinning).toBe(mode);
		expect(parseSwitches('?skinning=lean').skinning).toBe('vertex');
		expect(parseSwitches('').skinning).toBe('vertex');
	});

	it('reads instances by index on core WebGPU with ?instances=index, and copies them otherwise', () => {
		expect(parseSwitches('?instances=index').indexInstances).toBe(true);
		expect(parseSwitches('?instances=copy').indexInstances).toBe(false);
		expect(parseSwitches('?direct=on').direct).toBe('on');
		expect(parseSwitches('?direct=off').direct).toBe('off');
		expect(parseSwitches('').direct).toBe('auto');
	});

	it('keeps shadow cascades in 16-bit depth unless ?shadowdepth=32 asks for 32-bit floats', () => {
		expect(parseSwitches('?shadowdepth=32').shadowDepthBits).toBe(32);
		expect(parseSwitches('?shadowdepth=16').shadowDepthBits).toBe(16);
		expect(parseSwitches('?shadowdepth=24').shadowDepthBits).toBe(16);
	});

	it('turns the cache of derived data off with ?derived-cache=off, and leaves it on otherwise', () => {
		expect(parseSwitches('?derived-cache=off').derivedCache).toBe(false);
		expect(parseSwitches('?derived-cache=on').derivedCache).toBe(true);
		expect(parseSwitches('?derived-cache=no').derivedCache).toBe(true);
		expect(parseSwitches('?texture-cache=off').derivedCache).toBe(true);
	});

	it('turns occlusion culling on or off with ?occlusion=, and leaves it to the page otherwise', () => {
		expect(parseSwitches('?occlusion=on').occlusion).toBe(true);
		expect(parseSwitches('?occlusion=off').occlusion).toBe(false);
		expect(parseSwitches('?occlusion=yes').occlusion).toBeUndefined();
	});

	it('turns the depth prepass on or off with ?prepass=, and leaves it to the page otherwise', () => {
		expect(parseSwitches('?prepass=on').prepass).toBe(true);
		expect(parseSwitches('?prepass=off').prepass).toBe(false);
		expect(parseSwitches('?prepass=yes').prepass).toBeUndefined();
	});

	it('starts in the lowest quality tier only with ?tier=lowest', () => {
		expect(parseSwitches('?tier=lowest').lowestTier).toBe('lowest');
		expect(parseSwitches('?tier=low').lowestTier).toBeUndefined();
		expect(parseSwitches('?tier=').lowestTier).toBeUndefined();
		expect(parseSwitches('').lowestTier).toBeUndefined();
	});

	it('turns moment transparency on or off with ?moments=, and leaves it to the page otherwise', () => {
		expect(parseSwitches('?moments=on').moments).toBe(true);
		expect(parseSwitches('?moments=off').moments).toBe(false);
		expect(parseSwitches('?moments=yes').moments).toBeUndefined();
	});

	it('picks how the prepass starts its stand-in color with ?prepass-color=', () => {
		expect(parseSwitches('?prepass-color=load').prepassColor).toBe('load');
		expect(parseSwitches('?prepass-color=clear').prepassColor).toBe('clear');
		expect(parseSwitches('?prepass-color=none').prepassColor).toBe('none');
		expect(parseSwitches('?prepass-color=other').prepassColor).toBeUndefined();
	});

	it('draws the depth prepass in mirrors with ?mirror-prepass=on alone', () => {
		expect(parseSwitches('?mirror-prepass=on').mirrorPrepass).toBe(true);
		expect(parseSwitches('?mirror-prepass=off').mirrorPrepass).toBe(false);
		expect(parseSwitches('?prepass=on').mirrorPrepass).toBe(false);
	});

	it('turns GPU occlusion culling on or off with ?occlusion=, and leaves it to the page otherwise', () => {
		expect(parseSwitches('?occlusion=on').occlusion).toBe(true);
		expect(parseSwitches('?occlusion=off').occlusion).toBe(false);
		expect(parseSwitches('').occlusion).toBeUndefined();
	});

	it('reads the compressed texture families that ?compression= keeps, and none for ?compression=none', () => {
		expect(parseSwitches('?compression=bc,etc2').compression).toEqual(['bc', 'etc2']);
		expect(parseSwitches('?compression=astc').compression).toEqual(['astc']);
		expect(parseSwitches('?compression=none').compression).toEqual([]);
	});

	it('reads ?half=on and ?half=off, and leaves any other value to the engine', () => {
		expect(parseSwitches('?half=on').half).toBe(true);
		expect(parseSwitches('?half=off').half).toBe(false);
		expect(parseSwitches('?half=yes').half).toBeUndefined();
	});

	it('reads the recording that ?replay= names, and ?record with or without a value', () => {
		expect(parseSwitches('?replay=/bug.n3dr').replay).toBe('/bug.n3dr');
		expect(parseSwitches('?replay=https://example.com/bug.n3dr').replay).toBe(
			'https://example.com/bug.n3dr',
		);
		expect(parseSwitches('').replay).toBeUndefined();
		expect(parseSwitches('?record').record).toBe(true);
		expect(parseSwitches('?record=on').record).toBe(true);
		expect(parseSwitches('').record).toBe(false);
	});

	it('reads ?bench with or without a value', () => {
		expect(parseSwitches('?bench').bench).toBe(true);
		expect(parseSwitches('?gpu=webgl2&bench=1').bench).toBe(true);
	});

	it('reads ?inspect with or without a value', () => {
		expect(parseSwitches('?inspect').inspect).toBe(true);
		expect(parseSwitches('?gpu=webgl2&inspect=1').inspect).toBe(true);
		expect(parseSwitches('?gpu=webgl2').inspect).toBe(false);
	});

	it('shows the stats overlay with a bare ?stats or ?stats=on, and hides it with ?stats=off', () => {
		expect(parseSwitches('?stats').stats).toBe(true);
		expect(parseSwitches('?gpu=webgl2&stats=on').stats).toBe(true);
		expect(parseSwitches('?stats=off').stats).toBe(false);
		expect(parseSwitches('?stats=maybe').stats).toBeUndefined();
		expect(parseSwitches('?stats=collapsed').stats).toEqual({ collapsed: true });
		expect(parseSwitches('?stats=open').stats).toEqual({ collapsed: false });
		expect(parseSwitches('?gpu=webgl2').stats).toBeUndefined();
	});

	it('puts the stats overlay in a corner with ?stats=top-right or ?stats=bottom-right', () => {
		expect(parseSwitches('?stats=bottom-right').stats).toEqual({ corner: 'bottom-right' });
		expect(parseSwitches('?stats=top-right').stats).toEqual({ corner: 'top-right' });
		expect(parseSwitches('?stats=collapsed,bottom-right').stats).toEqual({
			collapsed: true,
			corner: 'bottom-right',
		});
		expect(parseSwitches('?stats=bottom-right,open').stats).toEqual({
			collapsed: false,
			corner: 'bottom-right',
		});
		expect(parseSwitches('?stats=bottom-left').stats).toBeUndefined();
		expect(parseSwitches('?stats=collapsed,maybe').stats).toBeUndefined();
	});

	it('reads ?replay-delay, a whole number of ms up to a second', () => {
		expect(parseSwitches('?replay-delay=40').replayDelay).toBe(40);
		for (const value of ['0', '2.5', '-3', '5000', 'x'])
			expect(parseSwitches(`?replay-delay=${value}`).replayDelay).toBeUndefined();
	});

	it('reads ?gl-timing, which times each WebGL call for benchmark pages', () => {
		expect(parseSwitches('?gpu=webgl2&gl-timing').glTiming).toBe('calls');
		expect(parseSwitches('?gl-timing=sync').glTiming).toBe('sync');
	});

	it('times every drawn frame on the GPU with ?gpu-samples=every, and one in eleven otherwise', () => {
		expect(parseSwitches('?gpu-samples=every').gpuSamples).toBe('every');
		expect(parseSwitches('?gpu-samples=some').gpuSamples).toBeUndefined();
		expect(parseSwitches('').gpuSamples).toBeUndefined();
	});

	it('keeps the text of ?hold for the engine to check, and an empty text for a bare ?hold', () => {
		expect(parseSwitches('?hold=1.5').hold).toBe('1.5');
		expect(parseSwitches('?gpu=webgl2&hold').hold).toBe('');
		expect(parseSwitches('?hold=soon').hold).toBe('soon');
	});

	it('reads the job worker count and the memory maximum as whole numbers', () => {
		const switches = parseSwitches('?gpu=webgl2&latency=low&jobs=4&memory=2048');
		expect(switches).toMatchObject({ gpu: 'webgl2', latency: 'low', jobs: 4, memoryMiB: 2048 });
		expect(parseSwitches('?jobs=1&memory=256')).toMatchObject({ jobs: 1, memoryMiB: 256 });
		expect(parseSwitches('?jobs=255').jobs).toBe(255);
	});

	it('ignores counts and sizes that are not whole numbers above 0', () => {
		for (const value of ['0', '-2', '1.5', 'many', '', 'Infinity']) {
			const switches = parseSwitches(`?jobs=${value}&memory=${value}`);
			expect([value, switches.jobs, switches.memoryMiB]).toEqual([value, undefined, undefined]);
		}
	});

	it('ignores a job worker count above the most the engine core runs', () => {
		expect(parseSwitches('?jobs=256').jobs).toBeUndefined();
	});

	it('ignores a memory maximum outside the range that the memory option takes', () => {
		for (const mib of [16, 255, 4097, 65_536])
			expect([mib, parseSwitches(`?memory=${mib}`).memoryMiB]).toEqual([mib, undefined]);
		expect(parseSwitches('?memory=4096').memoryMiB).toBe(4_096);
	});

	it('starts no more job workers than the device has logical cores', () => {
		expect(jobWorkerCount(255, 8)).toBe(8);
		expect(jobWorkerCount(4, 8)).toBe(4);
		expect(jobWorkerCount(4, 0)).toBe(1);
	});

	it('leaves two cores free of job workers without the switch, and starts at least one', () => {
		expect(jobWorkerCount(undefined, 18)).toBe(16);
		expect(jobWorkerCount(undefined, 2)).toBe(1);
	});

	it('picks the scene format with ?scene-format=, and leaves it to the GPU path otherwise', () => {
		expect(parseSwitches('?scene-format=rg11b10').sceneFormat).toBe('rg11b10');
		expect(parseSwitches('?scene-format=rgba16f').sceneFormat).toBe('rgba16f');
		expect(parseSwitches('?scene-format=rgba8').sceneFormat).toBeUndefined();
	});

	it('draws for an HDR screen as ?hdr-display= says, and leaves it to the page without it', () => {
		expect(parseSwitches('?hdr-display=on').hdrDisplay).toBe(true);
		expect(parseSwitches('?hdr-display=off').hdrDisplay).toBe(false);
		expect(parseSwitches('?hdr-display=').hdrDisplay).toBeUndefined();
	});

	it('turns HDR color off only for ?hdr=off', () => {
		expect(parseSwitches('?hdr=off').hdr).toBe(false);
		expect(parseSwitches('?hdr=on').hdr).toBe(true);
		expect(parseSwitches('?gpu=webgl2').hdr).toBe(true);
	});

	it('reads a frame rate above 0, with decimals', () => {
		expect(parseSwitches('?fps=59.94').fps).toBe(59.94);
		expect(parseSwitches('?fps=0').fps).toBeUndefined();
		expect(parseSwitches('?queue=3').queue).toBe(3);
		expect(parseSwitches('?queue=off').queue).toBe(Number.POSITIVE_INFINITY);
		expect(parseSwitches('?queue=0').queue).toBeUndefined();
		expect(parseSwitches('?queue=1.5').queue).toBeUndefined();
	});

	it('reads the target frame rate: display or a whole number', () => {
		expect(parseSwitches('?target-fps=display').targetFps).toBe('display');
		expect(parseSwitches('?target-fps=120').targetFps).toBe(120);
		for (const value of ['0', '59.94', 'max', ''])
			expect(parseSwitches(`?target-fps=${value}`).targetFps).toBeUndefined();
	});

	it('reads the thread that runs the sketch, and ignores a thread it does not know', () => {
		expect(parseSwitches('?sketch-thread=main').sketchThread).toBe('main');
		expect(parseSwitches('?latency=low&sketch-thread=worker').sketchThread).toBe('worker');
		expect(parseSwitches('?sketch-thread=page').sketchThread).toBeUndefined();
	});

	it('turns background compiles off with ?compile=wait only', () => {
		expect(parseSwitches('?gpu=webgl2&compile=wait').parallelCompile).toBe(false);
		expect(parseSwitches('?compile=later').parallelCompile).toBe(true);
	});

	it('makes the shaders fresh with ?shaders=fresh only', () => {
		expect(parseSwitches('?shaders=fresh').freshShaders).toBe(true);
		expect(parseSwitches('?shaders=cached').freshShaders).toBe(false);
	});

	it('measures the preset again with ?check=fresh only', () => {
		expect(parseSwitches('?check=fresh').freshCheck).toBe(true);
		expect(parseSwitches('?check=stored').freshCheck).toBe(false);
	});

	it('builds every pipeline when the first frame asks with ?builds=fresh only', () => {
		expect(parseSwitches('?builds=fresh').freshBuilds).toBe(true);
		expect(parseSwitches('?builds=stored').freshBuilds).toBe(false);
	});

	it('makes the threads wake each other with messages with ?wake=message only', () => {
		expect(parseSwitches('?wake=message').wakeByMessage).toBe(true);
		expect(parseSwitches('?wake=atomics').wakeByMessage).toBe(false);
	});

	it('stops the checks of the display only with ?display-check=off', () => {
		expect(parseSwitches('?display-check=off').displayChecks).toBe(false);
		expect(parseSwitches('?display-check=on').displayChecks).toBe(true);
	});

	it('reads the WebGL2 depth mode, and ignores a mode it does not know', () => {
		expect(parseSwitches('?gpu=webgl2&depth=standard').depth).toBe('standard');
		expect(parseSwitches('?depth=reversed-gl').depth).toBe('reversed-gl');
		expect(parseSwitches('?depth=reversed').depth).toBe('reversed');
		expect(parseSwitches('?depth=log').depth).toBeUndefined();
	});

	it('turns grid-cell culling off with ?cells=off only', () => {
		expect(parseSwitches('?gpu=webgl2&cells=off').cells).toBe(false);
		expect(parseSwitches('?cells=on').cells).toBe(true);
		expect(parseSwitches('?cells=no').cells).toBe(true);
	});

	it('reads a debug view name from ?view=, and no name from an empty switch', () => {
		expect(parseSwitches('?view=levels').view).toBe('levels');
		expect(parseSwitches('?view=terrain-levels').view).toBe('terrain-levels');
		expect(parseSwitches('?view=').view).toBeUndefined();
		expect(parseSwitches('').view).toBeUndefined();
	});

	it('reads the debug switches of the material rows, and ignores other values', () => {
		const switches = parseSwitches('?lightmaps=off&lightmap-direction=off&metal-env=on');
		expect([switches.lightMaps, switches.lightMapDirections, switches.metalEnvironment]).toEqual([
			false,
			false,
			'on',
		]);
		for (const value of ['material', 'off'] as const)
			expect(parseSwitches(`?metal-env=${value}`).metalEnvironment).toBe(value);
		for (const value of ['On', ''])
			expect(parseSwitches(`?metal-env=${value}`).metalEnvironment).toBeUndefined();
		const on = parseSwitches('?lightmaps=on&lightmap-direction=on');
		expect([on.lightMaps, on.lightMapDirections]).toEqual([true, true]);
		const others = parseSwitches('?lightmaps=no&lightmap-direction=');
		expect([others.lightMaps, others.lightMapDirections]).toEqual([undefined, undefined]);
	});

	it('starts the debug object with the address switches over the debug option, and none without', () => {
		const none = parseSwitches('');
		expect(debugStartOf(none)).toBeUndefined();
		expect(debugStartOf(none, {})).toBeUndefined();
		expect(debugStartOf(parseSwitches('?view=lightmap-zero'))).toEqual({
			view: 'lightmap-zero',
			lightMaps: undefined,
			lightMapDirections: undefined,
			metalEnvironment: undefined,
		});
		expect(debugStartOf(parseSwitches('?lightmap-direction=off&metal-env=off'))).toEqual({
			view: undefined,
			lightMaps: undefined,
			lightMapDirections: false,
			metalEnvironment: 'off',
		});
		// Each switch wins over the option's value that it sets, and the option fills the rest.
		const option = { view: 'lightmap', lightMaps: false, metalEnvironment: 'on' } as const;
		expect(debugStartOf(none, option)).toEqual({ ...option, lightMapDirections: undefined });
		expect(
			debugStartOf(parseSwitches('?lightmaps=on&metal-env=material&view=normals'), option),
		).toEqual({
			view: 'normals',
			lightMaps: true,
			lightMapDirections: undefined,
			metalEnvironment: 'material',
		});
	});

	it('refuses a debug option that it cannot start, with E1213', () => {
		const none = parseSwitches('');
		for (const option of [
			null,
			'lightmap',
			{ view: 3 },
			{ lightMaps: 'off' },
			{ lightMapDirections: 0 },
			{ metalEnvironment: 'auto' },
		])
			expect(() => debugStartOf(none, option)).toThrow(/^E1213: createEngine\(\) got .+ for debug/);
		// The switches never hide a refused option.
		expect(() => debugStartOf(parseSwitches('?lightmaps=off'), { lightMaps: 1 })).toThrow('E1213');
	});

	it('reads the quality preset, and ignores a name that is no preset', () => {
		for (const preset of ['low', 'medium', 'high', 'ultra'] as const)
			expect(parseSwitches(`?preset=${preset}`).preset).toBe(preset);
		for (const value of ['auto', 'Low', 'epic', ''])
			expect(parseSwitches(`?preset=${value}`).preset).toBeUndefined();
	});
});

describe('the picture switches', () => {
	it('reads the anti-aliasing mode, and leaves another name to the page', () => {
		for (const mode of ['msaa', 'fxaa', 'none'] as const)
			expect(parseSwitches(`?aa=${mode}`).antialias).toBe(mode);
		for (const value of ['', 'smaa', 'MSAA'])
			expect(parseSwitches(`?aa=${value}`).antialias).toBeUndefined();
	});

	it('reads the lowest pixel ratio, where 0 takes the floor off', () => {
		expect(parseSwitches('?min-ratio=1').minPixelRatio).toBe(1);
		expect(parseSwitches('?min-ratio=0.75').minPixelRatio).toBe(0.75);
		expect(parseSwitches('?min-ratio=0').minPixelRatio).toBe(0);
		for (const value of ['', '-1', 'low', 'Infinity'])
			expect(parseSwitches(`?min-ratio=${value}`).minPixelRatio).toBeUndefined();
	});
});

describe('switchNames', () => {
	it('names each engine switch in the address once, in the order that the reader reads them', () => {
		expect(switchNames('?preset=low&gpu=webgl2&stats&gl-timing=sync&preset=high')).toEqual([
			'gpu',
			'preset',
			'stats',
			'gl-timing',
		]);
	});

	it("names no word that the engine does not read, such as a game's own setting", () => {
		expect(switchNames('?mode=practice&venue=falmouth&pixels=0.5')).toEqual([]);
	});

	it('names a switch that the engine reads by its presence alone, and a common word it reads', () => {
		expect(switchNames('?record&bench')).toEqual(['record', 'bench']);
		expect(switchNames('?view=levels&threads=off')).toEqual(['threads', 'view']);
		expect(switchNames('?metal-env=on&lightmaps=off&lightmap-direction=off')).toEqual([
			'lightmaps',
			'lightmap-direction',
			'metal-env',
		]);
	});
});

describe('ignoredSwitchesWarning', () => {
	it("stays silent for an address with only the page's own settings", () => {
		expect(ignoredSwitchesWarning('?mode=practice')).toBeUndefined();
		expect(ignoredSwitchesWarning('')).toBeUndefined();
	});

	it('names the ignored switches and the option that reads them', () => {
		const warning = ignoredSwitchesWarning('?mode=practice&preset=low&builds=fresh');
		expect(warning).toContain('(builds, preset)');
		expect(warning).toContain('urlSwitches');
		expect(warning).not.toContain('mode');
	});
});

describe('startSwitches', () => {
	const address = '?preset=low&fps=60';
	const none = parseSwitches('');

	it('ignores the switches of a production build without the option, and says so', () => {
		const { switches, warning } = startSwitches(address, undefined, false);
		expect(switches).toEqual(none);
		expect(warning).toContain('(fps, preset)');
		// A game's own setting that shares a switch's name counts as that switch.
		expect(startSwitches('?fps=60', undefined, false).warning).toContain('(fps)');
	});

	it('ignores the switches without a word when the option is false, in every build', () => {
		for (const dev of [false, true])
			expect(startSwitches(address, false, dev)).toEqual({ switches: none, warning: undefined });
	});

	it('reads the switches without a word when the option is true, in every build', () => {
		for (const dev of [false, true]) {
			const { switches, warning } = startSwitches(address, true, dev);
			expect(switches).toEqual({ ...none, preset: 'low', fps: 60 });
			expect(warning).toBeUndefined();
		}
	});

	it('reads the switches of a development build without the option, without a word', () => {
		const { switches, warning } = startSwitches(address, undefined, true);
		expect(switches.preset).toBe('low');
		expect(warning).toBeUndefined();
	});
});
