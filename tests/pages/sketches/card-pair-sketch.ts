// One showcase plant stood alone at the origin for the card check: its mesh, or the engine's
// octahedral card baked from it. ?kind=, ?mode=, ?dist= and ?scale=. ?tilt= and ?turn= set the
// camera's height and heading in degrees, ?shadows=on lets the sun cast, ?lights=off draws the
// plant unlit, black against the sky, so the frame measures its cover alone, and ?views=1 draws
// the card from its nearest view.
import { type Camera, defineSketch } from '@null3d/engine';
import { createImpostors } from '@null3d/impostors';
import { createWind } from '@null3d/wind';
import { partsOf, standPart, swayingPart } from '../../../examples/lib/blender-models';
import { createSway } from '../../../examples/lib/sway';
import { loadPlantCard, type PlantKind } from '../../../examples/showcase/island/models';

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
	const value = Number(params.get(name) ?? Number.NaN);
	return Number.isFinite(value) ? value : fallback;
};
const kind = (params.get('kind') ?? 'stone-pine') as PlantKind;
const mode = params.get('mode') === 'card' ? 'card' : 'mesh';
let distance = number('dist', 150);
const size = number('scale', 1);
/** The roughness that the card lights with, or the bake's when the query gives none. */
const roughness = params.has('roughness') ? number('roughness', 1) : undefined;
/** The file that holds this plant: the oleander is in the shrubs file, the rest in the trees file. */
const glb = `/samples/sources/showcase/island/${kind === 'oleander' ? 'shrubs' : 'trees'}.glb`;
/** The camera's heading round the plant and its height above the crown, in degrees. */
let turn = (number('turn', 45) * Math.PI) / 180;
let tilt = params.has('tilt') ? (number('tilt', 0) * Math.PI) / 180 : undefined;
const shadows = params.get('shadows') === 'on';
const lit = params.get('lights') !== 'off';
/** The views that the card blends: 1 draws the nearest alone, and any other value blends three. */
const views = Number(params.get('views'));
// EXPERIMENT: ?boost=off draws the leaves with no alpha boost, and ?leafmap= swaps the leaf map.
const boost = params.get('boost') !== 'off';
const leafMap = params.get('leafmap');
// EXPERIMENT: once the page posts 'go', ?orbit= turns the camera by that many degrees a frame and
// ?dolly= moves it that many meters nearer a frame; each moved frame posts its count.
const orbit = (number('orbit', 0) * Math.PI) / 180;
const dolly = number('dolly', 0);
// EXPERIMENT: ?climb= raises the camera by that many degrees a frame, from its ?tilt=.
const climb = (number('climb', 0) * Math.PI) / 180;

function poseFor(camera: Camera, crownY: number): void {
	// Without a tilt the camera rises by a share of its distance, as the card check has always
	// drawn; a tilt looks down at that angle from the same distance.
	const across = tilt === undefined ? distance : Math.cos(tilt) * distance;
	const rise = tilt === undefined ? Math.sin(0.524) * distance : Math.sin(tilt) * distance;
	camera.setPosition(Math.cos(turn) * across, crownY + rise, Math.sin(turn) * across);
	camera.lookAt(0, crownY, 0);
}

