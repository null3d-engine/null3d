// The code that the shaders of a scene's objects take on first use, on the thread that draws: the
// soft edges of shadows, and the parts that few scenes draw, such as colored shadows and wetness.
// A light or a material asks for its code with a name that the sketch sends among the features to
// preload. The built shaders hold no code for them: `sun-joiner.ts` and `part-joiner.ts` put it in,
// as text, with the shader files that hold it, which all load the first time a scene asks. Each
// backend has a `LateCode`, passes it every shader that it picks for a pipeline, and builds the
// pipelines whose shaders the arrived code changes again.

import {
	PERMUTATION_CASTER,
	PERMUTATION_MOTION,
	PERMUTATION_PREPASS,
	PERMUTATION_RECEIVE_SHADOWS,
	STATE_CLOUD_SHADOWS_ONLY,
} from '../generated/gpu';
import type { GlslProgram, ShaderVariants, WgslShader } from '../generated/shaders';
import { SHADER_PARTS, SUN_JOIN_PRELOAD } from '../shared/images';
import { loadError } from './device-shaders';
import type { JoinedPart, PartJoiner } from './part-joiner';
import type { SunJoiner } from './sun-joiner';

/** Loads each joiner with the shader file that holds its code, for one GPU path. */
export interface LateCodeLoaders {
	readonly soft: () => Promise<
		[typeof import('./sun-joiner'), { SHADERS: { sun_join: ShaderVariants } }]
	>;
	readonly parts: () => Promise<
		[typeof import('./part-joiner'), { SHADERS: { object_parts: ShaderVariants } }]
	>;
}

/** The wait after each failed try to load the code, in milliseconds. The last try has none. */
const RETRY_WAITS: readonly (number | undefined)[] = [250, 500, undefined];

/** The functions in every shader that reads the sun's shadow or a lamp's, on both GPU paths. */
const READS_SUN = ' sun_shadow_unmixed(';
const READS_LOCAL = ' light_shadow(';

