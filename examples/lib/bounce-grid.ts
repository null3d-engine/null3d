// The bounce light of a demo: a light probe grid that follows the hour, from a file that ships
// beside the demo. No frame waits for the file, and the page's loading card does, so the light is whole
// in the first picture that a viewer sees. `?bake-grid` in the page's address bakes the
// grid from the scene instead and hands the file's bytes to `bun tools/bake-grid.ts`, which saves them.
// `?bake-check` beside it also bakes one bounce alone, and compares both grids with exact light.
import type { BakeProbesOptions, SketchContext } from '@null3d/engine';
import { BAKED_CHECK, BAKED_END, BAKED_PART } from './bounce-grid-words';

/** The characters of one part, which one console message carries. */
const PART = 1 << 20;

/** What a demo's bounce light bakes from, and where its file lies. */
export interface BounceGridOptions extends Omit<BakeProbesOptions, 'liveBounce' | 'environment'> {
	/** The address of the baked file. */
	file: string | URL;
	/**
	 * Lights every lamp at its full light, right before the bake. The lamps are dark in a page that
	 * opens by day, and the bake counts only a lamp that burns.
	 */
	light?(): void;
	/**
	 * How much of the baked lamps' light burns now, from 0 by day to 1 for the light that the bake
	 * took. Left out, the lamps burn at every hour.
	 */
	lamps?(): number;
}

/** The least change of the lamps' light that is worth a write, a step that no eye sees. */
const LAMP_STEP = 0.004;

/** A demo's bounce light: `update` runs in each frame, and `ready` resolves with the grid loaded. */
export interface BounceGrid {
	update(): void;
	/**
	 * Puts the grid back on the scene now, with the lamps' light of the moment, whatever the last
	 * update wrote. The lowest quality tier clears the grid and shows it again when the tier ends.
	 */
	show(): void;
	/** Takes the grid off the scene. The next update or show puts it back. */
	clear(): void;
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
	const { file, light, lamps, ...bake } = options;
	if (params.has('bake-grid')) {
		const ready = import('@null3d/engine')
			.then(async ({ bakeProbes }) => {
				light?.();
				const baked = bakeProbes(scene, { ...bake, liveBounce: true }).finish();
				if (params.has('bake-check')) {
					const once = bakeProbes(scene, { ...bake, liveBounce: true, bounces: 1 }).finish();
					const { checkBounce } = await import('./bounce-check');
					console.info(BAKED_CHECK + JSON.stringify(checkBounce(scene, [once, baked], bake)));
				}
				return assets.lightProbeGridFile(baked);
			})
			.then((bytes) => {
				const text = new TextDecoder().decode(bytes);
				for (let at = 0; at < text.length; at += PART)
					console.info(BAKED_PART + text.slice(at, at + PART));
				console.info(`${BAKED_END}${text.length}`);
			});
		return { update() {}, show() {}, clear() {}, ready: told(ready) };
	}
	let grid: Awaited<ReturnType<typeof assets.loadLightProbeGrid>> | undefined;
	const ready = assets.loadLightProbeGrid(file, { group: 'bounce-light' }).then((loaded) => {
		grid = loaded;
	});
	// The demo draws on without the light when the file fails, so the card opens then too.
	engine.settleAfter(ready.catch(() => {}));
	let shown = false;
	const put = (): void => {
		if (!grid) return;
		shown = true;
		grid.environmentWeight = 1;
		grid.lampIntensity = lamps?.() ?? 1;
		scene.setLightProbeGrid(grid);
	};
	const update = (): void => {
		if (!grid) return;
		const burn = lamps?.() ?? 1;
		const held = grid.lampIntensity ?? 1;
		// A step to darkness always counts, since the grid then reads fewer texels.
		if (shown && Math.abs(burn - held) < LAMP_STEP && (burn > 0 || held === 0)) return;
		put();
	};
	const show = (): void => {
		if (shown) return;
		update();
	};
	const clear = (): void => {
		shown = false;
		scene.setLightProbeGrid(null);
	};
	return { update, show, clear, ready: told(ready) };
}
