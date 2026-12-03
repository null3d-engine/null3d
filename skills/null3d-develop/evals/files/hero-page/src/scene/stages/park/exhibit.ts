// The contract between the park stage and each exhibit module. The stage imports an exhibit's
// module only when the park comes near, so the add-on that the exhibit shows downloads then and not
// before. Each exhibit builds its objects hidden; the stage warms their pipelines and then shows them.
import type { WindField } from '@null3d/wind';
import type { Frame, StageContext } from '../../stage.ts';
import type { ParkCounts } from './layout.ts';

/** The air that the meadow's wind add-on makes, for the exhibits that ride it. */
export interface ParkAir {
	readonly field: WindField;
}

/** What every exhibit's build receives. */
export interface ExhibitEnv {
	readonly sc: StageContext;
	/** The counts of the preset in use. */
	readonly counts: ParkCounts;
	/** The wind's field once the meadow has built it, or null before. */
	readonly air: () => ParkAir | null;
}

/** One exhibit of the park, built and hidden. */
export interface Exhibit {
	/** Shows or hides everything the exhibit draws, and starts or stops its work. */
	setShown(on: boolean): void;
	/** Each frame. `near` is true while the park can be on screen. */
	update?(frame: Frame, near: boolean): void;
	/** Each frame after transforms, for particle systems. */
	lateUpdate?(frame: Frame, near: boolean): void;
	/** A new quality preset's counts. */
	setCounts?(counts: ParkCounts): void;
	/** The wind field, for the meadow, which the stage hands to the exhibits built after it. */
	readonly air?: ParkAir;
}

export type ExhibitModule = { build(env: ExhibitEnv): Promise<Exhibit> };
