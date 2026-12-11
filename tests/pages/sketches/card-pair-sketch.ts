// One showcase plant stood alone at the origin for the card check: its mesh, or the engine's
// octahedral card baked from it. ?kind=, ?mode=, ?dist= and ?scale=. ?level= draws one level of the
// mesh at every distance, from 0 for the full plant, where the scene picks it by distance. ?tilt=
// and ?turn= set the camera's height and heading in degrees, and ?shadows=on lets the sun cast.
import { type Camera, defineSketch, type MeshLevel } from '@null3d/engine';
import { createImpostors } from '@null3d/impostors';
import { createWind } from '@null3d/wind';
import {
	type Part,
	partsOf,
	standPart,
	swayingLevels,
	swayingPart,
} from '../../../examples/lib/blender-models';
import { thinLeaves } from '../../../examples/lib/leaf-thinning';
import { createSway } from '../../../examples/lib/sway';
import {
	loadPlantCard,
	type PlantKind,
	THIN_PIXELS,
} from '../../../examples/showcase/island/models';

/** The crown's height above the foot, for the plants the check draws. */
const CROWN_HEIGHT: Record<string, number> = {
	cypress: 8.5,
	'stone-pine': 8,
	olive: 4,
	'holm-oak': 6,
};
/** How each plant sways, as the trees file gives it. */
const SWAY: Record<string, { sway: number; stiffness: number; rustle: number }> = {
	cypress: { sway: 0.014, stiffness: 2, rustle: 0.018 },
	'stone-pine': { sway: 0.025, stiffness: 2, rustle: 0.03 },
	olive: { sway: 0.02, stiffness: 2, rustle: 0.03 },
	'holm-oak': { sway: 0.016, stiffness: 2, rustle: 0.02 },
};

const params = new URL(import.meta.url).searchParams;
/** A query's number, or the fallback when it is missing or not a number. */
const number = (name: string, fallback: number): number => {
	const value = Number(params.get(name));
	return Number.isFinite(value) ? value : fallback;
};
const kind = (params.get('kind') ?? 'stone-pine') as PlantKind;
const mode = params.get('mode') === 'card' ? 'card' : 'mesh';
const distance = number('dist', 150);
const size = number('scale', 1);
/** The roughness that the card lights with, or the material's default when the query gives none. */
const roughness = params.has('roughness') ? number('roughness', 1) : undefined;
/** The file that holds this plant: the oleander is in the shrubs file, the rest in the trees file. */
/**
 * ?src= names another server to load the plant's file from, such as one that serves another build
 * of it, and ?reach= stretches the leaves' level errors as the island's preset does.
 */
const glb = `${params.get('src') ?? ''}/samples/sources/showcase/island/${kind === 'oleander' ? 'shrubs' : 'trees'}.glb`;
const reach = number('reach', 1);
/** The one level that the mesh draws, or undefined to pick it by distance as the scene does. */
const level = params.has('level') ? Math.max(0, Math.round(number('level', 0))) : undefined;
/** The camera's heading round the plant and its height above the crown, in degrees. */
const turn = (number('turn', 45) * Math.PI) / 180;
const tilt = params.has('tilt') ? (number('tilt', 0) * Math.PI) / 180 : undefined;
const shadows = params.get('shadows') === 'on';
/** ?thin=on thins the leaf cards with distance; ?thinpx=, ?floor= and ?band= tune it. */
const thinning = params.get('thin') === 'on';
/**
 * ?cover=wind or ?cover=unlit draws the leaves alone, black and unlit on a white sky, so a picture
 * shows only how much the cut-out covers: through the wind material, whose alpha grows in the
 * smaller mip levels, or through the engine's plain cut-out. ?leafmap= names a leaf map in
 * tests/pages/cover, `<kind>-leaves-<name>.ktx2`, to draw in place of the file's own.
 */
const cover = params.get('cover');
const leafMap = params.get('leafmap');
/** The views that the card blends: 1 draws the nearest alone, and any other value blends three. */
const views = Number(params.get('views'));

function poseFor(camera: Camera, crownY: number): void {
	// Without a tilt the camera rises by a share of its distance, as the card check has always
	// drawn; a tilt looks down at that angle from the same distance.
	const across = tilt === undefined ? distance : Math.cos(tilt) * distance;
	const rise = tilt === undefined ? Math.sin(0.524) * distance : Math.sin(tilt) * distance;
	camera.setPosition(Math.cos(turn) * across, crownY + rise, Math.sin(turn) * across);
	camera.lookAt(0, crownY, 0);
}

