// The fog and lit-shaft wishes that a scene remembers while the lowest quality tier draws with a
// clear sky, and gives back when the tier ends. The scene lends its HUD controls, which turn the
// stage's fog and shafts on and off and post the switches' state.
import type { ShowcaseEffects } from './showcase-effects';

/** The part of the HUD controls that the tier's fog and shaft wishes use. */
export type TierWishControls = Pick<ShowcaseEffects, 'on' | 'set'>;

/** The fog and shaft wishes of a scene across one stay in the lowest quality tier. */
export interface TierWishes {
	/** Turns fog and shafts off in the tier, remembering the visitor's wishes. */
	enter(): void;
	/** Gives the visitor's wishes back when the tier ends. */
	leave(): void;
}

/**
 * Makes the fog and shaft wishes of a scene. Entering the tier remembers whether fog and shafts
 * were on and turns each off; leaving it puts both back. Shafts come back first, since a press
 * that turns them on also turns the fog on, and the fog then takes the wish that it had.
 */
export function tierWishes(controls: TierWishControls): TierWishes {
	let fog = true;
	let shafts = true;
	/** True between the first enter and the next leave, so a second enter keeps the saved wishes. */
	let held = false;
	return {
		enter() {
			if (held) return;
			held = true;
			fog = controls.on.fog === true;
			shafts = controls.on.shafts === true;
			if (fog) controls.set('fog', false);
			if (shafts) controls.set('shafts', false);
		},
		leave() {
			if (!held) return;
			held = false;
			controls.set('shafts', shafts);
			if (fog !== (controls.on.fog === true)) controls.set('fog', fog);
		},
	};
}
