// How long each shader's pipelines took to build, which a development build keeps so that it can
// name the slow ones when the first frame waits long for them. A phone builds a custom material's
// pipelines in seconds where a computer takes milliseconds, and the wait comes after the setup's
// last loading message, so without the names a developer sees only a page that stands still.

import { SHADING_CUSTOM_FIRST } from '../generated/core';
import {
	PERMUTATION_CASTER,
	PERMUTATION_MOTION,
	PERMUTATION_PICK,
	PERMUTATION_PREPASS,
} from '../generated/gpu';

declare const __NULL3D_DEV__: boolean | undefined;

/**
 * True in development builds. This file reads the constant itself, because it loads apart from the
 * start's files: a check through the shared constant would keep these warnings in the files of a
 * production build. A check that folds within this file drops them.
 */
const DEV: boolean = typeof __NULL3D_DEV__ === 'undefined' ? true : __NULL3D_DEV__;

/** The wait for the first frame's pipelines from which a development build warns, in ms. */
export const LONG_WAIT_MS = 3000;

/** How many shaders the warning names. */
const NAMED = 3;

/** The longest build of each template so far. */
export class BuildTimes {
	private readonly longest = new Map<number, number>();

	/** Notes that a pipeline of `template` took `ms` to build. */
	note(template: number, ms: number): void {
		if (ms > (this.longest.get(template) ?? 0)) this.longest.set(template, ms);
	}

	/** The slowest templates, each as its name from `nameOf` and its time. */
	slowest(nameOf: (template: number) => string): string[] {
		return [...this.longest]
			.sort((a, b) => b[1] - a[1])
			.slice(0, NAMED)
			.map(([template, ms]) => `${nameOf(template)} (${seconds(ms)})`);
	}
}

/** In development builds, a count of how long each shader's pipelines take to build. */
export const newBuildTimes = (): BuildTimes | undefined => (DEV ? new BuildTimes() : undefined);

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * The warning for a first frame that waited `ms` for its `pipelines`, or undefined for a short wait
 * and in a production build.
 */
export function longWaitWarning(
	ms: number,
	pipelines: number,
	slowest: readonly string[],
): string | undefined {
	if (!DEV || ms < LONG_WAIT_MS) return undefined;
	const names = slowest.length > 0 ? ` The slowest: ${slowest.join(', ')}.` : '';
	return `null3D: the first frame waited ${seconds(ms)} for its ${pipelines} pipelines.${names} A key such as src/sketch.ts#2 gives a file and the place of the WGSL in it, from 0. Keep a loading stage for this wait, and see "Pipelines on phones" in docs/guides/start-time.md for ways to shorten it.`;
}

/** The builds of one custom shader from which a development build warns. */
export const MANY_VERSIONS = 12;

/** The bits of a permutation that name the pass of a build, and not what the shader does. */
const PASS_BITS = PERMUTATION_CASTER | PERMUTATION_MOTION | PERMUTATION_PICK | PERMUTATION_PREPASS;

/** The builds of one custom shader, and what sets them apart. */
interface Versions {
	/** Each different build, by the operands that decide it. */
	readonly builds: Set<string>;
	/** Each pass that draws with the shader: its role, its formats and its sample count. */
	readonly passes: Set<string>;
	/** Each set of the material's and the object's features. */
	readonly features: Set<number>;
	/** Each blend, depth and culling state. */
	readonly states: Set<string>;
	/** Each vertex layout of the meshes. */
	readonly layouts: Set<number>;
	warned: boolean;
}

/**
 * How many times each of the sketch's own shaders was built. A shader is built once for each mix of
 * pass, features, state and vertex layout that the scene draws it with. Each build takes a phone a
 * good part of a second, and a computer hides it, so a development build counts them.
 */
export class BuildVersions {
	private readonly shaders = new Map<number, Versions>();
	/** True when a shader passed the limit and has no warning yet. */
	private due = false;

	/** With `programs`, a build is a WebGL2 program, which every state and vertex layout shares. */
	constructor(private readonly programs = false) {}

	/** Notes the create command whose operands start with the pipeline's id at `a`. */
	note(words: Uint32Array, a: number): void {
		const template = words[a + 1] as number;
		if (template < SHADING_CUSTOM_FIRST) return;
		let of = this.shaders.get(template);
		if (!of) {
			of = {
				builds: new Set(),
				passes: new Set(),
				features: new Set(),
				states: new Set(),
				layouts: new Set(),
				warned: false,
			};
			this.shaders.set(template, of);
		}
		const permutation = words[a + 2] as number;
		of.features.add(permutation & ~PASS_BITS);
		if (this.programs) {
			of.passes.add(`${permutation & PASS_BITS}`);
			of.builds.add(`${permutation}`);
		} else {
			of.passes.add(`${permutation & PASS_BITS} ${words.slice(a + 3, a + 6).join()}`);
			of.states.add(`${words[a + 6]} ${words.slice(a + 8, a + 10).join()}`);
			of.layouts.add(words[a + 7] as number);
			of.builds.add(words.slice(a + 1, a + 10).join());
		}
		if (of.builds.size >= MANY_VERSIONS && !of.warned) this.due = true;
	}

	/** A warning for each shader that passed the limit since the last call. */
	warnings(nameOf: (template: number) => string): string[] | undefined {
		if (!this.due) return undefined;
		this.due = false;
		const found: string[] = [];
		for (const [template, of] of this.shaders) {
			if (of.warned || of.builds.size < MANY_VERSIONS) continue;
			of.warned = true;
			const parts = [
				count(of.features.size, 'set of features', 'sets of features'),
				count(of.layouts.size, 'vertex layout', 'vertex layouts'),
				count(of.states.size, 'blend or depth state', 'blend or depth states'),
				count(of.passes.size, 'pass', 'passes'),
			].filter((part) => part !== undefined);
			found.push(
				`null3D: the scene builds the shader ${nameOf(template)} ${of.builds.size} times, for ${parts.join(', ')}. A phone can take half a second for each build, and Safari draws nothing meanwhile. See "One shader, many builds" in docs/guides/start-time.md for ways to need fewer.`,
			);
		}
		return found;
	}
}

/** In development builds, a count of the builds of each of the sketch's shaders. */
export const newBuildVersions = (programs = false): BuildVersions | undefined =>
	DEV ? new BuildVersions(programs) : undefined;

const count = (n: number, one: string, many: string) =>
	n === 0 ? undefined : `${n} ${n === 1 ? one : many}`;
