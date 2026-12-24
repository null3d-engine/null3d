// A box that turns, in a scene that names its later work with `ctx.engine.settleAfter`. On the
// page's 'load' message, the named work loads a texture whose file the test refuses. With
// ?work=stopped in the sketch's address, the sketch names two pieces of work that still run when
// the page destroys the engine: a load whose answer the test holds until the stop began, and one
// that the sketch's own onDestroy rejects. With ?work=setup, the setup also names work that has
// failed already. With ?work=held, the sketch marks work that holds the first frame, and that work
// ends on the page's 'load' message. The sketch posts each rejection that its thread leaves
// unhandled as 'unhandled'.
import { defineSketch } from '@null3d/engine';

const WORK = new URL(import.meta.url).searchParams.get('work');
const STOPPED = WORK === 'stopped';

export default defineSketch(({ scene, materials, geometry, assets, engine, page }) => {
	const camera = scene.createPerspectiveCamera({ position: [0, 0, 4], target: [0, 0, 0] });
	scene.setActiveCamera(camera);
	const box = scene.createMesh({
		mesh: geometry.box(),
		material: materials.unlit({ color: '#80a0ff' }),
	});
	addEventListener('unhandledrejection', (event) => page.post('unhandled', String(event.reason)));
	const asked = Promise.withResolvers<void>();
	const later = () => assets.loadTexture('/missing.png', { group: 'later' });
	page.onMessage((name) => {
		if (name !== 'load') return;
		asked.resolve();
	});
	let endWork: (() => void) | undefined;
	if (WORK === 'setup')
		engine.settleAfter(Promise.reject(new Error('the setup named work that failed')));
	if (STOPPED) {
		engine.settleAfter(
			new Promise<void>((_, reject) => {
				endWork = () => reject(new Error('the sketch ended its own work'));
			}),
		);
		engine.settleAfter(
			engine.firstFrame.then(() => {
				const load = assets.loadTexture('/held.png', { group: 'later' });
				page.post('loading');
				return load;
			}),
		);
	} else if (WORK === 'held') engine.settleAfter(asked.promise, { beforeFirstFrame: true });
	else engine.settleAfter(asked.promise.then(later));
	return {
		onUpdate(dt) {
			box.rotateY(dt);
		},
		onDestroy() {
			endWork?.();
		},
	};
});