/** The soft-edge functions themselves, which a shader already compiled with them holds. */
const HAS_SOFT = /\b(?:sun_soft_|lamp_soft_)\w*\(/;

/** True for a shader that a join gives soft edges: it reads a sun's shadow or a lamp's. */
function readsShadows(source: string): boolean {
	return (source.includes(READS_SUN) || source.includes(READS_LOCAL)) && !HAS_SOFT.test(source);
}

/** True for a build that draws colors, whose shader may take code on first use. */
export function drawsColor(permutation: number): boolean {
	return (permutation & (PERMUTATION_PREPASS | PERMUTATION_CASTER | PERMUTATION_MOTION)) === 0;
}

/** True for a build that shades a surface that receives shadows. */
export function readsSun(permutation: number): boolean {
	return (permutation & PERMUTATION_RECEIVE_SHADOWS) !== 0 && drawsColor(permutation);
}

/** True for a pipeline whose surface takes the shadows of the sky's clouds and no other. */
export function cloudsOnly(permutation: number, stateFlags: number): boolean {
	return (stateFlags & STATE_CLOUD_SHADOWS_ONLY) !== 0 && readsSun(permutation);
}

/** What the console says before why a pipeline could not take the code that the scene asked for. */
export const LATE_REFUSED =
	'null3D could not build a material with soft shadow edges or another part that loads on first use on this GPU, so its objects draw without it';

/** The first bit of the parts among the bits that name the code of a start (`LateCode.asked`). */
const FIRST_PART = 2;

/** How a pipeline uses the shader that it picked. */
export interface ShaderUse {
	/** The surface takes the shadows of the sky's clouds and no other. */
	readonly clouds?: boolean | undefined;
	/** The template scatters light under its surfaces (the `scatter` part). */
	readonly scatters?: boolean | undefined;
}

type Shader = WgslShader | GlslProgram;

/** How to change one kind of shader. */
interface Changes<S extends Shader> {
	source: (shader: S) => string;
	part: (parts: PartJoiner, name: JoinedPart, shader: S) => S;
	soft: (joiner: SunJoiner, shader: S) => S;
	clouds: (joiner: SunJoiner, shader: S) => S;
}

const WGSL: Changes<WgslShader> = {
	source: (shader) => shader.source,
	part: (parts, name, shader) => ({ ...shader, source: parts.join(name, shader.source).source }),
	soft: (joiner, shader) => ({ ...shader, source: joiner.join(shader.source) }),
	clouds: (joiner, shader) => ({ ...shader, source: joiner.cloudsOnly(shader.source) }),
};

const GLSL: Changes<GlslProgram> = {
	source: ({ fragment }) => fragment.source,
	part: (parts, name, shader) => ({ ...shader, fragment: parts.joinStage(name, shader.fragment) }),
	soft: (joiner, shader) => ({ ...shader, fragment: joiner.joinStage(shader.fragment) }),
	clouds: (joiner, { fragment, ...rest }) => ({
		...rest,
		fragment: { ...fragment, source: joiner.cloudsOnly(fragment.source) },
	}),
};

/**
 * A backend's code on first use for the shaders of objects: what the scene asked for, and the
 * shaders with it.
 */
export class LateCode {
	private soft: SunJoiner | undefined;
	private parts: PartJoiner | undefined;
	/** The code whose load has started, and the code whose load has ended, also without success. */
	private readonly loading = { soft: false, parts: false };
	private readonly settled = { soft: false, parts: false };
	/** The bits of the code that the sketch's last start drew with (`asked`). */
	private last = 0;
	/** The preload bits last read, and the number of preloads they were read from. */
	private askedBits = 0;
	private askedSize = -1;
	/** The preload bits that `look` has taken the parts of. */
	private looked = 0;
	private told = false;
	/** True from the arrival of some code until `arrived` has said so. */
	private news = false;
	/** The parts that every shader takes now. */
	private readonly held: JoinedPart[] = [];
	/** The shaders made from each shader that a pipeline picked, by how the pipeline uses it. */
	private made = new WeakMap<Shader, (Shader | undefined)[]>();

	constructor(
		private readonly target: 'wgsl' | 'glsl',
		private readonly preloads: ReadonlySet<string>,
		private readonly load: LateCodeLoaders,
		private readonly retryWaits: readonly (number | undefined)[] = RETRY_WAITS,
	) {}

	/** The code that the scene of this start has asked for, as bits: the soft edges, then each part. */
	get asked(): number {
		const size = this.preloads.size;
		if (size === this.askedSize) return this.askedBits;
		this.askedSize = size;
		let bits = this.preloads.has(SUN_JOIN_PRELOAD) ? 1 : 0;
		for (let k = 0; k < SHADER_PARTS.length; k++)
			if (this.preloads.has(SHADER_PARTS[k] as string)) bits |= FIRST_PART << k;
		this.askedBits = bits;
		return bits;
	}

	/** Loads the code that the sketch's last start drew with, whose bits are `asked`. */
	want(asked: number): void {
		this.last = asked;
		this.look();
	}

	/**
	 * True while code that a build of `permutation` may take loads. The first call after a scene
	 * asked for it starts the load.
	 */
	waits(permutation: number): boolean {
		this.look();
		return (
			(readsSun(permutation) && this.loading.soft && !this.settled.soft) ||
			(drawsColor(permutation) && this.loading.parts && !this.settled.parts)
		);
	}

	/** True once the parts have loaded, or never will. The first call starts the load. */
	partsReady(): boolean {
		this.fetchParts();
		return this.settled.parts;
	}

	/** True once: when code has arrived, and pipelines built without it want new ones. */
	arrived(): boolean {
		this.look();
		const { news } = this;
		this.news = false;
		return news;
	}

	/**
	 * The build to pick for a pipeline of `permutation`. Until the soft edges' code has arrived, a
	 * surface that takes the clouds' shadows alone draws the build that receives none.
	 */
	buildOf(permutation: number, clouds: boolean): number {
		return clouds && !this.soft ? (permutation & ~PERMUTATION_RECEIVE_SHADOWS) >>> 0 : permutation;
	}

	/** `shader`, one that a pipeline picked, with the code that has arrived: itself when it takes none. */
	wgsl(shader: WgslShader, use: ShaderUse = {}): WgslShader {
		return this.whole(shader, use, WGSL);
	}

	/** `program` with the code that has arrived, as `wgsl` gives it to a shader. */
	glsl(program: GlslProgram, use: ShaderUse = {}): GlslProgram {
		return this.whole(program, use, GLSL);
	}

	/** `picked` with the code that has arrived, made once for each use until more arrives. */
	private whole<S extends Shader>(picked: S, use: ShaderUse, changes: Changes<S>): S {
		this.look();
		const { soft, parts } = this;
		if (!soft && !parts) return picked;
		const uses = this.made.get(picked) ?? [];
		this.made.set(picked, uses);
		const at = (use.clouds ? 1 : 0) + (use.scatters ? 2 : 0);
		const known = uses[at] as S | undefined;
		if (known) return known;
		let made = picked;
		const change = (make: () => S) => {
			try {
				made = make();
			} catch (error) {
				this.warn(error);
			}
		};
		if (parts)
			for (const name of use.scatters ? [...this.held, 'scatter' as const] : this.held)
				if (parts.fits(name, changes.source(made))) change(() => changes.part(parts, name, made));
		// The soft edges come last, as they change functions that the colored shadows add.
		if (soft && readsShadows(changes.source(made)))
			change(() => {
				const edges = changes.soft(soft, made);
				return use.clouds ? changes.clouds(soft, edges) : edges;
			});
		uses[at] = made;
		return made;
	}

	/** Starts to load what the scene has asked for since, and takes the parts that are here. */
	private look(): void {
		const asked = this.last | this.asked;
		if (asked & 1 && !this.loading.soft) this.fetchSoft();
		if (asked < FIRST_PART) return;
		this.fetchParts();
		if (!this.parts || asked === this.looked) return;
		this.looked = asked;
		for (let k = 0; k < SHADER_PARTS.length; k++) {
			const name = SHADER_PARTS[k];
			if (name === undefined || !(asked & (FIRST_PART << k)) || this.held.includes(name)) continue;
			this.held.push(name);
			this.renew();
		}
	}

	/** Starts to load the soft edges' code, once. */
	private fetchSoft(): void {
		this.loading.soft = true;
		void this.loadCode('soft', async () => {
			const [{ sunJoiner }, { SHADERS }] = await this.load.soft();
			this.soft = sunJoiner(this.target, SHADERS.sun_join);
		});
	}

	private fetchParts(): void {
		if (this.loading.parts) return;
		this.loading.parts = true;
		void this.loadCode('parts', async () => {
			const [{ partJoiner }, { SHADERS }] = await this.load.parts();
			this.parts = partJoiner(this.target, SHADERS.object_parts);
		});
	}

	/** Forgets the shaders made with less code than there is now. */
	private renew(): void {
		this.made = new WeakMap();
		this.news = true;
	}

	/** Loads `code` with `load`, which it tries again after each wait. */
	private async loadCode(code: 'soft' | 'parts', load: () => Promise<void>): Promise<void> {
		for (const wait of this.retryWaits) {
			try {
				await load();
				this.renew();
				break;
			} catch (reason) {
				if (wait === undefined) this.warn(loadError('shaders that load on first use', reason));
				else await new Promise((resolve) => setTimeout(resolve, wait));
			}
		}
		this.settled[code] = true;
	}

	/** Says once why some shaders draw without the code that the scene asked for. */
	private warn(error: unknown): void {
		if (this.told) return;
		this.told = true;
		console.warn(
			`null3D: some objects draw without soft shadow edges or another part that loads on first use: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}
