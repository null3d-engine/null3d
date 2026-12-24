// Joined custom effects on the thread that draws (D-71). The engine has no shader compiler at run
// time, so the shader build gives each effect and tone curve pieces: the top-level items that the
// effect adds to each build of each host, as naga wrote them (see `pieces.rs` in the shader
// crate). A host is the engine's group template (`effect_group.wgsl`) or the final pass's fold
// build (`final.wgsl` with EFFECT_CHAIN), which arrive in a shader file that loads on first use.
// The joiner itself, `effect-joiner.ts`, loads on first use too.
//
// The backends keep their builds of joined shaders in a `JoinedBuilds`. They ask it to join a group's
// or a fold's shader before they define its template. It times the builds, and turns a failure into
// separate passes instead of a stopped engine.

import type { GlslTexture, GlslUniformBlock } from '../generated/shaders';
import { logWarn } from '../host/services/log';
import { openBroadcastChannel } from '../host/services/messaging';
import { setTimeout } from '../host/services/timers';
import { DEV } from '../shared/dev';
import type { CustomShader } from '../shared/images';
import { type DeviceShaderSet, loadError } from './device-shaders';
import { ShaderLoadError } from './shader-load-error';

/** The module that joins shaders. */
type Joiner = typeof import('./effect-joiner');

/** The wait after each failed try to load the joiner, in milliseconds. The last try has none. */
const JOINER_RETRY_WAITS: readonly (number | undefined)[] = [250, 500, undefined];

/**
 * What a report of a missing shader calls a joined shader, so that the report says what becomes of
 * the effects.
 */
export const JOINED_SHADER =
	'the shader that joins custom effects, which draw one pass each instead,';

/** The broadcast channel on which the thread that draws answers requests for joined builds' times. */
export const JOIN_TIMING_CHANNEL = 'null3d-join-timing';
/** The message that asks for the times; the answer is a `JoinTimingReport`. */
export const JOIN_TIMING_REQUEST = 'join-timing-request';

/** How long each joined shader's pipeline took to build, in the order they finished. */
export interface JoinTimingReport {
	readonly type: 'join-timing';
	/** Each build: the shader's template, its kind, and milliseconds from the request to built. */
	readonly builds: readonly { template: number; kind: string; ms: number }[];
	/** The templates whose builds failed. */
	readonly failed: readonly number[];
	/**
	 * The templates that a device without background compiles never built, so their effects draw one
	 * pass each by design.
	 */
	readonly keptApart: readonly number[];
}

/** The joined builds' times of every backend on this thread, which development builds keep. */
const timing: {
	builds: JoinTimingReport['builds'][number][];
	failed: number[];
	keptApart: number[];
} = { builds: [], failed: [], keptApart: [] };
let answering = false;
/** True once a development build has said that a device keeps effects apart. */
let toldKeptApart = false;
/** Why shaders of joined effects did not load, for each cause that a warning has named. */
const toldUnloaded = new Set<string>();

/** Answers requests for the joined builds' times on the broadcast channel, from the first on. */
function answer(): void {
	if (answering) return;
	const channel = openBroadcastChannel(JOIN_TIMING_CHANNEL);
	if (!channel) return;
	answering = true;
	channel.onmessage = (event: MessageEvent<unknown>) => {
		if (event.data !== JOIN_TIMING_REQUEST) return;
		channel.postMessage({ type: 'join-timing', ...timing } satisfies JoinTimingReport);
	};
}

/**
 * A backend's builds of joined shaders: whether a template is one, how long each took, which
 * development builds keep for the effect cost page, and the failures, which go to `onFailed` so
 * that the sketch thread draws those effects alone. A joined shader's failure never stops the
 * engine: its effects still draw, one pass each.
 */
export class JoinedBuilds {
	/** Hears each joined template whose build failed or that stays unbuilt. */
	onFailed: (template: number) => void = () => {};

	/** The joiner, once it has loaded. */
	private joiner: Joiner | undefined;
	/** True once the joiner has started to load. */
	private loading = false;
	/** Why the joiner did not load, once its load failed. */
	private joinerFailure: ShaderLoadError | undefined;

	constructor(
		private readonly shaders: ReadonlyMap<number, CustomShader>,
		private readonly load: () => Promise<Joiner> = () => import('./effect-joiner'),
		private readonly retryWaits: readonly (number | undefined)[] = JOINER_RETRY_WAITS,
	) {}

	/** True when `template` is a group's or a fold's joined shader. */
	joined(template: number): boolean {
		const kind = this.shaders.get(template)?.kind;
		return kind === 'effectGroup' || kind === 'effectFold';
	}

