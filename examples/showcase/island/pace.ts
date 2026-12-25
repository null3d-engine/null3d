// The pace at which a live page stands the parts that arrive after its first frame. Each part brings
// shaders that the GPU has not built. Asked for all at once, they can fill a phone's GPU process for
// minutes and freeze the page. So a part waits until the shaders of the parts before it are built.
import type { Scene } from '@null3d/engine';

/** Resolves once the shaders of all that stands in the scene are built. */
export type Pace = () => Promise<void>;

/** The pace of a page that draws nothing until every part stands. */
export const atOnce: Pace = async () => {};

/** Makes the pace of a live page. The callers take turns, in the order that they asked in. */
export function inTurns(scene: Pick<Scene, 'warmUp'>): Pace {
	let turn = Promise.resolve();
	return () => {
		turn = turn.then(() => scene.warmUp());
		return turn;
	};
}
