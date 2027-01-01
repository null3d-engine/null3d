// The fog and shaft wishes that a scene remembers across a stay in the lowest quality tier. These
// checks drive the real helper with a stand-in HUD, which behaves as the shared switch does when a
// press of Shafts turns the fog on with them.
import { describe, expect, it } from 'bun:test';
import { tierWishes } from './tier-wishes';

/** HUD controls that record each switch, turning fog on with shafts as the shared switch does. */
function hud(start: { fog: boolean; shafts: boolean }) {
	const on: Record<string, boolean> = { ...start };
	const calls: string[] = [];
	return {
		on,
		calls,
		set(id: string, lit: boolean) {
			calls.push(`${id} ${lit}`);
			on[id] = lit;
			if (id === 'shafts' && lit && on.fog === false) {
				on.fog = true;
				calls.push('fog true');
			}
		},
	};
}

describe('the tier’s fog and shaft wishes', () => {
	it('turns both off in the tier and gives both back when it ends', () => {
		const controls = hud({ fog: true, shafts: true });
		const wishes = tierWishes(controls);
		wishes.enter();
		expect(controls.on).toMatchObject({ fog: false, shafts: false });
		wishes.leave();
		expect(controls.on).toMatchObject({ fog: true, shafts: true });
	});

	it('gives back shafts without fog when fog was off before the tier', () => {
		const controls = hud({ fog: false, shafts: true });
		const wishes = tierWishes(controls);
		wishes.enter();
		expect(controls.on).toMatchObject({ fog: false, shafts: false });
		wishes.leave();
		// The shared switch turns fog on with shafts; the fog takes the wish that it had.
		expect(controls.on).toMatchObject({ fog: false, shafts: true });
	});

	it('leaves both off when both were off before the tier', () => {
		const controls = hud({ fog: false, shafts: false });
		const wishes = tierWishes(controls);
		wishes.enter();
		wishes.leave();
		expect(controls.on).toMatchObject({ fog: false, shafts: false });
	});
});
