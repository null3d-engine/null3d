// The Gaussian splats exhibit: a real scan of a ruined priory, drawn by @null3d/splats, standing in
// the park's lawn as the ruins it shows stand in theirs. The scan is Dok11's drone scan of Bolton
// Priory (CC BY 4.0), cropped round the ruins and thinned to the most covering splats of each part,
// in one SPZ file of about one and a half megabytes. Its colors are the photographs' daylight: the
// add-on draws them unlit and gives no tint, so after dusk the ruins stand as if floodlit.
import { createSplats } from '@null3d/splats';
import type { Exhibit, ExhibitEnv } from './exhibit.ts';
import { AT, lawnHeight } from './layout.ts';

/** The scan's file, which public/assets/park/ serves beside its licence note. */
const URL_SCAN = '/assets/park/priory.spz';
/** How far the scan's own ground sits above the lawn, so the scan's grass meets the lawn's. */
const LIFT = 0.35;

export async function build({ sc, counts }: ExhibitEnv): Promise<Exhibit> {
	const [x, z] = AT.scan;
	const splats = await createSplats(sc.ctx, { url: URL_SCAN, origin: [x, lawnHeight(x, z) + LIFT, z], softness: 0.4 });
	splats.setBudget(counts.splats);
	const eye = new Float32Array(3);
	sc.camera.getPosition(eye);
	splats.update(eye);
	await splats.ready;
	const rows = splats.draw.batch;
	rows.setLayers(0);

	let shown = false;
	let near = false;
	const apply = () => rows.setLayers(shown && near ? 1 : 0);
	return {
		setShown(on) {
			shown = on;
			apply();
		},
		setCounts(next) {
			splats.setBudget(next.splats);
		},
		update(frame, isNear) {
			if (isNear !== near) {
				near = isNear;
				apply();
			}
			if (!near || !shown) return;
			eye.set(frame.eye);
			splats.update(eye);
		},
	};
}
