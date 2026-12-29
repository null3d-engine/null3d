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
	/** What the tracer finds, its standard error, and its parts by `partAt` of tests/lib/light-tracer.ts. */
	reference: Rgb;
	error: number;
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

export interface LightResult {
	cards: CardLight[];
	picture?: LightPicture;
	/** The sky's nine harmonics, three numbers each. */
	sky: number[];
	suns: { toward: number[]; color: number[] }[];
	lamps: number;
	/** How many surfaces took their color from their own cell, their object, or others that face their way. */
	found: number[];
	/** The surfaces that no picture showed, which count as black. */
	unknown: number;
	/** The share of a leaf card that stops light, over all that the pictures show. */
	leafCover?: number;
	paths: number;
}
