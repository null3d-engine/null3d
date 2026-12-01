// The park's exhibits as the page names them: each one's key, its label, the add-on page it shows,
// and the point its label hangs over. The page's overlay and the sketch's stage both read this list.
import { AT, hillHeight } from './layout.ts';

export type ExhibitKey = 'terrain' | 'forest' | 'meadow' | 'fire' | 'fall' | 'car' | 'screen' | 'scan';

export interface ExhibitLabel {
	readonly key: ExhibitKey;
	/** The label's text: the add-on's name. */
	readonly name: string;
	/** Where the label hangs, in world meters. */
	readonly at: readonly [number, number, number];
	/** Credit that the label carries as its title, for an exhibit built from someone's work. */
	readonly credit?: string;
}

/** The label's id for an exhibit, which the sketch tracks and the page binds. */
export const labelId = (key: ExhibitKey) => `park-${key}`;

export const EXHIBITS: readonly ExhibitLabel[] = [
	{ key: 'terrain', name: 'Terrain', at: [150, hillHeight(150, 1000) + 30, 1000] },
	{ key: 'forest', name: 'Impostors', at: [560, hillHeight(560, 1240) + 46, 1240] },
	{ key: 'meadow', name: 'Wind and grass', at: [AT.meadowLabel[0], 19, AT.meadowLabel[1]] },
	{ key: 'fire', name: 'Particles', at: [AT.fire[0], 9, AT.fire[1]] },
	{ key: 'fall', name: 'Water', at: [AT.fall[0], 11, AT.fall[1]] },
	{ key: 'car', name: 'Car paint', at: [AT.car[0], 6.5, AT.car[1]] },
	{ key: 'screen', name: 'Screens', at: [AT.screen[0], 15.5, AT.screen[1]] },
	{
		key: 'scan',
		name: 'Gaussian splats',
		at: [AT.scan[0], 10, AT.scan[1]],
		credit: 'Bolton Priory scan by Dok11, CC BY 4.0, cropped and thinned',
	},
];