export default defineSketch(async (ctx) => {
	const { scene, quality, assets } = ctx;
	// EXPERIMENT: ?tone=none draws without the tone curve, so a picture's light adds as the scene's does.
	if (params.get('tone') === 'none') ctx.post.set({ toneMapping: 'none' });
	// EXPERIMENT: ?taa=on turns temporal anti-aliasing on.
	if (params.get('taa') === 'on') ctx.post.set({ taa: true });
	scene.setBackground('#8fa6b8');
	// EXPERIMENT: ?ambient= and ?sun= scale the two lights.
	scene.createAmbientLight({ intensity: lit ? 1.6 * number('ambient', 1) : 0 });
	// EXPERIMENT: ?shadowdist= gives the sun the island's shadow settings at that distance.
	const shadowDistance = number('shadowdist', 0);
	scene.createDirectionalLight({
		intensity: lit ? 2.6 * number('sun', 1) : 0,
		castShadows: shadows,
		...(shadowDistance > 0 && {
			shadow: { distance: shadowDistance, normalBias: 1, bias: 1, contactDistance: 0.25 },
		}),
	});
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
	let moved = -1;
	ctx.page.onMessage((name) => {
		if (name === 'go') moved = 0;
	});
	const moving = {
		onUpdate() {
			if (moved < 0) return;
			moved++;
			turn += orbit;
			distance -= dolly;
			if (tilt !== undefined) tilt += climb;
			poseFor(camera, crownY);
			ctx.page.post('frame', moved);
		},
	};
	if (mode === 'card') {
		// The card that the scene's far copies draw: the atlases that the build baked from this plant.
		const card = await loadPlantCard(ctx, kind === 'oleander' ? 'shrubs' : 'trees', kind);
		if (!card) throw new Error(`the samples hold no baked card for ${kind}`);
		// EXPERIMENT: ?x= bits for the card material, and 4 turns alpha to coverage off.
		const x = number('x', 0);
		(globalThis as { __cardBits?: number }).__cardBits = x & 3;
		(globalThis as { __cardA2c?: boolean }).__cardA2c = (x & 4) === 0;
		// EXPERIMENT: ?cut=blend cuts the blended coverage of the three views, as before the pick.
		(globalThis as { __cardBlendCut?: boolean }).__cardBlendCut = params.get('cut') === 'blend';
		// EXPERIMENT: ?cut=texel picks each point's view by the picture's texels.
		(globalThis as { __cardTexelPick?: boolean }).__cardTexelPick = params.get('cut') === 'texel';
		const cards = createImpostors(ctx, {
			color: card.color,
			surface: card.surface,
			atlas: card.atlas,
			positions: [0, 0, 0],
			size: [card.size[0] * size, card.size[1] * size],
			room: card.room,
			depth: card.depth * size,
			// The card takes the sun's shadows as the island's far copies do, when the page lets it cast.
			castShadows: shadows,
			receiveShadows: shadows,
			roughness: roughness ?? card.roughness,
		});
		if (views === 1) cards.setViews(1);
		ctx.page.post('ready', { kind, mode, distance });
		return moving;
	}
	const prefab = await assets.loadGltf(glb);
	const part = partsOf(prefab);
	const model: { wood: ReturnType<typeof part>; leaves: ReturnType<typeof part> } = {
		wood: part(`${kind}-wood`),
		leaves: part(`${kind}-leaves`),
	};
	if (leafMap) {
		const map = await assets.loadTexture(`/tests/pages/cover/${kind}-leaves-${leafMap}.ktx2`, {
			colorSpace: 'srgb',
			wrap: 'repeat',
		});
		model.leaves = { ...model.leaves, maps: { ...model.leaves.maps, map } };
	}
	// The two levels that the island draws, cut at once, so the mesh here is the last one that its
	// card replaces there. The file's own coarsest level never draws in the scene.
	// EXPERIMENT: ?lod= keeps that many of the levels, and 0 draws the base mesh at every distance.
	const kept = params.has('lod') ? number('lod', 2) : 2;
	for (const part of [model.wood, model.leaves]) {
		const levels = part.mesh.levels;
		if (levels.length > 0)
			part.mesh.setLevels(
				levels.slice(0, kept).map((level) => ({ ...level, fade: false })),
				{ fade: false },
			);
	}
	// EXPERIMENT: the leaf material's boost and its alpha to coverage, read when it is made.
	(globalThis as { __swayBoost?: number }).__swayBoost = boost ? 0.25 : 0;
	(globalThis as { __swayA2c?: boolean }).__swayA2c = params.get('mesha2c') !== 'off';
	// EXPERIMENT: ?orm=off and ?nmap=off draw the leaves without their occlusion map or normal map.
	(globalThis as { __swayOrm?: boolean }).__swayOrm = params.get('orm') !== 'off';
	(globalThis as { __swayNormal?: boolean }).__swayNormal = params.get('nmap') !== 'off';
	const wind = createWind(ctx, { camera, box: 160, grid: 64 });
	const sway = createSway(ctx, { wind });
	const stands = [{ x: 0, y: 0, z: 0, yaw: 0, size }];
	const look = SWAY[kind] ?? { sway: 0.02, stiffness: 2, rustle: 0.02 };
	const bark = { ...look, rustle: 0, roughness: 1 };
	standPart(ctx, model.wood, stands, swayingPart(sway, model.wood, bark, false));
	standPart(ctx, model.leaves, stands, swayingPart(sway, model.leaves, look, true));
	ctx.page.post('ready', { kind, mode, distance });
	return moving;
});
