// Where the surface masks page's planes stand, which its sketch places and its page reads.

/** The mask rules, one for each column. */
export const RULES = ['moss', 'dirt', 'rust', 'wear'] as const;

/** The world places of the four columns and the four rows of planes. */
export const COLUMNS = [-1.2, -0.4, 0.4, 1.2] as const;
export const ROWS = {
	masked: 0.84,
	control: 0.28,
	negative: -0.28,
	negativeControl: -0.84,
} as const;

/** The world height that the view shows. */
export const VIEW_HEIGHT = 2.4;
