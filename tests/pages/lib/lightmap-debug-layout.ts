// The light map of the light-map debug page: its size, its boxes of texels and the light map's
// intensity, which its sketch draws and its page measures. A radiance box counts radiance texels,
// and a direction box counts the direction's texels, at half the radiance's sides.

/** A box of texels from its top left corner: `w` across and `h` down. */
export interface TexelBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

export const LIGHT_MAP = {
	/** The radiance's texels across and down, 20 pixels each on an 800 x 600 canvas. */
	width: 40,
	height: 30,
	/** The radiance's block of exact zero texels. */
	zero: { x: 5, y: 5, w: 8, h: 7 },
	/** The ring around the zero block, of texels one step above zero. */
	ring: { x: 4, y: 4, w: 10, h: 9, texel: [1, 1, 1] },
	/** A patch of one radiance, in sRGB bytes, which the plain view shows times the intensity. */
	patch: { x: 26, y: 18, w: 10, h: 9, texel: [200, 160, 120] },
	/** The direction's block of zero texels. */
	zeroDirection: { x: 12, y: 2, w: 4, h: 4 },
	/** The direction's patch that points along x. */
	xDirection: { x: 2, y: 9, w: 4, h: 4 },
	/** The material's light-map intensity. */
	intensity: 0.5,
	/**
	 * The least radiance that the sketch's floored material gives, in the file's decoded light: the
	 * plain view draws it where the radiance is below it, the zero block among them.
	 */
	lightMapMinRadiance: 0.05,
	/**
	 * The alpha byte of each texel of the RGBM light map outside its zero block, which scales the
	 * texel's color by this over 255, times 8. The zero block holds a color under an alpha of 0.
	 */
	rgbmAlpha: 32,
} as const;

/** The sketch's other light-mapped materials, which the page draws in each light-map view. */
export const OTHER_MATERIALS = ['half', 'own', 'parallax', 'secondSet', 'rgbm', 'floor'] as const;
export type OtherMaterial = (typeof OTHER_MATERIALS)[number];
