// The builds of custom materials on the dev server, which the engine asks for one at a time, as a
// pipeline first needs each. The null3D Vite plugin gives such a material an address in place of its
// builds, whose fragment names the WGSL that the page loaded. The asks of one frame go to the server
// in one request, so its compiler threads share them. Only development builds import this.

import type { ShaderVariants } from '../generated/shaders';
import type { BuildFault } from '../shared/images';
import type { BuildsLoader, ShaderTarget } from './shader-templates';

/** How long the first ask of a request waits for the others of its frame, in milliseconds. */
const GATHER_MS = 5;

/** One build that a request asks the server for. */
interface Ask {
	readonly id: string;
	readonly target: ShaderTarget;
	readonly word: number;
	resolve(builds: ShaderVariants | BuildFault): void;
	reject(reason: Error): void;
}

/** What the server answers for one ask. */
type WordAnswer = { readonly builds: ShaderVariants } | BuildFault | { readonly error: string };

/** The asks that wait for their request, by the server's address. */
const gathering = new Map<string, Ask[]>();

/**
 * Sends `asks` to the server at `address` in one request, and settles each with its answer: its
 * builds, or the fault in its WGSL, which the next save can cure. An ask that got neither fails, as
 * a file of builds that did not download does.
 */
async function send(address: string, asks: readonly Ask[]): Promise<void> {
	try {
		const body = JSON.stringify(asks.map(({ id, target, word }) => ({ id, target, word })));
		const answer = await fetch(address, { method: 'POST', body });
		if (!answer.ok) throw new Error(`the dev server answered with status ${answer.status}`);
		const answers = (await answer.json()) as WordAnswer[];
		asks.forEach((ask, k) => {
			const one = answers[k];
			if (one && 'builds' in one) ask.resolve(one.builds);
			else if (one && 'fault' in one) ask.resolve(one);
			else ask.reject(new Error(one?.error ?? 'the dev server gave no answer'));
		});
	} catch (error) {
		for (const ask of asks) ask.reject(error as Error);
	}
}

/**
 * Loads the builds of the material whose compiled WGSL holds `words`, the address of its builds:
 * each call gives the build of one permutation word, or none when the material lacks it, or the
 * fault in the WGSL.
 */
export function wordLoader(words: string): BuildsLoader {
	const { hash, href } = new URL(words);
	const address = href.slice(0, href.length - hash.length);
	return (target, word) =>
		new Promise((resolve, reject) => {
			let asks = gathering.get(address);
			if (!asks) {
				asks = [];
				gathering.set(address, asks);
				const all = asks;
				setTimeout(() => {
					gathering.delete(address);
					void send(address, all);
				}, GATHER_MS);
			}
			asks.push({ id: hash.slice(1), target, word: word >>> 0, resolve, reject });
		});
}
