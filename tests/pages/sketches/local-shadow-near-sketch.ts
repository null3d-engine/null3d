// A strong local light very close to curved geometry: one sphere with a double-sided standard
// material, so its near surface both casts into the light's shadow tile and receives its shadow.
// Where the shadow test lacks the depth margin that the surface's own curve needs, rings and
// speckles of self-shadow show across the lit surface. The switches name the light's kind, the
// distance from the sphere's surface to the light, the light's biases and its intensity, so a page
// measures each case.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
/** The light's kind, from the sketch module's ?kind switch. */
const kind = params.get('kind') === 'spot' ? 'spot' : 'point';

/** A switch's value as a number, or `fallback` when the switch is absent. */
function number(name: string, fallback: number): number {
	const value = params.get(name);
	return value === null ? fallback : Number(value);
}

const distance = number('distance', 0.5);
const bias = number('bias', 0.01);
const normalBias = number('normalBias', 0.02);
const intensity = number('intensity', 6);
const filter = params.get('filter') === '5' ? 5 : 3;
const doubleSided = params.get('side') !== 'single';
/** True when the sketch puts a small caster between the light and the sphere, from ?caster=on. */
const caster = params.get('caster') === 'on';

/** The sphere's radius. */
const RADIUS = 1;
/**
 * The unit direction from the sphere toward the light. `edge` places the light beside the sphere,
 * so the surface that the camera sees lies at a steep angle to the light. `front` puts it toward
 * the camera and to one side, where the point light's cube faces meet, and `z` straight toward the
 * camera, in the middle of one face.
 */
const placement = params.get('placement') ?? 'front';
const direction =
	placement === 'edge'
		? [0.92, 0.25, 0.3]
		: placement === 'z'
			? [0.05, 0.05, 0.997]
			: [0.42, 0.3, 0.86];
const length = Math.hypot(...direction);
const position = direction.map((value) => (value / length) * (RADIUS + distance)) as [
	number,
	number,
	number,
];

export default defineSketch(({ scene, materials, geometry, quality, page, debug }) => {
	quality.set({ shadowFilter: filter });
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		position: [0, 0.2, 4.2],
		target: [0, 0, 0],
		near: 0.1,
		far: 40,
	});
	scene.setActiveCamera(camera);
	const light = {
		position,
		color: '#ffffff',
		intensity,
		range: 8,
		castShadows: true,
		shadow: { bias, normalBias },
	};
	if (kind === 'spot') {
		// `away` points the cone outward from the light, so the sphere is behind it and outside it.
		const target =
			placement === 'away'
				? (position.map((value) => value * 2) as [number, number, number])
				: ([0, 0, 0] as [number, number, number]);
		scene.createSpotLight({ ...light, target, angle: 1.1, penumbra: 0 });
	} else {
		scene.createPointLight(light);
	}
	// A double-sided surface casts its own near side, so each pixel compares with its own surface.
	const shell = materials.standard({
		color: '#c8c8c8',
		roughness: 0.9,
		metalness: 0,
		doubleSided,
	});
	scene.createMesh({
		mesh: geometry.sphere({ radius: RADIUS, widthSegments: 96, heightSegments: 64 }),
		material: shell,
		castShadows: true,
		receiveShadows: true,
	});
	if (caster) {
		// A small box between the light and the sphere, off the light's axis, so its shadow lands
		// where the camera sees the lit surface. The view must darken it.
		const along = direction.map((value) => (value / length) * (RADIUS + distance * 0.4)) as [
			number,
			number,
			number,
		];
		const across: [number, number, number] = [0.18, 0.12, 0];
		scene.createMesh({
			mesh: geometry.box({ width: 0.08, height: 0.08, depth: 0.08 }),
			material: shell,
			position: [along[0] + across[0], along[1] + across[1], along[2] + across[2]],
			castShadows: true,
			receiveShadows: true,
		});
	}
	// The page names a debug view, and the sketch answers once the view's pipelines are built.
	page.onMessage((message) => {
		if (typeof message !== 'string' || !message.startsWith('view:')) return;
		debug.view(message.slice(5));
		void scene.warmUp().then(() => page.post('settled'));
	});
	void scene.warmUp().then(() => page.post('ready'));
});
