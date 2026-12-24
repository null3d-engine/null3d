// The bounce light of a demo: a light probe grid that follows the hour, from a file that ships
// beside the demo. The file loads after the first picture, and the grid's light fades in, so the
// start downloads nothing for it and no frame waits. `?bake-grid` in the page's address bakes the
// grid from the scene instead and hands the file's bytes to `bun tools/bake-grid.ts`, which saves them.
import type { BakeProbesOptions, SketchContext } from '@null3d/engine';
import { BAKED_END, BAKED_PART } from './bounce-grid-words';

/** The characters of one part, which one console message carries. */
const PART = 1 << 20;
/** How long the grid's light takes to fade in, in seconds. */
const FADE = 1;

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
 * scene. A page that holds one picture waits for `ready` before its first frame, and the light is
 * then whole from that frame on.
 */
export function bounceGrid(
	{ scene, assets, time, engine }: SketchContext,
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
	let from = 0;
	const ready = assets.loadLightProbeGrid(file, { group: 'bounce-light' }).then((loaded) => {
		grid = loaded;
		// A held picture draws one moment, whatever its time, so its light is whole at once.
		from = time.now > 0 && !engine.held ? time.now : time.now - FADE;
	});
	const update = (): void => {
		if (!grid) return;
		grid.environmentWeight = Math.min(1, (time.now - from) / FADE);
		scene.setLightProbeGrid(grid);
		if (grid.environmentWeight === 1) grid = undefined;
	};
	return { update, ready: told(ready) };
}
