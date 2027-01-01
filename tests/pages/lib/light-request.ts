// What the light reference page asks of its sketch, and what the sketch answers.
import type { LightScenePlan, LightSpot } from '../../lib/light-reference-scenes';
import type { Rgb } from '../../lib/light-survey';

/** One measurement: the scene's plan, the spot, and how many paths each card and pixel takes. */
export interface LightRequest {
	plan: LightScenePlan;
	spot: LightSpot;
	paths: number;
	/** A traced picture of the view: the engine's pixels per side of one of its own, and its paths. */
	picture?: { scale: number; paths: number };
	seed: number;
}

/** The light on one card, as the linear color of a white, matte surface. */
export interface CardLight {
	name: string;
	point: Rgb;
	normal: Rgb;
	/** What the engine draws, and what it draws without its screen-space bounce light, where that is on. */
	engine: Rgb;
	withoutScreen?: Rgb;
	/** What the tracer finds, and its parts by `partAt` of tests/lib/light-tracer.ts. */
	reference: Rgb;
	/** The standard error of the paths' noise, which holds no other error. */
	error: number;
	/** The part of the light, as the mean of its channels, that met a surface with guessed looks. */
	guessed: number;
	parts: number[];
	/** The paths that still carried light at the last bounce. */
	cut: number;
}

/** The engine's view and the traced one, in linear light, three numbers per pixel from the top. */
export interface LightPicture {
	width: number;
	height: number;
	engine: Float32Array;
	reference: Float32Array;
}

/** What the survey found of one kind of leaf card. */
export interface LeafKind {
	name: string;
	/** The pixels that show this kind alone. */
	read: number;
	/** The pixels left out, since another kind stands behind this one there. */
	mixed: number;
	/** True where some pixel gave the kind its color, and false where it takes a mean. */
	colored: boolean;
}

export interface LightResult {
	cards: CardLight[];
	picture?: LightPicture;
	/** The sky's nine harmonics, three numbers each. */
	sky: number[];
	suns: { toward: number[]; color: number[] }[];
	lamps: number;
	/** How many of the surfaces that light met took their looks from each of `RUNGS` of tests/lib/light-survey.ts. */
	found: number[];
	/** The surfaces that no picture showed, which count as black. */
	unknown: number;
	/** The meshes and rows that `setDrawRange` hides from the eye, which no ray meets. */
	hidden: number;
	/** The share of a leaf card that stops light, and the leaves' mean color, over all that the pictures show. */
	leafCover?: number;
	leafColor?: Rgb;
	/** Each kind of leaf card that a ray of the survey meets. */
	leafKinds?: LeafKind[];
	paths: number;
}
