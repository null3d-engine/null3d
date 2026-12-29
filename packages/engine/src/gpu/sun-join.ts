// The soft edges of shadows on the thread that draws. A sun or a spot or point light with an
// angular size asks for them, with a name that the sketch sends among the features to preload. The
// shaders of the scene's materials hold no code for them: `sun-joiner.ts` puts it in, as text, with
// the shader file that holds it. Both load the first time a light asks. Each backend has a
// `SunJoin`, passes it every shader that it picks for a pipeline, and swaps the pipelines that it
// built before the code arrived.

import {
	PERMUTATION_CASTER,
	PERMUTATION_MOTION,
	PERMUTATION_PREPASS,
	PERMUTATION_RECEIVE_SHADOWS,
	STATE_CLOUD_SHADOWS_ONLY,
} from '../generated/gpu';
import type { GlslProgram, ShaderVariants, WgslShader } from '../generated/shaders';
import { SUN_JOIN_PRELOAD } from '../shared/images';
import { loadError } from './device-shaders';
import type { SunJoiner } from './sun-joiner';

/** Loads the joiner and the shader file that holds the soft edges for one GPU path. */
export type SunJoinLoader = () => Promise<
	[typeof import('./sun-joiner'), { SHADERS: { sun_join: ShaderVariants } }]
>;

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

/** True for a build that shades a surface that receives shadows. */
export function readsSun(permutation: number): boolean {
	const shades = PERMUTATION_PREPASS | PERMUTATION_CASTER | PERMUTATION_MOTION;
	return (permutation & PERMUTATION_RECEIVE_SHADOWS) !== 0 && (permutation & shades) === 0;
}

/** True for a pipeline whose surface takes the shadows of the sky's clouds and no other. */
export function cloudsOnly(permutation: number, stateFlags: number): boolean {
	return (stateFlags & STATE_CLOUD_SHADOWS_ONLY) !== 0 && readsSun(permutation);
}

/** What the console says before why a pipeline could not take the soft edges. */
export const SOFT_REFUSED =
	'null3D could not build a material with soft shadow edges on this GPU, so its objects keep the hard edges';

/** A backend's soft edges of shadows: whether a light asked for them, and their shaders. */
export class SunJoin {
	private joiner: SunJoiner | undefined;
	private loading = false;
	private settled = false;
	private told = false;
	/** True from the code's arrival until `arrived` has said so. */
	private news = false;
	/** The shader with soft edges for each shader that a pipeline picked. */
	private readonly shaders = new WeakMap<object, WgslShader | GlslProgram>();
	/** The shader that reads the clouds' shadows alone, for each shader with soft edges. */
	private readonly clouded = new WeakMap<object, WgslShader | GlslProgram>();

	constructor(
		private readonly target: 'wgsl' | 'glsl',
		private readonly preloads: ReadonlySet<string>,
		private readonly load: SunJoinLoader,
		private readonly retryWaits: readonly (number | undefined)[] = RETRY_WAITS,
	) {}

	/** True once the code has loaded, so that every shader that a pipeline picks has soft edges. */
	get ready(): boolean {
		return this.joiner !== undefined;
	}

	/** True once a light of this start has asked for soft edges. */
	get asked(): boolean {
		return this.preloads.has(SUN_JOIN_PRELOAD);
	}

	/** True while the code that a light asked for loads. The first call after that starts the load. */
	waits(): boolean {
		if (this.settled || !(this.loading || this.asked)) return false;
		this.want();
		return true;
	}

	/** Loads the code, once, as when the sketch's last start drew soft edges. */
	want(): void {
		if (this.loading) return;
		this.loading = true;
		void this.loadJoiner();
	}

	/** True once: when the code has arrived, and pipelines built without it want new ones. */
	arrived(): boolean {
		this.waits();
		const news = this.news;
		this.news = false;
		return news;
	}

	/**
	 * The build to pick for a pipeline of `permutation`. Until the code has arrived, a surface that
	 * takes the clouds' shadows alone draws the build that receives none.
	 */
	buildOf(permutation: number, clouds: boolean): number {
		return clouds && !this.ready ? (permutation & ~PERMUTATION_RECEIVE_SHADOWS) >>> 0 : permutation;
	}

	/**
	 * `shader` with soft edges, or itself when it reads no shadow or no light asked for them. With
	 * `clouds`, it reads the shadows of the sky's clouds alone.
	 */
	wgsl(shader: WgslShader, clouds = false): WgslShader {
		if (!readsShadows(shader.source)) return shader;
		const soft = this.joined(shader, (joiner) => ({
			...shader,
			source: joiner.join(shader.source),
		}));
		return clouds
			? this.cloudy(shader, soft, (joiner) => ({ ...soft, source: joiner.cloudsOnly(soft.source) }))
			: soft;
	}

	/** `program` with soft edges, as `wgsl` gives them to a shader. */
	glsl(program: GlslProgram, clouds = false): GlslProgram {
		if (!readsShadows(program.fragment.source)) return program;
		const soft = this.joined(program, (joiner) => ({
			...program,
			fragment: joiner.joinStage(program.fragment),
		}));
		return clouds
			? this.cloudy(program, soft, (joiner) => ({
					...soft,
					fragment: { ...soft.fragment, source: joiner.cloudsOnly(soft.fragment.source) },
				}))
			: soft;
	}

	/**
	 * The shader that `make` turns `soft` into, once for each shader. A `shader` that took no soft
	 * edges lacks the clouds' functions too, so it stays as it is.
	 */
	private cloudy<Shader extends WgslShader | GlslProgram>(
		shader: Shader,
		soft: Shader,
		make: (joiner: SunJoiner) => Shader,
	): Shader {
		if (!this.joiner || soft === shader) return soft;
		let made = this.clouded.get(soft) as Shader | undefined;
		if (!made) {
			made = make(this.joiner);
			this.clouded.set(soft, made);
		}
		return made;
	}

	private joined<Shader extends WgslShader | GlslProgram>(
		shader: Shader,
		join: (joiner: SunJoiner) => Shader,
	): Shader {
		if (!this.joiner) return shader;
		let made = this.shaders.get(shader) as Shader | undefined;
		if (!made) {
			try {
				made = join(this.joiner);
			} catch (error) {
				this.warn(error);
				made = shader;
			}
			this.shaders.set(shader, made);
			// A pipeline can hand back a shader that has the soft edges, which stays as it is.
			this.shaders.set(made, made);
		}
		return made;
	}

	private async loadJoiner(): Promise<void> {
		for (const wait of this.retryWaits) {
			try {
				const [{ sunJoiner }, { SHADERS }] = await this.load();
				this.joiner = sunJoiner(this.target, SHADERS.sun_join);
				this.news = true;
				break;
			} catch (reason) {
				if (wait === undefined) this.warn(loadError('the shaders of soft shadow edges', reason));
				else await new Promise((resolve) => setTimeout(resolve, wait));
			}
		}
		this.settled = true;
	}

	/** Says once why shadows keep hard edges. */
	private warn(error: unknown): void {
		if (this.told) return;
		this.told = true;
		console.warn(
			`null3D: the shadows keep edges of a fixed width: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}