	/**
	 * Makes the builds of a group's or a fold's `shader` for `target` once, from the host in `set`
	 * and the pieces of its effects, and returns true once it has them. The hosts and the joiner
	 * arrive in files that load on first use: until they have, this returns false, and the pipeline
	 * waits as for any shader that loads on first use. It throws when either file failed to load,
	 * with the reason. Other shaders have their builds already.
	 */
	ready(shader: CustomShader, set: DeviceShaderSet | undefined, target: 'wgsl' | 'glsl'): boolean {
		const { kind, members } = shader;
		if ((kind !== 'effectGroup' && kind !== 'effectFold') || !members) return true;
		for (const _ in shader.variants) return true;
		if (!set) throw new Error('the engine has no device shaders to join effects with');
		const fold = kind === 'effectFold';
		const host = fold ? set.shaders.final_effects : set.shaders.effect_group;
		if (!set.ready(host, 0, target)) return false;
		const joiner = this.loadedJoiner();
		if (!joiner) return false;
		const piecesOf = (template: number): PieceBuilds => {
			const pieces = this.shaders.get(template)?.pieces;
			if (!pieces) throw new Error(`the effect of template ${template} has no pieces to join`);
			return fold ? pieces.fold : pieces.group;
		};
		const joined = joiner.joinShaders(
			host,
			members.map(({ template, slot }) => ({ pieces: piecesOf(template), slot })),
			shader.curve === undefined ? undefined : piecesOf(shader.curve),
			target,
		);
		Object.assign(shader.variants, joined);
		return true;
	}

	/**
	 * The joiner once it has loaded. The first call starts to load it, and the backends ask again
	 * while they build. Throws from then on when no try loaded it.
	 */
	private loadedJoiner(): Joiner | undefined {
		if (this.joinerFailure) throw this.joinerFailure;
		if (!this.loading) {
			this.loading = true;
			void this.loadJoiner();
		}
		return this.joiner;
	}

	/** Loads the joiner, with a longer wait before each further try. */
	private async loadJoiner(): Promise<void> {
		for (const wait of this.retryWaits) {
			try {
				this.joiner = await this.load();
				return;
			} catch (reason) {
				if (wait === undefined)
					this.joinerFailure = loadError('the code that joins custom effects', reason);
				else await new Promise((resolve) => setTimeout(resolve, wait));
			}
		}
	}

	/** Notes that the pipeline of joined template `template` built in `ms` milliseconds. */
	built(template: number, ms: number): void {
		if (!DEV) return;
		timing.builds.push({ template, kind: this.shaders.get(template)?.kind ?? '', ms });
		answer();
	}

	/**
	 * Notes that the pipeline of joined template `template` failed to build, for `reason`. A shader
	 * file that did not load is a fault of the page's host or its offline cache, so a release warns
	 * about it too, once for each cause.
	 */
	failed(template: number, reason: unknown): void {
		const message = reason instanceof Error ? reason.message : String(reason);
		if (DEV) {
			timing.failed.push(template);
			answer();
		}
		if (reason instanceof ShaderLoadError) {
			if (!toldUnloaded.has(message)) {
				toldUnloaded.add(message);
				logWarn(
					`null3D: the shaders that join custom effects did not load, so those effects draw one pass each: ${message}`,
				);
			}
		} else if (DEV)
			logWarn(
				`null3D: a shader of joined custom effects failed to build, so those effects draw one pass each: ${message}`,
			);
		this.onFailed(template);
	}

	/**
	 * Notes that joined template `template` stays unbuilt because the device would wait for its
	 * compile at its first draw. Its effects draw one pass each, as on a failure, but that is the
	 * design on such a device. Development builds say so once, with what the sketch can do.
	 */
	keptApart(template: number): void {
		if (DEV) {
			timing.keptApart.push(template);
			answer();
			if (!toldKeptApart) {
				toldKeptApart = true;
				logWarn(
					'null3D: this browser cannot compile WebGL2 shaders in the background, so custom effects added after the first frame draw one pass each instead of joining. Add them before the first frame to join them.',
				);
			}
		}
		this.onFailed(template);
	}
}

/** The items that a piece adds to a host's WGSL, and the function that the chain or hook calls. */
export interface WgslPiece {
	readonly items: readonly string[];
	readonly run: string;
}

/** The items that a piece adds to a host's GLSL fragment shader, with its blocks and textures. */
export interface GlslPiece extends WgslPiece {
	readonly uniformBlocks: readonly GlslUniformBlock[];
	readonly textures: readonly GlslTexture[];
}

/** One build of a piece, for the host's build of the same name. */
export interface ShaderPiece {
	readonly permutation: number;
	readonly wgsl: WgslPiece | null;
	readonly glsl: GlslPiece | null;
}

/** A piece's builds by the name of the host's build. */
export type PieceBuilds = Readonly<Record<string, ShaderPiece>>;

/** An effect's or a tone curve's pieces for each host, as the shader build gives them. */
export interface EffectPieces {
	readonly group: PieceBuilds;
	readonly fold: PieceBuilds;
}

/** An effect of a join: its pieces for the host, and the slot of its uniform block. */
export interface JoinMember {
	readonly pieces: PieceBuilds;
	readonly slot: number;
}
