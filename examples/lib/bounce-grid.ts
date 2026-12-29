// The bounce light of a demo: a light probe grid that follows the hour, from a file that ships
// beside the demo. No frame waits for the file, and the page's loading card does, so the light is whole
// in the first picture that a viewer sees. `?bake-grid` in the page's address bakes the
// grid from the scene instead and hands the file's bytes to `bun tools/bake-grid.ts`, which saves them.
import type { BakeProbesOptions, SketchContext } from '@null3d/engine';
import { BAKED_END, BAKED_PART } from './bounce-grid-words';

/** The characters of one part, which one console message carries. */
const PART = 1 << 20;

/** What a demo's bounce light bakes from, and where its file lies. */
export interface BounceGridOptions extends Omit<BakeProbesOptions, 'liveBounce' | 'environment'> {
	/** The address of the baked file. */
	file: string | URL;
}

/** A demo's bounce light: `update` runs in each frame, and `ready` resolves with the grid loaded. */
export interface BounceGrid {
	update(): void;
	readonly ready: Promise<void>;
}

/** Prints a failure that the demo may not wait for: it then draws on without its bounce light. */
function told(ready: Promise<void>): Promise<void> {
	ready.catch((error: unknown) => console.error(error));
	return ready;
}

/**
 * Lights a demo with its baked grid. Call it once every object that the bake counts is in the
 * scene, and before the scene settles, since the page's loading card waits for the file. A page that
 * holds one picture waits for `ready` before its first frame. The light is whole from the first
 * `update` after the file is in.
 */
export function bounceGrid(
	{ scene, assets, engine }: SketchContext,
	params: URLSearchParams,
	options: BounceGridOptions,
): BounceGrid {
	const { file, ...bake } = options;
	if (params.has('bake-grid')) {
		const ready = import('@null3d/engine')
			.then(({ bakeProbes }) =>
				assets.lightProbeGridFile(bakeProbes(scene, { ...bake, liveBounce: true }).finish()),
			)
			.then((bytes) => {
				const text = new TextDecoder().decode(bytes);
				for (let at = 0; at < text.length; at += PART)
					console.info(BAKED_PART + text.slice(at, at + PART));
				console.info(`${BAKED_END}${text.length}`);
			});
		return { update() {}, ready: told(ready) };
	}
	let grid: Awaited<ReturnType<typeof assets.loadLightProbeGrid>> | undefined;
	const ready = assets.loadLightProbeGrid(file, { group: 'bounce-light' }).then((loaded) => {
		grid = loaded;
	});
	// The demo draws on without the light when the file fails, so the card opens then too.
	engine.settleAfter(ready.catch(() => {}));
	const update = (): void => {
		if (!grid) return;
		grid.environmentWeight = 1;
		scene.setLightProbeGrid(grid);
		grid = undefined;
	};
	return { update, ready: told(ready) };
}
