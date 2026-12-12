// Impostors and merged far geometry: a pine forest on rolling hills at golden hour, drawn three
// ways by distance. The nearest trees are level-of-detail meshes in one instance batch. The middle
// band is the same pine at its coarsest level, merged into one mesh per grid cell, so a whole cell
// draws in one call. The far band is one batch of impostor cards baked from the pine's own mesh,
// handing over from meshes to cards through a shared band. Press L for detail meshes instead.
import { defineSketch, timeOfDay } from '@null3d/engine';
import {
	createImpostors,
	farCellGroups,
	handOverToCards,
	mergeFarGeometry,
} from '@null3d/impostors';
import { interact } from '../lib/interact';
import {
	atlasTextures,
	BAND_OVERLAP,
	bands,
	CARD_EDGE,
	CELL,
	fillTrees,
	fly,
	hills,
	impostorAtlases,
	NEAR_EDGE,
	PINE_ROUGHNESS,
	pineArrays,
	pineWithLevels,
	place,
	SIDE,
	type Tree,
	turnSun,
} from './forest';

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, textures, post, input, time, page } = ctx;
	const day = timeOfDay('goldenHour', { heading: 2.2 });
	scene.setBackground({ sky: { ...day.sky, cloudCoverage: 0.3 } }, { intensity: day.skyIntensity });
	scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity * 0.7 });
	scene.setFog({ color: [0.36, 0.29, 0.24], density: 0.00045, heightFalloff: 0.01 });
	post.set({
		exposure: day.exposure * 1.15,
		bloom: { intensity: 0.18, threshold: 1 },
		vignette: {},
	});
	const camera = scene.createPerspectiveCamera({ fov: 52, near: 0.5, far: 4000 });
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, { target: [0, 10, 0], groundY: 0 });
	const sun = scene.createDirectionalLight({
		...day.light,
		// From the sky to the ground, low, and to the left of the opening view.
		direction: [0.55, -0.32, 0.77],
		castShadows: true,
		shadow: { distance: 120 },
	});
	scene.createAmbientLight(day.ambient);

	const wood = materials.standard({
		vertexColors: true,
		roughness: PINE_ROUGHNESS,
		doubleSided: true,
	});
	scene.createMesh({
		mesh: hills(geometry, SIDE),
		material: materials.standard({ vertexColors: true, roughness: 0.95 }),
		receiveShadows: true,
	});
	const { near, middle, far } = bands();

	// The near band: one batch whose base mesh names its coarser levels, so each tree picks its
	// own level every frame.
	const pines = scene.createInstances(pineWithLevels(geometry), near.length, {
		material: wood,
		castShadows: true,
		receiveShadows: true,
	});
	fillTrees(pines, near);
	// The near band and the merged cells overlap by one band, each fading through the other's edge.
	pines.setDrawRange(0, NEAR_EDGE + BAND_OVERLAP);

	// The middle band: the coarsest level of the same pine, merged into one mesh per grid cell.
	const coarsest = pineArrays(3);
	const centers = middle.map((tree) => [tree.x, tree.y, tree.z] as const);
	for (const group of farCellGroups(centers, CELL)) {
		const parts = group.map((k) => ({ arrays: coarsest, transform: place(middle[k] as Tree) }));
		const mesh = geometry.fromArrays({ ...mergeFarGeometry(parts), computeNormals: true });
		scene.createMesh({ mesh, material: wood }).setDrawRange(NEAR_EDGE - BAND_OVERLAP, CARD_EDGE);
	}

	// The far band: one batch of cards. Each blends the three atlas views nearest the camera and is
	// lit by the sun that the scene has now, so the band follows a moving sun with the meshes.
	const picture = impostorAtlases();
	const { color: atlas, surface } = atlasTextures(textures, picture);
	const cards = createImpostors(
		{ scene, materials, geometry },
		{
			color: atlas,
			surface,
			atlas: picture.atlas,
			size: picture.size,
			room: picture.room,
			offset: picture.offset,
			positions: far.flatMap((tree) => [tree.x, tree.y, tree.z]),
			turn: far.map((tree) => tree.turn),
			depth: picture.depth,
			roughness: picture.roughness,
			alphaMode: 'mask',
		},
	);
	for (const [k, tree] of far.entries())
		cards.batch.scales.set([tree.scale * picture.size[0], tree.scale * picture.size[1], 1], k * 3);
	cards.markDirty(0, far.length);

	// L swaps the far band between the cards and a batch of detail meshes, for comparison.
	const detail = scene.createInstances(pineWithLevels(geometry), far.length, { material: wood });
	fillTrees(detail, far);
	// The hand-over: the meshes draw the far trees up to the switch, and the cards draw them from
	// just before it, so the fade of each edge hides the swap.
	const SWITCH = CARD_EDGE + 60;
	handOverToCards(detail, cards.batch, SWITCH);
	let cardsOn = true;
	// T sweeps the sun, and the cards' light follows it: the bake holds no sun at all.
	let sweeping = false,
		hour = 0.35;

	return {
		onUpdate(dt) {
			if (input.wasPressed('KeyT')) {
				sweeping = !sweeping;
				page.post('toast', `Sun sweep: ${sweeping ? 'on' : 'off'}`);
			}
			if (sweeping) {
				hour = (hour + dt * 0.03) % 1;
				turnSun(sun, hour);
			}
			if (input.wasPressed('KeyL')) {
				cardsOn = !cardsOn;
				page.post('toast', `Far cards: ${cardsOn ? 'on' : 'off, every tree draws as a mesh'}`);
				if (cardsOn) {
					cards.batch.setActiveCount(far.length);
					handOverToCards(detail, cards.batch, SWITCH);
				} else {
					// Every far tree draws as its mesh, past the switch too.
					cards.batch.setActiveCount(0);
					detail.setDrawRange(0, Number.POSITIVE_INFINITY);
				}
			}
			if (!view.userCamera) fly(camera, time.now);
			view.update(dt);
		},
	};
});
