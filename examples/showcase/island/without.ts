// The parts of the scene that a cost run leaves out, by the address's `?without=`.
import type { InstanceBatch, Mesh, SketchContext } from '@null3d/engine';
import { PARTS as EFFECT_WORDS } from './parts';

/**
 * The parts that `?without=` takes, with commas between them:
 *
 * - `trees`: the trees, their far cards and the square's old oaks.
 * - `scrub`: the bushes, the hedges, the wild scrub, the undergrowth and the climbing plants.
 * - `grass`: the banks' dry grass, the lawns, the crops, the flowers, the litter and the field stones.
 * - `town`: the houses, the roads, the walls, the harbor, the landmarks, their props and lamps, the
 *   pools' water and the cloth. The people and the vehicles stay.
 * - `sea`: the sea with its mirror, the surf and the foam.
 *
 * The effects of `parts.ts` (`ao`, `sky-fog` and the rest) are also accepted, and leave out their
 * own effect alone as the Creek's do; they are not parts of the scene. The land and the sky always
 * draw.
 */
export const PARTS = ['trees', 'scrub', 'grass', 'town', 'sea'] as const;
export type Part = (typeof PARTS)[number];

/** Reads the parts to leave out. A word that names none throws, so a cost run never times the whole scene by mistake. */
export function partsWithout(words: string | null): ReadonlySet<Part> {
	const out = new Set<Part>();
	for (const word of (words ?? '').split(',').filter(Boolean)) {
		const part = PARTS.find((name) => name === word);
		if (part) out.add(part);
		else if (!EFFECT_WORDS.some((name) => name === word))
			throw new Error(
				`island: ?without= has no part "${word}". Use ${PARTS.join(', ')} or ${EFFECT_WORDS.join(', ')}.`,
			);
	}
	return out;
}

/** Takes a call away from one object, so the scene's own later use of it changes nothing. */
const ignore = <T extends object>(drawn: T, call: keyof T): void => {
	Object.defineProperty(drawn, call, { value: () => {} });
};

/**
 * Leaves a mesh or a batch out of every view: the camera's, the shadow maps' and the mirror's. It
 * stays out when the scene sets its layers or its row count afterwards, as the island does for the
 * plants that the sea's mirror leaves out and for the lamps.
 */
const leaveOut = (drawn: Mesh | InstanceBatch): void => {
	if ('setVisible' in drawn) {
		drawn.setVisible(false);
		ignore(drawn, 'setVisible');
		return;
	}
	// A batch has no visibility of its own. One on no layer draws in no view.
	drawn.setLayers(0);
	ignore(drawn, 'setLayers');
};

/**
 * The context to build a part with. A part that the address leaves out builds as always, so nothing
 * that reads it changes, and no mesh or batch of it draws. Every other part gets the sketch's own
 * context.
 */
export function contextOf(
	ctx: SketchContext,
	part: Part,
	omitted: ReadonlySet<Part>,
): SketchContext {
	if (!omitted.has(part)) return ctx;
	const scene = new Proxy(ctx.scene, {
		get(own, key) {
			const value = Reflect.get(own, key, own);
			if (typeof value !== 'function') return value;
			const call = value.bind(own);
			if (key === 'createMesh' || key === 'createInstances')
				return (...given: unknown[]) => {
					const drawn = call(...given);
					leaveOut(drawn);
					return drawn;
				};
			// The grass on WebGPU: copies whose places a compute pass writes. A mesh or a batch places them.
			if (key === 'addComputeInstances')
				return async (...given: unknown[]) => {
					const drawn = await call(...given);
					leaveOut(drawn.object);
					return drawn;
				};
			return call;
		},
	});
	return new Proxy(ctx, {
		get: (own, key) => (key === 'scene' ? scene : Reflect.get(own, key, own)),
	});
}