export default defineSketch(async (ctx) => {
	const { scene, quality, assets, materials } = ctx;
	scene.setBackground(cover ? '#ffffff' : '#8fa6b8');
	scene.createAmbientLight({ intensity: 1.6 });
	scene.createDirectionalLight({ intensity: 2.6, castShadows: shadows });
	quality.set({
		minRenderScale: 1,
		maxRenderScale: 1,
		governor: false,
		lodThreshold: 1,
		lodFade: false,
	});
	const crownY = (CROWN_HEIGHT[kind] ?? 6) * size;
	const camera = scene.createPerspectiveCamera({ fov: 45, near: 0.3, far: 4000 });
	poseFor(camera, crownY);
	scene.setActiveCamera(camera);
	if (mode === 'card') {
		// The card that the scene's far copies draw: the atlases that the build baked from this plant.
		const card = await loadPlantCard(ctx, kind === 'oleander' ? 'shrubs' : 'trees', kind);
		if (!card) throw new Error(`the samples hold no baked card for ${kind}`);
		const cards = createImpostors(ctx, {
			color: card.color,
			surface: card.surface,
			atlas: card.atlas,
			positions: [0, 0, 0],
			size: [card.size[0] * size, card.size[1] * size],
			room: card.room,
			depth: card.depth,
			// The card takes the sun's shadows as the island's far copies do, when the page lets it cast.
			castShadows: shadows,
			receiveShadows: shadows,
			...(roughness !== undefined && { roughness }),
		});
		if (views === 1) cards.setViews(1);
		ctx.page.post('ready', { kind, mode, distance });
		return { onUpdate() {} };
	}
	const prefab = await assets.loadGltf(glb);
	const part = partsOf(prefab);
	/**
	 * A part as one of its levels draws it: the level's mesh in the part's place, with the textures
	 * of the last material that a level up to it names, or the part.
	 */
	const atLevel = (named: Part): Part => {
		if (level === undefined || level === 0) return named;
		const chosen = named.mesh.levels[level - 1];
		if (!chosen) throw new Error(`${named.name} has no level ${level}`);
		const maps = named.levelMaps.slice(0, level).findLast((own) => own !== undefined);
		return { ...named, mesh: chosen.mesh, maps: maps ?? named.maps, levelMaps: [] };
	};
	const model = {
		wood: atLevel(part(`${kind}-wood`)),
		leaves: atLevel(part(`${kind}-leaves`)),
	};
	const wind = createWind(ctx, { camera, box: 160, grid: 64 });
	const sway = createSway(ctx, { wind });
	const stands = [{ x: 0, y: 0, z: 0, yaw: 0, size }];
	const look = SWAY[kind] ?? { sway: 0.02, stiffness: 2, rustle: 0.02 };
	const bark = { ...look, rustle: 0, roughness: 1 };
	// The two levels that the island draws, cut at once, so the mesh here is the last one that its
	// card replaces there. The file's own coarsest level never draws in the scene. A page that names
	// a level draws that level alone, at every distance.
	const drawn = (levels: readonly MeshLevel[]) =>
		levels.slice(0, 2).map((own) => ({ ...own, fade: false }));
	if (level === undefined) {
		if (model.wood.mesh.levels.length > 0)
			model.wood.mesh.setLevels(drawn(model.wood.mesh.levels), { fade: false });
		if (model.leaves.mesh.levels.length > 0)
			model.leaves.mesh.setLevels(
				drawn(swayingLevels(sway, model.leaves, look, true)).map((own) => ({
					...own,
					...(own.error !== undefined && { error: own.error * reach }),
				})),
				{ fade: false },
			);
	} else
		for (const part of [model.wood, model.leaves])
			if (part.mesh.levels.length > 0) part.mesh.setLevels([]);
	if (cover === 'wind' || cover === 'unlit') {
		const map = leafMap
			? await assets.loadTexture(`/tests/pages/cover/${kind}-leaves-${leafMap}.ktx2`, {
					colorSpace: 'srgb',
					wrap: 'repeat',
				})
			: model.leaves.maps.map;
		const material =
			cover === 'unlit'
				? materials.unlit({
						color: 0x000000,
						...(map && { map }),
						alphaMode: 'mask',
						alphaCutoff: 0.5,
						doubleSided: true,
						fog: false,
						toneMapped: false,
					})
				: swayingPart(
						sway,
						{ ...model.leaves, maps: { ...model.leaves.maps, ...(map && { map }) } },
						{ ...look, coverView: true },
						true,
					);
		standPart(ctx, model.leaves, stands, material);
		ctx.page.post('ready', { kind, mode, distance });
		return { onUpdate() {} };
	}
	standPart(ctx, model.wood, stands, swayingPart(sway, model.wood, bark, false));
	if (thinning && level === undefined) {
		const began = performance.now();
		const thinned = thinLeaves(ctx, model.leaves, {
			...(params.has('thinpx') && { pixels: number('thinpx', 12) }),
			...(!params.has('thinpx') &&
				THIN_PIXELS[kind] !== undefined && { pixels: THIN_PIXELS[kind] }),
			...(params.has('floor') && { floor: number('floor', 1 / 16) }),
			...(params.has('band') && { band: number('band', 0.3) }),
			...(params.has('pull') && { pull: number('pull', 0.5) }),
		});
		const took = performance.now() - began;
		standPart(ctx, thinned.part, stands, swayingPart(sway, thinned.part, look, true, thinned.thin));
		const meters = model.leaves.scale[1] * size;
		console.log(
			`thin ${kind}: ${thinned.cards} cards, side ${(thinned.cardSize * meters).toFixed(2)} m, start ${(thinned.thin.start * meters).toFixed(1)} m, radius ${(thinned.thin.radius * meters).toFixed(2)} m, levels ${thinned.levels.map((l) => `${l.share}@${(l.distance * meters).toFixed(0)} m`).join(' ')}, ${took.toFixed(0)} ms to rank`,
		);
	} else standPart(ctx, model.leaves, stands, swayingPart(sway, model.leaves, look, true));
	ctx.page.post('ready', { kind, mode, distance });
	// ?figures=on logs the frame's mean triangles and draws every thirty frames, over every pass.
	if (params.get('figures') !== 'on') return { onUpdate() {} };
	let frames = 0;
	return {
		onUpdate() {
			const figures = ctx.debug.frameStats();
			if (++frames % 30 === 0)
				console.log(
					`thin figures: ${Math.round(figures.triangles)} triangles, ${Math.round(figures.drawCalls)} draws`,
				);
		},
	};
});
