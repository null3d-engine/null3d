// What the sea's mirror leaves out.
import { INTERIOR_LAYER } from '../../lib/layers';

/**
 * Takes a batch out of the sea's mirror. The camera and the sun still draw it. It suits what lies
 * close to the ground, such as litter, grass and low plants. The pots and tables on the quay stay
 * mirrored, because they stand high enough to show over its edge from the water.
 */
export function unmirrored<T extends { setLayers(mask: number): void }>(batch: T): T {
	batch.setLayers(INTERIOR_LAYER);
	return batch;
}
