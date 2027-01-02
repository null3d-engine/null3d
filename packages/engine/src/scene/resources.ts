// Meshes and materials, created through `ctx.geometry` and `ctx.materials`. Each is created once
// and shared by any number of objects and instance batches.

import { CARD_WIDTH_SHARE, cardExtent } from '../../levels/cards.js';
import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import {
	LEVEL_SWITCH_CARDS,
	LEVEL_SWITCH_COVERAGE,
	LEVEL_SWITCH_DISTANCE,
	LEVEL_SWITCH_ERROR,
	LEVEL_SWITCH_ERROR_FLAT_TO_SUN,
	LEVELS_MAX,
	MAP_ROW_SLOT_ANISOTROPY,
	MAP_ROW_SLOT_BUMP,
	MAP_ROW_SLOT_COAT,
	MAP_ROW_SLOT_COAT_NORMAL,
	MAP_ROW_SLOT_COAT_ROUGHNESS,
	MAP_ROW_SLOT_DISPLACEMENT,
	MAP_ROW_SLOT_IRIDESCENCE,
	MAP_ROW_SLOT_IRIDESCENCE_THICKNESS,
	MAP_ROW_SLOT_SHEEN_COLOR,
	MAP_ROW_SLOT_SHEEN_ROUGHNESS,
	MAP_ROW_SLOT_THICKNESS,
	MAP_ROW_SLOT_TRANSMISSION,
	MAP_SLOT_ANISOTROPY,
	MAP_SLOT_BASE_COLOR,
	MAP_SLOT_BUMP,
	MAP_SLOT_COAT,
	MAP_SLOT_COAT_NORMAL,
	MAP_SLOT_COAT_ROUGHNESS,
	MAP_SLOT_DIFFUSE_TRANSMISSION,
	MAP_SLOT_DIFFUSE_TRANSMISSION_COLOR,
	MAP_SLOT_DISPLACEMENT,
	MAP_SLOT_EMISSIVE,
	MAP_SLOT_IRIDESCENCE,
	MAP_SLOT_IRIDESCENCE_THICKNESS,
	MAP_SLOT_LIGHT,
	MAP_SLOT_LIGHT_MAP_DIRECTION,
	MAP_SLOT_METAL_ROUGH,
	MAP_SLOT_NORMAL,
	MAP_SLOT_OCCLUSION,
	MAP_SLOT_SHEEN_COLOR,
	MAP_SLOT_SHEEN_ROUGHNESS,
	MAP_SLOT_SPECULAR_COLOR,
	MAP_SLOT_SPECULAR_INTENSITY,
	MAP_SLOT_THICKNESS,
	MAP_SLOT_TRANSMISSION,
	MATERIAL_FEATURE_ADDITIVE,
	MATERIAL_FEATURE_ALPHA_HASH,
	MATERIAL_FEATURE_ALPHA_MASK,
	MATERIAL_FEATURE_ALPHA_TO_COVERAGE,
	MATERIAL_FEATURE_ANISOTROPY,
	MATERIAL_FEATURE_BLEND,
	MATERIAL_FEATURE_CASTER_COVERAGE,
	MATERIAL_FEATURE_CASTS_BOTH_FACES,
	MATERIAL_FEATURE_COAT_SHEEN,
	MATERIAL_FEATURE_DECAL,
	MATERIAL_FEATURE_DOUBLE_SIDED,
	MATERIAL_FEATURE_FLAT_SHADING,
	MATERIAL_FEATURE_IRIDESCENCE,
	MATERIAL_FEATURE_MOVING_VERTICES,
	MATERIAL_FEATURE_MULTIPLY,
	MATERIAL_FEATURE_NO_COLOR_WRITE,
	MATERIAL_FEATURE_NO_CONTACT_SHADOWS,
	MATERIAL_FEATURE_NO_DEPTH_TEST,
	MATERIAL_FEATURE_NO_DEPTH_WRITE,
	MATERIAL_FEATURE_NO_FOG,
	MATERIAL_FEATURE_NO_TONE_MAP,
	MATERIAL_FEATURE_PARALLAX,
	MATERIAL_FEATURE_SCENE_DEPTH,
	MATERIAL_FEATURE_SHADOW_CATCHER,
	MATERIAL_FEATURE_SINGLE_PASS,
	MATERIAL_FEATURE_STILL_CASTER,
	MATERIAL_FEATURE_SUBSURFACE,
	MATERIAL_FEATURE_TRANSLUCENCY,
	MATERIAL_FEATURE_TRANSMISSION,
	MATERIAL_FEATURE_VERTEX_COLORS,
	MATERIAL_FEATURE_WEIGHTED,
	MATERIAL_FEATURE_WIREFRAME,
	MATERIAL_FLAG_LIGHT_MAP_RGBM,
	MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE,
	MATERIAL_FLAG_NO_PROBES,
	MATERIAL_PARAM_ALPHA_COVERAGE_SHIFT,
	MATERIAL_PARAM_ALPHA_CUTOFF,
	MATERIAL_PARAM_ANISOTROPY,
	MATERIAL_PARAM_ANISOTROPY_ROTATION,
	MATERIAL_PARAM_ATTENUATION_COLOR,
	MATERIAL_PARAM_ATTENUATION_DISTANCE,
	MATERIAL_PARAM_CLEARCOAT,
	MATERIAL_PARAM_CLEARCOAT_NORMAL_SCALE,
	MATERIAL_PARAM_CLEARCOAT_ROUGHNESS,
	MATERIAL_PARAM_COLOR,
	MATERIAL_PARAM_DECAL_EDGE_FADE,
	MATERIAL_PARAM_DECAL_FADE_END,
	MATERIAL_PARAM_DECAL_FADE_START,
	MATERIAL_PARAM_DECAL_MODE,
	MATERIAL_PARAM_DIFFUSE_TRANSMISSION,
	MATERIAL_PARAM_DIFFUSE_TRANSMISSION_COLOR,
	MATERIAL_PARAM_DISPERSION,
	MATERIAL_PARAM_EMISSIVE,
	MATERIAL_PARAM_EMISSIVE_INTENSITY,
	MATERIAL_PARAM_ENV_INTENSITY,
	MATERIAL_PARAM_HEX_TILING_SCALE,
	MATERIAL_PARAM_HEX_TILING_STRENGTH,
	MATERIAL_PARAM_IOR,
	MATERIAL_PARAM_IRIDESCENCE,
	MATERIAL_PARAM_IRIDESCENCE_IOR,
	MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MAX,
	MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MIN,
	MATERIAL_PARAM_LIGHT_MAP_BAKE_SCALE,
	MATERIAL_PARAM_LIGHT_MAP_INTENSITY,
	MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE,
	MATERIAL_PARAM_LIGHT_MAP_OFFSET,
	MATERIAL_PARAM_LIGHT_MAP_SCALE,
	MATERIAL_PARAM_MAP_UV,
	MATERIAL_PARAM_MAP_UV_STRIDE,
	MATERIAL_PARAM_METALNESS,
	MATERIAL_PARAM_NORMAL_SCALE,
	MATERIAL_PARAM_OCCLUSION_DIRECT,
	MATERIAL_PARAM_OCCLUSION_STRENGTH,
	MATERIAL_PARAM_OPACITY,
	MATERIAL_PARAM_REFLECTANCE,
	MATERIAL_PARAM_ROUGHNESS,
	MATERIAL_PARAM_SHADOW_TRANSMISSION,
	MATERIAL_PARAM_SHEEN_COLOR,
	MATERIAL_PARAM_SHEEN_ROUGHNESS,
	MATERIAL_PARAM_SPECULAR_COLOR,
	MATERIAL_PARAM_SPECULAR_INTENSITY,
	MATERIAL_PARAM_SUBSURFACE_COLOR,
	MATERIAL_PARAM_SUBSURFACE_RADIUS,
	MATERIAL_PARAM_SURFACE_MASKS,
	MATERIAL_PARAM_THICKNESS,
	MATERIAL_PARAM_TRANSMISSION,
	MATERIAL_PARAM_UV_U,
	MATERIAL_PARAM_UV_V,
	MATERIAL_PARAM_WETNESS,
	MATERIAL_PARAM_WETNESS_PACKED,
	SHADING_CUSTOM_ATTRIBUTE_SHIFT,
	SHADING_CUSTOM_BASE_COLOR,
	SHADING_CUSTOM_CASTER,
	SHADING_CUSTOM_OBJECT_IDS,
	SHADING_CUSTOM_ROW_VALUES,
	SHADING_CUSTOM_SHAPES_DEPTH,
	SHADING_CUSTOM_TEXTURE_SHIFT,
	SHADING_CUSTOM_TRANSMISSION,
	SHADING_EXTRA_SINGLE_LAYER,
	SHADING_EXTRA_TIMELESS,
	SHADING_EXTRA_UNLIT,
	SHADING_LINE,
	SHADING_LIT,
	SHADING_SPRITE,
	SHADING_TEXCOORDS,
	SHADING_UNLIT,
	SHADING_UNLIT_MAP,
	SHAPE_BOX,
	SHAPE_CAPSULE,
	SHAPE_CIRCLE,
	SHAPE_CYLINDER,
	SHAPE_PLANE,
	SHAPE_RING,
	SHAPE_SPHERE,
	SHAPE_TORUS,
} from '../generated/core';
import {
	PERMUTATION_CASTER,
	PERMUTATION_COAT_SHEEN,
	PERMUTATION_MOTION,
	PERMUTATION_ROW_VALUES,
	PERMUTATION_TRANSLUCENCY,
	PERMUTATION_TRANSMISSION,
	SIZE_MAP_ROWS,
	VERTEX_CARDS,
} from '../generated/gpu';
import type { ShaderVariants } from '../generated/shaders';
import { linearToSrgb } from '../math/color';
import { F32_LIMIT, fitsF32 } from '../math/hex';
import type { CustomShader } from '../shared/images';
import { planEnded, planStarted, planTurn } from '../shared/task-pending';
import type { WgslUpdate } from '../shared/wgsl-updates';
import { BRIGHTEST, type ColorInput, linearColor, writeHexColor, writeLinearColor } from './color';
import type { SceneInput } from './features';
import type { PiecesData } from './gltf-parse';
import type { LevelsTaskOutput, TaskLevel } from './levels-task';
import type { CoreMemory } from './memory';
import {
	arraysProblem,
	meshFromArrays,
	meshFromLevel,
	meshFromSplitLevel,
	morphTargetCount,
	movingVertices,
	type PlanningWords,
	readPlanningPart,
	replaceMeshIndices,
	setMeshPieceList,
	setMeshPieces,
	unplannedCardRecord,
	updateVertices,
	type VertexLayout,
	valuesOf,
} from './mesh-arrays';
import { checkListsRead, noteListsRead } from './missing-lists';
import { ShaderPreloads } from './shader-preloads';
import { type BuildsLoader, ShaderTemplates, type TemplateKeys } from './shader-templates';
import { Texture } from './textures';
import type {
	TextureValues,
	UniformType,
	UniformValue,
	UniformValues,
	WgslTextures,
} from './wgsl-uniforms';
import { wordLoader } from './word-builds';

/**
 * @internal What a destroy asks before it frees anything: a description of the first live object
 * or instance batch that uses one of `meshes` or `materials`, or that `rig` animates, or undefined
 * when none does. The scene answers.
 */
export interface ResourceUsers {
	userOf(
		meshes: ReadonlySet<MeshGeometry>,
		materials?: ReadonlySet<Material>,
		rig?: object,
	): string | undefined;
	/**
	 * The frame that the sketch ran last, and whether hold mode steps the frames, for work that a
	 * mesh spreads over frames.
	 */
	readonly pace?: { readonly frame: number; readonly held?: boolean };
}

/**
 * How long a mesh waits for the next frame before it hands over its next planned level anyway, in
 * ms: a page whose frames stop, as a hidden tab's do, still gets its levels.
 */
const LEVEL_FRAME_WAIT_MS = 250;

/** How often a mesh looks for the next frame while it hands over its planned levels, in ms. */
const LEVEL_FRAME_POLL_MS = 2;

/**
 * A lower level of detail of a mesh: a simpler mesh that draws in the base mesh's place. Give its
 * `error`, the `distance` at which it switches in, or the screen `coverage` under which it draws.
 * A level with a measured error, which the asset tool writes, changes the picture by under a pixel
 * at a small threshold and switches at once.
 *
 * When the governor raises the threshold above about one and a half pixels, that switch shows, and
 * such a level then fades too. A level given by a distance, by a coverage or by a hand-set error
 * fades over a short band, so its switch does not pop.
 *
 * @category api/geometry
 */
export interface MeshLevel {
	/**
	 * The simpler mesh. It has the base mesh's vertex attributes, and draws with the object's
	 * material or the level's own.
	 */
	mesh: MeshGeometry;
	/**
	 * The level's error: the largest distance between its surface and the base mesh's, in the
	 * units of the base mesh's positions. An object's scale multiplies it. The asset tool stores it
	 * for each level that `--lod` makes.
	 */
	error?: number;
	/**
	 * The distance from the camera to the nearest point of the object's bounds at which the level
	 * switches in, for an object of scale 1. The switch stays there on every screen height and at
	 * every render scale.
	 */
	distance?: number;
	/**
	 * The share of the render's height that the object's bounds cover where the level switches in,
	 * from 0 to 1: it draws while they cover less. This is `MSFT_screencoverage` in a glTF file.
	 * It stays the same on every screen height.
	 */
	coverage?: number;
	/**
	 * True to hand over between two levels in a short band past each switch distance, where a
	 * dither pattern shares the pixels between them, so a switch does not pop. False to switch at
	 * once. The default is `fade` in the options. A level with a measured error changes the
	 * picture by under a pixel while the governed threshold stays small, so its band only costs
	 * then; the engine fades such a level once the governor raises the threshold above about one
	 * and a half pixels. The glTF reader
	 * switches a file's measured error at once and fades an error that comes alone, which its
	 * author set by hand.
	 */
	fade?: boolean;
	/**
	 * @internal The share of the base mesh's leaf cards that the level keeps, for a level of a mesh
	 * of leaf cards: it holds the cards that lead their rank order, and switches in once the vertex
	 * shader has shrunk away every card past the share.
	 */
	cards?: number;
	/**
	 * @internal True for a level whose error the asset tool or the planner measured, rather than
	 * one an author set by hand. Such a level switches at once at a small threshold, and the engine
	 * fades it once the governed threshold makes its switch show.
	 */
	measured?: boolean;
	/**
	 * True for a level with an `error` whose shape the sun sees as it sees the finer levels', such as
	 * the flat quad of a card that faces the camera. The sun's shadow maps then draw this level at
	 * every distance where the finer levels before it have switched, so give it as the first of its
	 * set. The views of cameras and lamps still switch by the error. It is false by default.
	 */
	flatToSun?: boolean;
	/**
	 * The material that the level's surface draws with, where it shades more cheaply than the base
	 * mesh's. A level without one draws with the material of the level before it, and the base
	 * level draws with the object's or the batch's own material. Give a far level a material
	 * without a normal map, or with an opaque mask in place of an alpha-tested one.
	 */
	material?: Material;
}

/**
 * Options for `mesh.setLevels`.
 *
 * @category api/geometry
 */
export interface MeshLevelOptions {
	/**
	 * True to hand over between two levels in a short band past each switch distance, where a
	 * dither pattern shares the pixels between them, so a switch does not pop. False to switch at
	 * once. The default is true. A level's own `fade` overrides it. A level with a measured error
	 * fades too once the governor raises the threshold above about one and a half pixels, where
	 * its switch shows.
	 */
	fade?: boolean;
	/**
	 * The vertical field of view, in degrees, that checks the order of the levels when the mesh
	 * takes them. Each frame compares a level's error or coverage with the field of view of the
	 * view that draws it, so this option moves no switch. The default is 50, a perspective
	 * camera's default.
	 */
	fov?: number;
}

/**
 * Where a centered alpha-to-coverage fade starts below the cutoff, as a share of its width: half
 * of it, so the fade's middle lies on the cutoff.
 */
const CENTERED_SHIFT = 0.5;

/** The screen height in pixels at which the engine orders a mesh's levels when it takes them. */
const LEVEL_REFERENCE_HEIGHT = 1080;
/** The field of view in degrees at which the engine orders a mesh's levels when it takes them. */
const LEVEL_REFERENCE_FOV = 50;
/** The most lower levels a mesh takes: the core's levels, less the base mesh. */
const MAX_LOWER_LEVELS = LEVELS_MAX - 1;

/**
 * @internal The card planner's `CARD_BAND` and `CARD_MARGIN`, which a test keeps equal, here so
 * the sketch's thread works out a card level's switch without the planner's code.
 */
export const LEVEL_CARD_BAND = 0.3;
export const LEVEL_CARD_MARGIN = 1.03;

/**
 * The median card size, in mesh units, at which a level that keeps `share` of a mesh's leaf cards
 * switches in, as the card planner's `cardLevelValue` gives it.
 */
const cardLevelValue = (size: number, share: number): number =>
	(size * LEVEL_CARD_MARGIN) / Math.sqrt((1 - LEVEL_CARD_BAND) * share);

/**
 * A mesh made in code with at least this many triangles plans its levels the first time the scene
 * draws it, unless its options say `levels: false`. A smaller mesh drawn a few times costs little
 * at any distance, and each level adds draw buckets to every pipeline that draws the mesh.
 */
export const AUTOMATIC_LEVEL_TRIANGLES = 4096;

/**
 * A smaller mesh of at least `AUTOMATIC_COPY_TRIANGLES` triangles plans its levels once the copies
 * that the scene draws of it hold this many triangles together, as a batch of pebbles does.
 */
export const AUTOMATIC_DRAWN_TRIANGLES = 65_536;

/** The fewest triangles of a mesh that plans its levels because of its copies. */
export const AUTOMATIC_COPY_TRIANGLES = 256;

/**
 * The least error of a planned level, as a share of the mesh's longest side. A level that the
 * simplifier finds exact, as on a flat surface, still gives the switch a distance above 0.
 */
const LEAST_LEVEL_ERROR = 1e-6;

/** Each planned level's error is at least this many times the error of the level before it. */
const LEVEL_ERROR_GROWTH = 1.5;

/**
 * Options for `mesh.buildLevels`, and for the levels that a mesh made in code plans on its own.
 *
 * @category api/geometry
 */
export interface BuildLevelsOptions {
	/**
	 * True to thin the mesh's leaf cards with distance: its separate quads, tents of four corners
	 * and a raised middle, and quads folded along their middle. The cards take a fixed rank, whose
	 * every leading share spreads evenly over the crown. As the mesh gets smaller on the screen, it
	 * draws a smaller leading share of them: the cards past the share shrink away to a point, and
	 * the cards it keeps grow, and move in toward the crown's middle, so the crown keeps its cover
	 * and its outline. Lower levels hold leading shares of the rank order and switch in once the
	 * shader has shrunk every card that they drop, so no switch changes the picture. The mesh's
	 * other pieces, such as a trunk, stay whole in every level. The mesh needs 16 cards or more,
	 * which hold at least half its triangles. The default is false, because separate quads also
	 * build walls and floors, which thinning would leave with holes. Only a mesh made with
	 * `levels: { cards: true }` has the record that its vertex shader thins the cards by, and its
	 * positions must be floats; `buildLevels({ cards: true })` plans such a mesh again after
	 * `updateVertices`.
	 */
	cards?: boolean;
}

/**
 * The levels of detail that a mesh made in code plans on its own. By default it plans them the
 * first time the scene draws it, when it holds `geometry.automaticLevelTriangles` triangles or
 * more, or when it holds at least `geometry.automaticCopyTriangles` triangles and its copies hold `geometry.automaticDrawnTriangles` together; `false` plans none,
 * and `true` or options plan them when the mesh is made, at any size.
 *
 * `'pieces'` plans no lower levels, and sorts a mesh of 32,768 triangles or more into pieces by
 * space at its first draw, as
 * a merged far cell or a large ground whose levels come from elsewhere gains from.
 *
 * @category api/geometry
 */
export type LevelsOption = boolean | BuildLevelsOptions | 'pieces';

/**
 * @internal The fewest triangles of a list that gets pieces: the pieces planner's own
 * `PIECE_LIST_MIN_TRIANGLES`, which a test keeps equal, here so the sketch's thread reads it
 * without the planner's code.
 */
export const PIECES_MIN_TRIANGLES = 32_768;

/**
 * @internal The fewest triangles of a smaller mesh that plans facing pieces, and the fewest that
 * its copies hold together: the pieces planner's own `FACING_LIST_MIN_TRIANGLES` and
 * `FACING_DRAWN_MIN_TRIANGLES`, which a test keeps equal, here so the sketch's thread reads them
 * without the planner's code.
 */
export const FACING_PIECES_MIN_TRIANGLES = 1024;
export const FACING_PIECES_DRAWN_TRIANGLES = 65_536;

/**
 * @internal True when `copies` copies of a list of `triangles` triangles pay for its facing pieces:
 * the pieces planner's own `facingPiecesPay`, which a test keeps equal, here so the sketch's thread
 * reads it without the planner's code.
 */
export const facingCopiesPay = (triangles: number, copies: number): boolean =>
	triangles >= FACING_PIECES_MIN_TRIANGLES &&
	triangles < PIECES_MIN_TRIANGLES &&
	triangles * copies >= FACING_PIECES_DRAWN_TRIANGLES;

/** The triangles that pieces hold together. */
const piecesTriangles = (pieces: PiecesData): number =>
	pieces.triangles.reduce((sum, count) => sum + count, 0);

/** The level planner's start, which loads with the first mesh that plans its levels. */
let plannerModule: Promise<typeof import('./mesh-levels')> | undefined;

/** The level planner's start, imported once. Throws E1406 when it does not download. */
function levelPlanner(call: string): Promise<typeof import('./mesh-levels')> {
	plannerModule ??= import('./mesh-levels').catch((error: unknown) => {
		plannerModule = undefined;
		throw new EngineError(
			'E1406',
			`the level planner did not download for ${call}(): ${error instanceof Error ? error.message : String(error)}.`,
		);
	});
	return plannerModule;
}

/** The engine's coded error, which the level planner's start makes its failures with. */
const levelsError = (
	code: 'E1405' | 'E1406' | 'E1418' | 'E1420' | 'E1422' | 'E1423',
	message: string,
) => new EngineError(code, message);

/**
 * The least share of a file card mesh's cards that its crown width asks for, from the card
 * vertices' box and the card size. A file stores no crown width, so the loader reads it from the
 * card record's vertices. 1 when no width can be read, which keeps the mesh's own floor.
 */
function cardWidthFloorOf(
	positions: VertexValues,
	size: number,
	record: VertexValues | undefined,
): number {
	if (!record) return 1;
	const extent = cardExtent(valuesOf(positions).array, valuesOf(record).array);
	const width = [...extent].sort((a, b) => a - b)[1] ?? 0;
	if (!(width > 0) || !(size > 0)) return 1;
	const ratio = size / (CARD_WIDTH_SHARE * width);
	return Math.min(1, ratio * ratio);
}

/** A plan of a mesh's levels that runs on the job workers. */
interface LevelPlan {
	promise: Promise<readonly MeshLevel[]>;
	cards: boolean;
	/** True for the automatic default's plan, which a mesh's later state can refuse. */
	automatic: boolean;
}

/**
 * A mesh the engine can draw: its id in the engine core, its bounding radius, and its morph
 * targets.
 *
 * @category api/geometry
 */
export class MeshGeometry {
	/** The engine core's id, or 0 once the mesh is destroyed. */
	private liveId: number;
	/** The mesh's lower levels of detail, as `setLevels` gave them. */
	private lowerLevels: readonly MeshLevel[] = [];
	/** The vertex count and format, read from the engine core at the first update. */
	private layout: VertexLayout | undefined;
	/** The level meshes that the planner made, which the mesh owns and frees with its levels. */
	private built: MeshGeometry[] = [];
	/** True when the planned levels came from the automatic default. */
	private builtAutomatically = false;
	/** The plan that runs, if any. */
	private planning: LevelPlan | undefined;
	/** Counts the plans and the changes that end one, so a plan that a later call ended changes nothing. */
	private plans = 0;
	/**
	 * True once the mesh takes no automatic levels: its options said `levels: false`, its vertices
	 * changed, or a material that moves its vertices draws it.
	 */
	private automaticOff = false;
	/** The most triangles that the mesh holds, as it was made, for the automatic default. */
	private automaticTriangles = 0;
	/** The copies that the scene has drawn of the mesh, for the automatic default. */
	private copies = 0;
	/** True while the mesh waits for its first draw to sort its pieces alone (`levels: 'pieces'`). */
	private piecesOnly = false;
	/**
	 * True once the mesh plans its own facing pieces with no levels: a mesh whose levels come from
	 * a file or were set by hand.
	 */
	private handPieces = false;
	/** True for a mesh that a file made, whose levels and pieces come from the file. */
	private fromFile = false;
	/**
	 * The mesh's leaf cards, while its vertex shader thins them: the median card's size in mesh
	 * units, the least share of its card area that it draws, and the least share its crown's width
	 * asks for.
	 */
	private leafCards: { size: number; floor: number; widthFloor: number } | undefined;
	/** True when the file holds pieces of the mesh's list. */
	private filePieces = false;
	/**
	 * The pieces that a file holds of the mesh's smaller list, which wait until the scene's copies
	 * of the mesh, or of the base whose level it is, hold enough triangles to pay for them.
	 */
	private heldPieces: PiecesData | undefined;

	/** @internal */
	constructor(
		id: number,
		/** The distance from the mesh's bounding center (`center`) to its farthest vertex, at rest. */
		readonly radius: number,
		/** @internal */ readonly core: CoreMemory,
		/** How many morph targets the mesh has. 0 for a mesh without any. */
		readonly morphTargets = 0,
		/**
		 * The morph targets' names, in target order, or none when the mesh's arrays named none.
		 * `mesh.setMorphWeight` takes a name too.
		 */
		readonly morphTargetNames: readonly string[] = [],
		/** The geometry that made the mesh, whose scene says which objects use it. */
		private readonly maker?: Geometry,
	) {
		this.liveId = id;
	}

	/**
	 * The center of the box around the mesh's vertices at rest, in the mesh's own space. The mesh's
	 * bounding sphere lies around it with `radius`, and culling tests that sphere. A mesh whose
	 * positions start at a corner, as quantized glTF files store them, has its center away from the
	 * origin.
	 */
	get center(): readonly [number, number, number] {
		if (this.boundsCenter === undefined) {
			const { glue } = this.core;
			const id = this.id;
			this.boundsCenter = [glue.meshCenter(id, 0), glue.meshCenter(id, 1), glue.meshCenter(id, 2)];
		}
		return this.boundsCenter;
	}
	private boundsCenter: [number, number, number] | undefined;

	/** @internal The engine core's id. Throws E1101 once the mesh is destroyed. */
	get id(): number {
		if (this.liveId === 0)
			throw new EngineError('E1101', 'a call used a mesh after its destroy().');
		return this.liveId;
	}

	/** @internal True until `destroy` runs. */
	get live(): boolean {
		return this.liveId !== 0;
	}

	/**
	 * Destroys the mesh. The engine frees its GPU memory and its other data at once, and later
	 * meshes take its room. Destroy the objects and instance batches that use it first, in the same
	 * frame or before. Its lower levels go with it, since a level draws its base's vertices. Throws
	 * E1111 while one still uses it, and E1101 for a mesh that is destroyed already. Later calls
	 * that pass the mesh throw E1101.
	 */
	destroy(): void {
		const call = 'mesh.destroy';
		// A level draws its base mesh's vertices, so the base takes it along. A level that the
		// sketch destroyed itself is gone already.
		const meshes = [
			this,
			...this.lowerLevels.filter((level) => level.mesh.live).map((level) => level.mesh),
		];
		const user = this.maker?.users?.userOf(new Set(meshes));
		if (user)
			throw new EngineError(
				'E1111',
				`${call}() was called on a mesh that ${user} still uses. Destroy the objects and instance batches that use it first.`,
			);
		this.plans++;
		destroyMeshes(this.core, meshes, call);
		for (const mesh of meshes) this.maker?.forget(mesh);
	}

	/**
	 * Writes new values into one attribute of the mesh's vertices. `values` holds the attribute's
	 * values of every vertex, in the array type the mesh was made with, as `geometry.fromArrays`
	 * takes them. Only vertices `start` to `start + count - 1` change, which the next frame uploads.
	 * The defaults update every vertex. Colors take three or four values per vertex: three keep each
	 * vertex's alpha. The mesh keeps the bounding sphere it was made with, so give objects that draw
	 * vertices outside it bounds with `setBounds`. The four-number vertex record takes updates as
	 * `targets`. Joints, weights, and a mesh with joints or morph targets take no updates. A level
	 * that draws its base mesh's vertices writes them, so the base and every level of it draw the new
	 * values. The levels that `buildLevels` or the automatic default planned measured the old shape,
	 * so the first update takes them away, and the mesh plans no automatic levels again;
	 * `buildLevels` plans them for the new shape. A mesh of leaf cards draws every card whole from
	 * the first update of its positions on, until `buildLevels` plans its cards again; its vertex
	 * record holds the cards, and takes no updates. Throws E1206 for values that do not fit the
	 * mesh, and E1101 for a destroyed mesh. Allocates nothing, so a call in every frame makes no
	 * garbage.
	 */
	updateVertices(
		name: UpdatableAttribute,
		values: Float32Array | IntegerArray | readonly number[],
		start = 0,
		count?: number,
	): void {
		const call = 'mesh.updateVertices';
		const id = this.id;
		const layout = this.vertexLayout();
		if (layout.format & VERTEX_CARDS) {
			if (name === 'targets')
				throw new EngineError(
					'E1206',
					`${call}() got targets for a mesh of leaf cards, whose vertex record holds its cards. Make the mesh without levels: { cards: true } to write its record.`,
				);
			if (name === 'positions') this.setLeafCards(undefined, call);
		}
		if (!this.automaticOff || this.built.length > 0 || this.planning) {
			this.automaticOff = true;
			this.dropBuilt(call);
		}
		const vertices = count ?? layout.count - start;
		updateVertices(this.core, id, layout, name, values, start, vertices, call);
	}

	/** @internal The mesh's vertex format: the `VERTEX_*` bits of the attributes that it has. */
	get vertexFormat(): number {
		return this.vertexLayout().format;
	}

	/** The vertex count and format, which the engine core gives once and which never change. */
	private vertexLayout(): VertexLayout {
		let layout = this.layout;
		if (layout === undefined) {
			const { glue } = this.core;
			const id = this.id;
			layout = {
				count: glue.meshVertexCount(id),
				format: glue.meshFormat(id),
				posed: this.morphTargets > 0,
			};
			this.layout = layout;
		}
		return layout;
	}

	/** @internal Marks the mesh destroyed, once the engine core freed it. */
	ended(): void {
		this.liveId = 0;
		this.lowerLevels = [];
		this.built = [];
		this.planning = undefined;
	}

	/**
	 * The mesh's lower levels of detail, from the most detailed down, as `setLevels` gave them. A
	 * destroyed level takes every level away, as the engine does.
	 */
	get levels(): readonly MeshLevel[] {
		if (!this.lowerLevels.every((level) => level.mesh.live)) this.lowerLevels = [];
		return this.lowerLevels;
	}

	/**
	 * Gives the mesh lower levels of detail, from the most detailed down. A mesh takes at most 15
	 * lower levels. Every object and instance batch that draws the mesh then picks one level per
	 * frame. It draws the coarsest level whose error covers fewer pixels on the screen than the
	 * `lodThreshold` quality setting. A level may name a material of its own, so a far level shades
	 * more cheaply; a level without one draws with the level before's material. A bound that covers
	 * fewer pixels than the threshold draws nothing, so the mesh's last level holds no geometry. The
	 * shadow maps pick their own levels, by each map's texel size, so a caster's shadow shows the
	 * detail that the map can hold. An empty list takes the levels away. Morphed objects, and
	 * materials that blend or let light through, draw the base mesh. A skinned object draws a level
	 * while the level names the base mesh's own vertices. Destroying a level's mesh takes every level
	 * away. Levels set here win over the ones that `buildLevels` or the automatic default plans: a
	 * plan that runs ends, and the planned levels go. Throws E1221 for levels the mesh cannot take,
	 * and E1101 for a destroyed mesh.
	 */
	setLevels(levels: readonly MeshLevel[], options: MeshLevelOptions = {}): void {
		const call = 'mesh.setLevels';
		this.applyLevels(levels, options, call);
		// Levels set by hand win over planned ones: a plan that runs ends, and the planned meshes
		// that the new levels leave out go.
		this.plans++;
		this.planning = undefined;
		this.freeBuilt(call);
	}

	/**
	 * Plans the mesh's levels of detail on the job workers, as the asset tool's `--lod` plans a
	 * file's, and gives them to the mesh when they arrive, between two frames. Each level about
	 * halves the triangles of the level above, down to a few dozen, and stores the largest distance
	 * between its surface and the mesh's as its error, so it switches in at once where that
	 * distance covers less than the `lodThreshold` setting's pixels. The levels name the mesh's own
	 * vertices, in their own order, so they cost indices alone: the mesh keeps its vertices and
	 * triangles as they are. A mesh that the engine split into parts, past 65,535 vertices, shares
	 * them part by part, and copies only the vertices of the triangles that cross from one part to
	 * another. A large mesh spreads the work over frames. The engine reads one part of it in each
	 * frame for the plan. It makes one level in each frame when the plan is done, and gives the
	 * scene the whole set once, so the scene's draw tables rebuild once. The mesh draws its full
	 * shape until the levels arrive, and every object and instance batch that draws it then picks
	 * its level. The mesh and each level of 32,768 triangles or more
	 * also get 8 to 16 pieces, which each copy skips where they lie outside the view or face away.
	 * A smaller list that many copies draw gets a piece for each way it faces where its triangles
	 * face a few ways, as a building's walls do. A mesh that one object draws, or a smaller mesh,
	 * gets its own pieces over a sorted copy of its indices, in the frame after the last level;
	 * copies of a large mesh keep their levels' pieces alone.
	 *
	 * A mesh made in code plans its levels on its own the first time the scene draws it, when it
	 * holds `geometry.automaticLevelTriangles` triangles or more, or when it holds at least
	 * `geometry.automaticCopyTriangles` triangles and its copies hold
	 * `geometry.automaticDrawnTriangles` together. Call this to plan another mesh's, to plan again
	 * after `updateVertices`, or to await the levels of a plan that runs: a call while a plan with
	 * the same options runs returns that plan's promise. `setLevels` wins over a plan, and
	 * `updateVertices` takes the planned levels away. The promise resolves with the mesh's levels, which stay as they were when the
	 * planner finds no level worth making, and when `setLevels`, `updateVertices` or `destroy` ends
	 * the plan first. A mesh made with `levels: { cards: true }` plans its leaf cards whatever the
	 * options say. It rejects with E1221 for a mesh with joints, morph targets or a vertex record,
	 * whose shape poses or moves, for `cards: true` on a mesh made without them, and with E1406
	 * when the planner does not download. The planner downloads with the first mesh that plans:
	 * meshoptimizer's simplifier, about 23 KB. Throws E1101 for a destroyed mesh.
	 */
	buildLevels(options: BuildLevelsOptions = {}): Promise<readonly MeshLevel[]> {
		return this.plan(options.cards ?? false, false, 'mesh.buildLevels');
	}

	/** @internal True while the mesh's vertex shader thins its leaf cards with distance. */
	get thinsCards(): boolean {
		return this.leafCards !== undefined;
	}

	/**
	 * @internal Thins the mesh's leaf cards with distance, from the record that its vertices hold:
	 * `cards` gives the median card's size in mesh units, the least share of its card area that it
	 * draws, and the least share that the crown's width asks for. Undefined draws every card whole.
	 * The bounds of every object that draws the mesh grow to hold each card wherever thinning puts
	 * it.
	 */
	setLeafCards(
		cards: { size: number; floor: number; widthFloor: number } | undefined,
		call: string,
	): void {
		if (cards === this.leafCards) return;
		const values = this.core.callValues();
		values[0] = cards?.size ?? 0;
		values[1] = cards?.floor ?? 1;
		values[2] = cards?.widthFloor ?? 1;
		this.core.check(this.core.glue.setMeshCards(this.id), call, 'a mesh', true);
		this.leafCards = cards;
	}

	/**
	 * @internal Sets up the mesh's levels as its options ask when it is made: `false` plans none,
	 * `true` or options plan them now, and the default waits for the scene to draw the mesh.
	 * `triangles` is the most triangles that the mesh may hold, which spares a small mesh the read
	 * of its vertices. A failure keeps the full mesh, with a warning in development.
	 */
	startLevels(option: LevelsOption | undefined, triangles: number, call: string): void {
		this.automaticTriangles = triangles;
		if (option === false || option === 'pieces') this.automaticOff = true;
		this.piecesOnly = option === 'pieces' && triangles >= PIECES_MIN_TRIANGLES;
		if (option === undefined || option === false || option === 'pieces') return;
		// A mesh whose positions are integers has no card record, and plans as any other.
		this.planQuietly((this.vertexFormat & VERTEX_CARDS) !== 0, false, call);
	}

	/** Starts a plan whose failure keeps the full mesh, with a warning in development. */
	private planQuietly(cards: boolean, automatic: boolean, call: string): void {
		this.plan(cards, automatic, call).catch((error: unknown) => {
			if (DEV)
				console.warn(
					`${call}() left a mesh that draws its full shape at every distance: its levels of detail did not plan. ${error instanceof Error ? error.message : String(error)}`,
				);
		});
	}

	/**
	 * Starts a plan of the mesh's levels, or returns the one that runs with the same options. With
	 * `piecesOnly`, the plan makes no lower levels and sorts the mesh into pieces alone, by space
	 * alone with `spacePieces`.
	 */
	private plan(
		cards: boolean,
		automatic: boolean,
		call: string,
		piecesOnly = false,
		spacePieces = piecesOnly,
	): Promise<readonly MeshLevel[]> {
		const id = this.id;
		const { core } = this;
		const format = core.glue.meshFormat(id);
		if (this.morphTargets > 0 || movingVertices(format))
			return Promise.reject(
				new EngineError(
					'E1221',
					`${call}() got a mesh with joints, morph targets or a vertex record, whose shape poses or moves. Give such a mesh levels with setLevels.`,
				),
			);
		// A mesh of leaf cards always plans its cards: its vertex record holds them.
		const leaves = (format & VERTEX_CARDS) !== 0;
		if (cards && !leaves)
			return Promise.reject(
				new EngineError(
					'E1221',
					`${call}() got cards: true for a mesh made without leaf cards. Make the mesh with levels: { cards: true }, which gives it the vertex record that its cards thin by.`,
				),
			);
		cards = leaves;
		// A mesh of leaf cards takes no pieces: its cards grow past the bounds that pieces hold.
		if (cards && piecesOnly) return Promise.resolve(this.levels);
		const running = this.planning;
		if (running && running.cards === cards) return running.promise;
		const plan = ++this.plans;
		const entry: LevelPlan = { promise: Promise.resolve(this.levels), cards, automatic };
		// The mesh is read from the core one part a frame, between two frames, so no frame reads a
		// large mesh whole, nor the frame that made it. The plan starts once the planner has loaded
		// and the parts are in, unless a call such as setLevels has ended it by then, and its levels
		// arrive with the task's answer, between two frames. The plan counts as a task from now
		// until its levels are in, so a held frame draws them.
		const counted = planStarted(
			`a mesh of ${this.automaticTriangles.toLocaleString('en-US')} triangles (${call})`,
		);
		entry.promise = (async () => {
			try {
				let read: PlanningWords | undefined;
				for (let part = 0; part < (read?.parts ?? 1); part++) {
					await this.nextFrame();
					if (plan !== this.plans || !this.live) return this.levels;
					read = readPlanningPart(core, this.id, part, call, read);
				}
				const { words, parts, masks } = read as PlanningWords;
				if (automatic) {
					this.automaticTriangles = (words[1] as number) / 3;
					if (!this.automaticWanted()) {
						this.planning = undefined;
						return this.levels;
					}
				}
				const planner = await levelPlanner(call);
				if (plan !== this.plans) return this.levels;
				const output = await planner.planLevels(
					{
						words: words.buffer as ArrayBuffer,
						cards,
						maxLevels: piecesOnly ? 0 : MAX_LOWER_LEVELS,
						skipFlat: automatic,
						spacePieces,
						parts,
						copies: this.copies,
						// The mesh's own pieces draw a sorted copy of its indices. A mesh that one
						// object draws, such as a ground around the camera, draws its base wherever
						// the camera is near, so the copy pays; copies of a large mesh draw their base
						// only when near, and their levels' pieces cost no copy. The task also plans
						// the own pieces of a list under the pieces' floor, whose copy costs little.
						basePieces: piecesOnly || this.copies <= 1,
						...(masks && { masks: masks.buffer as ArrayBuffer }),
					},
					call,
					levelsError,
				);
				// Hold mode hands the plans' levels over in the order the plans started.
				await planTurn(counted);
				return await this.takePlan(output, plan, entry, call);
			} catch (error) {
				if (plan === this.plans) this.planning = undefined;
				throw error;
			} finally {
				planEnded(counted);
			}
		})();
		this.planning = entry;
		return entry.promise;
	}

	/**
	 * Gives the mesh the levels that a plan made, unless a later call ended the plan, or the plan
	 * was the automatic default's and the mesh has refused automatic levels or holds levels set by
	 * hand since. The plan makes one level a frame, so that no frame takes the work of every level
	 * of a large mesh. It gives the set to the scene once, when the plan ends. The scene's draw
	 * tables then rebuild once, however many levels the plan made. Hold mode takes them all at once.
	 */
	private async takePlan(
		output: LevelsTaskOutput,
		plan: number,
		entry: LevelPlan,
		call: string,
	): Promise<readonly MeshLevel[]> {
		const ended = () => plan !== this.plans || !this.live;
		if (ended()) return this.levels;
		const handSet = this.lowerLevels.length > 0 && this.built.length === 0;
		if (entry.automatic && (this.automaticOff || handSet)) {
			this.planning = undefined;
			return this.levels;
		}
		const planned = output.levels;
		const least = output.side * LEAST_LEVEL_ERROR;
		let before = 0;
		const errors = planned.map((level) => {
			const error = Math.max(level.error, least, before * LEVEL_ERROR_GROWTH);
			before = error;
			return error;
		});
		const { cards } = output;
		if (cards) {
			// The record goes in before the cards thin, so no frame thins them by the placeholder.
			const layout = this.vertexLayout();
			updateVertices(this.core, this.id, layout, 'targets', cards.record, 0, layout.count, call);
			this.setLeafCards(
				{ size: cards.size, floor: cards.floor, widthFloor: cards.widthFloor },
				call,
			);
		}
		const old = this.built;
		const made: MeshGeometry[] = [];
		try {
			for (let k = planned.length - 1; k >= 0; k--) {
				if (made.length > 0) await this.nextFrame();
				if (ended()) {
					this.freeMeshes(made, call);
					return this.levels;
				}
				made.unshift(this.levelMesh(planned[k] as TaskLevel, call));
			}
			// One hand-over for the whole set: the scene rebuilds its draw tables once, and each
			// level's mesh still arrives in its own frame.
			if (made.length > 0) {
				this.applyLevels(
					made.map((mesh, j) => {
						const share = planned[j]?.cards;
						return share === undefined
							? { mesh, error: errors[j] as number, fade: false, measured: true }
							: { mesh, cards: share, fade: false };
					}),
					{},
					call,
				);
				this.built = made.slice();
				this.builtAutomatically = entry.automatic;
				this.freeMeshes(old, call);
			}
		} catch (error) {
			// The plan's levels that the scene does not name yet go with it.
			this.freeMeshes(made, call);
			throw error;
		}
		// The mesh's own pieces come last, in a frame of their own, since the copy of a large list
		// takes as long as a level's. They take the place of the pieces of an earlier plan.
		const { pieces } = output;
		if (pieces) {
			if (made.length > 0) await this.nextFrame();
			if (ended()) return this.levels;
			setMeshPieceList(this.core, this.id, pieces, call);
		}
		this.planning = undefined;
		return this.levels;
	}

	/**
	 * Resolves once the sketch has run another frame, or after a short wait where frames stop.
	 * Hold mode resolves at once, since its held frame waits for the plan.
	 */
	private async nextFrame(): Promise<void> {
		const pace = this.maker?.users?.pace;
		if (!pace || pace.held) return;
		const frame = pace.frame;
		const until = performance.now() + LEVEL_FRAME_WAIT_MS;
		while (pace.frame === frame && performance.now() < until)
			await new Promise((resolve) => setTimeout(resolve, LEVEL_FRAME_POLL_MS));
	}

	/**
	 * A planned level's mesh: one that draws this mesh's vertices with the level's triangles, part
	 * by part where the mesh is split into parts. A large level takes its pieces.
	 */
	private levelMesh(level: TaskLevel, call: string): MeshGeometry {
		const { core } = this;
		const base = this.id;
		const { indices, pieces } = level;
		let id = meshFromLevel(core, base, indices, call);
		if (id === undefined) id = meshFromSplitLevel(core, base, indices, call, pieces);
		else if (pieces) setMeshPieces(core, id, pieces, call);
		return new MeshGeometry(id, core.glue.meshRadius(id), core, 0, [], this.maker);
	}

	/**
	 * @internal Notes that the scene draws `copies` more copies of the mesh with `material`, and
	 * plans the mesh's levels as the automatic default asks: once the mesh holds
	 * `AUTOMATIC_LEVEL_TRIANGLES` triangles, or it holds at least `AUTOMATIC_COPY_TRIANGLES` triangles and its copies hold
	 * `AUTOMATIC_DRAWN_TRIANGLES` together. A flat mesh, whose shape a shader may give it, plans none, and neither does a mesh
	 * that only materials that blend or let light through draw, which draw the base level alone.
	 * A material that moves the
	 * vertices in its shader draws another shape than the one that the levels simplify, so the mesh
	 * takes no automatic levels from then on, and drops the ones it has.
	 */
	drawnWith(material: Material, copies: number, call: string): void {
		if (DEV) checkListsRead(this, () => this.vertexLayout(), material, call);
		// Copies count toward the levels and the pieces where their material draws the mesh's own
		// shape in buckets: one that moves the vertices draws another shape, and one that blends or
		// lets light through draws the base level whole and sorted.
		const counted = !material.shapesVertices && !material.wholeOnly;
		if (counted) this.copies += copies;
		// A mesh that asked for pieces alone sorts them at its first such draw.
		if (this.piecesOnly && counted) {
			this.piecesOnly = false;
			this.planPiecesQuietly(true, call);
		}
		// A file's held pieces wait only for the copies: the view's frustum test culls them however
		// the material draws. A material that draws both faces plans none of its own, since a cone
		// would drop none of them.
		if (counted) this.facingPiecesFor(call, !material.facesBoth);
		if (this.automaticOff) return;
		if (material.shapesVertices) {
			this.automaticOff = true;
			if (this.builtAutomatically || this.planning?.automatic) this.dropBuilt(call);
			return;
		}
		// A material that draws the base level alone leaves the copies' detail as it is; a draw with
		// another material later plans the levels.
		if (material.wholeOnly) return;
		const handSet = this.lowerLevels.length > 0 && this.built.length === 0;
		if (handSet || this.planning || this.built.length > 0 || !this.automaticWanted()) return;
		if (this.morphTargets > 0 || this.ownShapeMoves()) {
			this.automaticOff = true;
			return;
		}
		this.planQuietly(false, true, call);
	}

	/**
	 * Gives the mesh and its levels the pieces that pay once its copies hold enough triangles
	 * together: those that a file holds of a smaller list, and the facing pieces that a mesh sorts
	 * for itself, as a town's copies of a house's walls have. The pieces that a file holds of a
	 * smaller list wait for that, so few copies draw the list whole with no draw more. A mesh whose
	 * levels come from a file, or were set by hand, plans no levels, and its copies draw its base
	 * list out to where its lower levels switch in: where the file holds no pieces of that list, it
	 * plans them on the job workers, over a sorted copy of its indices. A mesh with joints, morph
	 * targets or a vertex record plans none, and neither does one with `levels: false`. A material
	 * that draws both faces takes the pieces that a file holds, which the view's frustum test culls;
	 * it plans none of its own, which a cone would not drop.
	 */
	private facingPiecesFor(call: string, planFacing: boolean): void {
		for (const mesh of [this, ...this.lowerLevels.map((level) => level.mesh)]) {
			const held = mesh.heldPieces;
			if (!held || !mesh.live || !facingCopiesPay(piecesTriangles(held), this.copies)) continue;
			mesh.heldPieces = undefined;
			setMeshPieces(this.core, mesh.id, held, call);
		}
		if (!planFacing) return;
		const handSet = this.lowerLevels.length > 0 && this.built.length === 0;
		const own = this.fromFile ? !this.filePieces : handSet && !this.automaticOff;
		if (
			!own ||
			this.planning ||
			this.handPieces ||
			!facingCopiesPay(this.automaticTriangles, this.copies) ||
			this.morphTargets > 0 ||
			this.ownShapeMoves()
		)
			return;
		this.handPieces = true;
		this.planPiecesQuietly(false, call);
	}

	/**
	 * @internal Marks a mesh that a file made, and takes the pieces that the file holds of its
	 * list, if any: a large list's at once, and a smaller list's once the scene's copies pay for
	 * them. A list that the pieces do not fit draws whole.
	 */
	fromFileWith(pieces: PiecesData | undefined, call: string): void {
		this.fromFile = true;
		if (!pieces) return;
		this.filePieces = true;
		if (piecesTriangles(pieces) >= PIECES_MIN_TRIANGLES)
			setMeshPieces(this.core, this.id, pieces, call);
		else this.heldPieces = pieces;
	}

	/**
	 * Starts a plan of the mesh's pieces alone, by space alone with `space`, whose failure leaves
	 * the mesh without pieces, with a warning in development.
	 */
	private planPiecesQuietly(space: boolean, call: string): void {
		this.plan(false, false, call, true, space).catch((error: unknown) => {
			if (DEV)
				console.warn(
					`${call}() left a mesh without pieces: they did not plan. ${error instanceof Error ? error.message : String(error)}`,
				);
		});
	}

	/**
	 * True for a mesh whose vertices pose or move, and for a mesh of leaf cards, whose cards grow
	 * past the bounds of any pieces: such a mesh plans neither automatic levels nor pieces.
	 */
	private ownShapeMoves(): boolean {
		const format = this.vertexFormat;
		return movingVertices(format) || (format & VERTEX_CARDS) !== 0;
	}

	/** True when the mesh's triangles, or those of its copies, ask for automatic levels. */
	private automaticWanted(): boolean {
		const triangles = this.automaticTriangles;
		return (
			triangles >= AUTOMATIC_LEVEL_TRIANGLES ||
			(triangles >= AUTOMATIC_COPY_TRIANGLES &&
				triangles * this.copies >= AUTOMATIC_DRAWN_TRIANGLES)
		);
	}

	/** Takes the planned levels away and ends a plan that runs. Levels set by hand stay. */
	private dropBuilt(call: string): void {
		this.plans++;
		this.planning = undefined;
		const built = this.built;
		if (built.length === 0) return;
		this.applyLevels(
			this.lowerLevels.filter((level) => !built.includes(level.mesh)),
			{},
			call,
		);
		this.freeBuilt(call);
	}

	/** Frees the planned level meshes that the mesh's levels no longer name. */
	private freeBuilt(call: string): void {
		const old = this.built;
		if (old.length === 0) return;
		this.built = old.filter((mesh) => this.lowerLevels.some((level) => level.mesh === mesh));
		this.freeMeshes(old, call);
	}

	/**
	 * Frees those of `meshes` that are live and that the mesh's levels do not name, unless an
	 * object or a batch draws one.
	 */
	private freeMeshes(meshes: readonly MeshGeometry[], call: string): void {
		const gone = meshes.filter(
			(mesh) => mesh.live && !this.lowerLevels.some((level) => level.mesh === mesh),
		);
		if (gone.length === 0 || this.maker?.users?.userOf(new Set(gone))) return;
		destroyMeshes(this.core, gone, call);
	}

	/** Checks levels and gives them to the core, as `setLevels` takes them. */
	private applyLevels(levels: readonly MeshLevel[], options: MeshLevelOptions, call: string): void {
		const id = this.id;
		const fov = options.fov ?? LEVEL_REFERENCE_FOV;
		if (levels.length > MAX_LOWER_LEVELS)
			throw new EngineError(
				'E1221',
				`${call}() got ${levels.length} levels. A mesh takes at most ${MAX_LOWER_LEVELS}.`,
			);
		if (!(fov > 0 && fov < 180))
			throw new EngineError('E1221', `${call}() got a fov of ${fov}, not between 0 and 180.`);
		// The reference view turns every measure into the distance at which its level switches, so
		// that the levels of one set compare with each other.
		const p11 = 1 / Math.tan((fov * Math.PI) / 360);
		const radius = this.radius;
		const defaultFade = options.fade ?? true;
		let fades = 0;
		let measured = 0;
		let before = 0;
		const values: number[] = [];
		const switches: number[] = [];
		// A set of card levels compares their card sizes, which grow from level to level as the
		// shares fall, and holds no other level, whose switch measures something else.
		const cardLevels = levels.filter((level) => level.cards !== undefined).length;
		if (cardLevels > 0 && (cardLevels < levels.length || !this.leafCards))
			throw new EngineError(
				'E1221',
				`${call}() got levels that keep a share of the mesh's leaf cards, ${this.leafCards ? 'mixed with other levels' : 'for a mesh whose cards do not thin'}.`,
			);
		for (const [k, level] of levels.entries()) {
			const { error, distance, coverage, cards } = level;
			if (level.mesh.core !== this.core || level.mesh === this)
				throw new EngineError(
					'E1221',
					`${call}() got level ${k + 1} with ${level.mesh === this ? 'the base mesh itself' : 'a mesh from another engine'}.`,
				);
			if (cards !== undefined) {
				const value = cardLevelValue((this.leafCards as { size: number }).size, cards);
				if (!(cards > 0 && cards <= 1) || (k > 0 && value <= before))
					throw new EngineError(
						'E1221',
						`${call}() got level ${k + 1} that keeps ${cards} of the leaf cards, not a share above 0, up to 1, and below the level before's.`,
					);
				before = value;
				values.push(value);
				switches.push(LEVEL_SWITCH_CARDS);
				continue;
			}
			const given = [error, distance, coverage].filter((value) => value !== undefined);
			if (given.length !== 1)
				throw new EngineError(
					'E1221',
					`${call}() got level ${k + 1} with ${given.length === 0 ? 'none of an error, a distance and a coverage' : 'more than one of an error, a distance and a coverage'}. Give one of them.`,
				);
			const value = given[0] as number;
			if (!(Number.isFinite(value) && value > 0))
				throw new EngineError(
					'E1221',
					`${call}() got ${error !== undefined ? `an error of ${error}` : distance !== undefined ? `a distance of ${distance}` : `a coverage of ${coverage}`} for level ${k + 1}, not a number above 0.`,
				);
			const switchValue =
				error !== undefined
					? level.flatToSun
						? LEVEL_SWITCH_ERROR_FLAT_TO_SUN
						: LEVEL_SWITCH_ERROR
					: distance !== undefined
						? LEVEL_SWITCH_DISTANCE
						: LEVEL_SWITCH_COVERAGE;
			// The distance at which the level switches on the reference view, which grows from
			// level to level.
			const at =
				error !== undefined
					? (value * LEVEL_REFERENCE_HEIGHT * p11) / 2
					: switchValue === LEVEL_SWITCH_DISTANCE
						? value
						: (radius * p11) / value;
			if (k > 0 && at <= before)
				throw new EngineError(
					'E1221',
					`${call}() got level ${k + 1} with a switch at ${at.toFixed(3)} m, not past the ${before.toFixed(3)} m of level ${k}. The switch distances grow from level to level.`,
				);
			before = at;
			values.push(value);
			switches.push(switchValue);
			if (level.fade ?? defaultFade) fades |= 1 << (k + 1);
			if (level.measured) measured |= 1 << (k + 1);
		}
		const count = levels.length;
		const ids = levels.map((level) => level.mesh.id);
		const materials = levels.map((level, k) => {
			const { material } = level;
			if (!material) return 0;
			if (!material.live)
				throw new EngineError(
					'E1221',
					`${call}() got level ${k + 1} with a material that is destroyed.`,
				);
			if (material.core !== this.core)
				throw new EngineError(
					'E1221',
					`${call}() got level ${k + 1} with a material from another engine.`,
				);
			return material.id;
		});
		const at = this.core.checkGrowth(this.core.glue.meshArrays(4 * count), call);
		this.core.u32(at, count).set(ids);
		this.core.f32(at + 4 * count, count).set(values);
		this.core.u32(at + 8 * count, count).set(switches);
		this.core.u32(at + 12 * count, count).set(materials);
		// The low half of the word names the fading levels and the high half the measured ones.
		this.core.check(
			this.core.glue.setMeshLevels(id, count, (fades | (measured << 16)) >>> 0),
			call,
			'a mesh',
			true,
		);
		this.lowerLevels = levels.map((level) => ({ ...level }));
	}

	/**
	 * @internal Gives the mesh the triangles `indices` in place of the ones it draws, which name its
	 * own vertices. A staged level uses it to make its base the finer level as it arrives, so the
	 * objects that draw the base draw the new geometry at once. Returns false when the mesh cannot
	 * take another triangle list. It changes nothing else about the mesh: its vertices, bounds and
	 * levels stay.
	 */
	replaceTriangles(indices: Uint16Array | Uint32Array | readonly number[]): boolean {
		return replaceMeshIndices(this.core, this.id, indices, 'mesh.replaceTriangles');
	}
}

/**
 * @internal Frees live meshes in the engine core in one pass, which no object or batch uses any
 * more, and marks them destroyed. The meshes that stay move once for all of them.
 */
export function destroyMeshes(
	core: CoreMemory,
	meshes: readonly MeshGeometry[],
	call: string,
): void {
	if (meshes.length === 0) return;
	const ids = meshes.map((mesh) => mesh.id);
	const at = core.checkGrowth(core.glue.meshArrays(ids.length), call);
	core.u32(at, ids.length).set(ids);
	core.check(core.glue.destroyMeshes(meshes.length), call, 'a mesh', true);
	for (const mesh of meshes) mesh.ended();
}

/**
 * The levels of detail that a generator's mesh plans on its own, as `MeshArrays.levels` says.
 *
 * @category api/geometry
 */
export interface ShapeLevels {
	/**
	 * The levels of detail that the mesh plans on its own. By default it plans them the first time
	 * the scene draws it, when it holds `geometry.automaticLevelTriangles` triangles or more, or
	 * when it holds at least `geometry.automaticCopyTriangles` triangles and its copies hold `geometry.automaticDrawnTriangles` together; `false` plans none, and
	 * `true` or options plan them when the mesh is made, at any size.
	 */
	levels?: LevelsOption;
}

/** A generator's defaults: each of its options but the levels. */
type ShapeDefaults<T> = Required<Omit<T, 'levels'>>;

/**
 * Options for `geometry.box`. The box is centered on its origin. Segment counts are whole numbers
 * of at least 1.
 *
 * @category api/geometry
 */
export interface BoxOptions extends ShapeLevels {
	/** The size along the X axis. The default is 1. */
	width?: number;
	/** The size along the Y axis. The default is 1. */
	height?: number;
	/** The size along the Z axis. The default is 1. */
	depth?: number;
	/** How many faces divide each side along the width. The default is 1. */
	widthSegments?: number;
	/** How many faces divide each side along the height. The default is 1. */
	heightSegments?: number;
	/** How many faces divide each side along the depth. The default is 1. */
	depthSegments?: number;
}

/**
 * Options for `geometry.sphere`. The sphere is centered on its origin, with its poles on the Y
 * axis. Angles are in radians.
 *
 * @category api/geometry
 */
export interface SphereOptions extends ShapeLevels {
	/** The radius. The default is 1. */
	radius?: number;
	/** How many faces go around the Y axis. The default is 32, and the least is 3. */
	widthSegments?: number;
	/** How many faces go from pole to pole. The default is 16, and the least is 2. */
	heightSegments?: number;
	/** Where the sphere starts around the Y axis, from the -X axis. The default is 0. */
	phiStart?: number;
	/** How far the sphere goes around the Y axis. The default is `Math.PI * 2`, all the way. */
	phiLength?: number;
	/** Where the sphere starts, down from the top pole. The default is 0. */
	thetaStart?: number;
	/** How far the sphere goes down from `thetaStart`. The default is `Math.PI`, to the bottom pole. */
	thetaLength?: number;
}

/**
 * Options for `geometry.plane`. The plane lies in the XY plane, centered on its origin, and faces
 * +Z. Segment counts are whole numbers of at least 1.
 *
 * @category api/geometry
 */
export interface PlaneOptions extends ShapeLevels {
	/** The size along the X axis. The default is 1. */
	width?: number;
	/** The size along the Y axis. The default is 1. */
	height?: number;
	/** How many faces divide the width. The default is 1. */
	widthSegments?: number;
	/** How many faces divide the height. The default is 1. */
	heightSegments?: number;
}

/**
 * Options for `geometry.cylinder`. The cylinder stands on the Y axis, centered on its origin.
 * Angles are in radians, and segment counts are whole numbers of at least 1.
 *
 * @category api/geometry
 */
export interface CylinderOptions extends ShapeLevels {
	/** The radius of the top. The default is 1. With 0, the top is a point. */
	radiusTop?: number;
	/** The radius of the bottom. The default is 1. With 0, the bottom is a point. */
	radiusBottom?: number;
	/** The height. The default is 1. */
	height?: number;
	/** How many faces go around the cylinder. The default is 32. */
	radialSegments?: number;
	/** How many rows of faces go up the side. The default is 1. */
	heightSegments?: number;
	/** Leaves out the top and the bottom, so the cylinder is a tube. The default is false. */
	openEnded?: boolean;
	/** Where the side starts around the Y axis, from the +Z axis. The default is 0. */
	thetaStart?: number;
	/** How far the side goes around the Y axis. The default is `Math.PI * 2`, all the way. */
	thetaLength?: number;
}

/**
 * Options for `geometry.cone`. The cone stands on the Y axis, centered on its origin, with its
 * point at the top. Angles are in radians, and segment counts are whole numbers of at least 1.
 *
 * @category api/geometry
 */
export interface ConeOptions extends ShapeLevels {
	/** The radius of the bottom. The default is 1. */
	radius?: number;
	/** The height. The default is 1. */
	height?: number;
	/** How many faces go around the cone. The default is 32. */
	radialSegments?: number;
	/** How many rows of faces go up the side. The default is 1. */
	heightSegments?: number;
	/** Leaves out the bottom. The default is false. */
	openEnded?: boolean;
	/** Where the side starts around the Y axis, from the +Z axis. The default is 0. */
	thetaStart?: number;
	/** How far the side goes around the Y axis. The default is `Math.PI * 2`, all the way. */
	thetaLength?: number;
}

/**
 * Options for `geometry.torus`. The torus is centered on its origin, around the Z axis. Angles are
 * in radians, and segment counts are whole numbers of at least 1.
 *
 * @category api/geometry
 */
export interface TorusOptions extends ShapeLevels {
	/** The distance from the center of the torus to the center of its tube. The default is 1. */
	radius?: number;
	/** The radius of the tube. The default is 0.4. */
	tube?: number;
	/** How many faces go around the tube. The default is 12. */
	radialSegments?: number;
	/** How many faces go around the torus. The default is 48. */
	tubularSegments?: number;
	/** How far the torus goes around its center. The default is `Math.PI * 2`, all the way. */
	arc?: number;
	/** Where the tube starts around its own center. The default is 0. */
	thetaStart?: number;
	/** How far the tube goes around its own center. The default is `Math.PI * 2`, all the way. */
	thetaLength?: number;
}

/**
 * Options for `geometry.capsule`: a cylinder with a half sphere on each end. The capsule stands on
 * the Y axis, centered on its origin, and its full height is `height` plus twice the radius.
 * Segment counts are whole numbers.
 *
 * @category api/geometry
 */
export interface CapsuleOptions extends ShapeLevels {
	/** The radius of the capsule and of its half spheres. The default is 1. */
	radius?: number;
	/** The height of the middle part, between the half spheres. The default is 1. */
	height?: number;
	/** How many rows of faces go along each half sphere. The default is 4, and the least is 1. */
	capSegments?: number;
	/** How many faces go around the capsule. The default is 8, and the least is 3. */
	radialSegments?: number;
	/** How many rows of faces go along the middle part. The default is 1, and the least is 1. */
	heightSegments?: number;
}

/**
 * Options for `geometry.circle`: a flat disc of triangles around its center. The circle lies in
 * the XY plane, centered on its origin, and faces +Z. Angles are in radians.
 *
 * @category api/geometry
 */
export interface CircleOptions extends ShapeLevels {
	/** The radius. The default is 1. */
	radius?: number;
	/** How many triangles make the circle: a whole number. The default is 32, and the least is 3. */
	segments?: number;
	/** Where the circle starts, from the +X axis toward +Y. The default is 0. */
	thetaStart?: number;
	/** How far the circle goes. The default is `Math.PI * 2`. Less makes a slice of the circle. */
	thetaLength?: number;
}

/**
 * Options for `geometry.ring`: a flat disc with a hole. The ring lies in the XY plane, centered on
 * its origin, and faces +Z. Angles are in radians, and segment counts are whole numbers.
 *
 * @category api/geometry
 */
export interface RingOptions extends ShapeLevels {
	/** The radius of the hole. The default is 0.5. */
	innerRadius?: number;
	/** The radius of the outer edge. The default is 1. */
	outerRadius?: number;
	/** How many faces go around the ring. The default is 32, and the least is 3. */
	thetaSegments?: number;
	/** How many faces go from the inner edge to the outer edge. The default is 1, and the least is 1. */
	phiSegments?: number;
	/** Where the ring starts, from the +X axis toward +Y. The default is 0. */
	thetaStart?: number;
	/** How far the ring goes. The default is `Math.PI * 2`, all the way. */
	thetaLength?: number;
}

const TAU = Math.PI * 2;

// Each generator's options with their defaults, in the order of the arguments of the three.js
// class's constructor, which is the order the engine core reads them in.
const BOX: ShapeDefaults<BoxOptions> = {
	width: 1,
	height: 1,
	depth: 1,
	widthSegments: 1,
	heightSegments: 1,
	depthSegments: 1,
};
const SPHERE: ShapeDefaults<SphereOptions> = {
	radius: 1,
	widthSegments: 32,
	heightSegments: 16,
	phiStart: 0,
	phiLength: TAU,
	thetaStart: 0,
	thetaLength: Math.PI,
};
const PLANE: ShapeDefaults<PlaneOptions> = {
	width: 1,
	height: 1,
	widthSegments: 1,
	heightSegments: 1,
};
const CYLINDER: ShapeDefaults<CylinderOptions> = {
	radiusTop: 1,
	radiusBottom: 1,
	height: 1,
	radialSegments: 32,
	heightSegments: 1,
	openEnded: false,
	thetaStart: 0,
	thetaLength: TAU,
};
const CONE: ShapeDefaults<ConeOptions> = {
	radius: 1,
	height: 1,
	radialSegments: 32,
	heightSegments: 1,
	openEnded: false,
	thetaStart: 0,
	thetaLength: TAU,
};
const TORUS: ShapeDefaults<TorusOptions> = {
	radius: 1,
	tube: 0.4,
	radialSegments: 12,
	tubularSegments: 48,
	arc: TAU,
	thetaStart: 0,
	thetaLength: TAU,
};
const CAPSULE: ShapeDefaults<CapsuleOptions> = {
	radius: 1,
	height: 1,
	capSegments: 4,
	radialSegments: 8,
	heightSegments: 1,
};
const CIRCLE: ShapeDefaults<CircleOptions> = {
	radius: 1,
	segments: 32,
	thetaStart: 0,
	thetaLength: TAU,
};
const RING: ShapeDefaults<RingOptions> = {
	innerRadius: 0.5,
	outerRadius: 1,
	thetaSegments: 32,
	phiSegments: 1,
	thetaStart: 0,
	thetaLength: TAU,
};

/**
 * The vertex attributes that `mesh.updateVertices` writes, by their names in `MeshArrays`.
 *
 * @category api/geometry
 */
export type UpdatableAttribute =
	| 'positions'
	| 'normals'
	| 'uvs'
	| 'uvs1'
	| 'colors'
	| 'tangents'
	| 'targets';

/**
 * The integer typed arrays that vertex attributes take: 8-bit and 16-bit, signed and unsigned.
 *
 * @category api/geometry
 */
export type IntegerArray = Int8Array | Uint8Array | Int16Array | Uint16Array;

/**
 * One attribute's numbers with a note on how its integers read. Normalized integers read as
 * fractions: from 0 to 1 when unsigned, and from -1 to 1 when signed. Plain integers read as whole
 * numbers.
 *
 * @category api/geometry
 */
export interface VertexArray {
	/** The numbers, as `MeshArrays` takes them. */
	array: Float32Array | IntegerArray | readonly number[];
	/**
	 * True when the integers are normalized. The default is false, as in glTF. It applies to
	 * positions and texture coordinates. The other attributes read integers one way only, so they
	 * refuse a value that says otherwise.
	 */
	normalized?: boolean;
}

/**
 * The numbers of one vertex attribute: a typed array, a plain array of numbers, or a
 * `VertexArray` that also says whether its integers are normalized. Plain arrays hold 32-bit
 * floats, except joints, which hold 16-bit integers.
 *
 * @category api/geometry
 */
export type VertexValues = Float32Array | IntegerArray | readonly number[] | VertexArray;

/**
 * A mesh's morph targets, as glTF stores them. Each list holds one array per target, of three
 * numbers per vertex, or for colors as many as the mesh's `colors` hold. They say how far the
 * target moves the vertex's position, normal, tangent or color at weight 1. Every list has the same
 * number of targets, from 1 to 256. A mesh's targets move its vertices by their weights, which each
 * object sets with `setMorphWeight`, and clips animate.
 *
 * @category api/geometry
 */
export interface MorphTargets {
	/** For each target, how far it moves each position. */
	positions?: readonly (Float32Array | readonly number[])[];
	/** For each target, how far it turns each normal. */
	normals?: readonly (Float32Array | readonly number[])[];
	/**
	 * For each target, how far it turns each tangent's direction: three numbers per vertex, as glTF
	 * gives them.
	 */
	tangents?: readonly (Float32Array | readonly number[])[];
	/**
	 * For each target, how far it changes each vertex color: three or four numbers per vertex, as
	 * many as the mesh's `colors` hold, in linear color. A morphed color is clamped to the range 0 to
	 * 1, as the glTF specification asks. Needs `colors`.
	 */
	colors?: readonly (Float32Array | readonly number[])[];
	/** The targets' names, one per target, which `setMorphWeight` takes in place of numbers. */
	names?: readonly string[];
}

/**
 * The arrays of a mesh for `geometry.fromArrays`. Each array holds its values for vertex 0, then
 * vertex 1, and so on. The engine copies them.
 *
 * An attribute can come as 32-bit floats, or as the 8-bit and 16-bit integers that glTF's
 * `KHR_mesh_quantization` allows for it. The mesh keeps that type on the GPU. Smaller types take
 * less memory and upload faster. Integer positions keep their own scale, so give the object
 * the scale that turns them into meters, as a glTF node does. Meshes share GPU buffers with the
 * meshes whose attributes have the same types.
 *
 * @category api/geometry
 */
export interface MeshArrays {
	/**
	 * Three numbers per vertex: x, y and z. Takes floats, or 8-bit or 16-bit integers, normalized or
	 * plain.
	 */
	positions: VertexValues;
	/**
	 * Three numbers per vertex: a direction of length 1 away from the surface. Pass normals, or set
	 * `computeNormals` instead. Takes floats, or an `Int8Array` or `Int16Array`, whose integers read
	 * as fractions from -1 to 1.
	 */
	normals?: VertexValues;
	/**
	 * Texture coordinates: two numbers per vertex, u and v. Takes floats, or 8-bit or 16-bit
	 * integers, normalized or plain.
	 */
	uvs?: VertexValues;
	/**
	 * A second set of texture coordinates, two numbers per vertex, such as those of a light map.
	 * Takes the same types as `uvs`.
	 */
	uvs1?: VertexValues;
	/**
	 * Linear colors, three numbers per vertex from 0 to 1, or four with alpha. Takes floats, or a
	 * `Uint8Array` or `Uint16Array`, whose integers read as fractions from 0 to 1.
	 */
	colors?: VertexValues;
	/**
	 * Four numbers per vertex: the direction in which u grows along the surface, then 1 or -1 for the
	 * direction in which v grows. Takes the same types as `normals`.
	 */
	tangents?: VertexValues;
	/**
	 * The joints that move each vertex of a skinned mesh: four joint indices per vertex, in a
	 * `Uint8Array`, a `Uint16Array` or a plain array. Give `weights` with them.
	 */
	joints?: VertexValues;
	/**
	 * How much each of a vertex's four joints moves it: four numbers per vertex, which add up to 1.
	 * Takes floats, or a `Uint8Array` or `Uint16Array`, whose integers read as fractions from 0 to 1.
	 */
	weights?: VertexValues;
	/**
	 * Four numbers per vertex for a shape that a custom material moves between levels of detail:
	 * the position that the vertex takes at the next coarser level, and that level's error in
	 * meters. The material's `vertexOffset` reads them as `input.vertexRecord`. Takes floats. The
	 * vertex record also holds a morphed mesh's morph data, so a mesh takes `targets` or
	 * `morphTargets`, never both.
	 */
	targets?: VertexValues;
	/**
	 * Three vertex indices per triangle, counter-clockwise when you look at its front. 16-bit and
	 * 32-bit indices both work. Without indices, each three vertices in a row make a triangle.
	 */
	indices?: Uint16Array | Uint32Array | readonly number[];
	/**
	 * Computes the normals from the triangles: each vertex gets the average of its triangles'
	 * normals, weighted by their areas.
	 */
	computeNormals?: boolean;
	/**
	 * Computes the tangents on the job workers, from the positions, the normals and `uvs`, with Eric
	 * Lengyel's method.
	 */
	computeTangents?: boolean;
	/**
	 * The mesh's morph targets: shapes that each object of the mesh blends in by its own weights.
	 * The engine keeps, for each vertex, only the targets that move it.
	 */
	morphTargets?: MorphTargets;
	/**
	 * The levels of detail that the mesh plans on its own, on the job workers, as
	 * `mesh.buildLevels` plans them. By default it plans them the first time the scene draws it,
	 * when it holds `geometry.automaticLevelTriangles` triangles or more, or when it holds at least
	 * `geometry.automaticCopyTriangles` triangles and its copies hold
	 * `geometry.automaticDrawnTriangles` together. A mesh with joints, morph targets or `targets`
	 * plans none, and neither does one that lies flat or that a material with moving vertices
	 * draws. `false` plans none: give it to a mesh whose shape a shader moves, or whose levels you
	 * set by hand. `true` plans them when the mesh is made, at any size, and options such as
	 * `{ cards: true }` plan them with those options. `'pieces'` plans no levels, and sorts a mesh
	 * of 32,768 triangles or more into pieces by space at its first draw.
	 */
	levels?: LevelsOption;
}

/**
 * Mesh generators for common shapes, and meshes from arrays.
 *
 * @category api/geometry
 */
export class Geometry {
	/** @internal The scene, which says which objects use a mesh that a destroy names. */
	users: ResourceUsers | undefined;
	/**
	 * @internal The bytes of the finer stages of models that a view asked for, and that the geometry
	 * memory limit has no room for now. No mesh holds them, so only this sum tells of them.
	 */
	waitingBytes = 0;
	/** The meshes that this geometry made and that a destroy has not freed. */
	private readonly made = new Set<MeshGeometry>();

	constructor(
		private readonly core: CoreMemory,
		/** Asks the thread that draws for the shader files of features early. */
		private readonly shaders: ShaderPreloads = new ShaderPreloads(),
	) {}

	/** @internal Forgets a mesh that `destroy` freed. */
	forget(mesh: MeshGeometry): void {
		this.made.delete(mesh);
	}

	/**
	 * @internal Frees every live mesh whose objects and batches are gone, as a scene's teardown
	 * does before it builds another. A mesh that something still uses stays.
	 */
	destroyAll(call: string): void {
		for (const mesh of [...this.made])
			if (mesh.live && this.users?.userOf(new Set([mesh])) === undefined) mesh.destroy();
		this.made.clear();
	}

	/**
	 * The GPU bytes that every mesh holds: the shared vertex and index buffers, which keep room to
	 * grow, and the texture of morph target deltas. It counts what the frames made so far, so it
	 * grows once a frame draws a new mesh. Destroyed meshes give their room to later ones, so a
	 * scene that loads and destroys the same models keeps the same figure.
	 */
	get memoryBytes(): number {
		return this.core.glue.meshMemoryBytes();
	}

	/**
	 * @internal The `count` meshes with the most vertices now among those that an object draws, each
	 * described by that object. Only a development build's warning asks, once no mesh can drop
	 * another level.
	 */
	largest(count: number): string[] {
		const found: string[] = [];
		const vertices = (mesh: MeshGeometry) => this.core.glue.meshVertexCount(mesh.id);
		const live = [...this.made].filter((mesh) => mesh.live);
		for (const mesh of live.sort((a, b) => vertices(b) - vertices(a))) {
			if (found.length === count) break;
			const user = this.users?.userOf(new Set([mesh]));
			if (user)
				found.push(`the mesh of ${user} (${vertices(mesh).toLocaleString('en-US')} vertices)`);
		}
		return found;
	}

	/**
	 * The triangles from which a mesh made in code plans its levels of detail, the first time the
	 * scene draws it, unless its options say `levels: false`. A smaller mesh drawn a few times
	 * costs little at any distance, and each level adds draw work to every pipeline that draws it.
	 */
	get automaticLevelTriangles(): number {
		return AUTOMATIC_LEVEL_TRIANGLES;
	}

	/**
	 * The triangles of the copies that the scene draws, together, from which a smaller mesh of at
	 * least `automaticCopyTriangles` triangles plans its levels too, as a batch of pebbles does.
	 */
	get automaticDrawnTriangles(): number {
		return AUTOMATIC_DRAWN_TRIANGLES;
	}

	/** The fewest triangles of a mesh that plans its levels because of its copies. */
	get automaticCopyTriangles(): number {
		return AUTOMATIC_COPY_TRIANGLES;
	}

	/**
	 * @internal Frees live meshes that no object or batch uses any more, in one pass, as a model's
	 * destroy does.
	 */
	destroyMeshes(meshes: readonly MeshGeometry[], call: string): void {
		destroyMeshes(this.core, meshes, call);
	}

	private mesh(id: number, call: string, levels?: LevelsOption): MeshGeometry {
		this.core.checkGrowth(id, call);
		const mesh = new MeshGeometry(id, this.core.glue.meshRadius(id), this.core, 0, [], this);
		this.made.add(mesh);
		// A generator's grid makes at most about two triangles a vertex; the plan reads the count.
		mesh.startLevels(levels, 2 * this.core.glue.meshVertexCount(id), call);
		return mesh;
	}

	/**
	 * A generator's mesh: each option, or its default, in the order of the three.js class's
	 * arguments, after the numbers in `first`. Throws E1203 for an option that is not a finite
	 * number.
	 */
	private shape<T extends object>(
		shape: number,
		call: string,
		options: T & ShapeLevels,
		defaults: ShapeDefaults<T>,
		...first: number[]
	): MeshGeometry {
		for (const name in defaults) {
			const key = name as keyof ShapeDefaults<T>;
			const given = options[name as keyof T];
			const value = Number(given ?? defaults[key]);
			if (DEV && !Number.isFinite(value))
				throw new EngineError('E1203', `${call}() got ${given} for ${name}.`);
			first.push(value);
		}
		const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = first;
		return this.mesh(
			this.core.glue.createShapeMesh(shape, a, b, c, d, e, f, g, h),
			call,
			options.levels,
		);
	}

	/** A box, centered on its origin. */
	box(options: BoxOptions = {}): MeshGeometry {
		return this.shape(SHAPE_BOX, 'geometry.box', options, BOX);
	}

	/** A sphere with its poles on the Y axis, or a part of one. */
	sphere(options: SphereOptions = {}): MeshGeometry {
		return this.shape(SHAPE_SPHERE, 'geometry.sphere', options, SPHERE);
	}

	/** A flat rectangle in the XY plane that faces +Z. */
	plane(options: PlaneOptions = {}): MeshGeometry {
		return this.shape(SHAPE_PLANE, 'geometry.plane', options, PLANE);
	}

	/** A cylinder on the Y axis, closed at each end unless `openEnded` is true. */
	cylinder(options: CylinderOptions = {}): MeshGeometry {
		return this.shape(SHAPE_CYLINDER, 'geometry.cylinder', options, CYLINDER);
	}

	/** A cone on the Y axis: a cylinder whose top is a point. */
	cone(options: ConeOptions = {}): MeshGeometry {
		return this.shape(SHAPE_CYLINDER, 'geometry.cone', options, CONE, 0);
	}

	/** A torus: a tube bent into a ring around the Z axis. */
	torus(options: TorusOptions = {}): MeshGeometry {
		return this.shape(SHAPE_TORUS, 'geometry.torus', options, TORUS);
	}

	/** A capsule: a cylinder on the Y axis with a half sphere on each end. */
	capsule(options: CapsuleOptions = {}): MeshGeometry {
		return this.shape(SHAPE_CAPSULE, 'geometry.capsule', options, CAPSULE);
	}

	/** A flat circle in the XY plane that faces +Z, or a slice of one. */
	circle(options: CircleOptions = {}): MeshGeometry {
		return this.shape(SHAPE_CIRCLE, 'geometry.circle', options, CIRCLE);
	}

	/** A flat ring: a disc with a hole, in the XY plane, that faces +Z. */
	ring(options: RingOptions = {}): MeshGeometry {
		return this.shape(SHAPE_RING, 'geometry.ring', options, RING);
	}

	/**
	 * A mesh from arrays of vertex attributes and triangle indices. The mesh keeps the attributes it
	 * gets, each in the type of number it came in, and meshes whose attributes have the same types
	 * share GPU buffers. A mesh can have any number of vertices. Throws E1206 when an array's length
	 * does not fit the vertex count, when its attribute does not take its type of number, when an
	 * index names no vertex, for a value that is not a finite number, for morph targets whose
	 * arrays do not fit the vertices or whose lists hold different numbers of targets, and for
	 * `levels: { cards: true }` with targets, morph targets or joints.
	 */
	fromArrays(arrays: MeshArrays): MeshGeometry {
		const call = 'geometry.fromArrays';
		const problem = arraysProblem(arrays);
		if (problem) throw new EngineError('E1206', `${call}() ${problem}`);
		const { levels } = arrays;
		const cards = typeof levels === 'object' && levels.cards === true;
		if (cards && (arrays.targets || arrays.morphTargets || arrays.joints))
			throw new EngineError(
				'E1206',
				`${call}() got levels: { cards: true } with ${arrays.targets ? 'targets' : arrays.morphTargets ? 'morphTargets' : 'joints'}. A mesh of leaf cards keeps its cards in its vertex record, and poses no vertex.`,
			);
		const record = cards ? unplannedCardRecord(arrays) : undefined;
		// The thread that draws downloads the leaf card builds while the plan runs.
		if (record) this.shaders.need('cards');
		const id = this.arraysMesh(record ? { ...arrays, targets: record } : arrays, call, !!record);
		return this.taken(id, arrays, call);
	}

	/**
	 * @internal A mesh of leaf cards from a file's arrays, whose `targets` hold the cards' record as
	 * the asset tool wrote it: each vertex's card anchor and rank. `cards` gives the median card's
	 * size in mesh units and the least share of its card area that the mesh draws. The mesh plans
	 * no levels: the file's come from the file.
	 */
	fromCardArrays(arrays: MeshArrays, cards: { size: number; floor: number }): MeshGeometry {
		const call = 'geometry.fromArrays';
		const problem = arraysProblem(arrays);
		if (problem) throw new EngineError('E1206', `${call}() ${problem}`);
		const mesh = this.taken(this.arraysMesh(arrays, call, true), arrays, call);
		mesh.setLeafCards(
			{
				size: cards.size,
				floor: cards.floor,
				widthFloor: cardWidthFloorOf(arrays.positions, cards.size, arrays.targets),
			},
			call,
		);
		return mesh;
	}

	/** Builds a mesh from checked arrays in the engine core, and returns its id. */
	private arraysMesh(arrays: MeshArrays, call: string, cards: boolean): number {
		const id = meshFromArrays(this.core, arrays, call, cards);
		this.core.checkGrowth(id, call);
		return id;
	}

	/** The mesh of the engine core's `id`, made from `arrays`, with the levels that they ask for. */
	private taken(id: number, arrays: MeshArrays, call: string): MeshGeometry {
		const { morphTargets } = arrays;
		const mesh = new MeshGeometry(
			id,
			this.core.glue.meshRadius(id),
			this.core,
			morphTargetCount(morphTargets),
			morphTargets?.names?.slice() ?? [],
			this,
		);
		this.made.add(mesh);
		const corners = arrays.indices?.length ?? valuesOf(arrays.positions).array.length / 3;
		mesh.startLevels(arrays.levels, corners / 3, call);
		return mesh;
	}

	/**
	 * @internal A level that draws `base`'s vertices with the given triangles, or undefined when the
	 * engine cannot share them and the caller gives the level its own arrays. Files whose levels
	 * keep the base's vertex streams load every level this way, so a level costs indices alone.
	 */
	fromLevel(
		base: MeshGeometry,
		indices: Uint16Array | Uint32Array | readonly number[],
	): MeshGeometry | undefined {
		const call = 'geometry.fromLevel';
		const id = meshFromLevel(this.core, base.id, indices, call);
		if (id === undefined) return undefined;
		const mesh = new MeshGeometry(id, this.core.glue.meshRadius(id), this.core, 0, [], this);
		this.made.add(mesh);
		return mesh;
	}
}

/**
 * Options every material takes.
 *
 * @category api/materials
 */
export interface MaterialOptions {
	/** The base color: a hex string or a number in sRGB, or three linear components from 0 to 1. */
	color?: ColorInput;
	/**
	 * How opaque the surface is, from 0 to 1. The default is 1. It is part of the alpha, which the
	 * `mask` alpha mode tests and the `blend` alpha mode blends with. The `opaque` alpha mode
	 * ignores it.
	 */
	opacity?: number;
	/**
	 * The alpha below which a masked surface draws nothing, from 0 to 1, and the cutoff that a
	 * blended surface's shadow caster tests where its WGSL declares `coverage`. The default is 0.5,
	 * as in glTF.
	 */
	alphaCutoff?: number;
}

/**
 * How a material uses its alpha: its opacity, times its base color map's alpha, and times its
 * mesh's vertex alpha with `vertexColors`. The `opaque` mode ignores the alpha. The `mask` mode
 * draws nothing where the alpha falls below `alphaCutoff`, and draws the rest opaque.
 *
 * The `hash` mode draws each point of the surface opaque or not at all, by a pattern that stays on
 * the mesh.
 * The alpha then sets how much of the surface draws. The `blend` mode blends the surface over what
 * lies behind it. Blended objects draw after the opaque ones, farthest first.
 *
 * @category api/materials
 */
export type AlphaMode = 'opaque' | 'mask' | 'hash' | 'blend';

/**
 * How a blended surface meets what lies behind it. The `normal` blending covers it as far as the
 * alpha says. The `additive` blending adds the surface's light, for glows and fire. The `multiply`
 * blending tints it, for stains and tinted glass. The `weighted` blending covers it as `normal`
 * does, but blends the surfaces of this blending in any order, by a weighted average. Use it for
 * smoke, dense particles and many overlapping panes, where sorting by object leaves surfaces in the
 * wrong order.
 *
 * @category api/materials
 */
export type Blending = 'normal' | 'additive' | 'multiply' | 'weighted';

/**
 * A depth bias. It moves a surface's depth before the depth test, so a decal on a wall wins the
 * depth test and does not fight with the wall. Negative values pull the surface toward the camera.
 *
 * @category api/materials
 */
export interface DepthBias {
	/**
	 * Steps of the depth buffer's smallest difference. A fraction rounds to the nearest whole
	 * number, as WebGPU takes it. WebGPU takes a 32-bit whole number, so a constant past that range
	 * moves the surface as far as the end of the range does. The default is 0.
	 */
	constant?: number;
	/**
	 * A factor of how steeply the surface's depth changes across the screen. The default is 0.
	 */
	slopeScale?: number;
}

/**
 * The hex-tiling settings of a standard material's maps. Hex tiling reads each map three times,
 * through three rotated and shifted copies of the texture on a triangular lattice, and blends
 * them so the repeat pattern of a tiled map no longer shows. Each map costs three reads in place
 * of one while it is on.
 *
 * On tiled stone, plaster and ground standard materials, set `hexTiling: true` as the default
 * practice. Leave it off for maps whose direction must follow the mesh, such as wood grain, and
 * for cloth weave, cutout cards, foam and decals. A material whose normal map's slot holds a
 * height map (`bumpMap` or `displacementMap`), one with a `displacementMap` beside a `normalMap`,
 * or one with a `lightMap`, keeps the plain read: those maps stay on the mesh's grid and cannot
 * turn with the color pattern. So does a material whose `alphaMode` is `'mask'` or `'hash'`: its
 * shadow reads the map once, and turned holes would not match it.
 *
 * @category api/materials
 */
export interface HexTiling {
	/**
	 * How strongly each cell turns and shifts its copy of the map, from 0 to 1. At 0 the copies
	 * line up with the ordinary read; at 1 each cell takes a full random turn and offset. The
	 * default is 1.
	 */
	strength?: number;
	/**
	 * How small the hex cells are in map coordinates, above 0: larger values make smaller, more
	 * frequent cells. The default is 1, one cell for each repeat of the map.
	 */
	scale?: number;
}

/**
 * Wetness on a standard material: rain or water darkens porous surfaces, lowers their roughness
 * without ever raising it, and keeps their texture. A water level soaks everything at or below it
 * and damps a band above it. A surface's wetness is the greater of `amount` and the waterline
 * band's. All materials keep their texture; the normal map keeps its relief. A custom surface
 * function's returned surface takes the wetness after the function returns.
 *
 * @category api/materials
 */
export interface StandardWetness {
	/**
	 * How wet the surface is away from any water level, from 0 (dry) to 1 (soaked). The default is
	 * 0. Rain or a wet scene can set it at run time, and the weather add-on writes it from its look.
	 */
	amount?: number;
	/**
	 * The world height of a water surface. Every part of the material at or below it is soaked,
	 * and the parts above it dry over `band` world units, with a noise that moves the upper edge
	 * and leaves the water line alone. Leave it out for no water line.
	 */
	waterLevel?: number;
	/**
	 * The world units above `waterLevel` over which the damp surface dries. It must be above 0.
	 * The default is 1.5.
	 */
	band?: number;
	/**
	 * How much water darkens the surface's color, from 0 (a glazed or polished surface that barely
	 * darkens) to 1 (porous stone or bare wood). The film still lowers roughness at 0. The default
	 * comes from the material itself: its roughness times 1 minus its metalness, read per pixel
	 * after its maps.
	 */
	porosity?: number;
	/**
	 * The perceptual roughness of the soaked surface, from 0 to 1. The default is 0.16. Wet rock
	 * and wood keep a satin film rather than a mirror, so the surface does not look plastic. A
	 * surface already smoother than this keeps its roughness.
	 */
	roughness?: number;
}

/**
 * The values of a standard material, which `set` changes at any time.
 *
 * @category api/materials
 */
export interface StandardValues extends MaterialOptions {
	/** How much the surface acts like a metal, from 0 to 1. The default is 0. */
	metalness?: number;
	/** How rough the surface is, from 0 (a mirror) to 1 (fully matte). The default is 1. */
	roughness?: number;
	/**
	 * Rain-wetness and a waterline band on the surface, for wet stone, wood, metal or paint beyond
	 * the ground. See [Wetness and waterlines](../materials.md#wetness-and-waterlines). The default is
	 * dry, with no water line. A `set` call replaces the whole object with the defaults of the
	 * fields that it leaves out. A custom surface function's returned surface takes the wetness
	 * after the function returns.
	 */
	wetness?: StandardWetness;
	/**
	 * The color the surface gives off without any light, in the forms that `color` takes. Its linear
	 * components run from 0 to 65504. The default is black, which gives off nothing.
	 */
	emissive?: ColorInput;
	/** The factor of the emissive color: 0 or more. The default is 1. */
	emissiveIntensity?: number;
	/**
	 * How strongly the normal map bends normals along u and along v. The default is `[1, 1]`, and
	 * negative values flip a direction.
	 */
	normalScale?: readonly [number, number];
	/**
	 * How strongly the bump map bends normals: the change of its red channel from one pixel to the
	 * next times this. Negative values turn bumps into dents. The default is 1.
	 */
	bumpScale?: number;
	/**
	 * How far the displacement map's white moves each vertex along its normal, in the mesh's units.
	 * The default is 1.
	 */
	displacementScale?: number;
	/**
	 * How far the displacement map moves every vertex along its normal, added to its texel's
	 * share of `displacementScale`, in the mesh's units. The default is 0.
	 */
	displacementBias?: number;
	/** How much the occlusion map darkens ambient light, 0 or more. The default is 1. */
	aoMapIntensity?: number;
	/**
	 * How much the occlusion map also keeps direct light out of the cracks and joints that are too
	 * small for a shadow map, from 0 to 1. The default is 0, as glTF has it: the map then darkens
	 * ambient light alone. Set 1 for scanned stone, wood and ground.
	 */
	aoMapDirectIntensity?: number;
	/**
	 * The factor of the light map's light: 0 or more. The default is 1. A baked light map's scale
	 * multiplies it where the shader reads it.
	 */
	lightMapIntensity?: number;
	/**
	 * The least light that a light map's texels draw, in the units of the file's decoded light:
	 * linear, 0 or more, and 0 by default. Every texel below it draws this value, before
	 * `lightMapIntensity` and the direction's weight. A bake should lift its own darkest texels;
	 * this is the renderer's guarantee for a map that cannot be baked again. It applies only above
	 * 0, so a half-float map's small negative texels draw as they do without it.
	 */
	lightMapMinRadiance?: number;
	/**
	 * Where a light map's texture coordinates start: the engine adds it to the coordinates after
	 * `lightMapRepeat` scales them. A bake places each light map on a mesh with its own scale and
	 * offset, apart from the other maps. It takes two numbers. The default leaves the coordinates
	 * alone.
	 */
	lightMapOffset?: readonly [number, number];
	/**
	 * How a light map's texture coordinates stretch: the engine multiplies the coordinates by it.
	 * It takes two numbers. The default is `[1, 1]`.
	 */
	lightMapRepeat?: readonly [number, number];
	/**
	 * How the engine reads the light map's texels: `srgb` (the default) takes the texture as sRGB
	 * color, which the sampler turns linear, or `rgbm` multiplies each texel's color by its alpha
	 * times 8 and then decodes it as sRGB, as Needle's viewer reads its light maps. With `rgbm`,
	 * give a texture in linear color, whose raw bytes the shader decodes. A light map of the other
	 * kind that `setMaps` gives needs this value changed with it.
	 */
	lightMapDecode?: 'srgb' | 'rgbm';
	/**
	 * The index of refraction of the surface's non-metallic part, 1 or more. It sets how much
	 * light the surface reflects when seen head on: `((ior - 1) / (ior + 1))^2`. The default is
	 * 1.5, which reflects 4%, as glTF's metallic-roughness model does.
	 */
	ior?: number;
	/**
	 * The strength of the specular reflection of the surface's non-metallic part, from 0 to 1. It
	 * scales the reflection at every angle, so 0 leaves only diffuse light. Metals ignore it. The
	 * default is 1.
	 */
	specularIntensity?: number;
	/**
	 * The color that tints the specular reflection of the surface's non-metallic part when seen head
	 * on. At grazing angles the reflection stays white, and metals ignore it. It takes the forms
	 * that `color` takes, and its three linear components may also exceed 1, as glTF allows, to
	 * reflect more than the index of refraction gives, up to all the light. The default is white.
	 */
	specularColor?: ColorInput;
	/**
	 * The factor of the light around the surface, 0 or more: the scene environment's light and the
	 * reflection probes' light, their reflections and their diffuse light alike. It multiplies the
	 * intensity that `scene.setEnvironment` gives. It does not scale the light probe grid. The
	 * default is 1.
	 */
	envIntensity?: number;
	/**
	 * True, the default, takes the light of the scene's reflection probes where the surface lies in
	 * their boxes: their reflections and their diffuse light. False leaves the surface the
	 * environment's light alone, for a surface that should not show a room's reflection, such as a
	 * matte painted panel.
	 */
	probeReflections?: boolean;
	/**
	 * True, the default, takes the diffuse light of the environment, the reflection probes and the
	 * light probe grid, as three.js does. False drops that diffuse light and keeps their reflection,
	 * for a surface whose light map already holds the light of the room: the map then gives its
	 * diffuse light alone, and a room's probe still gives it a gloss. It keeps the screen-space
	 * bounce light, which `quality.set({ bounceRays: 0 })` turns off.
	 */
	environmentDiffuse?: boolean;
	/** Where the maps sit on the texture coordinates. The default leaves them as they are. */
	uvTransform?: UvTransform;
	/**
	 * Each map's own transform, for the maps whose transform differs from `uvTransform`. A file
	 * keeps one transform for each of its textures, so the loader places each map with its own.
	 */
	mapUvTransforms?: MapUvTransforms;
	/**
	 * How much of the light behind the surface passes through it, from 0 to 1, for glass and clear
	 * water. That share of the diffuse light becomes the light from behind, and the reflections
	 * stay. Roughness blurs what shows through. Give it when you create the material, even as 0, to
	 * change it later. A material created without it lets no light through. Such a material draws
	 * after the opaque objects, with the blended ones, and only opaque objects show through it. It
	 * takes the `opaque`, `mask` or `blend` alpha mode. A mask decides which pixels draw, and the
	 * light from behind fills the pixels that remain. The default is 0.
	 */
	transmission?: number;
	/**
	 * The thickness of the volume under the surface, in the mesh's own units, 0 or more. Light that
	 * passes through bends by `ior` over this distance, and the volume's color absorbs part of it.
	 * 0 is a thin wall, which bends no light. The default is 0.
	 */
	thickness?: number;
	/**
	 * The color that white light takes after it travels `attenuationDistance` through the
	 * volume, in the forms that `color` takes. The default is white, which absorbs nothing.
	 */
	attenuationColor?: ColorInput;
	/**
	 * The distance in world units over which light in the volume takes `attenuationColor`, above
	 * 0. `Infinity` absorbs nothing. The default is `Infinity`.
	 */
	attenuationDistance?: number;
	/**
	 * The strength of the volume's dispersion, 0 or more, as glTF's `KHR_materials_dispersion`
	 * gives it: 20 divided by the Abbe number, so a diamond's 0.36 is weak and rutile's 2.04 is
	 * strong. The light from behind bends by a slightly different index of refraction for each
	 * color, so a prism or a gem separates it into colors at its edges. 0 bends every color alike.
	 * It shows only with `transmission`, and the default is 0.
	 */
	dispersion?: number;
	/**
	 * How much of the surface's diffuse light passes through it to its other side, from 0 to 1, as
	 * glTF's `KHR_materials_diffuse_transmission` gives it. Light that reaches the back, such as the
	 * sun behind a leaf, a petal or an ear, then shows on the front through
	 * `diffuseTransmissionColor`, and the front keeps the rest of its diffuse light. Shadows fall on
	 * that light too. Give it when you create the material, even as 0, to change it later. A
	 * material created without it lets no light through to its other side. Over `thickness`, the
	 * volume's `attenuationColor` tints the light. `transmission` wins where a material has both.
	 * The default is 0.
	 */
	diffuseTransmission?: number;
	/**
	 * The color that tints the light that passes through to the surface's other side, in the forms
	 * that `color` takes. The base color does not tint it, as glTF says, so give a leaf its green
	 * here. In a batch with colors, each instance's color tints it too. The default is white.
	 */
	diffuseTransmissionColor?: ColorInput;
	/**
	 * The linear color that tints the light a shadow that this material casts lets through, in
	 * the forms that `color` takes. A pane of stained glass or a sheet of thin cloth passes part of
	 * the light through, so the shadow behind it takes the transmitted color: red glass casts a
	 * red shadow, and a black value lets no light through, leaving the shadow dark as without it.
	 * Over `thickness`, the volume's `attenuationColor` and `attenuationDistance` absorb part of
	 * the light by Beer's law. Only the color is read, and the value is zero by default, so a
	 * material without it casts an ordinary gray shadow. Give it in `set`, `setUniform` or when you
	 * create the material to change the tint later.
	 */
	shadowTransmission?: ColorInput;
	/**
	 * How far light spreads under the surface before it leaves it, in world units taken as
	 * meters, 0 or more, as in skin, wax or marble. On High and Ultra a subsurface blur spreads the
	 * surface's diffuse light over this distance, so the edges of its shadows and the detail of its
	 * maps soften; where that blur is off, on Low and Medium and on phones at those presets, a
	 * pre-integrated lookup softens the terminator and wraps light around curved surfaces, redder
	 * where a channel's share of the radius is larger. Highlights stay sharp either way. Skin takes
	 * about 0.01. Give it when you create the material, even as 0, to change it later. A material
	 * created without it draws neither form. The blur draws where the quality setting
	 * `subsurfaceSamples` gives it taps, on the HDR path. Materials that blend or let light
	 * through take neither form. The default is 0.
	 */
	subsurfaceRadius?: number;
	/**
	 * How far each color channel's light spreads, as a share of `subsurfaceRadius`, in the forms
	 * that `color` takes: each linear channel is its share. Skin's red light spreads furthest, so
	 * it takes about `[1, 0.4, 0.25]`. The default is white, which spreads every channel as far.
	 */
	subsurfaceColor?: ColorInput;
	/**
	 * How much of a clear coat covers the surface, from 0 to 1: a thin, shiny layer, as on car
	 * paint, varnish or a wet stone, with its own highlights and reflection. It dims what lies
	 * below it where it reflects light. Give it, or another option of a clear coat or a sheen, when
	 * you create the material, to change it later. The default is 0.
	 */
	clearcoat?: number;
	/** How rough the clear coat is, from 0 (a mirror) to 1. The default is 0. */
	clearcoatRoughness?: number;
	/**
	 * How strongly the coat normal map bends the coat's normals along u and along v. The default is
	 * `[1, 1]`, and negative values flip a direction.
	 */
	clearcoatNormalScale?: readonly [number, number];
	/**
	 * The color of a sheen, the soft glow at grazing angles of velvet, cloth and fuzz, in the forms
	 * that `color` takes. The color alone sets the sheen's strength, so black gives none. Give it,
	 * or another option of a clear coat or a sheen, when you create the material, to change it
	 * later. The default is black.
	 */
	sheenColor?: ColorInput;
	/** How rough the sheen is, from 0 to 1: rougher sheens spread wider. The default is 1. */
	sheenRoughness?: number;
	/**
	 * How much a thin film above the surface tints its reflection, from 0 to 1: soap bubbles, oil
	 * and beetle shells show the colors of the film's thickness. Give it, or another option of
	 * iridescence, when you create the material, to change it later. The default is 0.
	 */
	iridescence?: number;
	/**
	 * The thin film's index of refraction, 1 or more: 1 makes the film reflect as the surface does,
	 * and a value near 2 shows its colors most strongly. The default is 1.3.
	 */
	iridescenceIor?: number;
	/**
	 * The thinnest and thickest parts of the film, in nanometers: the map's green channel mixes
	 * between them. The default is `[100, 400]`.
	 */
	iridescenceThicknessRange?: readonly [number, number];
	/**
	 * How far the specular reflection stretches along one direction of the surface, from 0 (round)
	 * to 1: brushed metal shows a highlight across its grooves rather than around. A material with
	 * a map takes the stretch's direction from the mesh's tangents or from the map's coordinates; a
	 * material without one takes a frame square to the surface. Give it, or `anisotropyRotation`,
	 * when you create the material, to change it later. The default is 0.
	 */
	anisotropy?: number;
	/**
	 * The direction along which the reflection stretches, in radians from the surface's tangent.
	 * The default is 0.
	 */
	anisotropyRotation?: number;
	/**
	 * True to read each of the material's maps through hex tiling, or the hex-tiling settings.
	 * The engine's default is false, which reads each map once, so directional and cutout maps keep
	 * their own grid. For tiled stone, plaster and ground standard materials, `hexTiling: true` is
	 * the default practice; leave it off for directional maps, cloth weave, cutout cards, foam and
	 * decals. A material with `bumpMap`, `displacementMap` (also beside a `normalMap`) or `lightMap`
	 * keeps the plain read while hex tiling is set, because those maps stay on the mesh's grid, and
	 * so does one whose `alphaMode` is `'mask'` or `'hash'`. Each active map costs three reads in
	 * place of one; `false` or a strength of 0 restores the ordinary picture. Change it later with
	 * `set`.
	 */
	hexTiling?: boolean | HexTiling;
}

/**
 * Where a material's maps sit on the texture coordinates. The engine turns the coordinates by
 * `rotation` about their origin, scales them by `repeat`, and then adds `offset`:
 * u' = repeat.u × (u cos r + v sin r) + offset.u, and v' = repeat.v × (v cos r − u sin r) + offset.v.
 * A transform that leaves a value out takes its default.
 *
 * @category api/materials
 */
export interface UvTransform {
	/** The shift along u and v. The default is `[0, 0]`. */
	offset?: readonly [number, number];
	/** How many times the maps repeat along u and v. The default is `[1, 1]`. */
	repeat?: readonly [number, number];
	/** The turn in radians, about the coordinates' origin. The default is 0. */
	rotation?: number;
}

/**
 * The texture maps of a standard material. `material.setMaps` changes them in place after the
 * material is created, apart from the bump and displacement maps and parallax, which stay as the
 * material was created. A map reads the texture coordinates that its
 * texture's `uvSet` names, through its own transform where `mapUvTransforms` gives it one and the
 * material's `uvTransform` otherwise. Meshes need texture coordinates to
 * show maps, and the material draws without a map until its texture's image is on the GPU.
 *
 * @category api/materials
 */
export interface StandardMaps {
	/** The base color map, in sRGB. Its color multiplies `color`. */
	map?: Texture;
	/**
	 * Roughness in green and metalness in blue, as glTF packs them, in linear color. They multiply
	 * `roughness` and `metalness`.
	 */
	metalnessRoughnessMap?: Texture;
	/** Normals in tangent space, in linear color, which `normalScale` scales. */
	normalMap?: Texture;
	/**
	 * Heights in red, in linear color, which bend the normals by the change of the height from one
	 * pixel to the next, times `bumpScale`. A normal map wins over it, and so does a wireframe.
	 */
	bumpMap?: Texture;
	/**
	 * Heights in red, in linear color, which move each vertex along its normal by
	 * `displacementScale` and `displacementBias`. Shadows and the depth prepass follow the moved
	 * vertices, and culling grows each object's bounds to hold them. Without a normal or bump map,
	 * the map's slope also bends the normals, so the light follows the new shape. The vertex shader
	 * reads the map at its full size, so the mesh needs vertices about as dense as the detail it
	 * should show. Raycasts, outlines and debug views see the mesh before it moves.
	 */
	displacementMap?: Texture;
	/**
	 * With a `displacementMap`, also shifts where each pixel reads the maps, by parallax occlusion
	 * mapping: relief finer than the mesh's vertices hides and shows the surface behind it as the
	 * view turns. It costs a dozen or more texture reads per pixel, so the quality presets may turn
	 * it off. Only opaque and masked surfaces take it. The default is false.
	 */
	parallax?: boolean;
	/**
	 * Ambient occlusion in red, in linear color, which darkens ambient light. With
	 * `aoMapDirectIntensity`, it also keeps direct light out of small cracks and joints.
	 */
	aoMap?: Texture;
	/** The emissive color map, in sRGB. Its color multiplies `emissive`. */
	emissiveMap?: Texture;
	/** Baked light, added to the ambient light. Light maps usually use the second coordinates. */
	lightMap?: Texture;
	/** The specular intensity in alpha, in linear color. Its alpha multiplies `specularIntensity`. */
	specularIntensityMap?: Texture;
	/** The specular color, in sRGB. Its color multiplies `specularColor`. */
	specularColorMap?: Texture;
	/**
	 * The diffuse transmission in alpha, in linear color. Its alpha multiplies
	 * `diffuseTransmission`. Only a material created with `diffuseTransmission` takes it, and such
	 * a material takes no specular maps.
	 */
	diffuseTransmissionMap?: Texture;
	/**
	 * The diffuse transmission color, in sRGB. Its color multiplies `diffuseTransmissionColor`.
	 * Only a material created with `diffuseTransmission` takes it, and such a material takes no
	 * specular maps.
	 */
	diffuseTransmissionColorMap?: Texture;
	/**
	 * The share of the light behind the surface that passes through it, in red, in linear color.
	 * Its red multiplies `transmission`. Only a material created with `transmission` takes it. It
	 * keeps a row slot of its own and samples the specular intensity map's texture array at its own
	 * layer, so a specular intensity map may draw beside it when the two textures share an array.
	 * A material with layers keeps it unless a layer map fills that slot: a clear coat's normal map
	 * and iridescence's thickness map do.
	 */
	transmissionMap?: Texture;
	/**
	 * The thickness of the volume under the surface, in green, in linear color. Its green
	 * multiplies `thickness`. Only a material created with `transmission` takes it. It keeps a row
	 * slot of its own and samples the specular color map's texture array at its own layer, so it
	 * takes no specular color map, whose sRGB texture never shares that array. A material with
	 * layers keeps it unless a layer map fills that slot: the sheen's maps and an anisotropy map do.
	 */
	thicknessMap?: Texture;
	/**
	 * The clear coat in red, in linear color, which multiplies `clearcoat`. A material with a clear
	 * coat or a sheen takes no light map and no specular maps, since its layers' maps take their
	 * places.
	 */
	clearcoatMap?: Texture;
	/**
	 * The clear coat's roughness in green, in linear color, which multiplies `clearcoatRoughness`.
	 * With `clearcoatMap`, it is the same texture, as glTF packs them.
	 */
	clearcoatRoughnessMap?: Texture;
	/** The clear coat's normals in tangent space, in linear color, which `clearcoatNormalScale` scales. */
	clearcoatNormalMap?: Texture;
	/** The sheen color, in sRGB, whose color multiplies `sheenColor`. */
	sheenColorMap?: Texture;
	/**
	 * The sheen's roughness in alpha, which multiplies `sheenRoughness`. With `sheenColorMap`, it is
	 * the same texture, as glTF packs them: an sRGB texture keeps its alpha linear.
	 */
	sheenRoughnessMap?: Texture;
	/**
	 * How much of the thin film's reflection shows, in red, in linear color, which multiplies
	 * `iridescence`. A material with iridescence or anisotropy takes no light map and no specular
	 * maps, since its maps take their places.
	 */
	iridescenceMap?: Texture;
	/**
	 * The film's thickness in green, in linear color, which mixes `iridescenceThicknessRange`. A
	 * material with both iridescence maps takes no light map and no specular maps.
	 */
	iridescenceThicknessMap?: Texture;
	/**
	 * The anisotropy's direction in red and green and its strength in blue, in linear color: red
	 * and green are a direction in the tangent plane, and blue multiplies `anisotropy`. A material
	 * with it takes no light map, no specular maps and no clear coat or sheen map.
	 */
	anisotropyMap?: Texture;
}

/**
 * Which faces of a material cast shadows: `'auto'` for the faces that its other options pick, or
 * `'both'`.
 *
 * @category api/materials
 */
export type ShadowSide = 'auto' | 'both';

/**
 * The options that choose how a material's shader and pipeline draw it. They are fixed when the
 * material is created, as most of them would need a new pipeline.
 *
 * @category api/materials
 */
export interface MaterialFeatures {
	/** Draws both faces of each triangle. Back faces light as if they faced the camera. The default is false. */
	doubleSided?: boolean;
	/**
	 * Which faces cast shadows. The default, `'auto'`, casts the faces that point away from the
	 * light, or both faces of a double-sided material. `'both'` casts both faces, moved a little
	 * away from the light, for ground that is an open sheet or has hills: its sunny slopes then
	 * cast too, so no light shows through a hill when the sun is low.
	 */
	shadowSide?: ShadowSide;
	/**
	 * Multiplies the base color by the mesh's vertex colors, and the alpha by their alpha, on
	 * meshes that have them. The default is false.
	 */
	vertexColors?: boolean;
	/** Takes the scene's fog. False keeps the material's color at every distance. The default is true. */
	fog?: boolean;
	/**
	 * False keeps the color as the display shows it. The tone curve leaves it alone: the 8-bit path
	 * decides that in the shader of the material's own build, and the HDR path's final pass reads a
	 * mask of these surfaces and skips the curve where one draws. A blended surface keeps the curve
	 * on the HDR path, since a blended pixel mixes two surfaces. The vignette and the sRGB encoding
	 * still apply, and the exposure already scales the material's colors, so the color shows
	 * brighter than the same color tone mapped. The default is true.
	 */
	toneMapped?: boolean;
	/** How the material uses its alpha. The default is `opaque`. */
	alphaMode?: AlphaMode;
	/**
	 * With the `mask` alpha mode, smooths the cut edges with MSAA: the alpha fades over about one
	 * pixel, and covers that share of the pixel. The default, `'centered'`, centers the fade on the
	 * cutoff, so each pixel covers what a cut at the cutoff keeps, on average: a far surface whose
	 * alpha changes within each pixel, such as a far crown's leaves, keeps the cover that it has
	 * near. `'three'` fades from `alphaCutoff` up instead, as three.js does, which only takes
	 * coverage away and thins a far surface as it shrinks; use it to match three.js on a scene that
	 * is compared with it. True centers the fade too. Without MSAA the mask cuts as without it.
	 * False gives hard cut edges. A custom material takes it where its WGSL sets or reads the
	 * surface's `alpha`, and a development build throws E1217 otherwise.
	 */
	alphaToCoverage?: boolean | 'centered' | 'three';
	/**
	 * With the `blend` alpha mode and `doubleSided`, draws both faces in one draw, in the mesh's
	 * order. By default such a surface draws its back faces first and then its front faces, so its
	 * near side always covers its far side. The default is false.
	 */
	forceSinglePass?: boolean;
	/** With the `blend` alpha mode, how the surface meets what lies behind it. The default is `normal`. */
	blending?: Blending;
	/** False to write no depth, so the surface hides nothing behind it. The default is true. */
	depthWrite?: boolean;
	/**
	 * False to draw the surface whatever lies in front of it. It then writes no depth either. The
	 * default is true.
	 */
	depthTest?: boolean;
	/**
	 * False to write no color, so the surface shows nothing itself and hides what lies behind it by
	 * the depth it writes. Its objects draw before the opaque objects that write color, so nothing
	 * behind it shows through. With the `mask` or `hash` alpha mode, the parts that the alpha drops
	 * write no depth either, so the surface cuts a shape out of the space it holds. A blended
	 * surface keeps its place among the blended objects, which `setRenderOrder` orders. The default
	 * is true.
	 */
	colorWrite?: boolean;
	/** Moves the surface's depth before the depth test. The default is no bias. */
	depthBias?: DepthBias;
	/**
	 * Draws the edges of each triangle as lines one pixel wide, with the material's own shading.
	 * Edges that two triangles share draw twice. Its shadows draw lines too. Flat shading and bump
	 * maps have no effect on it. The default is false.
	 */
	wireframe?: boolean;
}

/**
 * Each map's own transform, by the map's option name, for the maps whose transform differs from
 * the material's. A map without one keeps the transform that `uvTransform` gives it, or the
 * identity. A file keeps one transform for each of its textures, so the loader places each map
 * with its own.
 *
 * @category api/materials
 */
export type MapUvTransforms = Partial<Record<Exclude<keyof StandardMaps, 'parallax'>, UvTransform>>;

/**
 * The maps that `material.setMaps` changes, by the standard material's option names, with the
 * light map's direction. A texture puts a map in place, `null` takes a map away, and a map left
 * out stays as it is. The bump and displacement maps and parallax stay as the material was
 * created.
 *
 * @category api/materials
 */
export type MapChanges = {
	readonly [Key in
		| Exclude<keyof StandardMaps, 'parallax' | 'bumpMap' | 'displacementMap'>
		| 'lightMapDirection']?: Texture | null;
};

/**
 * The textures that `setMaps` of a custom material changes, by the names that the WGSL declares. A
 * texture replaces the slot's texture, `null` takes it away, so the slot samples as white, and a
 * texture left out stays as it is. A name that the WGSL does not declare fails the type check. WGSL
 * whose textures TypeScript cannot see takes any name, and the engine checks the names when it runs.
 *
 * @category api/materials
 */
export type TextureChanges<Wgsl> =
	string extends WgslTextures<Wgsl>
		? { readonly [name: string]: Texture | null | undefined }
		: { readonly [Name in WgslTextures<Wgsl>]?: Texture | null } & {
				// The names of the standard material's maps, so that a custom material still fits
				// where a page asks for a `Material`.
				readonly [Slot in Exclude<keyof MapChanges, WgslTextures<Wgsl>>]?: never;
			};

/**
 * A custom material, which `materials.shader` makes from `Wgsl`. Its `setMaps` changes the textures
 * that the WGSL declares.
 *
 * @category api/materials
 */
export type CustomMaterial<Wgsl extends string | CompiledWgsl = string | CompiledWgsl> = Material<
	ShaderValues<Wgsl>,
	TextureChanges<Wgsl>
>;

/**
 * The name that a material's create call can give it.
 *
 * @category api/materials
 */
export interface MaterialName {
	/**
	 * The material's name, which `material.name` gives, and which the scene's lighting report, its
	 * warnings and its errors show. It is fixed when the material is created. A material without
	 * one is named `material <n>`, with its number among the engine's materials.
	 */
	name?: string;
}

/**
 * The options of `materials.standard` besides its texture maps. Custom materials take them too.
 *
 * @category api/materials
 */
export interface StandardBaseOptions extends StandardValues, MaterialFeatures, MaterialName {
	/**
	 * Lights each triangle with one normal, the normal of its face, so the mesh looks faceted. It
	 * is fixed when the material is created. The default is false.
	 */
	flatShading?: boolean;
	/**
	 * The direction of the light that a directional light map stores at each texel, in linear
	 * color: red, green and blue map the direction's x, y and z from -1 to 1. A normal map then
	 * bends the light that the bake stored, instead of lighting it evenly. Give the texture that
	 * `assets.loadLightMap` returns beside the radiance, which is the light map's own texture with
	 * the direction in its second mip level: the engine reads that level through the light map's
	 * binding. A distinct texture keeps the layer path, where both share one size, format and
	 * color space. Needs a `lightMap`.
	 */
	lightMapDirection?: Texture;
	/**
	 * Takes the main directional light's contact shadows. False leaves them off this surface,
	 * which keeps the shadow map's shadows. Set it on thin surfaces that crowd together or sway,
	 * such as grass blades and leaf cards: the contact shadows take each blade for a solid wall,
	 * so they darken such surfaces and flicker as they move. The surfaces under them keep their
	 * contact shadows. It is fixed when the material is created. The default is true.
	 */
	contactShadows?: boolean;
}

/**
 * The surfaces' shared mask rules: moss on top, dirt low, rust down vertical porous faces and wear
 * on convex edges. The texture packs the bake's channels in one RGBA8 linear map, stored in the
 * occlusion map slot: red is ambient occlusion, green signed curvature (0.5 flat, above convex
 * edges, below cavities), blue porosity and alpha lowness from the top of the mesh to its bottom.
 * The rules run before lighting on WebGPU, compatibility mode and WebGL2.
 *
 * @category api/materials
 */
export interface SurfaceMaskAmounts {
	/** The share of moss on top faces, 0 to 1. It is 0.6 by default. */
	readonly moss?: number;
	/** The share of dirt low and in cavities, 0 to 1. It is 0.5 by default. */
	readonly dirt?: number;
	/** The share of rust streaks down porous vertical faces, 0 to 1. It is 0.4 by default. */
	readonly rust?: number;
	/** The share of pale wear on convex edges, 0 to 1. It is 0.7 by default. */
	readonly wear?: number;
}

/**
 * The mask texture and rule amounts that `materials.standard` takes, which `setSurfaceMasks`
 * changes at run time. The texture fills the occlusion map slot.
 *
 * @category api/materials
 */
export interface SurfaceMaskOptions extends SurfaceMaskAmounts {
	/** The RGBA8 linear mask texture that the asset tool bakes, sampled at the coordinates its uvSet names, as the occlusion map is. */
	readonly texture: Texture;
}

/**
 * Options of `materials.standard`.
 *
 * @category api/materials
 */
export interface StandardOptions extends StandardBaseOptions, StandardMaps {
	/**
	 * The shared surface masks: one RGBA8 map with ambient occlusion in red, signed curvature in
	 * green, porosity in blue and lowness in alpha, and the amounts of the moss, dirt, rust and wear
	 * rules. It fills the occlusion map slot, so a material gives either `aoMap` or `surfaceMasks`.
	 * Without `surfaceMasks` the material draws as before. Throws E1217 for a material that gives both.
	 */
	readonly surfaceMasks?: SurfaceMaskOptions;
}

/**
 * The values of an unlit material, which `set` changes at any time.
 *
 * @category api/materials
 */
export interface UnlitValues extends MaterialOptions {
	/**
	 * The color that the surface shows whatever the lights: a hex string or a number in sRGB, or
	 * three linear components from 0 to 65504. Above 1, the surface is brighter than white.
	 */
	color?: ColorInput;
	/** Where the map sits on the texture coordinates. The default leaves it as it is. */
	uvTransform?: UvTransform;
	/** The map's own transform, where a file gives it one, as it does each of its textures. */
	mapUvTransforms?: MapUvTransforms;
}

/**
 * How a decal changes the surface under its box instead of drawing its own surface over it.
 *
 * - `replace` draws the decal's own lit material over the surface, covering its color as far as
 *   the decal's alpha says: a painted sign, a patch of mud, a scorch mark.
 * - `multiply` multiplies the lit surface by the decal's color and color map, unlit. The surface
 *   keeps its own texture, light, shadows and fog; a dark color is a tint or stain that sinks
 *   into it. `color`, `map`, `opacity` and the per-instance row color mask the tint.
 * - `gloss` adds only the decal's specular reflection over the surface, from its `roughness`,
 *   `metalnessRoughnessMap`, `normalMap`, `specularIntensity`, `specularColor` and `ior` values
 *   and maps. The surface keeps its color and texture, and its own gloss, with the film's sharp
 *   reflection added over it: a wet smear or a polished patch. The film is dielectric, so
 *   `color` and the map's color do not tint it; the map's alpha and `opacity` mask it.
 * - `stain` darkens the surface as `multiply` does and adds the `gloss` film over it, in two
 *   draws of the same box: an oil or water stain that sinks in. Give it a dark `color` and a low
 *   `roughness`.
 *
 * On the HDR color path both blends work in exposed linear light. On the 8-bit path the tint
 * multiplies the display-encoded color and the gloss is tone mapped alone before it adds.
 *
 * @category api/materials
 */
export type DecalMode = 'replace' | 'multiply' | 'gloss' | 'stain';

/**
 * The values of a decal material, which `set` changes at any time: the standard material's values
 * that a decal draws, and how the decal fades. A decal ignores the material layers (clear coat,
 * sheen, iridescence and anisotropy), the light map, the reflection probes, the light through the
 * surface, the subsurface, the shadow transmission, the relief maps and hex tiling, so those values
 * draw nothing and the decal's maps keep their plain reads. A decal casts no shadow.
 *
 * @category api/materials
 */
export interface DecalValues
	extends Omit<
		StandardValues,
		| 'alphaCutoff'
		| 'lightMapIntensity'
		| 'lightMapMinRadiance'
		| 'lightMapOffset'
		| 'lightMapRepeat'
		| 'lightMapDecode'
		| 'probeReflections'
		| 'environmentDiffuse'
		| 'transmission'
		| 'thickness'
		| 'dispersion'
		| 'attenuationColor'
		| 'attenuationDistance'
		| 'hexTiling'
		| 'shadowTransmission'
	> {
	/**
	 * The angles in radians, from the decal's direction, at which the decal starts to fade and
	 * past which it shows nothing. The direction is the +z axis of the decal's box, which points
	 * out of the surfaces that it marks. A surface at an angle past the second shows none of the
	 * decal, so the decal does not smear along walls and edges. Each angle runs from 0 to π, and
	 * the first is at most the second. The default is `[π / 3, 4π / 9]`: 60 and 80 degrees.
	 */
	angleFade?: readonly [number, number];
	/**
	 * The share of the box's depth, from 0 to 1, over which the decal fades out toward each end
	 * of its z axis, so a decal that reaches past a surface's edge fades rather than stops. The
	 * default is 0.2.
	 */
	edgeFade?: number;
}

/**
 * Options of `materials.decal`: its values and the standard material's maps, which the decal
 * projects along its box. The light map, the transmission and thickness maps, hex tiling and the
 * maps of the features that a decal does not draw are ignored.
 *
 * @category api/materials
 */
export interface DecalOptions
	extends DecalValues,
		Omit<StandardMaps, 'lightMap' | 'transmissionMap' | 'thicknessMap'>,
		MaterialName {
	/**
	 * How the decal changes the surface under it. The default, `'replace'`, draws its own lit
	 * material over the surface. `'multiply'`, `'gloss'` and `'stain'` change the surface under
	 * the decal instead, keeping its own texture: see {@link DecalMode}. The mode is fixed when
	 * the material is created, and `set` cannot change it.
	 */
	mode?: DecalMode;
}

/**
 * Options of `materials.unlit`.
 *
 * @category api/materials
 */
export interface UnlitOptions extends UnlitValues, MaterialFeatures, MaterialName {
	/**
	 * A color map, in sRGB, whose color multiplies `color`. It is fixed when the material is
	 * created, and meshes need texture coordinates to show it.
	 */
	map?: Texture;
}

/**
 * The values of a shadow-catcher material, which `set` changes at any time.
 *
 * @category api/materials
 */
export interface ShadowCatcherValues extends MaterialOptions {}

/**
 * Options of `materials.shadowCatcher`, a material that draws only the shadows that fall on it.
 *
 * @category api/materials
 */
export interface ShadowCatcherOptions extends ShadowCatcherValues, MaterialName {
	/** Draws both faces of each triangle. Back faces light as if they faced the camera. The default is false. */
	doubleSided?: boolean;
	/** False to write no depth, so the surface hides nothing behind it. The default is true. */
	depthWrite?: boolean;
}

/**
 * WGSL that the null3D Vite plugin compiled: a template literal that a `wgsl` block comment tags,
 * or a `.wgsl` file that a module imports. TypeScript sees a tagged literal as a string, and the
 * plugin puts the compiled WGSL in its place.
 *
 * @category api/materials
 */
export interface CompiledWgsl {
	/**
	 * `'material'` for the functions of a custom material, `'effect'` for a custom effect,
	 * `'toneCurve'` for a custom tone curve, `'skyLayer'` for a sky layer, and `'shader'` for a
	 * whole shader.
	 */
	readonly kind: 'material' | 'effect' | 'toneCurve' | 'skyLayer' | 'shader';
	/**
	 * True for a draw shader: a custom material's `@vertex` entry point takes the vertex and
	 * instance indices and no mesh attribute, and `scene.createVertexDraw` draws it from a vertex
	 * count.
	 */
	readonly meshless?: boolean;
}

/**
 * The values of a custom material, which `set` changes at any time: the standard values but
 * those of maps and of anisotropy, and the uniforms that its WGSL's `struct Uniforms` declares, by
 * name. `Wgsl` is the type of the material's WGSL, which gives the uniforms' names
 * and types, as `WgslUniforms` says. WGSL whose uniforms TypeScript cannot see takes any name, and
 * a boolean too, as `probeReflections` takes one.
 *
 * @category api/materials
 */
export type ShaderValues<Wgsl = string | CompiledWgsl> = [Wgsl] extends [unknown]
	? Omit<StandardValues, MapValues> &
			(string extends keyof UniformValues<Wgsl>
				? { readonly [name: string]: UniformValue | boolean | StandardWetness | undefined }
				: UniformValues<Wgsl>)
	: never;

/**
 * The standard values that a custom material never reads: those of the standard material's maps,
 * and its anisotropy.
 */
type MapValues =
	| 'uvTransform'
	| 'mapUvTransforms'
	| 'normalScale'
	| 'anisotropy'
	| 'anisotropyRotation'
	| 'bumpScale'
	| 'displacementScale'
	| 'displacementBias'
	| 'lightMapOffset'
	| 'lightMapRepeat'
	| 'lightMapDecode'
	| 'hexTiling';

/**
 * Options of `materials.shader`: the material's WGSL, the first values of its uniforms, and the
 * textures that its WGSL samples. It also takes every option of `materials.standard` but the
 * texture maps. `defaultSurface` applies the standard values. Custom materials take no standard
 * maps, so the values of maps have no effect on them. `Wgsl` is the type of the material's WGSL. It
 * gives the names and types of the uniforms, and the names of the textures.
 *
 * @category api/materials
 */
export interface ShaderOptions<Wgsl extends string | CompiledWgsl = string | CompiledWgsl>
	extends StandardBaseOptions {
	/**
	 * The material's WGSL, compiled by the null3D Vite plugin. It declares
	 * `fn surface(input: SurfaceInput) -> Surface`, which the engine calls for each pixel, and
	 * which can start from `defaultSurface(input)`. The engine lights the surface that it returns.
	 * It can declare `struct Uniforms`, whose fields the surface function reads from `material`,
	 * `fn vertexOffset`, which moves the mesh's vertices, and `fn lobe(input: LobeInput) -> vec3f`,
	 * which adds specular for the main directional light and each point and spot light beside the
	 * base lobe. It can also declare `fn coverage`, which cuts a masked shadow, and `fn unlit` in
	 * place of `surface`, for a surface that shows its own color. A full shader has a `@vertex`
	 * entry point that takes an `InstanceIn`, and a `@fragment` one, instead. Materials made from the
	 * same WGSL share their shader.
	 */
	wgsl: Wgsl;
	/**
	 * The first value of each uniform, by name. A uniform without one starts at 0. When TypeScript
	 * can see the WGSL's uniforms, a name that the WGSL does not declare fails the type check, and
	 * WGSL without uniforms takes none.
	 */
	uniforms?: NoInfer<
		[keyof UniformValues<Wgsl>] extends [never]
			? { readonly [name: string]: never }
			: UniformValues<Wgsl>
	>;
	/**
	 * The texture of each `var name: texture_2d<f32>;` or `var name: texture_2d_array<f32>;` that
	 * the WGSL declares, by name. The WGSL samples a 2D texture as
	 * `textureSample(name, nameSampler, uv)`, with the sampler of the texture's `wrap` and `filter`
	 * options, and a texture array as `textureSample(name, nameSampler, uv, layer)`, where it picks
	 * the layer of a texture of several layers. A texture samples as white until its image is on
	 * the GPU, and a declared texture without one stays white. The material's `setMaps` changes them
	 * later. When TypeScript can see the WGSL, a name that it does not declare fails the type check.
	 */
	textures?: NoInfer<TextureValues<Wgsl>>;
	/**
	 * The scene inputs that the material's surface function reads. Custom materials read
	 * `'sceneDepth'` alone; the other scene inputs throw E1217. The WGSL calls `sceneDepth(uv)` or
	 * `sceneDistance(uv)`, and the engine binds the copy of the opaque scene's depth. A material
	 * that declares it draws after that copy exists, so it reads it in the transparent pass; a
	 * surface that draws earlier reads 0, the far plane. A material that declares it samples at
	 * most six textures of its own, as every custom material does. The copy binds in a group of its
	 * own, so it takes none of the maps' slots, under WebGPU's limit of sixteen sampled textures in
	 * the fragment stage. The engine checks that the declaration and the WGSL agree.
	 */
	sceneInputs?: readonly SceneInput[];
	/**
	 * True when the vertex offset follows the view that draws the object and nothing else moves it,
	 * as a card that turns toward the camera does. A caster that only shadow passes draw then holds
	 * the shadow that the light's layer drew until the light turns, so the far shadow cascades stay
	 * cached. A new value of one of the material's uniforms still draws that shadow again. Leave
	 * it out for an offset that moves with time, such as wind: the shadow of such a caster follows
	 * it, and a far cascade draws again in every frame, or as seldom as the speed given to
	 * `setSwaySpeed` allows.
	 */
	castsStill?: boolean;
	/**
	 * How far from the camera the vertex offset moves, in meters, for an offset that fades out with
	 * distance such as wind. The material's WGSL fades its offset to nothing by this distance, and
	 * the engine counts a caster of the material as moving only while its bounding sphere reaches
	 * within it, so a far shadow cascade that only the sway reaches keeps the layer it holds. Zero,
	 * the default, moves the offset at every distance, as an offset that follows time alone does.
	 */
	swayDistance?: number;
	/**
	 * False when no pixel of this material reaches the WGSL's `discard`, as in a solid part that
	 * shares its WGSL with cut-out parts. Its surfaces then draw in the depth prepass. By default the
	 * surfaces of WGSL that discards pixels stay out of the prepass, whose depth would fill their
	 * holes. The same holds for WGSL that writes its own depth or sample mask, so give false only
	 * to a material that does neither. A pixel that a material with false still discards stays
	 * black.
	 */
	discards?: boolean;
}

/**
 * @internal The option of a custom material that the engine's own adapters give beside the public
 * ones.
 */
export interface InternalShaderOptions {
	/**
	 * True to draw the material's surfaces of the normal blending in the camera's one-sample layer
	 * while the scene has more than one sample. They then blend once per pixel, and the layer blends
	 * over the scene after the camera's other blended surfaces. The draw adapter sets it for a
	 * draw at the `'resolve'` frame point.
	 */
	readonly singleLayer?: boolean;
}

/** A uniform of a custom material: its type, and the float of the row of custom values it starts at. */
interface CompiledUniform {
	readonly name: string;
	readonly type: UniformType;
	readonly offset: number;
}

/**
 * A custom material's WGSL as the plugin compiles it: the standard material's variants with it, or
 * a full shader's, with the vertex attributes that its vertex stage reads.
 */
interface CompiledMaterial extends CompiledWgsl, TemplateKeys {
	readonly kind: 'material';
	/** The builds, which a module's value leaves out: they load on first use through `builds`. */
	readonly variants: ShaderVariants;
	/** Imports a set of the builds, which load on first use, by GPU path and permutation bits. */
	readonly builds?: BuildsLoader;
	/** On the dev server, the address that gives the builds one at a time. */
	readonly words?: string;
	/** Every permutation bit of the builds, joined, where the value leaves the builds out. */
	readonly permutations?: number;
	readonly locations: readonly number[];
	/** The optional vertex attributes (`VERTEX_*` bits) that the vertex stage reads. */
	readonly attributes: number;
	/** True when the shader reads the material's base color and opacity, as the template does. */
	readonly baseColor: boolean;
	/** True when the WGSL reads an instance's index or an object's id. */
	readonly objectIds?: boolean;
	/** True when the WGSL reads the copy of the scene's depth through `sceneDepth`. */
	readonly sceneDepth?: boolean;
	/**
	 * False when the WGSL never reads the frame's time, so an overlay that draws the material rests
	 * while nothing else changes. Without the field, it may read it.
	 */
	readonly readsTime?: boolean;
	/** The functions that the WGSL declares for the engine to call, such as `surface`. */
	readonly functions: readonly string[];
	/** True when the WGSL sets or reads the surface's alpha. */
	readonly alpha?: boolean;
	/** True when the fragment stage can drop samples or write a depth of its own. */
	readonly shapesDepth?: boolean;
	readonly uniforms: readonly CompiledUniform[];
	/** The textures that the WGSL declares, in the order of their map slots. */
	readonly textures: readonly {
		readonly name: string;
		/** True for a declaration of a texture array, whose layers the WGSL picks. */
		readonly array?: boolean;
	}[];
}

/**
 * What the thread that draws builds a custom material's pipelines from. Its builds come on first
 * use, unless the compiled WGSL holds them.
 */
function customShader(compiled: CompiledMaterial): CustomShader {
	return {
		variants: compiled.variants,
		locations: compiled.locations,
		textures: compiled.textures.length,
		...(DEV && compiled.hot !== undefined && { label: compiled.hot }),
		...(compiled.meshless === true && { meshless: true }),
		...(compiled.sceneDepth === true && { sceneDepth: true }),
		...(compiled.functions.includes('coverage') && { coverage: true }),
		...(compiled.alpha === true && { alpha: true }),
		...(compiled.builds && { builds: true }),
		...(DEV && compiled.words !== undefined && { builds: true, words: true }),
	};
}

/** What loads the builds of a custom material that its compiled WGSL leaves out, if anything. */
function loaderOf(compiled: CompiledMaterial): BuildsLoader | undefined {
	return DEV && compiled.words !== undefined ? wordLoader(compiled.words) : compiled.builds;
}

/** True when one of a custom material's builds has any of the permutation bits of `bits`. */
function builds(compiled: CompiledMaterial, bits: number): boolean {
	if (compiled.permutations !== undefined) return (compiled.permutations & bits) !== 0;
	return Object.values(compiled.variants).some((v) => v.permutation & bits);
}

/** True when a custom material's WGSL has the builds that let light through. */
function lets(compiled: CompiledMaterial): boolean {
	return builds(compiled, PERMUTATION_TRANSMISSION);
}

/** Every value of either material, which `set` writes. */
type AnyValues = StandardValues & UnlitValues & Pick<DecalValues, 'angleFade' | 'edgeFade'>;

/** The options of the values that are numbers, with the range each takes. */
type Ranged =
	| 'opacity'
	| 'alphaCutoff'
	| 'metalness'
	| 'roughness'
	| 'emissiveIntensity'
	| 'aoMapIntensity'
	| 'aoMapDirectIntensity'
	| 'lightMapIntensity'
	| 'lightMapMinRadiance'
	| 'specularIntensity'
	| 'envIntensity'
	| 'transmission'
	| 'thickness'
	| 'dispersion'
	| 'diffuseTransmission'
	| 'subsurfaceRadius'
	| 'clearcoat'
	| 'clearcoatRoughness'
	| 'sheenRoughness'
	| 'iridescence'
	| 'anisotropy'
	| 'edgeFade';

/**
 * Each value that is a number, and the most it takes: 1, or the most that stays finite as a 32-bit
 * float for a value with no other upper limit, since the material rows are 32-bit.
 */
const RANGED: readonly (readonly [Ranged, number])[] = [
	['opacity', 1],
	['alphaCutoff', 1],
	['metalness', 1],
	['roughness', 1],
	['emissiveIntensity', F32_LIMIT],
	['aoMapIntensity', F32_LIMIT],
	['aoMapDirectIntensity', 1],
	['lightMapIntensity', F32_LIMIT],
	['lightMapMinRadiance', F32_LIMIT],
	['specularIntensity', 1],
	['envIntensity', F32_LIMIT],
	['transmission', 1],
	['thickness', F32_LIMIT],
	['dispersion', F32_LIMIT],
	['diffuseTransmission', 1],
	['subsurfaceRadius', F32_LIMIT],
	['clearcoat', 1],
	['clearcoatRoughness', 1],
	['sheenRoughness', 1],
	['iridescence', 1],
	['anisotropy', 1],
	['edgeFade', 1],
];

/** Each whole-number value's name, in `RANGED`'s order, for the development checks. */
const RANGED_NAMES: readonly string[] = [
	'opacity',
	'alpha cutoff',
	'metalness',
	'roughness',
	'emissive intensity',
	'aoMapIntensity',
	'aoMapDirectIntensity',
	'lightMapIntensity',
	'light map least radiance',
	'specularIntensity',
	'envIntensity',
	'transmission',
	'thickness',
	'dispersion',
	'diffuseTransmission',
	'subsurfaceRadius',
	'clearcoat',
	'clearcoatRoughness',
	'sheenRoughness',
	'iridescence',
	'anisotropy',
	'edgeFade',
];

/** The default amounts of the surface-mask rules, from moss to wear. */
const SURFACE_MASK_DEFAULTS = [0.6, 0.5, 0.4, 0.7] as const;

/**
 * The row value of the four amounts from 0 to 1: 1, which marks a material with a mask, plus the
 * amounts at six bits each, from moss in the lowest bits to wear. Throws E1108 for an amount out
 * of range.
 */
function packSurfaceMaskAmounts(masks: SurfaceMaskAmounts, call: string): number {
	const values = [masks.moss, masks.dirt, masks.rust, masks.wear];
	let packed = 0;
	for (let k = 3; k >= 0; k--) {
		const value = values[k] ?? SURFACE_MASK_DEFAULTS[k]!;
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
			throw new EngineError(
				'E1108',
				`${call}() got a surface mask amount ${String(value)}; give a number from 0 to 1.`,
			);
		packed = packed * 64 + Math.round(value * 63);
	}
	return packed + 1;
}

/** True when any surface mask rule has a nonzero amount, after filling the defaults. */
function surfaceMaskRulesOn(masks: SurfaceMaskAmounts): boolean {
	const values = [masks.moss, masks.dirt, masks.rust, masks.wear];
	return values.some((value, k) => (value ?? SURFACE_MASK_DEFAULTS[k]!) > 0);
}

/** A map option, with the core's slot that it fills. */
type MapOption = readonly [
	Exclude<keyof StandardMaps, 'parallax' | 'bumpMap' | 'displacementMap'>,
	number,
];

/** The core's slot of each map option. */
const MAP_OPTIONS: readonly MapOption[] = [
	['map', MAP_SLOT_BASE_COLOR],
	['metalnessRoughnessMap', MAP_SLOT_METAL_ROUGH],
	['normalMap', MAP_SLOT_NORMAL],
	['aoMap', MAP_SLOT_OCCLUSION],
	['emissiveMap', MAP_SLOT_EMISSIVE],
	['lightMap', MAP_SLOT_LIGHT],
	['specularIntensityMap', MAP_SLOT_SPECULAR_INTENSITY],
	['specularColorMap', MAP_SLOT_SPECULAR_COLOR],
	['diffuseTransmissionMap', MAP_SLOT_DIFFUSE_TRANSMISSION],
	['diffuseTransmissionColorMap', MAP_SLOT_DIFFUSE_TRANSMISSION_COLOR],
	['transmissionMap', MAP_SLOT_TRANSMISSION],
	['thicknessMap', MAP_SLOT_THICKNESS],
	['clearcoatMap', MAP_SLOT_COAT],
	['clearcoatRoughnessMap', MAP_SLOT_COAT_ROUGHNESS],
	['clearcoatNormalMap', MAP_SLOT_COAT_NORMAL],
	['sheenColorMap', MAP_SLOT_SHEEN_COLOR],
	['sheenRoughnessMap', MAP_SLOT_SHEEN_ROUGHNESS],
	['iridescenceMap', MAP_SLOT_IRIDESCENCE],
	['iridescenceThicknessMap', MAP_SLOT_IRIDESCENCE_THICKNESS],
	['anisotropyMap', MAP_SLOT_ANISOTROPY],
];

/**
 * The row slot that holds the texture of each map whose core slot is not a row slot: a layer map
 * keeps its texture in one of the light and specular slots, the transmission and thickness maps
 * keep row slots after them, and a bump or displacement map in the normal map's slot. The row keeps
 * a texture coordinate transform for each row slot, so a map's transform goes to its own slot.
 */
const MAP_ROW_SLOTS: ReadonlyMap<number, number> = new Map<number, number>([
	[MAP_SLOT_COAT, MAP_ROW_SLOT_COAT],
	[MAP_SLOT_COAT_ROUGHNESS, MAP_ROW_SLOT_COAT_ROUGHNESS],
	[MAP_SLOT_COAT_NORMAL, MAP_ROW_SLOT_COAT_NORMAL],
	[MAP_SLOT_SHEEN_COLOR, MAP_ROW_SLOT_SHEEN_COLOR],
	[MAP_SLOT_SHEEN_ROUGHNESS, MAP_ROW_SLOT_SHEEN_ROUGHNESS],
	[MAP_SLOT_IRIDESCENCE, MAP_ROW_SLOT_IRIDESCENCE],
	[MAP_SLOT_IRIDESCENCE_THICKNESS, MAP_ROW_SLOT_IRIDESCENCE_THICKNESS],
	[MAP_SLOT_ANISOTROPY, MAP_ROW_SLOT_ANISOTROPY],
	[MAP_SLOT_TRANSMISSION, MAP_ROW_SLOT_TRANSMISSION],
	[MAP_SLOT_THICKNESS, MAP_ROW_SLOT_THICKNESS],
	[MAP_SLOT_BUMP, MAP_ROW_SLOT_BUMP],
	[MAP_SLOT_DISPLACEMENT, MAP_ROW_SLOT_DISPLACEMENT],
]);

/** The row slot that holds a map's texture, whose transform places it. */
function mapRowSlot(slot: number): number {
	return MAP_ROW_SLOTS.get(slot) ?? slot;
}

/** The map that fills each row slot, from the base color map's at 0, or undefined for a free slot. */
type SlotOwners = readonly (keyof MapUvTransforms | undefined)[];

/**
 * The map that fills each row slot of `options`, by the rules that choose which maps draw. The row
 * keeps one transform for each slot, so only a map that the material keeps may place it: a map
 * that a production build leaves out places nothing, and a normal map wins over a bump map. A
 * displacement map places the normal map's slot where no other map does, since its vertex stage
 * reads that slot's transform even where no texture fills it.
 *
 * @internal
 */
export function slotOwners(
	options: StandardOptions,
	features: number,
	layered: boolean,
): SlotOwners {
	const owners: (keyof MapUvTransforms | undefined)[] = new Array<
		keyof MapUvTransforms | undefined
	>(MAP_SLOT_COUNT).fill(undefined);
	for (const [key, slot] of MAP_OPTIONS) {
		if (!options[key] || !keepsMap(options, key, features, layered)) continue;
		// A map that fills a slot leaves the map before it in the list out, as the map writes do.
		owners[mapRowSlot(slot)] = key;
	}
	const height = mapRowSlot(MAP_SLOT_NORMAL);
	if (owners[height] === undefined) {
		// The bump map takes the normal map's slot where the normal map leaves it, and a
		// displacement map reads that slot where neither takes it.
		if (bumps(options)) owners[height] = 'bumpMap';
		else if (options.displacementMap) owners[height] = 'displacementMap';
	}
	return owners;
}

/**
 * True when a material with `features`, and its layers where `layered` says so, keeps the map
 * `key` of `options`. A production build leaves out a map that would take another map's slot, and
 * development builds refuse it with E1217.
 */
function keepsMap(
	options: StandardOptions,
	key: keyof StandardMaps,
	features: number,
	layered: boolean,
): boolean {
	return !(
		skipsMap(key, features) ||
		skipsTransmissionMap(options, key) ||
		(layered && skipsLayerMap(options, key))
	);
}

/** The texture that each map option of `MAP_OPTIONS` puts in its slot, or none where it puts none. */
function drawnMaps(
	options: StandardOptions,
	features: number,
	layered: boolean,
): (Texture | undefined)[] {
	return MAP_OPTIONS.map(([key]) => {
		const map = options[key];
		return map && keepsMap(options, key, features, layered) ? map : undefined;
	});
}

/**
 * The light map's direction that a material draws, or none. It needs the light map whose binding
 * reads it, and a production build leaves out both where the layers take the light map's slot.
 * The light map's own texture names the direction in its second mip level, which the material
 * table's row says with a sentinel.
 */
function drawnDirection(options: StandardOptions, layered: boolean): Texture | undefined {
	return options.lightMap && !layered ? options.lightMapDirection : undefined;
}

/** Puts `map` in material `id`'s `slot`, read at the coordinates its texture names, or none. */
function putMap(
	core: CoreMemory,
	id: number,
	slot: number,
	map: Texture | undefined,
	call: string,
): void {
	const status = map
		? core.glue.setMaterialMap(id, slot, map.handle, map.uvSet === 1 ? 1 : 0)
		: core.glue.setMaterialMap(id, slot, 0, 0);
	core.checkGrowth(status, call, undefined, true);
}

/** Writes each row slot's transform from the map that fills it, and none from a map left out. */
function writeMapUvTransforms(
	core: CoreMemory,
	id: number,
	transforms: MapUvTransforms | undefined,
	owners: SlotOwners | undefined,
	call: string,
): void {
	if (transforms === undefined || owners === undefined) return;
	for (let slot = 0; slot < owners.length; slot++) {
		const key = owners[slot];
		if (key === undefined) continue;
		const transform = transforms[key];
		if (transform !== undefined) writeUvTransform(core, id, slot, transform, call);
	}
}

/** The maps that share their slots with the diffuse transmission maps. */
const SPECULAR_MAPS: ReadonlySet<keyof StandardMaps> = new Set([
	'specularIntensityMap',
	'specularColorMap',
]);

/** The maps that only a material that lets light through to its other side takes. */
const TRANSLUCENCY_MAPS: ReadonlySet<keyof StandardMaps> = new Set([
	'diffuseTransmissionMap',
	'diffuseTransmissionColorMap',
]);

/**
 * The maps that share their slots with the specular maps, of a material that lets light through:
 * the slots of the one hold the maps of the other.
 */
const TRANSMISSION_MAPS: ReadonlySet<keyof StandardMaps> = new Set([
	'transmissionMap',
	'thicknessMap',
]);

/**
 * True when a map option does not fit a material with `features`: the diffuse transmission maps
 * without diffuse transmission, and the specular maps with it, which would take the same slots.
 */
function skipsMap(key: keyof StandardMaps, features: number): boolean {
	const translucent = (features & MATERIAL_FEATURE_TRANSLUCENCY) !== 0;
	return translucent ? SPECULAR_MAPS.has(key) : TRANSLUCENCY_MAPS.has(key);
}

/**
 * True for a transmission or thickness map that a material leaves out, because it gives no
 * transmission or lets light through to its other side: each of those takes the specular maps'
 * slots. A material may keep the specular maps beside these two. Development builds refuse these
 * with E1217 instead.
 */
function skipsTransmissionMap(options: StandardOptions, key: keyof StandardMaps): boolean {
	if (!TRANSMISSION_MAPS.has(key)) return false;
	return options.transmission === undefined || options.diffuseTransmission !== undefined;
}

/** The values of a clear coat, a sheen, iridescence or anisotropy, any of which gives a material its layers. */
const LAYER_VALUES = [
	'clearcoat',
	'clearcoatRoughness',
	'clearcoatNormalScale',
	'sheenColor',
	'sheenRoughness',
	'iridescence',
	'iridescenceIor',
	'iridescenceThicknessRange',
	'anisotropy',
	'anisotropyRotation',
] as const;

/** The maps of a clear coat and a sheen. */
const LAYER_MAPS = [
	'clearcoatMap',
	'clearcoatRoughnessMap',
	'clearcoatNormalMap',
	'sheenColorMap',
	'sheenRoughnessMap',
	'iridescenceMap',
	'iridescenceThicknessMap',
	'anisotropyMap',
] as const;

/** The layer maps that hold a clear coat or a sheen. */
const COAT_SHEEN_MAPS: readonly (keyof StandardMaps)[] = [
	'clearcoatMap',
	'clearcoatRoughnessMap',
	'clearcoatNormalMap',
	'sheenColorMap',
	'sheenRoughnessMap',
];

/** The layer maps that hold iridescence. */
const IRIDESCENCE_MAPS: readonly (keyof StandardMaps)[] = [
	'iridescenceMap',
	'iridescenceThicknessMap',
];

/** The layer maps that fill the specular intensity map's slot, which a transmission map takes. */
const SPECULAR_INTENSITY_LAYER_MAPS: readonly (keyof StandardMaps)[] = [
	'clearcoatNormalMap',
	'iridescenceThicknessMap',
];

/** The layer maps that fill the specular color map's slot, which a thickness map takes. */
const SPECULAR_COLOR_LAYER_MAPS: readonly (keyof StandardMaps)[] = [
	'sheenColorMap',
	'sheenRoughnessMap',
	'anisotropyMap',
];

/**
 * The layer map that fills the texture array that a transmission or a thickness map samples, or
 * none: the transmission map samples the specular intensity slot's array and the thickness map the
 * specular color slot's. A material with layers may keep the two maps beside the one layer map of
 * the light map's slot, so this names the clash that remains.
 */
function volumeSlotOwner(
	options: StandardOptions,
	key: keyof StandardMaps,
): keyof StandardMaps | undefined {
	const owners =
		key === 'transmissionMap'
			? SPECULAR_INTENSITY_LAYER_MAPS
			: key === 'thicknessMap'
				? SPECULAR_COLOR_LAYER_MAPS
				: undefined;
	return owners?.find((owner) => options[owner] !== undefined);
}

/** True when `options` give any map of `keys`. */
function takesAnyMap(options: StandardOptions, keys: readonly (keyof StandardMaps)[]): boolean {
	return keys.some((key) => options[key] !== undefined);
}

/** True when `options` give the material a thin film above its surface. */
function takesIridescence(options: StandardOptions): boolean {
	return (
		options.iridescence !== undefined ||
		options.iridescenceIor !== undefined ||
		options.iridescenceThicknessRange !== undefined ||
		options.iridescenceMap !== undefined ||
		options.iridescenceThicknessMap !== undefined
	);
}

/** True when `options` give the material a stretched specular lobe. */
function takesAnisotropy(options: StandardOptions): boolean {
	return (
		options.anisotropy !== undefined ||
		options.anisotropyRotation !== undefined ||
		options.anisotropyMap !== undefined
	);
}

/**
 * True for a map that a layered material leaves out, which development builds refuse with E1217:
 * a map whose slot another layer's maps take, and the second map of a pair that is not the texture
 * of the first. A material takes its layer maps from one family: the coat's and the sheen's, or
 * iridescence's and the anisotropy's. Production builds skip the check, so the material draws
 * without the map rather than read it as another layer's.
 */
function skipsLayerMap(options: StandardOptions, key: keyof StandardMaps): boolean {
	if (key === 'lightMap' || SPECULAR_MAPS.has(key) || TRANSLUCENCY_MAPS.has(key)) return true;
	// A transmission map takes the specular intensity map's slot and a thickness map the specular
	// color map's, so each stays out only where a layer map fills that slot.
	if (TRANSMISSION_MAPS.has(key)) return volumeSlotOwner(options, key) !== undefined;
	if (key === 'clearcoatRoughnessMap')
		return !!options.clearcoatMap && options.clearcoatMap !== options.clearcoatRoughnessMap;
	if (key === 'sheenRoughnessMap')
		return !!options.sheenColorMap && options.sheenColorMap !== options.sheenRoughnessMap;
	if (takesAnyMap(options, COAT_SHEEN_MAPS))
		return IRIDESCENCE_MAPS.includes(key) || key === 'anisotropyMap';
	return false;
}

/**
 * The name that a create call's `options` give the material, or empty. A development build throws
 * E1213 for a name that is not a string.
 */
function nameOf(options: MaterialName, call: string): string {
	const { name } = options;
	if (name === undefined) return '';
	if (DEV && typeof name !== 'string')
		throw new EngineError('E1213', `${call}() got the name ${String(name)}: give a string.`);
	return name;
}

/** True when `options` give the material layers above its base. */
function hasLayers(options: StandardOptions): boolean {
	return (
		LAYER_VALUES.some((key) => options[key] !== undefined) ||
		LAYER_MAPS.some((key) => options[key] !== undefined)
	);
}

/**
 * Throws, for each number of the scales and the transforms of `values`, E1203 for one that is not
 * finite and E1108 for one that becomes infinity as a 32-bit float.
 */
function checkNumbers(values: AnyValues, call: string): void {
	checkComponents(call, 'normalScale', values.normalScale);
	checkComponents(call, 'clearcoatNormalScale', values.clearcoatNormalScale);
	checkTransform(call, 'uvTransform', values.uvTransform);
	for (const [slot, transform] of Object.entries(values.mapUvTransforms ?? {}))
		checkTransform(call, `${slot} transform`, transform);
	for (const name of ['bumpScale', 'displacementScale', 'displacementBias'] as const) {
		const value = values[name];
		if (value !== undefined) checkNumber(call, name, value);
	}
}

/**
 * Throws, for each number of the texture transform `transform`, which messages name `label`, E1203
 * for one that is not finite and E1108 for one that becomes infinity as a 32-bit float.
 */
function checkTransform(call: string, label: string, transform: UvTransform | undefined): void {
	if (transform === undefined) return;
	checkComponents(call, `${label} offset`, transform.offset);
	checkComponents(call, `${label} repeat`, transform.repeat);
	if (transform.rotation !== undefined) checkNumber(call, `${label} rotation`, transform.rotation);
}

/**
 * Throws, for each number of `numbers`, a pair or a scale of the material value `label`, E1203 for
 * one that is not finite and E1108 for a finite one outside `least` to `most`.
 */
function checkComponents(
	call: string,
	label: string,
	numbers: readonly number[] | undefined,
	least?: number,
	most?: number,
): void {
	if (numbers === undefined) return;
	for (let k = 0; k < numbers.length; k++)
		checkNumber(call, label, numbers[k] as number, least, most);
}

/** The strength and scale that a `hexTiling` option gives, or `undefined` when it is off or absent. */
function hexTilingValues(
	option: StandardValues['hexTiling'],
): readonly [number, number] | undefined {
	if (option === undefined || option === false) return undefined;
	if (option === true) return [1, 1];
	if (typeof option !== 'object' || option === null) return undefined;
	return [option.strength ?? 1, option.scale ?? 1];
}

/** Asks for the parts of the shaders that a material draws with once it has `values`. */
function needParts(
	shaders: ShaderPreloads,
	{ wetness, hexTiling }: Pick<StandardValues, 'wetness' | 'hexTiling'>,
): void {
	if (wetness && ((wetness.amount ?? 0) > 0 || wetness.waterLevel !== undefined))
		shaders.need('wetness');
	if ((hexTilingValues(hexTiling)?.[0] ?? 0) > 0) shaders.need('hex_tiling');
}

/** Throws E1217 for a malformed `hexTiling`, and E1203 or E1108 for a bad strength or scale. */
function checkHexTiling(option: StandardValues['hexTiling'], call: string): void {
	if (option === undefined || typeof option === 'boolean') return;
	if (typeof option !== 'object' || option === null || Array.isArray(option))
		throw new EngineError(
			'E1217',
			`${call}() got the hexTiling ${JSON.stringify(option)}; it takes a boolean or an object with strength from 0 to 1 and scale above 0.`,
		);
	const { strength = 1, scale = 1 } = option;
	if (typeof strength !== 'number' || typeof scale !== 'number')
		throw new EngineError(
			'E1217',
			`${call}() got the hexTiling ${JSON.stringify(option)}; its strength and scale take numbers.`,
		);
	checkNumber(call, 'hexTiling.strength', strength, 0, 1);
	checkNumber(call, 'hexTiling.scale', scale, 0, F32_LIMIT);
	if (!(scale > 0))
		throw new EngineError(
			'E1108',
			`${call}() got the hexTiling.scale ${scale}; it takes a number above 0.`,
		);
}

/**
 * Throws E1217 for a wetness that is not an object, E1203 for a field that is not finite and E1108
 * for a finite field outside its range. Call it inside `if (DEV)`.
 */
function checkWetness(wetness: StandardWetness, call: string): void {
	if (typeof wetness !== 'object' || wetness === null || Array.isArray(wetness))
		throw new EngineError(
			'E1217',
			`${call}() got the wetness ${JSON.stringify(wetness)}; it takes an object of amount, waterLevel, band, porosity and roughness.`,
		);
	if (wetness.amount !== undefined) checkNumber(call, 'wetness.amount', wetness.amount, 0, 1);
	if (wetness.waterLevel !== undefined) checkNumber(call, 'wetness.waterLevel', wetness.waterLevel);
	if (wetness.band !== undefined) {
		checkFinite(call, 'wetness.band', wetness.band);
		if (!(wetness.band > 0 && wetness.band <= F32_LIMIT))
			throw new EngineError(
				'E1108',
				`${call}() got the wetness.band ${wetness.band}, which is not a number above 0 up to ${boundName(F32_LIMIT)}.`,
			);
	}
	if (wetness.porosity !== undefined) checkNumber(call, 'wetness.porosity', wetness.porosity, 0, 1);
	if (wetness.roughness !== undefined)
		checkNumber(call, 'wetness.roughness', wetness.roughness, 0, 1);
}

/**
 * Throws, for the numbers of `values`, E1203 for one that is not finite and E1108 for a finite one
 * outside its range, and E1217 for a light map decode that the engine does not know. Call it
 * inside `if (DEV)`.
 */
function checkValues(values: AnyValues, call: string): void {
	checkNumbers(values, call);
	if (values.wetness !== undefined) checkWetness(values.wetness, call);
	const decode = (values as StandardValues).lightMapDecode;
	if (decode !== undefined && decode !== 'srgb' && decode !== 'rgbm')
		throw new EngineError(
			'E1217',
			`${call}() got the lightMapDecode ${JSON.stringify(decode)}; it takes 'srgb' or 'rgbm'.`,
		);
	for (const [name, pair] of [
		['lightMapOffset', values.lightMapOffset],
		['lightMapRepeat', values.lightMapRepeat],
	] as const) {
		if (pair === undefined) continue;
		checkComponents(call, name, pair);
		if (pair.length !== 2)
			throw new EngineError(
				'E1108',
				`${call}() got the ${name} ${JSON.stringify(pair)}; it takes two finite numbers.`,
			);
	}
	const { ior, attenuationDistance: distance, angleFade } = values;
	const { iridescenceIor, iridescenceThicknessRange, anisotropyRotation } = values as {
		iridescenceIor?: number;
		iridescenceThicknessRange?: readonly [number, number];
		anisotropyRotation?: number;
	};
	if (iridescenceIor !== undefined)
		checkNumber(call, 'iridescenceIor', iridescenceIor, 1, F32_LIMIT);
	if (iridescenceThicknessRange !== undefined) {
		checkComponents(call, 'iridescenceThicknessRange', iridescenceThicknessRange, 0);
		if (
			!(
				iridescenceThicknessRange.length === 2 &&
				iridescenceThicknessRange[0] <= iridescenceThicknessRange[1]
			)
		)
			throw new EngineError(
				'E1108',
				`${call}() got the iridescenceThicknessRange ${JSON.stringify(iridescenceThicknessRange)}; it takes two thicknesses in nanometers, the first no larger than the second.`,
			);
	}
	if (anisotropyRotation !== undefined) checkNumber(call, 'anisotropyRotation', anisotropyRotation);
	checkHexTiling((values as StandardValues).hexTiling, call);
	if (angleFade !== undefined) {
		checkComponents(call, 'angleFade', angleFade, 0, Math.PI);
		if (!(angleFade.length === 2 && angleFade[0] <= angleFade[1]))
			throw new EngineError(
				'E1108',
				`${call}() got the angleFade ${JSON.stringify(angleFade)}; it takes two angles from 0 to π, the first no larger than the second.`,
			);
	}
	if (ior !== undefined) checkNumber(call, 'ior', ior, 1, F32_LIMIT);
	if (distance !== undefined && distance !== Number.POSITIVE_INFINITY) {
		checkFinite(call, 'attenuationDistance', distance);
		if (!(distance > 0 && distance <= F32_LIMIT))
			throw new EngineError(
				'E1108',
				`${call}() got the attenuationDistance ${distance}; it takes more than 0 up to the largest 32-bit float, or Infinity.`,
			);
	}
	for (let k = 0; k < RANGED.length; k++) {
		const [key, most] = RANGED[k] as readonly [Ranged, number];
		const value = values[key];
		if (value !== undefined) checkNumber(call, RANGED_NAMES[k] as string, value, 0, most);
	}
}

/** Throws E1203 for a number `value` of the material value `label` that is not finite. */
function checkFinite(call: string, label: string, value: number): void {
	if (!Number.isFinite(value))
		throw new EngineError(
			'E1203',
			`${call}() got ${String(value)} for the ${label}, which takes a finite number.`,
		);
}

/** How a message names `bound`, one end of a material number's range. */
function boundName(bound: number): string {
	if (bound === F32_LIMIT) return 'the largest 32-bit float, about 3.4e38';
	if (bound === -F32_LIMIT) return 'minus the largest 32-bit float';
	if (bound === Math.PI) return 'π';
	return String(bound);
}

/**
 * Throws E1203 for a number `value` of the material value `label` that is not finite, and E1108
 * for a finite one outside `least` to `most`, which default to the most that stays finite as a
 * 32-bit float on either side.
 */
function checkNumber(
	call: string,
	label: string,
	value: number,
	least = -F32_LIMIT,
	most = F32_LIMIT,
): void {
	checkFinite(call, label, value);
	if (value < least || value > most)
		throw new EngineError(
			'E1108',
			`${call}() got the ${label} ${value}, outside ${boundName(least)} to ${boundName(most)}.`,
		);
}

/** The default world units above a water level over which wetness dries. */
const DEFAULT_WET_BAND = 1.5;
/** The default perceptual roughness of a soaked surface. */
const DEFAULT_WET_ROUGHNESS = 0.16;

/** A number from 0 to 1 as a byte of the wetness row's packed float. */
function wetByte(value: number): number {
	return Math.round(Math.min(1, Math.max(0, value)) * 255);
}

/** Writes `wetness` into material `id`'s row: its three floats, then its packed bytes. */
function writeWetness(core: CoreMemory, id: number, wetness: StandardWetness, call: string): void {
	const numbers = core.callValues();
	const band = wetness.band ?? DEFAULT_WET_BAND;
	const porosity = wetness.porosity;
	numbers[0] = Math.min(1, Math.max(0, wetness.amount ?? 0));
	numbers[1] = wetness.waterLevel ?? 0;
	numbers[2] = wetness.waterLevel === undefined ? 0 : 1 / band;
	sendValue(core, id, MATERIAL_PARAM_WETNESS, call);
	// The first byte holds the porosity when given, the second the soaked roughness, and the
	// third marks that the porosity comes from the surface's roughness and metalness.
	numbers[0] =
		(porosity === undefined ? 0 : wetByte(porosity)) +
		wetByte(wetness.roughness ?? DEFAULT_WET_ROUGHNESS) * 256 +
		(porosity === undefined ? 65536 : 0);
	sendValue(core, id, MATERIAL_PARAM_WETNESS_PACKED, call);
}

/**
 * Writes the numbers of `values` that are set, and the linear colors that are given, into the
 * core's row of material `id`. The light map intensity goes to the row times the bake's scale,
 * which `scaled` holds, and `scaled` keeps the intensity as given. Every value was checked and every color converted before, so a
 * call that throws changes nothing. Each number option is read once, by its name, only from an
 * object that holds it, and goes to the core through its call values. A fraction read by a key
 * that changes, read where some objects lack it and the read gives `undefined`, or passed as an
 * argument to a call that the browser does not inline, would each make a number object.
 */
function writeValues(
	core: CoreMemory,
	id: number,
	call: string,
	values: AnyValues,
	scaled: BakeScaled,
	color: Float64Array | undefined,
	emissive: Float64Array | undefined,
	specular: Float64Array | undefined,
	attenuation: Float64Array | undefined,
	through: Float64Array | undefined,
	tint: Float64Array | undefined,
	scatter: Float64Array | undefined,
	sheen: Float64Array | undefined,
): void {
	if (color) sendColor(core, id, MATERIAL_PARAM_COLOR, color, call);
	if (emissive) sendColor(core, id, MATERIAL_PARAM_EMISSIVE, emissive, call);
	if (specular) sendColor(core, id, MATERIAL_PARAM_SPECULAR_COLOR, specular, call);
	if (attenuation) sendColor(core, id, MATERIAL_PARAM_ATTENUATION_COLOR, attenuation, call);
	if (through) sendColor(core, id, MATERIAL_PARAM_DIFFUSE_TRANSMISSION_COLOR, through, call);
	if (tint) sendColor(core, id, MATERIAL_PARAM_SHADOW_TRANSMISSION, tint, call);
	if (scatter) sendColor(core, id, MATERIAL_PARAM_SUBSURFACE_COLOR, scatter, call);
	if (sheen) sendColor(core, id, MATERIAL_PARAM_SHEEN_COLOR, sheen, call);
	const numbers = core.callValues();
	const { normalScale, clearcoatNormalScale, uvTransform, angleFade } = values;
	const { lightMapOffset, lightMapRepeat } = values;
	if ('opacity' in values) {
		const value = values.opacity;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_OPACITY, call);
		}
	}
	if ('alphaCutoff' in values) {
		const value = values.alphaCutoff;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_ALPHA_CUTOFF, call);
		}
	}
	if ('metalness' in values) {
		const value = values.metalness;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_METALNESS, call);
		}
	}
	if ('roughness' in values) {
		const value = values.roughness;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_ROUGHNESS, call);
		}
	}
	if ('wetness' in values) {
		const wetness = values.wetness;
		if (wetness !== undefined) writeWetness(core, id, wetness, call);
	}
	if ('emissiveIntensity' in values) {
		const value = values.emissiveIntensity;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_EMISSIVE_INTENSITY, call);
		}
	}
	if ('aoMapIntensity' in values) {
		const value = values.aoMapIntensity;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_OCCLUSION_STRENGTH, call);
		}
	}
	if ('aoMapDirectIntensity' in values) {
		const value = values.aoMapDirectIntensity;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_OCCLUSION_DIRECT, call);
		}
	}
	if ('lightMapIntensity' in values) {
		const value = values.lightMapIntensity;
		if (value !== undefined) {
			scaled.lightMapIntensity[0] = value;
			numbers[0] = value * scaled.bakeScale;
			sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_INTENSITY, call);
			numbers[0] = scaled.bakeScale;
			sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_BAKE_SCALE, call);
		}
	}
	if ('lightMapMinRadiance' in values) {
		const value = values.lightMapMinRadiance;
		if (value !== undefined) {
			scaled.lightMapMinRadiance[0] = value;
			// The row holds the floor divided by the scale, since the shader multiplies the sample
			// by the scale. A scale of 0 draws no light, so it holds no floor.
			numbers[0] = scaled.bakeScale > 0 ? value / scaled.bakeScale : 0;
			sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE, call);
		}
	}
	if ('specularIntensity' in values) {
		const value = values.specularIntensity;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_SPECULAR_INTENSITY, call);
		}
	}
	if ('envIntensity' in values) {
		const value = values.envIntensity;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_ENV_INTENSITY, call);
		}
	}
	if (values.probeReflections !== undefined)
		sendFlag(core, id, MATERIAL_FLAG_NO_PROBES, !values.probeReflections, call);
	if (values.environmentDiffuse !== undefined)
		sendFlag(core, id, MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE, !values.environmentDiffuse, call);
	if (values.lightMapDecode !== undefined)
		sendFlag(core, id, MATERIAL_FLAG_LIGHT_MAP_RGBM, values.lightMapDecode === 'rgbm', call);
	if ('transmission' in values) {
		const value = values.transmission;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_TRANSMISSION, call);
		}
	}
	if ('thickness' in values) {
		const value = values.thickness;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_THICKNESS, call);
		}
	}
	if ('dispersion' in values) {
		const value = values.dispersion;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_DISPERSION, call);
		}
	}
	if ('diffuseTransmission' in values) {
		const value = values.diffuseTransmission;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_DIFFUSE_TRANSMISSION, call);
		}
	}
	if ('subsurfaceRadius' in values) {
		const value = values.subsurfaceRadius;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_SUBSURFACE_RADIUS, call);
		}
	}
	if ('clearcoat' in values) {
		const value = values.clearcoat;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_CLEARCOAT, call);
		}
	}
	if ('clearcoatRoughness' in values) {
		const value = values.clearcoatRoughness;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_CLEARCOAT_ROUGHNESS, call);
		}
	}
	if ('sheenRoughness' in values) {
		const value = values.sheenRoughness;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_SHEEN_ROUGHNESS, call);
		}
	}
	if ('iridescence' in values) {
		const value = values.iridescence;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_IRIDESCENCE, call);
		}
	}
	if ('iridescenceIor' in values) {
		const value = values.iridescenceIor;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_IRIDESCENCE_IOR, call);
		}
	}
	if ('anisotropy' in values) {
		const value = values.anisotropy;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_ANISOTROPY, call);
		}
	}
	if ('anisotropyRotation' in values) {
		const value = values.anisotropyRotation;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_ANISOTROPY_ROTATION, call);
		}
	}
	if ('hexTiling' in values && values.hexTiling !== undefined) {
		const hex = hexTilingValues(values.hexTiling) ?? [0, 1];
		numbers[0] = hex[0];
		sendValue(core, id, MATERIAL_PARAM_HEX_TILING_STRENGTH, call);
		numbers[0] = hex[1];
		sendValue(core, id, MATERIAL_PARAM_HEX_TILING_SCALE, call);
	}
	// The film's thickness at each end of its map's green channel.
	const thickness = (values as { iridescenceThicknessRange?: readonly [number, number] })
		.iridescenceThicknessRange;
	if (thickness) {
		numbers[0] = thickness[0];
		sendValue(core, id, MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MIN, call);
		numbers[0] = thickness[1];
		sendValue(core, id, MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MAX, call);
	}
	if ('edgeFade' in values) {
		const value = values.edgeFade;
		if (value !== undefined) {
			numbers[0] = value;
			sendValue(core, id, MATERIAL_PARAM_DECAL_EDGE_FADE, call);
		}
	}
	// A decal's fade from its direction: the cosines of the two angles the material carries.
	if (angleFade) {
		numbers[0] = Math.cos(angleFade[0]);
		sendValue(core, id, MATERIAL_PARAM_DECAL_FADE_START, call);
		numbers[0] = Math.cos(angleFade[1]);
		sendValue(core, id, MATERIAL_PARAM_DECAL_FADE_END, call);
	}
	if ('ior' in values) {
		const ior = values.ior;
		if (ior !== undefined) {
			numbers[0] = reflectance(ior);
			sendValue(core, id, MATERIAL_PARAM_REFLECTANCE, call);
			numbers[0] = ior;
			sendValue(core, id, MATERIAL_PARAM_IOR, call);
		}
	}
	// The core keeps 0 for a volume that absorbs nothing.
	if ('attenuationDistance' in values) {
		const distance = values.attenuationDistance;
		if (distance !== undefined) {
			numbers[0] = distance < Infinity ? distance : 0;
			sendValue(core, id, MATERIAL_PARAM_ATTENUATION_DISTANCE, call);
		}
	}
	if (normalScale) {
		numbers[0] = normalScale[0];
		numbers[1] = normalScale[1];
		sendValue(core, id, MATERIAL_PARAM_NORMAL_SCALE, call);
	}
	if (clearcoatNormalScale) {
		numbers[0] = clearcoatNormalScale[0];
		numbers[1] = clearcoatNormalScale[1];
		sendValue(core, id, MATERIAL_PARAM_CLEARCOAT_NORMAL_SCALE, call);
	}
	if (lightMapRepeat) {
		numbers[0] = lightMapRepeat[0];
		numbers[1] = lightMapRepeat[1];
		sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_SCALE, call);
	}
	if (lightMapOffset) {
		numbers[0] = lightMapOffset[0];
		numbers[1] = lightMapOffset[1];
		sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_OFFSET, call);
	}
	if (uvTransform) {
		for (let slot = 0; slot < MAP_SLOT_COUNT; slot++)
			writeUvTransform(core, id, slot, uvTransform, call);
	}
}

/** The map row slots that a material's row keeps a transform for, from the base color map's at 0. */
const MAP_SLOT_COUNT = SIZE_MAP_ROWS;

/** The floats between the two rows of one map's transform in a material's row. */
const UV_ROW_STRIDE = 4;

/** Numbers that one map's recorded transform takes: its offset, its scale and its turn. */
const UV_VALUES_LENGTH = 5;

/**
 * Writes where material `id`'s map in `slot` sits on the texture coordinates, as three.js's texture
 * matrix with its center at the origin, by rows. It allocates nothing.
 */
function writeUvMatrix(
	core: CoreMemory,
	id: number,
	slot: number,
	offsetU: number,
	offsetV: number,
	scaleU: number,
	scaleV: number,
	rotation: number,
	call: string,
): void {
	const numbers = core.callValues();
	const c = Math.cos(rotation);
	const s = Math.sin(rotation);
	// The base color map's two rows sit with the values that every shader reads, and the other
	// slots' pairs sit in the row's block of map transforms, 4 floats apart.
	const u =
		slot === 0
			? MATERIAL_PARAM_UV_U
			: MATERIAL_PARAM_MAP_UV + (slot - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
	const v = slot === 0 ? MATERIAL_PARAM_UV_V : u + UV_ROW_STRIDE;
	numbers[0] = scaleU * c;
	numbers[1] = scaleU * s;
	numbers[2] = offsetU;
	sendValue(core, id, u, call);
	numbers[0] = -scaleV * s;
	numbers[1] = scaleV * c;
	numbers[2] = offsetV;
	sendValue(core, id, v, call);
}

/** Writes `transform`, with the defaults of the values that it leaves out, to map `slot`'s rows. */
function writeUvTransform(
	core: CoreMemory,
	id: number,
	slot: number,
	transform: UvTransform,
	call: string,
): void {
	const { offset, repeat, rotation = 0 } = transform;
	writeUvMatrix(
		core,
		id,
		slot,
		offset ? offset[0] : 0,
		offset ? offset[1] : 0,
		repeat ? repeat[0] : 1,
		repeat ? repeat[1] : 1,
		rotation,
		call,
	);
}

/** Sets material `id`'s value `param` to the core's call values. */
function sendValue(core: CoreMemory, id: number, param: number, call: string): void {
	core.check(core.glue.setMaterialValue(id, param), call, undefined, true);
}

/** Sets or clears the bit `flag` of material `id`'s row flags. */
function sendFlag(core: CoreMemory, id: number, flag: number, on: boolean, call: string): void {
	core.check(core.glue.setMaterialFlag(id, flag, on), call, undefined, true);
}

/**
 * The core's parameter of each standard color that `setUniform` writes by name. A value that takes
 * more than one parameter, as the texture transform, the normal scales, the angle fade and the
 * index of refraction do, goes through `set`.
 */
const ONE_COLORS: ReadonlyMap<string, number> = new Map<string, number>([
	['color', MATERIAL_PARAM_COLOR],
	['emissive', MATERIAL_PARAM_EMISSIVE],
	['specularColor', MATERIAL_PARAM_SPECULAR_COLOR],
	['attenuationColor', MATERIAL_PARAM_ATTENUATION_COLOR],
	['shadowTransmission', MATERIAL_PARAM_SHADOW_TRANSMISSION],
	['sheenColor', MATERIAL_PARAM_SHEEN_COLOR],
]);

/**
 * A standard number that `setUniform` writes by name: the core's parameter, the lowest and the
 * highest value that it takes, and how messages name it.
 */
type OneNumber = readonly [param: number, least: number, most: number, label: string];

/**
 * The standard number of `name` and the core's parameter `param`. Each ranged value starts at 0,
 * the thin film's index of refraction at 1, and the stretch's direction takes any angle.
 */
function oneNumber(name: string, param: number): readonly [string, OneNumber] {
	if (name === 'iridescenceIor') return [name, [param, 1, F32_LIMIT, name]];
	if (name === 'anisotropyRotation') return [name, [param, -F32_LIMIT, F32_LIMIT, name]];
	const k = RANGED.findIndex(([key]) => key === name);
	const most = (RANGED[k] as readonly [Ranged, number])[1];
	return [name, [param, 0, most, RANGED_NAMES[k] as string]];
}

/**
 * Each standard number that `setUniform` writes by name, the numbers that a sketch changes in
 * every frame, so a call or a track finds the parameter and both ends of the range with one
 * lookup.
 */
const ONE_NUMBERS: ReadonlyMap<string, OneNumber> = new Map<string, OneNumber>(
	(
		[
			['opacity', MATERIAL_PARAM_OPACITY],
			['alphaCutoff', MATERIAL_PARAM_ALPHA_CUTOFF],
			['metalness', MATERIAL_PARAM_METALNESS],
			['roughness', MATERIAL_PARAM_ROUGHNESS],
			['emissiveIntensity', MATERIAL_PARAM_EMISSIVE_INTENSITY],
			['aoMapIntensity', MATERIAL_PARAM_OCCLUSION_STRENGTH],
			['aoMapDirectIntensity', MATERIAL_PARAM_OCCLUSION_DIRECT],
			['lightMapIntensity', MATERIAL_PARAM_LIGHT_MAP_INTENSITY],
			['lightMapMinRadiance', MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE],
			['specularIntensity', MATERIAL_PARAM_SPECULAR_INTENSITY],
			['envIntensity', MATERIAL_PARAM_ENV_INTENSITY],
			['transmission', MATERIAL_PARAM_TRANSMISSION],
			['thickness', MATERIAL_PARAM_THICKNESS],
			['dispersion', MATERIAL_PARAM_DISPERSION],
			['diffuseTransmission', MATERIAL_PARAM_DIFFUSE_TRANSMISSION],
			['subsurfaceRadius', MATERIAL_PARAM_SUBSURFACE_RADIUS],
			['clearcoat', MATERIAL_PARAM_CLEARCOAT],
			['clearcoatRoughness', MATERIAL_PARAM_CLEARCOAT_ROUGHNESS],
			['sheenRoughness', MATERIAL_PARAM_SHEEN_ROUGHNESS],
			['iridescence', MATERIAL_PARAM_IRIDESCENCE],
			['iridescenceIor', MATERIAL_PARAM_IRIDESCENCE_IOR],
			['anisotropy', MATERIAL_PARAM_ANISOTROPY],
			['anisotropyRotation', MATERIAL_PARAM_ANISOTROPY_ROTATION],
			['edgeFade', MATERIAL_PARAM_DECAL_EDGE_FADE],
		] as const
	).map(([name, param]) => oneNumber(name, param)),
);

/**
 * The material values that take a pair of numbers: where the maps sit on the texture coordinates.
 * Every map of a material shares the transform, so a pair moves them all.
 */
const UV_VALUES: ReadonlySet<string> = new Set(['uvOffset', 'uvScale']);

/**
 * Numbers per key that a material value takes: 3 for a color, 2 for the maps' offset or scale, 1
 * for a number, and 0 for a name that the value has none. It reads the tables that `setUniform`
 * uses, so a name that it takes is a name that `setUniform` takes.
 *
 * @internal
 */
export function materialValueComponents(name: string): number {
	if (UV_VALUES.has(name)) return 2;
	if (ONE_COLORS.has(name)) return 3;
	return ONE_NUMBERS.has(name) ? 1 : 0;
}

/** The name that messages give `setUniform`, from a material's `set` call string. */
function setUniformCall(call: string): string {
	return call.replace(/\.set$/, '.setUniform');
}

/** The standard number `name`, or E1216 for a name that `setUniform` takes as no number or color. */
function numberValue(name: string, call: string): OneNumber {
	const number = ONE_NUMBERS.get(name);
	if (number === undefined)
		throw new EngineError(
			'E1216',
			`${call}() got ${name}, which it does not take: a number or a color that set() takes on its own, such as roughness or color, or a uniform of a custom material's WGSL.`,
		);
	return number;
}

/**
 * Sends material `id`'s standard number `number` from the first of the core's call values, where the
 * setter wrote it in its own body, and the light map intensity times the bake's scale that `scaled`
 * holds. A fraction passed on to a call that the browser does not inline becomes an object of its
 * own, so this takes none. Throws, in a development build, E1203 or E1108 for a number that the
 * value does not take.
 */
function sendOneNumber(
	core: CoreMemory,
	id: number,
	call: string,
	number: OneNumber,
	scaled: BakeScaled,
): void {
	const param = number[0];
	if (DEV) checkNumber(call, number[3], core.callValues()[0] as number, number[1], number[2]);
	if (param === MATERIAL_PARAM_LIGHT_MAP_INTENSITY) {
		const numbers = core.callValues();
		scaled.lightMapIntensity[0] = numbers[0] as number;
		numbers[0] = (numbers[0] as number) * scaled.bakeScale;
	}
	if (param === MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE) {
		const numbers = core.callValues();
		scaled.lightMapMinRadiance[0] = numbers[0] as number;
		numbers[0] = scaled.bakeScale > 0 ? (numbers[0] as number) / scaled.bakeScale : 0;
	}
	sendValue(core, id, param, call);
	if (param === MATERIAL_PARAM_LIGHT_MAP_INTENSITY) {
		core.callValues()[0] = scaled.bakeScale;
		sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_BAKE_SCALE, call);
	}
}

/**
 * Writes one standard value of material `id` that is not a plain number, by name, through the core's
 * call values: a color, which may be a hex number and whose range `shading` decides. It allocates
 * nothing. Throws E1216 for a name that `setUniform` does not take, and, in a development build,
 * E1203 for a value that is no number where the value takes one.
 */
function writeOneValue(
	core: CoreMemory,
	id: number,
	call: string,
	name: string,
	value: number | ColorInput,
	scaled: BakeScaled,
	shading: number,
): void {
	const color = ONE_COLORS.get(name);
	if (color !== undefined) {
		sendColor(
			core,
			id,
			color,
			writeLinearColor(core.callValues(), value as ColorInput, call, 0, mostOf(name, shading)),
			call,
		);
		return;
	}
	const number = numberValue(name, call);
	if (DEV)
		throw new EngineError(
			'E1203',
			`${call}() got ${String(value)} for ${name}, which takes a finite number.`,
		);
	core.callValues()[0] = value as number;
	sendOneNumber(core, id, call, number, scaled);
}

/**
 * Something that holds the bake's scale of a material's light map, the factor of its radiance,
 * and the light map intensity and least radiance that a sketch last gave, before the scale, in a
 * one-slot array each: the material, or a record of them while the material is created. The scale
 * is not the light map's repeat, which stretches its texture coordinates. `setMaps` writes the
 * intensity and the least radiance again with a new map's scale.
 */
interface BakeScaled {
	readonly bakeScale: number;
	readonly lightMapIntensity: Float64Array;
	readonly lightMapMinRadiance: Float64Array;
}

/** Sets material `id`'s color `param` to a linear color. */
function sendColor(
	core: CoreMemory,
	id: number,
	param: number,
	color: Float64Array,
	call: string,
): void {
	core.callValues().set(color);
	sendValue(core, id, param, call);
}

/**
 * The arrays that a material's color options convert into: the color, the emissive color, the
 * specular color, the attenuation color, the diffuse transmission color, the scatter color and the
 * sheen color, then a uniform's color while it is checked. Each call converts its colors before it
 * writes any, and nothing reads them after the call, so the calls share them and converting a
 * color allocates nothing.
 */
const COLOR = new Float64Array(3);
const EMISSIVE = new Float64Array(3);
const SPECULAR = new Float64Array(3);
const ATTENUATION = new Float64Array(3);
const THROUGH = new Float64Array(3);
const SHADOW_TINT = new Float64Array(3);
const SCATTER = new Float64Array(3);
const SHEEN = new Float64Array(3);
const UNIFORM_COLOR = new Float64Array(3);

/**
 * The most that a linear component of the color value `name` takes on a material of `shading`. A
 * color that is light goes past 1: the emissive color, and the color of a material that the lights
 * do not reach, which an unlit surface, a sprite, a point and an unlit line are. The specular color
 * has no upper limit, as glTF's specular color factor has none. The shaders limit its product with
 * the reflectance of the index of refraction to 1.
 *
 * @internal
 */
export function mostOf(name: string, shading: number): number {
	if (name === 'emissive') return BRIGHTEST;
	if (name === 'specularColor') return F32_LIMIT;
	const unlit =
		shading === SHADING_UNLIT ||
		shading === SHADING_UNLIT_MAP ||
		shading === SHADING_SPRITE ||
		shading === SHADING_LINE;
	return unlit && name === 'color' ? BRIGHTEST : 1;
}

/**
 * The linear value of a color option in `out`, or none when it is not set. Its components run from 0
 * to `most`.
 */
function linearOrNone(
	color: ColorInput | undefined,
	call: string,
	out: Float64Array,
	most = 1,
): Float64Array | undefined {
	return color === undefined ? undefined : writeLinearColor(out, color, call, 0, most);
}

/** True when a linear color is not black. */
const lit = (linear: Float64Array): boolean =>
	(linear[0] as number) > 0 || (linear[1] as number) > 0 || (linear[2] as number) > 0;

/** A linear RGB color as an sRGB hex string, for the inspector's color fields. */
function hexOf(linear: ArrayLike<number>): string {
	let value = 0;
	for (let k = 0; k < 3; k++) {
		const channel = Math.min(1, Math.max(0, linear[k] as number));
		value = (value << 8) | Math.round(linearToSrgb(channel) * 255);
	}
	return `#${value.toString(16).padStart(6, '0')}`;
}

/** The numbers that a material's inspector shows, in the order of its record. */
const INSPECTOR_NUMBERS = [
	'opacity',
	'metalness',
	'roughness',
	'emissiveIntensity',
	'ior',
	'specularIntensity',
	'envIntensity',
	'clearcoat',
	'transmission',
	'diffuseTransmission',
] as const;

/** The value of each of those numbers where a material's options leave it out. */
const INSPECTOR_DEFAULTS = [1, 0, 1, 1, 1.5, 1, 1, 0, 0, 0] as const;

/**
 * The dielectric reflectance at normal incidence of a surface with index of refraction `ior`, by
 * the Fresnel equations, as three.js's physical material computes it.
 */
function reflectance(ior: number): number {
	return ((ior - 1) / (ior + 1)) ** 2;
}

/** The alpha modes, each with the core's feature bit that draws it. */
const ALPHA_MODES: Readonly<Record<AlphaMode, number>> = {
	opaque: 0,
	mask: MATERIAL_FEATURE_ALPHA_MASK,
	hash: MATERIAL_FEATURE_ALPHA_MASK | MATERIAL_FEATURE_ALPHA_HASH,
	blend: MATERIAL_FEATURE_BLEND,
};

/** The blendings, each with the core's feature bit that draws it. */
const BLENDINGS: Readonly<Record<Blending, number>> = {
	normal: 0,
	additive: MATERIAL_FEATURE_ADDITIVE,
	multiply: MATERIAL_FEATURE_MULTIPLY,
	weighted: MATERIAL_FEATURE_WEIGHTED,
};

/** The decal modes, each with the value that the material's row holds for it. */
const DECAL_MODES: Readonly<Record<DecalMode, number>> = {
	replace: 0,
	multiply: 1,
	gloss: 2,
	stain: 3,
};

/**
 * Throws E1217 for an option that fixes the material's pipeline but takes no such value, and, for
 * a number of the depth bias, E1203 for one that is not finite and E1108 for one that becomes
 * infinity as a 32-bit float. Call it inside `if (DEV)`.
 */
function checkFeatures(options: StandardOptions, call: string): void {
	const { alphaMode, blending, depthBias, transmission } = options;
	const features = featureBits(options);
	checkMaps(options, features, hasLayers(options), call);
	if (options.diffuseTransmission !== undefined && hasLayers(options))
		throw new EngineError(
			'E1217',
			`${call}() got diffuseTransmission with a clear coat or a sheen; a layered material lets no light through to its other side, since the layers' maps take the places of its maps. Use a material without layers.`,
		);
	if (options.diffuseTransmission !== undefined && blending === 'weighted')
		throw new EngineError(
			'E1217',
			`${call}() got diffuseTransmission with the 'weighted' blending; a material of the weighted blending lets no light through to its other side. Give it the 'normal' blending.`,
		);
	if (options.parallax && !options.displacementMap)
		throw new EngineError(
			'E1217',
			`${call}() got parallax without a displacementMap; parallax reads the displacement map's heights.`,
		);
	if (
		options.parallax &&
		(alphaMode === 'blend' ||
			transmission !== undefined ||
			options.diffuseTransmission !== undefined)
	)
		throw new EngineError(
			'E1217',
			`${call}() got parallax with ${transmission !== undefined ? 'transmission' : options.diffuseTransmission !== undefined ? 'diffuseTransmission' : "the alpha mode 'blend'"}; parallax takes an opaque or masked surface. Leave parallax out to keep the displacement alone.`,
		);
	if (transmission !== undefined && alphaMode === 'hash')
		throw new EngineError(
			'E1217',
			`${call}() got transmission with the alpha mode 'hash'; a material that lets light through takes 'opaque', 'mask' or 'blend'.`,
		);
	if (transmission !== undefined && blending === 'weighted')
		throw new EngineError(
			'E1217',
			`${call}() got transmission with the 'weighted' blending; a material that lets light through draws back to front. Give it the 'normal' blending.`,
		);
	if (alphaMode !== undefined && !Object.hasOwn(ALPHA_MODES, alphaMode))
		throw new EngineError(
			'E1217',
			`${call}() got the alpha mode ${JSON.stringify(alphaMode)}; it takes 'opaque', 'mask', 'hash' or 'blend'.`,
		);
	const { shadowSide } = options;
	if (shadowSide !== undefined && shadowSide !== 'auto' && shadowSide !== 'both')
		throw new EngineError(
			'E1217',
			`${call}() got the shadow side ${JSON.stringify(shadowSide)}; it takes 'auto' or 'both'.`,
		);
	const coverage = options.alphaToCoverage;
	if (
		coverage !== undefined &&
		typeof coverage !== 'boolean' &&
		coverage !== 'centered' &&
		coverage !== 'three'
	)
		throw new EngineError(
			'E1217',
			`${call}() got the alphaToCoverage ${JSON.stringify(coverage)}; it takes true, false, 'centered' or 'three'.`,
		);
	if (blending !== undefined && !Object.hasOwn(BLENDINGS, blending))
		throw new EngineError(
			'E1217',
			`${call}() got the blending ${JSON.stringify(blending)}; it takes 'normal', 'additive', 'multiply' or 'weighted'.`,
		);
	for (const key of ['constant', 'slopeScale'] as const)
		checkNumber(call, `depthBias.${key}`, depthBias?.[key] ?? 0);
}

/**
 * Throws E1217 for maps that a material with `features`, and its layers where `layered` says so,
 * does not take together: a light map direction without its light map, a transmission or
 * thickness map without transmission, a map whose slot another map takes, and the maps that its
 * layers' slots refuse. Creation and `setMaps` both check a material's maps by these rules. Call it
 * inside `if (DEV)`.
 */
function checkMaps(
	options: StandardOptions,
	features: number,
	layered: boolean,
	call: string,
): void {
	if (options.lightMapDirection !== undefined && options.lightMap === undefined)
		throw new EngineError(
			'E1217',
			`${call}() got lightMapDirection without lightMap; it bends the light of a light map that the material does not have. Give the material a lightMap.`,
		);
	for (const key of ['transmissionMap', 'thicknessMap'] as const) {
		if (options[key] === undefined) continue;
		if ((features & MATERIAL_FEATURE_TRANSMISSION) === 0)
			throw new EngineError(
				'E1217',
				`${call}() got ${key} without transmission; give transmission, even as 0, to create a material that lets light through.`,
			);
		if ((features & MATERIAL_FEATURE_TRANSLUCENCY) !== 0)
			throw new EngineError(
				'E1217',
				`${call}() got ${key} with diffuseTransmission; a material that lets light through to its other side keeps its diffuse transmission maps in the same slots. Give the material one kind of map or the other.`,
			);
		// A thickness map samples the specular color map's texture array, and an sRGB texture never
		// shares an array with a linear one, so the two cannot draw together.
		if (key === 'thicknessMap' && options.specularColorMap !== undefined)
			throw new EngineError(
				'E1217',
				`${call}() got thicknessMap with specularColorMap; the thickness map samples the specular color map's texture array, and an sRGB texture never shares an array with a linear one. Give the material one map of that slot or the other.`,
			);
	}
	for (const [key] of MAP_OPTIONS)
		if (options[key] && skipsMap(key, features))
			throw new EngineError(
				'E1217',
				SPECULAR_MAPS.has(key)
					? `${call}() got ${key} with diffuseTransmission; a material that lets light through to its other side keeps its diffuse transmission maps in the specular maps' place, so it takes no specular maps.`
					: `${call}() got ${key} without diffuseTransmission; give diffuseTransmission, even as 0, to create a material that takes it.`,
			);
	if (layered) checkLayerMaps(options, call);
}

/**
 * Throws E1217 for a layered material with a map whose slot its layers take, for a transmission
 * or a thickness map beside the layer map of its own slot, and for a pair of layer maps that glTF
 * packs into one texture but that are two. Call it inside `if (DEV)`.
 */
function checkLayerMaps(options: StandardOptions, call: string): void {
	const sharedSlot =
		options.lightMap !== undefined
			? 'lightMap'
			: options.specularIntensityMap !== undefined
				? 'specularIntensityMap'
				: options.specularColorMap !== undefined
					? 'specularColorMap'
					: undefined;
	if (sharedSlot)
		throw new EngineError(
			'E1217',
			`${call}() got ${sharedSlot} with a clear coat, a sheen, iridescence or anisotropy, whose maps take its place. Bake its light or specular values into the other maps, or use a material without layers.`,
		);
	// The transmission and thickness maps sample the specular slots' texture arrays, which a layer
	// map fills only when the material gives one of that slot: the light map's slot stays free for
	// its layer map beside them.
	for (const key of TRANSMISSION_MAPS) {
		if (options[key] === undefined) continue;
		const owner = volumeSlotOwner(options, key);
		if (owner)
			throw new EngineError(
				'E1217',
				`${call}() got ${key} with ${owner}, which fills the array that it samples. Give the material one map of that slot or the other.`,
			);
	}
	for (const [first, second, packed] of [
		['clearcoatMap', 'clearcoatRoughnessMap', 'the roughness in the green of the clear coat map'],
		['sheenColorMap', 'sheenRoughnessMap', 'the roughness in the alpha of the sheen color map'],
	] as const) {
		const a = options[first];
		const b = options[second];
		if (a && b && a !== b)
			throw new EngineError(
				'E1217',
				`${call}() got a ${first} and a ${second} that are two textures. Give one texture for both, with ${packed}, as glTF packs them.`,
			);
	}
	// A material's maps come from one family of layers, since the maps of each take the same slots.
	// The layers' values may mix freely: the row says which family's maps the slots hold.
	if (takesAnyMap(options, COAT_SHEEN_MAPS)) {
		const clash =
			(options.iridescenceMap !== undefined && 'iridescenceMap') ||
			(options.iridescenceThicknessMap !== undefined && 'iridescenceThicknessMap') ||
			(options.anisotropyMap !== undefined && 'anisotropyMap') ||
			'';
		if (clash)
			throw new EngineError(
				'E1217',
				`${call}() got ${clash} with the maps of a clear coat or a sheen, which take the same slots. Give a material either the coat's and the sheen's maps, or iridescence's and the anisotropy's, and keep the other layers' values alone.`,
			);
	}
}

/** True when a standard material's bump map draws: no normal map or wireframe takes its place. */
const bumps = (options: StandardOptions): boolean =>
	!!options.bumpMap && !options.normalMap && !options.wireframe;

/** The core's feature bits of `options`. */
function featureBits(options: StandardOptions): number {
	return (
		(options.doubleSided ? MATERIAL_FEATURE_DOUBLE_SIDED : 0) |
		(options.shadowSide === 'both' ? MATERIAL_FEATURE_CASTS_BOTH_FACES : 0) |
		(options.vertexColors ? MATERIAL_FEATURE_VERTEX_COLORS : 0) |
		(options.flatShading ? MATERIAL_FEATURE_FLAT_SHADING : 0) |
		ALPHA_MODES[options.alphaMode ?? 'opaque'] |
		BLENDINGS[options.blending ?? 'normal'] |
		(options.depthWrite === false ? MATERIAL_FEATURE_NO_DEPTH_WRITE : 0) |
		(options.depthTest === false ? MATERIAL_FEATURE_NO_DEPTH_TEST : 0) |
		(options.colorWrite === false ? MATERIAL_FEATURE_NO_COLOR_WRITE : 0) |
		(options.fog === false ? MATERIAL_FEATURE_NO_FOG : 0) |
		(options.toneMapped === false ? MATERIAL_FEATURE_NO_TONE_MAP : 0) |
		(options.contactShadows === false ? MATERIAL_FEATURE_NO_CONTACT_SHADOWS : 0) |
		(options.alphaMode === 'mask' && options.alphaToCoverage !== false
			? MATERIAL_FEATURE_ALPHA_TO_COVERAGE
			: 0) |
		(options.forceSinglePass ? MATERIAL_FEATURE_SINGLE_PASS : 0) |
		(options.transmission !== undefined ? MATERIAL_FEATURE_TRANSMISSION : 0) |
		(options.diffuseTransmission !== undefined ? MATERIAL_FEATURE_TRANSLUCENCY : 0) |
		(options.subsurfaceRadius !== undefined ? MATERIAL_FEATURE_SUBSURFACE : 0) |
		(hasLayers(options) ? MATERIAL_FEATURE_COAT_SHEEN : 0) |
		(takesIridescence(options) ? MATERIAL_FEATURE_IRIDESCENCE : 0) |
		(takesAnisotropy(options) ? MATERIAL_FEATURE_ANISOTROPY : 0) |
		(options.wireframe ? MATERIAL_FEATURE_WIREFRAME : 0) |
		(options.parallax ? MATERIAL_FEATURE_PARALLAX : 0)
	);
}

/** The scene inputs that a material or a feature may declare. */
const SCENE_INPUTS: readonly SceneInput[] = [
	'sceneColor',
	'sceneDepth',
	'normals',
	'motionVectors',
];

/**
 * The most textures a material that reads the scene's depth takes: the 6 that the shader compiler
 * gives every custom material. The copy binds in a group of its own, so the frame group's eight
 * sampled textures, the maps' and the copy stay within the sixteen that WebGPU's fragment stage
 * allows.
 */
const MAX_SCENE_DEPTH_TEXTURES = 6;

/**
 * Checks the scene inputs that a custom material declares against the ones its WGSL reads. A
 * material reads the copy of the opaque scene's depth alone. Of the other scene inputs, only a
 * full-screen effect reads one, the scene's color, through its feature description.
 */
function checkSceneInputs(
	declared: readonly SceneInput[],
	sceneDepth: boolean,
	textures: number,
	call: string,
): void {
	const seen = new Set<string>();
	for (const input of declared as readonly string[]) {
		if (!SCENE_INPUTS.includes(input as SceneInput))
			throw new EngineError(
				'E1217',
				`${call}() got the scene input ${JSON.stringify(input)}; it takes 'sceneColor', 'sceneDepth', 'normals' or 'motionVectors'.`,
			);
		if (seen.has(input))
			throw new EngineError(
				'E1217',
				`${call}() got the scene input '${input}' twice in sceneInputs; give each one once.`,
			);
		seen.add(input);
		if (input !== 'sceneDepth')
			throw new EngineError(
				'E1217',
				`${call}() got the scene input '${input}', which custom materials do not read. Read the scene's depth with 'sceneDepth'. A full-screen effect from post.addFeatureEffect reads the scene's color, and no material or add-on reads the normals or the motion vectors.`,
			);
	}
	const wantsDepth = seen.has('sceneDepth');
	if (wantsDepth && !sceneDepth)
		throw new EngineError(
			'E1217',
			`${call}() got the scene input 'sceneDepth', but its WGSL never calls sceneDepth or sceneDistance. Read it in fn surface, such as let behind = sceneDistance(uv).`,
		);
	if (sceneDepth && !wantsDepth)
		throw new EngineError(
			'E1217',
			`${call}() got WGSL that reads the scene's depth, but sceneInputs does not declare it. Add sceneInputs: ['sceneDepth'].`,
		);
	if (sceneDepth && textures > MAX_SCENE_DEPTH_TEXTURES)
		throw new EngineError(
			'E1217',
			`${call}() got WGSL that reads the scene's depth and declares ${textures} textures. A material that reads the depth takes at most ${MAX_SCENE_DEPTH_TEXTURES}, as every custom material does. Drop ${textures - MAX_SCENE_DEPTH_TEXTURES} of the textures, or read the depth another way.`,
		);
}

/** The numbers each type of uniform takes. */
export const UNIFORM_FLOATS: Readonly<Record<UniformType, number>> = {
	f32: 1,
	i32: 1,
	u32: 1,
	vec2f: 2,
	vec3f: 3,
	vec4f: 4,
};

/**
 * What a uniform of `type` takes, for E1216. A float type names the range that stays finite as a
 * 32-bit float.
 */
export function uniformTakes(type: UniformType): string {
	const count = UNIFORM_FLOATS[type];
	const range = 'from about -3.4e38 to 3.4e38';
	if (count === 1)
		return type === 'f32'
			? `a number that stays finite as a 32-bit float, ${range}`
			: 'a whole number';
	const numbers = `an array of ${count} numbers that stay finite as 32-bit floats, ${range}`;
	return count === 3 ? `a color, or ${numbers}` : numbers;
}

/** The values that `set` changes on every standard material, which no uniform may be named. */
const STANDARD_VALUES: ReadonlySet<string> = new Set([
	'color',
	'emissive',
	'specularColor',
	'ior',
	'attenuationColor',
	'attenuationDistance',
	'diffuseTransmissionColor',
	'shadowTransmission',
	'subsurfaceColor',
	'sheenColor',
	'clearcoatNormalScale',
	'iridescenceIor',
	'iridescenceThicknessRange',
	'probeReflections',
	'environmentDiffuse',
	'bumpScale',
	'displacementScale',
	'displacementBias',
	// Rain wetness is a struct of amounts, not a uniform. A custom surface function's returned
	// surface takes it after the function returns, so `set` writes it as a standard value.
	'wetness',
	...RANGED.map(([key]) => key),
]);

/** The names of `STANDARD_VALUES` that a custom material never reads, so its `set` refuses them. */
const UNREAD_VALUES: ReadonlySet<string> = new Set([
	'anisotropy',
	'bumpScale',
	'displacementScale',
	'displacementBias',
]);

/**
 * True for a plain number that a uniform of `type` takes on its own: any finite number for a float
 * type, a whole one for an integer type. A type that holds several numbers takes an array, or a
 * `vec3f` a color, so a single number is not enough for it.
 */
function numberFits(type: CompiledUniform['type'], value: number): boolean {
	return UNIFORM_FLOATS[type] === 1 && (type === 'f32' || Number.isInteger(value));
}

/**
 * Throws E1216 for a value of another kind than `uniform` takes: a number that stays finite as a
 * 32-bit float, a whole number for an integer, or an array of as many such numbers as the type
 * holds. A `vec3f` takes an sRGB color too, which converts to linear. It allocates nothing.
 */
function checkUniform(uniform: CompiledUniform, value: UniformValue, call: string): void {
	const { type } = uniform;
	if (type === 'vec3f' && !Array.isArray(value)) {
		writeHexColor(UNIFORM_COLOR, value as string | number, call);
		return;
	}
	const count = UNIFORM_FLOATS[type];
	if (typeof value === 'number') {
		if (fitsF32(value) && numberFits(type, value)) return;
	} else if (Array.isArray(value)) {
		let fits = value.length === count;
		for (let k = 0; fits && k < count; k++) {
			const number = value[k];
			fits = typeof number === 'number' && fitsF32(number);
		}
		if (fits && (type === 'f32' || type.startsWith('vec') || Number.isInteger(value[0]))) return;
	}
	throw new EngineError(
		'E1216',
		`${call}() got ${JSON.stringify(value)} for the ${type} uniform ${uniform.name}; it takes ${uniformTakes(type)}.`,
	);
}

/** True for a standard value that `set` writes itself, which the uniform writes skip. */
function isStandard(name: string, call: string): boolean {
	return STANDARD_VALUES.has(name) && !UNREAD_VALUES.has(name) && call.endsWith('.set');
}

/**
 * Checks each uniform of `values`, so a caller can check every value before it writes any. `set`
 * calls skip the standard values, which `set` writes itself. Throws E1216 for a name that is not
 * a uniform, and for a value of another kind.
 */
function checkUniforms(
	uniforms: ReadonlyMap<string, CompiledUniform>,
	values: Readonly<Record<string, UniformValue | undefined>>,
	call: string,
): void {
	for (const name in values) {
		if (isStandard(name, call)) continue;
		const value = values[name];
		if (value === undefined) continue;
		const uniform = uniforms.get(name);
		if (!uniform) {
			const names = [...uniforms.keys()].join(', ') || 'none';
			throw new EngineError(
				'E1216',
				`${call}() got ${name}, which is not a uniform of the material's WGSL. Its uniforms: ${names}.`,
			);
		}
		checkUniform(uniform, value, call);
	}
}

/**
 * True when the first `count` call values fit a uniform of `type`: each stays finite as a 32-bit
 * float, and an integer type's one number is whole. It reads them from the typed array and tests
 * them with comparisons, as `fitsF32` does, because a middle tier of the browser's compiler turns a
 * fraction into an object of its own when it passes one to a call or reads one from an array of
 * numbers.
 */
function numbersFit(type: CompiledUniform['type'], numbers: Float64Array, count: number): boolean {
	for (let k = 0; k < count; k++) {
		const number = numbers[k] as number;
		// NaN fails both comparisons.
		if (!(number >= -F32_LIMIT && number <= F32_LIMIT)) return false;
	}
	const first = numbers[0] as number;
	return type === 'f32' || count > 1 || Math.floor(first) === first;
}

/**
 * Writes a uniform value that is not a plain number into the core's call values: an array of as
 * many numbers as `uniform`'s type holds, or a color for a `vec3f`. Returns false for a value that
 * does not fit, which `checkUniform` then names. The array goes in through the typed array's own
 * copy, so no number becomes an object.
 */
function readUniform(
	numbers: Float64Array,
	uniform: CompiledUniform,
	value: UniformValue,
	call: string,
): boolean {
	const { type } = uniform;
	if (!Array.isArray(value)) {
		if (type !== 'vec3f') return false;
		writeHexColor(numbers, value as string | number, call);
		return true;
	}
	const count = UNIFORM_FLOATS[type];
	if (value.length !== count) return false;
	// Each part is copied one at a time, which converts no part that is not a number: each part's
	// kind is tested first, in every build.
	for (let k = 0; k < count; k++) {
		const part = value[k];
		if (typeof part !== 'number') return false;
		numbers[k] = part;
	}
	return numbersFit(type, numbers, count);
}

/** Sends `uniform` of material `id` from the core's call values, where its numbers wait. */
function sendUniform(core: CoreMemory, id: number, uniform: CompiledUniform, call: string): void {
	const count = UNIFORM_FLOATS[uniform.type];
	core.check(core.glue.setMaterialValues(id, uniform.offset, count), call, undefined, true);
}

/**
 * Writes the uniforms of `values`, which `checkUniforms` checked, into material `id`'s row of
 * custom values, through the core's call values. A color converts into the call values too.
 */
function writeUniforms(
	core: CoreMemory,
	id: number,
	uniforms: ReadonlyMap<string, CompiledUniform>,
	values: Readonly<Record<string, UniformValue | undefined>>,
	call: string,
): void {
	const numbers = core.callValues();
	for (const name in values) {
		if (isStandard(name, call)) continue;
		const value = values[name];
		if (value === undefined) continue;
		const uniform = uniforms.get(name) as CompiledUniform;
		if (Array.isArray(value)) numbers.set(value);
		else if (uniform.type === 'vec3f') writeHexColor(numbers, value as string | number, call);
		else numbers[0] = value as number;
		sendUniform(core, id, uniform, call);
	}
}

/** A texture that a custom material's or effect's WGSL declares. */
interface DeclaredTexture {
	readonly name: string;
	readonly array?: boolean;
}

/** The slot of the texture `name` that a WGSL declares, or -1. It allocates nothing. */
function textureSlot(declared: readonly DeclaredTexture[], name: string): number {
	for (let slot = 0; slot < declared.length; slot++) if (declared[slot]?.name === name) return slot;
	return -1;
}

/**
 * Checks each texture that a call gives by name, before the call changes any. A slot that the WGSL
 * declares as `texture_2d_array<f32>` takes a texture of one or more layers, whose layers the WGSL
 * picks; a slot that it declares as `texture_2d<f32>` takes a texture of one layer, or a pass's
 * texture whose two states have one layer each, and samples the state of the last run. Throws E1216
 * for a name that the WGSL does not declare, and for a value that is not a texture of the layers
 * that the slot takes. Throws E1101 for a destroyed texture. A development build throws E1103 for a
 * texture of another engine. `removes` says that the call takes `null` to take a texture away.
 */
function checkTextures(
	declared: readonly DeclaredTexture[],
	given: Readonly<Record<string, unknown>>,
	core: CoreMemory,
	call: string,
	removes: boolean,
): void {
	for (const name in given) {
		const value = given[name];
		if (value === undefined) continue;
		const slot = textureSlot(declared, name);
		if (slot < 0) {
			const names = declared.map((texture) => texture.name).join(', ') || 'none';
			throw new EngineError(
				'E1216',
				`${call}() got the texture ${name}, which the WGSL does not declare. Its textures: ${names}.`,
			);
		}
		if (removes && value === null) continue;
		const array = declared[slot]?.array === true;
		if (!(value instanceof Texture))
			throw new EngineError(
				'E1216',
				array
					? `${call}() got ${String(value)} for the texture array ${name}; it takes a texture of several layers, from textures or assets.`
					: `${call}() got ${String(value)} for the texture ${name}; it takes a texture of one layer, from textures or assets.`,
			);
		if (value.layout !== 'layers')
			throw new EngineError(
				'E1216',
				`${call}() got a ${value.layout} texture for the texture ${name}; it takes a 2D texture${array ? ' or an array of them' : ''}, from textures or assets.`,
			);
		if (!array && value.mapLayers !== 1)
			throw new EngineError(
				'E1216',
				`${call}() got a texture of ${value.mapLayers} layers for the texture ${name}; a texture declared \`var ${name}: texture_2d<f32>;\` takes one layer. Declare \`var ${name}: texture_2d_array<f32>;\`, and pick the layer in the shader.`,
			);
		if (DEV && !value.isOf(core))
			throw new EngineError(
				'E1103',
				`${call}() got a texture for ${name} that is not from this engine.`,
			);
		if (!value.live)
			throw new EngineError(
				'E1101',
				`${call}() got a texture for ${name} that was destroyed. A removed render pass destroys its texture too.`,
			);
	}
}

/**
 * The texture of each slot that a custom material's or effect's WGSL declares, from its `textures`
 * option, with none where the option gives none. A slot that the WGSL declares as
 * `texture_2d_array<f32>` takes a texture of one or more layers, whose layers the WGSL picks; a
 * slot that it declares as `texture_2d<f32>` takes a texture of one layer. It checks every texture
 * first, as `checkTextures` says.
 */
export function textureSlots(
	declared: readonly DeclaredTexture[],
	given: Readonly<Record<string, unknown>>,
	core: CoreMemory,
	call: string,
): (Texture | undefined)[] {
	checkTextures(declared, given, core, call, false);
	return declared.map(({ name, array }) => {
		const texture = given[name] as Texture | undefined;
		if (array && texture?.depth === 1) texture.readAsArray(call);
		return texture;
	});
}

/** Each map that `setMaps` changes, in the order that creation puts the maps in place. */
const CHANGEABLE_MAPS: readonly (keyof MapChanges)[] = [
	...MAP_OPTIONS.map(([key]) => key),
	'lightMapDirection',
];

/**
 * The layer value that gives a material each layer map's place, by the map's family, which a
 * message names: a material keeps the layers it was created with.
 */
const LAYER_OF_MAP: ReadonlyMap<keyof StandardMaps, string> = new Map<keyof StandardMaps, string>([
	['clearcoatMap', 'clearcoat: 0'],
	['clearcoatRoughnessMap', 'clearcoat: 0'],
	['clearcoatNormalMap', 'clearcoat: 0'],
	['sheenColorMap', "sheenColor: '#000000'"],
	['sheenRoughnessMap', "sheenColor: '#000000'"],
	['iridescenceMap', 'iridescence: 0'],
	['iridescenceThicknessMap', 'iridescence: 0'],
	['anisotropyMap', 'anisotropy: 0'],
]);

/**
 * What `setMaps` reads of a standard material or a decal: the options that created it, with the
 * maps that later calls gave, its feature bits, whether it has layers, and the transforms that
 * creation and `set` gave, which place a map that comes to fill a slot.
 */
class MapState {
	/** The transform that `uvTransform` last gave every map, or none. */
	private uvTransform: UvTransform | undefined;
	/** Each map's own transform, from `mapUvTransforms`, since `uvTransform` last placed them all. */
	private readonly mapTransforms: { [Key in keyof MapUvTransforms]?: UvTransform } = {};

	constructor(
		/** The options as created, with the maps that `setMaps` gave since. */
		public options: StandardOptions,
		/** The core's feature bits, which fix the maps that the material can take. */
		readonly features: number,
		/** True when the material has layers, whose maps take the light and specular maps' slots. */
		readonly layered: boolean,
	) {
		this.keepTransforms(options);
	}

	/**
	 * Keeps the transforms that a create or a `set` writes, in its order: `uvTransform` places every
	 * map, and then `mapUvTransforms` places its maps.
	 */
	keepTransforms(values: Pick<StandardValues, 'uvTransform' | 'mapUvTransforms'>): void {
		const { uvTransform, mapUvTransforms } = values;
		const own = this.mapTransforms;
		if (uvTransform !== undefined) {
			this.uvTransform = uvTransform;
			for (const key in own) own[key as keyof MapUvTransforms] = undefined;
		}
		if (mapUvTransforms !== undefined)
			for (const key in mapUvTransforms)
				own[key as keyof MapUvTransforms] = mapUvTransforms[key as keyof MapUvTransforms];
	}

	/** The transform that places map `key` in the slot it fills: its own, the material's, or none. */
	transformOf(key: keyof MapUvTransforms | undefined): UvTransform {
		return (key && this.mapTransforms[key]) ?? this.uvTransform ?? {};
	}
}

/**
 * Why a material cannot take a change of map `key` to `map` in place, or undefined when it can. A
 * map of a layer that the material was created without would change the pipeline that draws it,
 * and a normal map would take the slot and the strength of a bump map that the material holds.
 */
function refusedChange(
	key: keyof MapChanges,
	map: Texture | undefined,
	state: MapState,
	call: string,
): string | undefined {
	if (key === 'normalMap' && state.options.bumpMap !== undefined)
		return `${call}() got normalMap for a material created with a bumpMap; the two take the normal map's slot and its strength. Create a new material with the maps it needs.`;
	if (map === undefined || key === 'lightMapDirection') return undefined;
	const { features, layered } = state;
	const layer = LAYER_OF_MAP.get(key);
	const lacks =
		layer !== undefined &&
		(!layered ||
			(IRIDESCENCE_MAPS.includes(key) && (features & MATERIAL_FEATURE_IRIDESCENCE) === 0) ||
			(key === 'anisotropyMap' && (features & MATERIAL_FEATURE_ANISOTROPY) === 0));
	return lacks
		? `${call}() got ${key}, a map of a layer that the material was created without, which would change the pipeline that draws it. Create the material with the layer, such as ${layer}, to change its maps later.`
		: undefined;
}

/**
 * A material: how the surfaces of the objects that use it look. `Values` are the options that
 * `set` changes, and `Changes` the textures that `setMaps` changes.
 *
 * @category api/materials
 */
export class Material<
	Values extends MaterialOptions = MaterialOptions,
	Changes extends MapChanges = MapChanges,
> {
	/** The engine core's id, or 0 once the material is destroyed. */
	private liveId: number;
	/**
	 * @internal The material's place in the engine core's table, counting from 1. It stays after
	 * `destroy`, because objects that still use the material hold the place until they leave it.
	 */
	readonly place: number;
	/**
	 * @internal True once a scene swap freed the material. Its id getter then names the swap in
	 * E1101, so a setup that kept the material learns to make its own.
	 */
	freedBySwap = false;
	/** The name that errors from `setUniform` give the call, made once. */
	protected readonly oneCall: string;

	/** @internal True while the material takes the environment's diffuse light, for the pixel probe. */
	environmentDiffuse = true;
	/** @internal True while the material reflects a reflection probe's light, for the pixel probe. */
	probeReflections = true;

	/**
	 * @internal How far the material's displacement moves vertices at most, in the mesh's units,
	 * which grows the bounds of objects with it: the farthest it has moved them, or 0.
	 */
	boundsMargin = 0;

	/**
	 * @internal True when the material moves the mesh's vertices in its shader, by a displacement
	 * map or a custom `vertexOffset`: the shape that a mesh's levels would simplify is not the one
	 * that draws, so a mesh that it draws takes no automatic levels.
	 */
	shapesVertices = false;

	/**
	 * @internal True when the material draws a mesh's base level at every distance, as a surface
	 * that blends or lets light through does: a mesh that only such materials draw gains nothing
	 * from automatic levels.
	 */
	wholeOnly = false;

	/**
	 * @internal True when the material draws both faces, so no copy's pieces drop by the way they
	 * face: a mesh that it draws plans no facing pieces.
	 */
	facesBoth = false;

	/** True when the normal map's slot holds a bump map, whose strength `bumpScale` sets. */
	private bump = false;

	/**
	 * @internal The factor that the light map intensity takes in the material's row: the bake's
	 * scale of its 8-bit light map, or 1. It is not the light map's repeat, which stretches the
	 * map's texture coordinates.
	 */
	bakeScale = 1;

	/**
	 * @internal The light map intensity that a sketch last gave, before the bake's scale, so a light
	 * map of another scale writes the row's strength again. It sits in a typed array: a sketch may
	 * set it in every frame, and a fraction stored in a field of a class instance becomes a new
	 * object at each store.
	 */
	readonly lightMapIntensity = new Float64Array(1).fill(1);

	/**
	 * @internal The least radiance that the material's light map draws, before the bake's scale and
	 * the light map intensity, which a sketch last gave, so a light map of another scale writes the
	 * row's floor again. It sits in a typed array for the same reason as the intensity.
	 */
	readonly lightMapMinRadiance = new Float64Array(1);

	/**
	 * @internal What `setMaps` reads of a standard material or a decal: its options as created, with
	 * the maps and transforms of later calls, its feature bits and whether it has layers. Other
	 * materials have none.
	 */
	mapState: MapState | undefined;

	/** @internal The four surface-mask rule amounts, from moss to wear, where the material has masks. */
	surfaceMaskAmounts: Float64Array | undefined;

	/** @internal The name that the material's create call or its model file gave it, or empty. */
	givenName = '';

	/**
	 * @internal What the material takes light from, as the lighting check last read it from the
	 * engine core's row, or -1 before its first read.
	 */
	lightingBits = -1;

	/** @internal True while the lighting check holds the material in its list of changed materials. */
	lightingStale = false;

	/** The displacement map's scale and bias, which `set` changes one at a time, where it has one. */
	private displacement: [number, number] | undefined;

	/**
	 * @internal The numbers that the inspector shows, in the order of `INSPECTOR_NUMBERS`, and
	 * which of them a create or `set` has given. A development build makes the arrays at the first
	 * record; a production build holds no trace of them.
	 */
	declare private inspectorNumbers: Float64Array | undefined;
	declare private inspectorNumbersGiven: number;
	/** @internal The base color and the emissive color as linear RGB, where a call gave them. */
	declare private inspectorColor: Float64Array | undefined;
	declare private inspectorEmissive: Float64Array | undefined;
	declare private inspectorColorGiven: boolean;
	declare private inspectorEmissiveGiven: boolean;
	/** @internal The alpha mode and the blending that the inspector shows. */
	declare private inspectorAlphaMode: string;
	declare private inspectorBlending: string;
	/** @internal The sheen colour as linear RGB, where a call gave it. */
	declare private inspectorSheen: Float64Array | undefined;
	declare private inspectorSheenGiven: boolean;
	/** @internal True when the material reads the mesh's vertex colours. */
	declare private inspectorVertexColors: boolean;
	/** @internal The light map's own repeat and offset, as the inspector read them. */
	declare private inspectorMapPlacement: [number, number, number, number];

	/**
	 * Where each map sits on the texture coordinates, as `set` last gave them: for every slot, the
	 * offset's two numbers, the scale's two and the rotation, so an animation can change one pair
	 * of one map and keep the rest.
	 */
	private uv: number[] | undefined;

	/**
	 * The map that fills each row slot, which alone may place it, or undefined for a material whose
	 * maps a sketch never places one by one.
	 */
	private owners: SlotOwners | undefined;

	/** @internal */
	constructor(
		id: number,
		/** @internal */ readonly core: CoreMemory,
		/** The name that errors from `set` give the call, such as 'materials.standard.set'. */
		protected readonly call: string,
		/** @internal The engine core's shading code, which decides what the material draws. */
		readonly shading: number = SHADING_LIT,
		/** @internal The map that fills each row slot: see `slotOwners`. */
		owners?: SlotOwners,
		/** @internal The materials table that made this, which forgets it when it goes. */
		private readonly maker?: Materials,
		/** @internal True for a decal material, which casts no shadow. */
		readonly decal: boolean = false,
	) {
		this.owners = owners;
		this.liveId = id;
		this.place = id;
		this.oneCall = setUniformCall(call);
	}

	/** @internal True until `destroy` runs. */
	get live(): boolean {
		return this.liveId !== 0;
	}

	/**
	 * The material's name: the one that its create call or its model file gave, or `material <n>`,
	 * with its number among the engine's materials. The scene's lighting report, its warnings and
	 * its errors show it.
	 */
	get name(): string {
		return this.givenName !== '' ? this.givenName : `material ${this.place}`;
	}

	/**
	 * @internal The light map that the material draws, or undefined. Only standard materials and
	 * decals take one, and a material's layers take its slot.
	 */
	get drawnLightMap(): Texture | undefined {
		const state = this.mapState;
		return state !== undefined && !state.layered ? state.options.lightMap : undefined;
	}

	/** @internal True when the material draws its light map with a direction. */
	get drawnLightMapDirection(): boolean {
		const state = this.mapState;
		return state !== undefined && drawnDirection(state.options, state.layered) !== undefined;
	}

	/**
	 * @internal Puts the material on the lighting check's list of changed materials, once, while a
	 * check watches them. The check reads its row again before the next frame. It allocates nothing
	 * once the list has grown, so a value that changes in every frame costs a flag's test.
	 */
	noteLighting(): void {
		const maker = this.maker;
		if (maker === undefined || !maker.lightingWatched || this.lightingStale) return;
		this.lightingStale = true;
		maker.lightingStale.push(this);
	}

	/** @internal The editable values that the inspector shows for this material. */
	values(): Readonly<Record<string, unknown>> {
		const out: Record<string, unknown> = {};
		if (!DEV) return out;
		if (this.inspectorColorGiven) out.color = hexOf(this.inspectorColor as Float64Array);
		if (this.inspectorEmissiveGiven) out.emissive = hexOf(this.inspectorEmissive as Float64Array);
		const numbers = this.inspectorNumbers;
		if (numbers === undefined) return out;
		for (let k = 0; k < INSPECTOR_NUMBERS.length; k++)
			if ((this.inspectorNumbersGiven & (1 << k)) !== 0)
				out[INSPECTOR_NUMBERS[k] as string] = numbers[k] as number;
		out.alphaMode = this.inspectorAlphaMode ?? 'opaque';
		out.blending = this.inspectorBlending ?? 'normal';
		if (this.inspectorSheenGiven) out.sheenColor = hexOf(this.inspectorSheen as Float64Array);
		if (this.inspectorVertexColors) out.vertexColors = true;
		const placement = this.inspectorMapPlacement;
		if (placement !== undefined) {
			out.lightMapRepeat = [placement[0], placement[1]];
			out.lightMapOffset = [placement[2], placement[3]];
		}
		return out;
	}

	/**
	 * @internal Records the values that the inspector shows, which the material has checked. Even
	 * `set` writes only into arrays and fields, because a sketch may call it in every frame. A
	 * production build does nothing here.
	 */
	recordInspector(options: Values, defaults: boolean): void {
		if (!DEV) return;
		const values = options as AnyValues;
		if (this.inspectorColor === undefined) this.inspectorColor = new Float64Array(3);
		const color = this.inspectorColor;
		if (values.color !== undefined) {
			writeLinearColor(color, values.color, 'a material', 0, BRIGHTEST);
			this.inspectorColorGiven = true;
		} else if (defaults) {
			color.set([1, 1, 1]);
			this.inspectorColorGiven = true;
		}
		if (this.inspectorEmissive === undefined) this.inspectorEmissive = new Float64Array(3);
		const emissive = this.inspectorEmissive;
		if (values.emissive !== undefined) {
			writeLinearColor(emissive, values.emissive, 'a material', 0, BRIGHTEST);
			this.inspectorEmissiveGiven = true;
		} else if (defaults) {
			emissive.fill(0);
			this.inspectorEmissiveGiven = true;
		}
		if (this.inspectorNumbers === undefined)
			this.inspectorNumbers = new Float64Array(INSPECTOR_NUMBERS.length);
		const numbers = this.inspectorNumbers;
		this.inspectorNumbersGiven ??= 0;
		for (let k = 0; k < INSPECTOR_NUMBERS.length; k++) {
			const value = values[INSPECTOR_NUMBERS[k] as keyof AnyValues];
			if (typeof value === 'number') {
				numbers[k] = value;
				this.inspectorNumbersGiven |= 1 << k;
			} else if (defaults) {
				numbers[k] = INSPECTOR_DEFAULTS[k] as number;
				this.inspectorNumbersGiven |= 1 << k;
			}
		}
		const creation = values as AnyValues & { alphaMode?: string; blending?: string };
		if (creation.alphaMode !== undefined) this.inspectorAlphaMode = creation.alphaMode;
		else if (defaults) this.inspectorAlphaMode = 'opaque';
		if (creation.blending !== undefined) this.inspectorBlending = creation.blending;
		else if (defaults) this.inspectorBlending = 'normal';
		const sheenColor = (values as StandardValues).sheenColor;
		if (sheenColor !== undefined) {
			if (this.inspectorSheen === undefined) this.inspectorSheen = new Float64Array(3);
			writeLinearColor(this.inspectorSheen, sheenColor, 'a material');
			this.inspectorSheenGiven = true;
		} else if (defaults) {
			this.inspectorSheen = new Float64Array(3);
			this.inspectorSheenGiven = true;
		}
		const vertexColors = (values as MaterialFeatures).vertexColors;
		if (vertexColors !== undefined) this.inspectorVertexColors = vertexColors;
		else if (defaults) this.inspectorVertexColors = false;
		const repeat = values.lightMapRepeat;
		const offset = values.lightMapOffset;
		if (repeat !== undefined || offset !== undefined) {
			const placement = this.inspectorMapPlacement ?? [1, 1, 0, 0];
			if (repeat !== undefined) {
				placement[0] = repeat[0];
				placement[1] = repeat[1];
			}
			if (offset !== undefined) {
				placement[2] = offset[0];
				placement[3] = offset[1];
			}
			this.inspectorMapPlacement = placement;
		} else if (defaults) this.inspectorMapPlacement ??= [1, 1, 0, 0];
		// The pixel probe reads the two switches that say what the material takes from the light
		// around it, which no number holds.
		const environmentDiffuse = (values as StandardValues).environmentDiffuse;
		if (environmentDiffuse !== undefined) this.environmentDiffuse = environmentDiffuse;
		else if (defaults) this.environmentDiffuse = true;
		const probeReflections = (values as StandardValues).probeReflections;
		if (probeReflections !== undefined) this.probeReflections = probeReflections;
		else if (defaults) this.probeReflections = true;
	}

	/** @internal The engine core's id. Throws E1101 once the material is destroyed or a swap freed it. */
	get id(): number {
		if (this.liveId === 0) {
			const name = this.call.replace(/\.set$/, '');
			const ended = this.freedBySwap
				? 'after engine.swapScene() freed it. A swap frees the materials that the previous setup made; make the material again in each setup.'
				: 'after its destroy().';
			throw new EngineError('E1101', `a call used a material of ${name}() ${ended}`);
		}
		return this.liveId;
	}

	/**
	 * Refuses `shadowTransmission` on a decal material in a development build, and ignores it in a
	 * production build: a decal casts no shadow, so a tint would only turn on the tint pass.
	 */
	private refuseTint(what: 'set' | 'uniform'): void {
		if (!DEV) return;
		throw new EngineError(
			what === 'set' ? 'E1217' : 'E1216',
			what === 'set'
				? `${this.call}() got shadowTransmission; a decal casts no shadow, so it takes no shadowTransmission.`
				: `${this.oneCall}() does not take shadowTransmission on a decal material, which casts no shadow.`,
		);
	}

	/**
	 * Changes the values that it gets and keeps the others. Every object that uses the material
	 * changes with it. Set up a material with it, and with `setUniform` change the values that a
	 * frame changes: a value that changes in every frame crosses the `setUniform` call itself,
	 * where this call reads it from a field of the options object, and a field that holds a
	 * fraction holds a copy of it of its own. Throws E1101 once the material is destroyed.
	 */
	set(options: Values): void {
		const { core, call } = this;
		const values = options as AnyValues;
		const id = this.id;
		if (DEV) checkValues(values, call);
		const { shading } = this;
		const color = linearOrNone(values.color, call, COLOR, mostOf('color', shading));
		const emissive = linearOrNone(values.emissive, call, EMISSIVE, mostOf('emissive', shading));
		const specular = linearOrNone(
			values.specularColor,
			call,
			SPECULAR,
			mostOf('specularColor', shading),
		);
		const attenuation = linearOrNone(values.attenuationColor, call, ATTENUATION);
		const through = linearOrNone(values.diffuseTransmissionColor, call, THROUGH);
		let tint: Float64Array | undefined;
		if (this.decal) {
			if (values.shadowTransmission !== undefined) this.refuseTint('set');
		} else {
			tint = linearOrNone(values.shadowTransmission, call, SHADOW_TINT);
			if (tint && lit(tint)) this.maker?.shaders.need('shadow_tint');
		}
		if (this.maker) needParts(this.maker.shaders, values);
		const scatter = linearOrNone(values.subsurfaceColor, call, SCATTER);
		const sheen = linearOrNone(values.sheenColor, call, SHEEN);
		// A bump map's strength takes the normal scale's place.
		const kept = this.bump && values.normalScale ? { ...values, normalScale: undefined } : values;
		// A later part write keeps the rest of each map's transform, so a value that this call sets
		// is recorded before `writeValues` writes it, in the order that it writes them.
		if (values.uvTransform !== undefined) this.recordUv(values.uvTransform);
		this.recordMapUv(values.mapUvTransforms);
		this.mapState?.keepTransforms(values);
		writeValues(
			core,
			id,
			call,
			kept,
			this,
			color,
			emissive,
			specular,
			attenuation,
			through,
			tint,
			scatter,
			sheen,
		);
		writeMapUvTransforms(core, id, values.mapUvTransforms, this.owners, call);
		this.writeHeights(values);
		if (DEV) this.recordInspector(values as Values, false);
		this.noteLighting();
	}

	/**
	 * Changes the rule amounts of a standard material created with `surfaceMasks`, or turns the
	 * rules off with `false` while its mask texture still shades occlusion. A field left out keeps
	 * its amount. Throws E1108 for an amount out of 0 to 1, and a development build throws E1217
	 * for a material created without `surfaceMasks`. Throws E1101 once the material is destroyed.
	 */
	setSurfaceMasks(amounts: SurfaceMaskAmounts | false): void {
		const call = `${this.call.replace(/\.set$/, '')}.setSurfaceMasks`;
		const id = this.id;
		const current = this.surfaceMaskAmounts;
		if (current === undefined) {
			if (DEV)
				throw new EngineError(
					'E1217',
					`${call}() changes the rule amounts of a material created with surfaceMasks; create the material with surfaceMasks to use the rules.`,
				);
			return;
		}
		const next =
			amounts === false
				? [0, 0, 0, 0]
				: [
						amounts.moss ?? current[0]!,
						amounts.dirt ?? current[1]!,
						amounts.rust ?? current[2]!,
						amounts.wear ?? current[3]!,
					];
		const packed = packSurfaceMaskAmounts(
			{ moss: next[0], dirt: next[1], rust: next[2], wear: next[3] },
			call,
		);
		current.set(next);
		if (next.some((value) => value > 0)) this.maker?.shaders.need('surface_masks');
		this.core.callValues()[0] = packed;
		sendValue(this.core, id, MATERIAL_PARAM_SURFACE_MASKS, call);
		this.noteLighting();
	}

	/**
	 * Changes the maps of a standard material or a decal in place. A texture sets a map, `null`
	 * takes the map away, and a map left out stays. Every object that uses the material changes with
	 * it. The material keeps its place in the engine's table of materials, so light maps for many
	 * models make no new materials. A light map with another bake's scale writes the light map
	 * strength again, as `lightMapIntensity` times the new scale. The bump map, the displacement map
	 * and parallax stay as the material was created.
	 *
	 * The maps follow the rules of `materials.standard`. A development build throws E1217 for a map
	 * that a new material with the same options would refuse, and a production build leaves it out.
	 * A development build also throws E1217 for a map of a layer that the material was created
	 * without, and for a normal map on a material created with a bump map. A production build keeps
	 * the old map there. Materials of other kinds, besides custom materials, keep the textures that
	 * they were created with, and a development build throws E1217 for them. Throws E1101 once the
	 * material is destroyed.
	 *
	 * On a custom material, `setMaps` changes the textures that the WGSL declares, by name. A texture
	 * replaces the texture of that name, `null` takes it away, so the shader samples white, and a
	 * texture left out stays. The material keeps its shaders, so nothing compiles again. The textures
	 * follow the rules of the `textures` option. The call checks every texture before it changes any.
	 * It throws E1216 for a name that the WGSL does not declare, and for a value that is not a
	 * texture of the layers that the declaration takes. It throws E1101 for a destroyed texture, and
	 * a development build throws E1103 for a texture of another engine.
	 *
	 * Call it when a texture that the material samples goes away and a new one takes its place, such
	 * as `wind.field.texture` after a preset change. A call that changes a texture builds the draw
	 * tables again, so do not change a texture in every frame. On a custom material, a call with the
	 * textures that it has does nothing.
	 */
	setMaps(changes: Changes): void {
		const name = this.call.replace(/\.set$/, '');
		const call = `${name}.setMaps`;
		const { core } = this;
		const id = this.id;
		const state = this.mapState;
		if (state === undefined) {
			if (DEV)
				throw new EngineError(
					'E1217',
					`${call}() changes the maps of a standard material or a decal; a material of ${name}() keeps the textures it was created with. Create a new material with the textures it needs.`,
				);
			return;
		}
		if (DEV)
			for (const key in changes)
				if (!CHANGEABLE_MAPS.includes(key as keyof MapChanges))
					throw new EngineError(
						'E1217',
						key === 'bumpMap' || key === 'displacementMap' || key === 'parallax'
							? `${call}() got ${key}, which stays as the material was created: a height map changes the material's pipeline and its strength. Create a new material with it.`
							: `${call}() got ${key}, which is no map that it changes. It takes the maps of materials.standard() and lightMapDirection.`,
					);
		const masksHold = state.options.surfaceMasks !== undefined;
		if (DEV && masksHold && changes.aoMap !== undefined)
			throw new EngineError(
				'E1217',
				`${call}() changes aoMap of a material created with surfaceMasks, whose mask texture fills the occlusion map slot. Create the material with the texture it needs.`,
			);
		const held = state.options;
		const next: StandardOptions = { ...held };
		for (const key of CHANGEABLE_MAPS) {
			const value = changes[key];
			if (value === undefined) continue;
			if (masksHold && key === 'aoMap') continue;
			const map = value ?? undefined;
			const refused = refusedChange(key, map, state, call);
			if (refused !== undefined) {
				if (DEV) throw new EngineError('E1217', refused);
				continue;
			}
			next[key] = map;
		}
		// A light map's direction goes with it, unless the call gives a direction too.
		if (next.lightMap === undefined && changes.lightMapDirection === undefined)
			next.lightMapDirection = undefined;
		const { features, layered } = state;
		if (DEV) checkMaps(next, features, layered, call);
		const before = drawnMaps(held, features, layered);
		const after = drawnMaps(next, features, layered);
		let removed = false;
		let changed = false;
		for (let k = 0; k < after.length; k++) {
			if (before[k] === after[k]) continue;
			changed = true;
			if (after[k] === undefined) removed = true;
		}
		if (changed) {
			// A map that goes empties its slot first. Two layer maps share one of the core's slots, so
			// after a map goes every map that stays goes in again, in the order that creation puts
			// them in place.
			for (let k = 0; k < after.length; k++)
				if (before[k] !== undefined && after[k] === undefined)
					putMap(core, id, (MAP_OPTIONS[k] as MapOption)[1], undefined, call);
			for (let k = 0; k < after.length; k++) {
				const map = after[k];
				if (map !== undefined && (removed || map !== before[k]))
					putMap(core, id, (MAP_OPTIONS[k] as MapOption)[1], map, call);
			}
		}
		const direction = drawnDirection(next, layered);
		if (direction !== drawnDirection(held, layered))
			putMap(core, id, MAP_SLOT_LIGHT_MAP_DIRECTION, direction, call);
		// A map that comes to fill a row slot places it, with its own transform or the material's.
		const owners = slotOwners(next, features, layered);
		const old = this.owners;
		for (let slot = 0; slot < owners.length; slot++) {
			const key = owners[slot];
			if (key === old?.[slot]) continue;
			const transform = state.transformOf(key);
			writeUvTransform(core, id, slot, transform, call);
			this.recordUvSlot(slot, transform);
		}
		this.owners = owners;
		const bakeScale = next.lightMap?.bakeScale ?? 1;
		if (bakeScale !== this.bakeScale) {
			this.bakeScale = bakeScale;
			core.callValues()[0] = (this.lightMapIntensity[0] as number) * bakeScale;
			sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_INTENSITY, call);
			// The least radiance keeps its own units, so the row takes it divided by the new scale.
			core.callValues()[0] =
				bakeScale > 0 ? (this.lightMapMinRadiance[0] as number) / bakeScale : 0;
			sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE, call);
			core.callValues()[0] = bakeScale;
			sendValue(core, id, MATERIAL_PARAM_LIGHT_MAP_BAKE_SCALE, call);
		}
		state.options = next;
		this.noteLighting();
	}

	/**
	 * @internal Sets up the height maps of a standard material that `options` creates: a bump map
	 * in the normal map's slot, unless a normal map or a wireframe takes it, and a displacement map.
	 * Then writes their values.
	 */
	heights(options: StandardOptions): void {
		const { core, call } = this;
		const id = this.id;
		const maps: [Texture | undefined, number][] = [];
		this.bump = bumps(options);
		if (this.bump) maps.push([options.bumpMap, MAP_SLOT_BUMP]);
		if (options.displacementMap) {
			this.displacement = [1, 0];
			this.boundsMargin = 1;
			this.shapesVertices = true;
			maps.push([options.displacementMap, MAP_SLOT_DISPLACEMENT]);
		}
		for (const [map, slot] of maps) {
			if (!map) continue;
			const second = map.uvSet === 1 ? 1 : 0;
			core.checkGrowth(
				core.glue.setMaterialMap(id, slot, map.handle, second),
				call,
				undefined,
				true,
			);
		}
		this.writeHeights(options);
	}

	/** Writes the bump map's strength and the displacement's scale and bias that `values` give. */
	private writeHeights(values: AnyValues): void {
		const { core, call } = this;
		const { bumpScale, displacementScale, displacementBias } = values;
		if (this.bump && bumpScale !== undefined) {
			const numbers = core.callValues();
			numbers[0] = bumpScale;
			numbers[1] = bumpScale;
			sendValue(core, this.id, MATERIAL_PARAM_NORMAL_SCALE, call);
		}
		const held = this.displacement;
		if (held && (displacementScale !== undefined || displacementBias !== undefined)) {
			const scale = displacementScale ?? held[0];
			const bias = displacementBias ?? held[1];
			held[0] = scale;
			held[1] = bias;
			const status = core.glue.setMaterialDisplacement(this.id, scale, bias);
			core.check(status, call, undefined, true);
			this.boundsMargin = Math.max(this.boundsMargin, Math.abs(bias), Math.abs(scale + bias));
		}
	}

	/**
	 * Changes one value by name, and keeps the others: a number, such as `roughness`, `opacity` or
	 * `emissiveIntensity`, or a color, such as `color`, `emissive` or `sheenColor`. It allocates
	 * nothing, so a sketch can change a value in every frame. Every object that uses the material
	 * changes with it. On a custom material it also changes one of the WGSL's uniforms, by its name
	 * in `struct Uniforms`. Throws E1101 once the material is destroyed, and E1216 for a name that
	 * it does not take, or a value of another kind than the uniform takes: a value that takes more
	 * than one parameter, as the texture transform, the normal scales, the angle fade and the index
	 * of refraction do, goes through `set`.
	 */
	setUniform<Name extends keyof Values & string>(
		name: Name,
		value: NonNullable<Values[Name]>,
	): void {
		// A number goes into the call values in this small body, which the browser inlines into the
		// caller even on its middle tier, where it inlines only small functions. A fraction that
		// crosses a call that the browser does not inline becomes an object of its own.
		if (typeof value === 'number') {
			this.core.callValues()[0] = value;
			this.sendNumber(name);
			return;
		}
		this.writeValue(name, value);
	}

	/**
	 * Tells the engine the most that the material's vertex offset moves any vertex in a second now,
	 * in meters: `flat` for every copy, and `perScale` more for each unit of a copy's own scale, for
	 * an offset that grows with the copy. The far shadow maps of the sun then keep their turns while
	 * the material's casters sway, and draw sooner only when a shadow may have moved by a texel of
	 * the map. A material that never gives a speed makes them draw in every frame, as an object that
	 * travels does. Call it whenever the speed changes, such as each frame in a wind that rises and
	 * falls; it allocates nothing. The grass add-on calls it for its own material.
	 */
	setSwaySpeed(flat: number, perScale = 0): void {
		// The small body, as in `setUniform`, keeps the numbers out of a call that would box them.
		const numbers = this.core.callValues();
		numbers[0] = flat;
		numbers[1] = perScale;
		this.sendSwaySpeed();
	}

	/** Sends the two speeds that `setSwaySpeed` wrote into the core's call values. */
	private sendSwaySpeed(): void {
		const { core } = this;
		if (DEV) {
			const [flat, perScale] = core.callValues();
			checkNumber('material.setSwaySpeed', 'flat', flat as number, 0, F32_LIMIT);
			checkNumber('material.setSwaySpeed', 'perScale', perScale as number, 0, F32_LIMIT);
		}
		core.check(core.glue.setMaterialSwaySpeed(this.id), 'material.setSwaySpeed', undefined, true);
	}

	/**
	 * @internal Sends the number that `setUniform` wrote into the core's call values to the value
	 * `name`. A number for a color value is a hex color.
	 */
	sendNumber(name: string): void {
		const { core } = this;
		this.noteLighting();
		if (name === 'shadowTransmission') {
			if (this.decal) {
				this.refuseTint('uniform');
				return;
			}
		}
		if (ONE_COLORS.has(name)) {
			writeOneValue(
				core,
				this.id,
				this.oneCall,
				name,
				core.callValues()[0] as number,
				this,
				this.shading,
			);
			this.needTint(name);
		} else sendOneNumber(core, this.id, this.oneCall, numberValue(name, this.oneCall), this);
	}

	/** @internal Writes a value of `setUniform` that is not a number, such as a color, to the value `name`. */
	writeValue(name: string, value: unknown): void {
		if (name === 'shadowTransmission' && this.decal) {
			this.refuseTint('uniform');
			return;
		}
		writeOneValue(this.core, this.id, this.oneCall, name, value as ColorInput, this, this.shading);
		this.needTint(name);
		this.noteLighting();
	}

	/** Asks for the colored shadows after a write sent the color `name` to the core, unless it is black. */
	private needTint(name: string): void {
		if (name === 'shadowTransmission' && lit(this.core.callValues()))
			this.maker?.shaders.need('shadow_tint');
	}

	/**
	 * @internal Writes one value by name, for a property animation: a number, or a linear color as
	 * three numbers. A number stays within the range that the value takes, because a cubic key can
	 * overshoot. It allocates nothing, so a track writes a value in every frame.
	 */
	writeUniform(name: string, value: number | readonly [number, number, number]): void {
		const { core } = this;
		this.noteLighting();
		if (name === 'shadowTransmission') {
			if (this.decal) {
				this.refuseTint('uniform');
				return;
			}
		}
		if (typeof value === 'number') {
			const number = numberValue(name, this.oneCall);
			core.callValues()[0] = Math.max(number[1], Math.min(value, number[2]));
			sendOneNumber(core, this.id, this.oneCall, number, this);
			return;
		}
		writeOneValue(core, this.id, this.oneCall, name, value, this, this.shading);
		this.needTint(name);
	}

	/**
	 * @internal Changes the offset or the scale of the maps' transforms, for a property animation,
	 * and keeps the rest of each transform. `slot` names one map's transform, and leaving it out
	 * moves every map's together, as a sketch's own animation does. It allocates nothing, so a
	 * track writes a pair in every frame.
	 */
	writeUvPair(name: 'uvOffset' | 'uvScale', u: number, v: number, slot?: number): void {
		const uv = this.uvValues();
		const first = slot === undefined ? 0 : mapRowSlot(slot);
		const last = slot === undefined ? MAP_SLOT_COUNT : first + 1;
		const offset = name === 'uvOffset';
		for (let k = first; k < last; k++) {
			const at = k * UV_VALUES_LENGTH;
			if (offset) {
				uv[at] = u;
				uv[at + 1] = v;
			} else {
				uv[at + 2] = u;
				uv[at + 3] = v;
			}
			writeUvMatrix(
				this.core,
				this.id,
				k,
				uv[at] as number,
				uv[at + 1] as number,
				uv[at + 2] as number,
				uv[at + 3] as number,
				uv[at + 4] as number,
				this.call,
			);
		}
	}

	/** @internal Keeps where `values` puts every map on the texture coordinates. */
	recordUv(values: UvTransform): void {
		for (let k = 0; k < MAP_SLOT_COUNT; k++) this.recordUvSlot(k, values);
	}

	/**
	 * @internal Keeps where each of `values`' maps puts it on the texture coordinates: only the map
	 * that fills a row slot places it, as a bump map gives way to a normal map.
	 */
	recordMapUv(values: MapUvTransforms | undefined): void {
		const owners = this.owners;
		if (values === undefined || owners === undefined) return;
		for (let slot = 0; slot < owners.length; slot++) {
			const key = owners[slot];
			if (key === undefined) continue;
			const transform = values[key];
			if (transform !== undefined) this.recordUvSlot(slot, transform);
		}
	}

	/** Keeps one map's transform, which a value makes where the material has none. */
	private recordUvSlot(slot: number, values: UvTransform): void {
		const uv = this.uvValues();
		const at = slot * UV_VALUES_LENGTH;
		const { offset, repeat, rotation = 0 } = values;
		uv[at] = offset ? offset[0] : 0;
		uv[at + 1] = offset ? offset[1] : 0;
		uv[at + 2] = repeat ? repeat[0] : 1;
		uv[at + 3] = repeat ? repeat[1] : 1;
		uv[at + 4] = rotation;
	}

	/** Each map's transform, which a value makes where the material has none. */
	private uvValues(): number[] {
		let uv = this.uv;
		if (uv === undefined) {
			uv = new Array<number>(MAP_SLOT_COUNT * UV_VALUES_LENGTH);
			for (let k = 0; k < MAP_SLOT_COUNT; k++) {
				const at = k * UV_VALUES_LENGTH;
				uv[at] = 0;
				uv[at + 1] = 0;
				uv[at + 2] = 1;
				uv[at + 3] = 1;
				uv[at + 4] = 0;
			}
			this.uv = uv;
		}
		return uv;
	}

	/**
	 * Destroys the material. Objects and instance batches that still use it draw nothing until
	 * `setMaterial` gives them another material. Its place in the engine's table of materials goes
	 * to the next material at once when nothing uses it, and otherwise when the last object, batch,
	 * level or override that uses it lets it go. When the last material of a custom material's
	 * WGSL goes, the engine frees that WGSL's pipelines. The material's textures stay, so destroy
	 * them apart. Later calls on the material, and calls that pass it, throw E1101.
	 */
	destroy(): void {
		const { core } = this;
		const call = `${this.call.replace(/\.set$/, '')}.destroy`;
		core.check(core.glue.destroyMaterial(this.id), call, undefined, true);
		this.liveId = 0;
		this.maker?.forget(this);
		this.noteLighting();
	}

	/**
	 * @internal Frees the material as a scene swap does: the setup that made it is gone, so later
	 * calls throw E1101 that names the swap. A material that a sketch itself destroyed keeps the
	 * message of `destroy`.
	 */
	destroyForSwap(): void {
		this.freedBySwap = true;
		this.destroy();
	}
}

/** A custom material, whose `set` changes its uniforms too, and `setMaps` its textures. */
class ShaderMaterial extends Material<ShaderValues, TextureChanges<CompiledWgsl>> {
	/** The name of `setMaps` in its errors. */
	private readonly mapsCall: string;
	/** The engine core's handle of the texture in each slot, or 0 for none. */
	private readonly handles: number[];

	constructor(
		id: number,
		core: CoreMemory,
		call: string,
		/** The uniforms that the material's WGSL declares, by name. */
		private readonly uniforms: ReadonlyMap<string, CompiledUniform>,
		shading: number,
		/** The textures that the material's WGSL declares, in the order of their slots. */
		private readonly declared: CompiledMaterial['textures'],
		maker?: Materials,
	) {
		super(id, core, call, shading, undefined, maker);
		this.mapsCall = `${call.replace(/\.set$/, '')}.setMaps`;
		this.handles = declared.map(() => 0);
	}

	/** Gives the declared texture `slot` a texture, or none, and does nothing where it has it. */
	private putTexture(slot: number, texture: Texture | null, call: string): void {
		const { core, id, handles } = this;
		const handle = texture?.handle ?? 0;
		if (handles[slot] === handle) return;
		if (texture?.depth === 1 && this.declared[slot]?.array) texture.readAsArray(call);
		core.checkGrowth(core.glue.setMaterialMap(id, slot, handle, 0), call, undefined, true);
		handles[slot] = handle;
	}

	/** @internal Gives the material the textures that it is created with, which are checked. */
	startTextures(given: Readonly<Record<string, Texture | undefined>>, call: string): void {
		this.declared.forEach(({ name }, slot) => {
			this.putTexture(slot, given[name] ?? null, call);
		});
	}

	/**
	 * Changes the textures that it gets, by the names that the WGSL declares, and keeps the others.
	 * It checks every texture before it changes any. A call that changes nothing allocates nothing
	 * and sends nothing to the engine core.
	 */
	override setMaps(changes: TextureChanges<CompiledWgsl>): void {
		const { declared, core, mapsCall } = this;
		// The getter throws E1101 for a destroyed material, also where the call names no texture.
		void this.id;
		checkTextures(declared, changes, core, mapsCall, true);
		for (let slot = 0; slot < declared.length; slot++) {
			const texture = changes[(declared[slot] as DeclaredTexture).name];
			if (texture !== undefined) this.putTexture(slot, texture, mapsCall);
		}
	}

	/**
	 * Changes the standard values and the uniforms that it gets, and keeps the others. It checks
	 * every value before it changes any. It allocates nothing, so a sketch can change a uniform in
	 * every frame.
	 */
	override set(options: ShaderValues): void {
		const { uniforms, call } = this;
		// A boolean is a standard value, or a wrong one that the check below refuses.
		const values = options as Readonly<Record<string, UniformValue | undefined>>;
		checkUniforms(uniforms, values, call);
		super.set(options);
		writeUniforms(this.core, this.id, uniforms, values, call);
	}

	/**
	 * @internal Sends the number that `setUniform` wrote into the core's call values to the uniform
	 * `name`, or to the standard value of that name. A number for a `vec3f` is a hex color. Throws
	 * E1216 for a number that the uniform does not take.
	 */
	override sendNumber(name: string): void {
		const uniform = this.uniforms.get(name);
		if (!uniform) {
			super.sendNumber(name);
			return;
		}
		const { core, oneCall } = this;
		const numbers = core.callValues();
		if (uniform.type === 'vec3f') writeHexColor(numbers, numbers[0] as number, oneCall);
		else if (!(UNIFORM_FLOATS[uniform.type] === 1 && numbersFit(uniform.type, numbers, 1)))
			checkUniform(uniform, numbers[0] as number, oneCall);
		sendUniform(core, this.id, uniform, oneCall);
	}

	/**
	 * @internal Writes a value of `setUniform` that is not a number to the uniform `name`, or to the
	 * standard value of that name: an array, or a color for a `vec3f`. Throws E1216 for a value
	 * that the uniform does not take.
	 */
	override writeValue(name: string, value: unknown): void {
		const uniform = this.uniforms.get(name);
		if (!uniform) {
			super.writeValue(name, value);
			return;
		}
		const { core, oneCall } = this;
		if (!readUniform(core.callValues(), uniform, value as UniformValue, oneCall))
			checkUniform(uniform, value as UniformValue, oneCall);
		sendUniform(core, this.id, uniform, oneCall);
	}
}

/** The material features whose surfaces mix their light with the light behind them. */
const BLENDS_LIGHT =
	MATERIAL_FEATURE_BLEND | MATERIAL_FEATURE_TRANSMISSION | MATERIAL_FEATURE_DECAL;

/**
 * Material factories. The standard material follows glTF's metallic-roughness model and shades
 * with a GGX highlight and diffuse light that turns flat and dry as the roughness rises. The unlit
 * material shows its color whatever the lights. The shadow-catcher material shows only the main
 * directional light's shadows.
 *
 * @category api/materials
 */

export class Materials {
	/** The materials that this made and that a destroy has not freed. */
	private readonly made = new Set<Material>();
	/** The live materials with a scatter radius, whose light the subsurface blur spreads. */
	private readonly scattering = new Set<Material>();
	/** The live materials that blend, let light through or are a decal's. */
	private readonly blending = new Set<Material>();
	/**
	 * @internal True while the scene's lighting check runs, which reads the rows of the materials
	 * that changed since its last run.
	 */
	lightingWatched = false;
	/** @internal The materials whose values or maps changed since the lighting check last ran. */
	readonly lightingStale: Material[] = [];

	/** @internal */
	constructor(
		private readonly core: CoreMemory,
		/** The templates of compiled WGSL, which send each custom material's shader once. */
		private readonly templates = new ShaderTemplates(),
		/** @internal Asks the thread that draws for the shader files of features early. */
		readonly shaders: ShaderPreloads = new ShaderPreloads(),
	) {}

	/** @internal The templates of compiled WGSL, which each shader a page writes goes to once. */
	get shaderTemplates(): ShaderTemplates {
		return this.templates;
	}

	/** @internal True while a live material has a scatter radius, so the subsurface blur draws it. */
	get scatters(): boolean {
		return this.scattering.size > 0;
	}

	/**
	 * @internal True while a live material blends, lets light through or is a decal's: each mixes
	 * its light with the light behind it, which only HDR color holds untouched.
	 */
	get blends(): boolean {
		return this.blending.size > 0;
	}

	/** @internal Forgets a material that `destroy` freed. */
	forget(material: Material): void {
		this.made.delete(material);
		this.scattering.delete(material);
		this.blending.delete(material);
	}

	/**
	 * @internal Frees every live material, as a scene swap does before the next setup builds its
	 * scene. A setup that kept one of them learns to make its own when it uses it.
	 */
	destroyAllForSwap(): void {
		for (const material of [...this.made]) if (material.live) material.destroyForSwap();
		this.made.clear();
		this.scattering.clear();
		this.blending.clear();
	}

	/**
	 * @internal Creates a material that shades as the engine core's shading code says, with the
	 * features and values of `options`.
	 */
	create<Values extends MaterialOptions>(
		shading: number,
		options: StandardOptions & UnlitOptions,
		call: string,
		features = 0,
	): Material<Values> {
		const layered = hasLayers(options);
		const made = this.createId(shading, options, call, layered, features);
		const { id, owners, wholeOnly, facesBoth } = made;
		const material = new Material<Values>(
			id,
			this.core,
			`${call}.set`,
			shading,
			owners,
			this,
			(made.features & MATERIAL_FEATURE_DECAL) !== 0,
		);
		this.made.add(material);
		if (made.features & MATERIAL_FEATURE_SUBSURFACE) this.scattering.add(material);
		if (made.features & BLENDS_LIGHT) this.blending.add(material);
		material.givenName = nameOf(options, call);
		material.bakeScale = made.bakeScale;
		material.lightMapIntensity[0] = made.lightMapIntensity;
		material.lightMapMinRadiance[0] = made.lightMapMinRadiance;
		// Standard materials and decals change their maps in place; the other kinds keep theirs.
		if (shading === SHADING_LIT && (made.features & MATERIAL_FEATURE_SHADOW_CATCHER) === 0)
			material.mapState = new MapState({ ...options }, made.features, layered);
		if (options.surfaceMasks !== undefined) {
			const masks = options.surfaceMasks;
			material.surfaceMaskAmounts = new Float64Array([
				masks.moss ?? SURFACE_MASK_DEFAULTS[0],
				masks.dirt ?? SURFACE_MASK_DEFAULTS[1],
				masks.rust ?? SURFACE_MASK_DEFAULTS[2],
				masks.wear ?? SURFACE_MASK_DEFAULTS[3],
			]);
		}
		material.wholeOnly = wholeOnly;
		material.facesBoth = facesBoth;
		if (DEV) material.recordInspector(options as Values, true);
		if (options.uvTransform !== undefined) material.recordUv(options.uvTransform);
		material.recordMapUv(options.mapUvTransforms);
		if (options.bumpMap || options.displacementMap) material.heights(options);
		return material;
	}

	/**
	 * Creates a material in the engine core, with its standard options and the feature bits
	 * `extra` and its layers, and returns its id. `sway` is the distance from the camera out to
	 * which a custom material's vertex offset moves, in meters, or 0 for every distance.
	 * `extras` holds `SHADING_EXTRA_*` bits, such as the one that draws its blended surfaces in the
	 * camera's one-sample layer.
	 */
	private createId(
		shading: number,
		options: StandardOptions,
		call: string,
		layered = hasLayers(options),
		extra = 0,
		sway = 0,
		extras = 0,
	): {
		id: number;
		owners: SlotOwners;
		wholeOnly: boolean;
		facesBoth: boolean;
		features: number;
		bakeScale: number;
		lightMapIntensity: number;
		lightMapMinRadiance: number;
	} {
		const [r, g, b] = linearColor(options.color ?? '#ffffff', call, mostOf('color', shading));
		const emissive = linearOrNone(options.emissive, call, EMISSIVE, mostOf('emissive', shading));
		const specular = linearOrNone(
			options.specularColor,
			call,
			SPECULAR,
			mostOf('specularColor', shading),
		);
		const decal = (extra & MATERIAL_FEATURE_DECAL) !== 0;
		if (DEV && decal && options.shadowTransmission !== undefined)
			throw new EngineError(
				'E1217',
				`${call}() got shadowTransmission; a decal casts no shadow, so it takes no shadowTransmission.`,
			);
		const attenuation = linearOrNone(options.attenuationColor, call, ATTENUATION);
		const through = linearOrNone(options.diffuseTransmissionColor, call, THROUGH);
		const tint = decal ? undefined : linearOrNone(options.shadowTransmission, call, SHADOW_TINT);
		const scatter = linearOrNone(options.subsurfaceColor, call, SCATTER);
		const sheen = linearOrNone(options.sheenColor, call, SHEEN);
		if (DEV) {
			checkValues(options, call);
			checkFeatures(options, call);
		}
		const masks = options.surfaceMasks;
		if (masks !== undefined && options.aoMap != null)
			throw new EngineError(
				'E1217',
				`${call}() got both aoMap and surfaceMasks; the mask texture's red channel holds the occlusion, so give one texture with both.`,
			);
		const packedMasks = masks === undefined ? undefined : packSurfaceMaskAmounts(masks, call);
		const opacity = options.opacity ?? 1;
		const features =
			(featureBits(options) & ~MATERIAL_FEATURE_COAT_SHEEN) |
			(layered ? MATERIAL_FEATURE_COAT_SHEEN : 0) |
			extra;
		// The shaders that let light through, decals' and those of a clear coat and a sheen,
		// load on first use: the download starts with the material, before any object draws
		// with it.
		if (features & MATERIAL_FEATURE_TRANSMISSION) {
			this.shaders.need('transmission');
			// The frame copies the opaque color for the surfaces that let light through to read.
			this.shaders.need('color_copy');
		} else if (features & MATERIAL_FEATURE_TRANSLUCENCY) this.shaders.need('translucency');
		if (features & MATERIAL_FEATURE_COAT_SHEEN) this.shaders.need('coat_sheen');
		// An opaque object brings the passes that the device and the preset draw over the scene's
		// opaque surfaces, such as occlusion culling and the bounce light.
		if (options.alphaMode !== 'blend') this.shaders.needPasses();
		// So do the builds of the weighted layer.
		if (options.alphaMode === 'blend' && options.blending === 'weighted')
			this.shaders.need('weighted');
		// So do the one-sample layer's steps.
		if (extras & SHADING_EXTRA_SINGLE_LAYER && options.alphaMode === 'blend')
			this.shaders.need('single_layer');
		if (features & MATERIAL_FEATURE_DECAL) this.shaders.need('decals');
		if (bumps(options)) this.shaders.need('bump');
		if (options.displacementMap) this.shaders.needDisplacement(options.parallax === true);
		if (tint && lit(tint)) this.shaders.need('shadow_tint');
		if (options.surfaceMasks && surfaceMaskRulesOn(options.surfaceMasks))
			this.shaders.need('surface_masks');
		needParts(this.shaders, options);
		const { constant = 0, slopeScale = 0 } = options.depthBias ?? {};
		const { core } = this;
		const id = core.checkGrowth(
			core.glue.createMaterial(
				shading,
				features,
				r,
				g,
				b,
				opacity,
				constant,
				slopeScale,
				sway,
				extras,
			),
			call,
		);
		// A light map with a bake's scale writes the intensity's default times the scale.
		const scaled = {
			bakeScale: options.lightMap?.bakeScale ?? 1,
			lightMapIntensity: new Float64Array(1).fill(1),
			lightMapMinRadiance: new Float64Array(1),
		};
		const values = {
			...options,
			color: undefined,
			opacity: undefined,
			lightMapIntensity: options.lightMapIntensity ?? (scaled.bakeScale === 1 ? undefined : 1),
		};
		const colors = [
			undefined,
			emissive,
			specular,
			attenuation,
			through,
			tint,
			scatter,
			sheen,
		] as const;
		writeValues(core, id, call, values, scaled, ...colors);
		// The default fade is centered on the cutoff; a material that asks for three.js's ramp
		// starts at the cutoff instead.
		if (features & MATERIAL_FEATURE_ALPHA_TO_COVERAGE && options.alphaToCoverage !== 'three') {
			core.callValues()[0] = CENTERED_SHIFT;
			sendValue(core, id, MATERIAL_PARAM_ALPHA_COVERAGE_SHIFT, call);
		}
		// A map whose file gives it a transform of its own keeps it over the material's, as three.js
		// gives each texture its own. Only the map that fills a slot may place it.
		const owners = slotOwners(options, features, layered);
		writeMapUvTransforms(core, id, options.mapUvTransforms, owners, call);
		const drawn = drawnMaps(options, features, layered);
		for (let k = 0; k < MAP_OPTIONS.length; k++) {
			const map = drawn[k];
			if (map) putMap(core, id, (MAP_OPTIONS[k] as MapOption)[1], map, call);
		}
		const direction = drawnDirection(options, layered);
		if (direction) putMap(core, id, MAP_SLOT_LIGHT_MAP_DIRECTION, direction, call);
		// The shared surface masks fill the occlusion map slot: its red channel stays the occlusion
		// that the material reads, and green, blue and alpha carry curvature, porosity and lowness.
		if (masks !== undefined) {
			putMap(core, id, MAP_SLOT_OCCLUSION, masks.texture, call);
			core.callValues()[0] = packedMasks ?? 0;
			sendValue(core, id, MATERIAL_PARAM_SURFACE_MASKS, call);
		}
		// Blended surfaces and surfaces that let light through draw their base level alone.
		const wholeOnly = (features & (MATERIAL_FEATURE_BLEND | MATERIAL_FEATURE_TRANSMISSION)) !== 0;
		const facesBoth = (features & MATERIAL_FEATURE_DOUBLE_SIDED) !== 0;
		const lightMapIntensity = scaled.lightMapIntensity[0] as number;
		return {
			id,
			owners,
			wholeOnly,
			facesBoth,
			features,
			bakeScale: scaled.bakeScale,
			lightMapIntensity,
			lightMapMinRadiance: scaled.lightMapMinRadiance[0] as number,
		};
	}

	/**
	 * A lit material with glTF's metallic-roughness model.
	 */
	standard(options: StandardOptions = {}): Material<StandardValues> {
		return this.create<StandardValues>(SHADING_LIT, options, 'materials.standard');
	}

	/**
	 * A decal's material: the standard material, projected onto every opaque surface inside the
	 * box of each object that it draws. Give it to a mesh of `geometry.box()`: the object's
	 * position, rotation and scale place the box, and the material's maps stretch over the box's x
	 * and y sides, seen along its z axis. With the default `mode` of `'replace'`, the surfaces
	 * inside take its color, roughness, metalness, normal map and emissive light, lit by the
	 * scene's lights, and blend with them as far as its alpha says. With `mode` `'multiply'`,
	 * `'gloss'` or `'stain'`, the decal changes the surface under it instead, keeping the
	 * surface's own texture: see {@link DecalMode}. A decal draws after the opaque objects, and
	 * marks no blended surface. It casts no shadow, so it takes no `shadowTransmission` color.
	 */
	decal(options: DecalOptions = {}): Material<DecalValues> {
		const mode = options.mode ?? 'replace';
		if (DEV && !Object.hasOwn(DECAL_MODES, mode))
			throw new EngineError(
				'E1217',
				`materials.decal() got the mode ${JSON.stringify(mode)}; it takes 'replace', 'multiply', 'gloss' or 'stain'.`,
			);
		const material = this.create<DecalValues>(
			SHADING_LIT,
			{ ...options, hexTiling: undefined },
			'materials.decal',
			MATERIAL_FEATURE_DECAL,
		);
		// The mode picks the decal's pipelines, so it is set once at creation and takes the row's
		// float that a decal never uses.
		const value = DECAL_MODES[mode as DecalMode] ?? DECAL_MODES.replace;
		if (value !== DECAL_MODES.replace) {
			this.core.callValues()[0] = value;
			sendValue(this.core, material.id, MATERIAL_PARAM_DECAL_MODE, 'materials.decal');
		}
		return material;
	}

	/**
	 * A material that ignores lights and shows its color unlit. The exposure and the tone mapping
	 * still apply to it.
	 */
	unlit(options: UnlitOptions = {}): Material<UnlitValues> {
		const shading = options.map ? SHADING_UNLIT_MAP : SHADING_UNLIT;
		return this.create<UnlitValues>(shading, options, 'materials.unlit');
	}

	/**
	 * A material that draws only the shadows that fall on it: its `color` where the main
	 * directional light's shadow falls, and nothing where the light reaches it, at `opacity`. The
	 * mesh must receive shadows (`setReceiveShadows(true)`). Every shadow that falls on the surface
	 * comes from the main directional light; point and spot lights cast none onto it. The default
	 * color is black. The material blends, so it draws in the transparent pass after the opaque
	 * objects, and the scene's fog leaves it alone. It takes no texture maps.
	 */
	shadowCatcher(options: ShadowCatcherOptions = {}): Material<ShadowCatcherValues> {
		this.core.useLighting('shadow_catcher', 'materials.shadowCatcher');
		return this.create<ShadowCatcherValues>(
			SHADING_LIT,
			{ ...options, color: options.color ?? '#000000', alphaMode: 'blend' },
			'materials.shadowCatcher',
			MATERIAL_FEATURE_SHADOW_CATCHER,
		);
	}

	/**
	 * A custom material: the standard material with a surface function in WGSL, which changes how
	 * each pixel of the surface looks before the engine lights it, or a full shader of your own. It
	 * takes every option of `materials.standard` but the texture maps, the first values of the
	 * uniforms that its WGSL declares, and the textures that its WGSL samples, a texture of
	 * several layers among them for a declaration of a texture array. `set` changes the
	 * standard values and the uniforms, and `setMaps` the textures. Meshes need texture coordinates
	 * to draw with a surface function, and the attributes that a full shader reads. Throws E1215 for WGSL that the null3D
	 * Vite plugin did not compile, and for a whole shader whose `@vertex` entry point takes no
	 * `InstanceIn`. Throws E1216 for a uniform or a texture that the WGSL does not declare, for a
	 * value of the wrong kind, and for a uniform named as a standard value, such as `color`. Throws
	 * E1101 for a destroyed texture. A development build throws E1103 for a texture of another
	 * engine. It also throws E1217 for the `hash` alpha mode and for `alphaToCoverage` where the
	 * WGSL never sets or reads the surface's `alpha`: only WGSL that does has the builds that cut
	 * the material's shape, and its shadow caster and motion build test that alpha. It also throws
	 * E1217 for `transmission` where the WGSL never sets the surface's `transmission`, and for
	 * `diffuseTransmission` where it never names the surface's `diffuseTransmission` or
	 * `diffuseTransmissionColor`: only WGSL that does has the builds that let light through. It
	 * also throws E1217 for `hexTiling`, which reads the standard material's maps; custom materials
	 * take no standard maps. When
	 * TypeScript can see the WGSL, a wrong name or a value of the wrong kind also fails the type
	 * check.
	 */
	shader<const Wgsl extends string | CompiledWgsl>(
		options: ShaderOptions<Wgsl>,
	): CustomMaterial<Wgsl> {
		const call = 'materials.shader';
		if (DEV && options.blending === 'weighted')
			throw new EngineError(
				'E1217',
				`${call}() got the 'weighted' blending, which custom materials do not take. Give it the 'normal' blending, which draws back to front.`,
			);
		const compiled = this.compiledMaterial(options.wgsl, call);
		const sceneDepth = compiled.sceneDepth === true;
		// A custom material cuts its own shape only where its WGSL sets or reads the surface's
		// alpha: only that WGSL has the builds of alpha to coverage, the alpha hash and the masked
		// shadow, and the other materials keep their builds as few as before.
		const alpha = compiled.alpha === true;
		if (
			DEV &&
			!alpha &&
			(options.alphaMode === 'hash' ||
				options.alphaToCoverage === true ||
				options.alphaToCoverage === 'centered' ||
				options.alphaToCoverage === 'three')
		)
			throw new EngineError(
				'E1217',
				`${call}() got ${
					options.alphaMode === 'hash' ? "the alpha mode 'hash'" : 'alphaToCoverage'
				}, but its WGSL never sets or reads the surface's alpha, so it has no builds that cut its shape. Set the alpha in fn surface, such as s.alpha = texel.a, and keep the mask.`,
			);
		// A caster tests the coverage under a mask, so a shader that declares coverage takes the mask
		// mode, or the blend mode with the cutoff that its caster still tests. A bare blend would
		// leave the caster no cutoff, so it stays refused.
		const coverageCaster = options.alphaMode === 'blend' && options.alphaCutoff !== undefined;
		if (
			DEV &&
			compiled.functions.includes('coverage') &&
			options.alphaMode !== 'mask' &&
			!coverageCaster
		)
			throw new EngineError(
				'E1217',
				`${call}() declared fn coverage but got ${options.alphaMode === undefined ? 'no alpha mode' : `the alpha mode '${options.alphaMode}'`}; its caster tests that coverage under a mask, so give it alphaMode: 'mask' and its alphaCutoff, or the 'blend' mode with the cutoff its caster tests.`,
			);
		if (DEV)
			checkSceneInputs(options.sceneInputs ?? [], sceneDepth, compiled.textures.length, call);
		if (DEV && options.transmission !== undefined && !lets(compiled))
			throw new EngineError(
				'E1217',
				`${call}() got transmission, but its WGSL never sets the surface's transmission, so it has no builds that let light through. Set it in fn surface, such as s.transmission = 1.0.`,
			);
		if (DEV && options.subsurfaceRadius !== undefined)
			throw new EngineError(
				'E1217',
				`${call}() got subsurfaceRadius; custom materials draw no subsurface light. Give it to materials.standard.`,
			);
		if (DEV && (options as StandardValues).hexTiling !== undefined)
			throw new EngineError(
				'E1217',
				`${call}() got hexTiling; custom materials take no standard maps. Give it to materials.standard.`,
			);
		const translucent = builds(compiled, PERMUTATION_TRANSLUCENCY);
		if (DEV && options.diffuseTransmission !== undefined && !translucent)
			throw new EngineError(
				'E1217',
				`${call}() got diffuseTransmission, but its WGSL never names the surface's diffuseTransmission, so it has no builds that let light through to its other side. Set it in fn surface, such as s.diffuseTransmission = 0.5.`,
			);
		const layered = builds(compiled, PERMUTATION_COAT_SHEEN);
		if (DEV && !layered && hasLayers(options))
			throw new EngineError(
				'E1217',
				`${call}() got a clear coat, a sheen or iridescence, but its WGSL never names the surface's layers, so it has no builds that light them. Set them in fn surface, such as s.clearcoat = 1.0 or s.sheenColor = vec3f(1.0).`,
			);
		if (DEV && options.swayDistance !== undefined)
			checkNumber(call, 'swayDistance', options.swayDistance, 0, F32_LIMIT);
		const uniforms = new Map(compiled.uniforms.map((u) => [u.name, u]));
		for (const name of uniforms.keys())
			if (STANDARD_VALUES.has(name))
				throw new EngineError(
					'E1216',
					`${call}() got WGSL whose uniform ${name} has the name of a standard value. Rename the field of struct Uniforms.`,
				);
		const uniformValues = options.uniforms ?? {};
		checkUniforms(uniforms, uniformValues, call);
		const declared = compiled.textures;
		const textures: Readonly<Record<string, Texture | undefined>> = options.textures ?? {};
		checkTextures(declared, textures, this.core, call, false);
		const shading =
			this.templateOf(compiled) |
			(compiled.attributes << SHADING_CUSTOM_ATTRIBUTE_SHIFT) |
			(compiled.baseColor ? SHADING_CUSTOM_BASE_COLOR : 0) |
			(declared.length << SHADING_CUSTOM_TEXTURE_SHIFT) |
			(lets(compiled) ? SHADING_CUSTOM_TRANSMISSION : 0) |
			(builds(compiled, PERMUTATION_ROW_VALUES) ? SHADING_CUSTOM_ROW_VALUES : 0) |
			(builds(compiled, PERMUTATION_CASTER) ? SHADING_CUSTOM_CASTER : 0) |
			(compiled.objectIds ? SHADING_CUSTOM_OBJECT_IDS : 0) |
			(compiled.shapesDepth && options.discards !== false ? SHADING_CUSTOM_SHAPES_DEPTH : 0);
		// A production build draws such a material without the light through it, as it has no
		// builds for it.
		const diffuseTransmission = translucent ? options.diffuseTransmission : undefined;
		const {
			id,
			wholeOnly,
			facesBoth,
			bakeScale,
			lightMapIntensity,
			lightMapMinRadiance,
			features,
		} = this.createId(
			shading,
			{
				...options,
				// A production build draws such a material at its cutoff, as it has no builds of the
				// hash or of alpha to coverage.
				alphaMode: !alpha && options.alphaMode === 'hash' ? 'mask' : options.alphaMode,
				alphaToCoverage: alpha ? (options.alphaToCoverage ?? 'centered') : false,
				diffuseTransmission,
				subsurfaceRadius: undefined,
				hexTiling: undefined,
			},
			call,
			layered,
			(sceneDepth ? MATERIAL_FEATURE_SCENE_DEPTH : 0) |
				(builds(compiled, PERMUTATION_MOTION) ? MATERIAL_FEATURE_MOVING_VERTICES : 0) |
				(alpha || compiled.functions.includes('coverage') ? MATERIAL_FEATURE_CASTER_COVERAGE : 0) |
				(options.castsStill ? MATERIAL_FEATURE_STILL_CASTER : 0),
			options.swayDistance ?? 0,
			((options as InternalShaderOptions).singleLayer ? SHADING_EXTRA_SINGLE_LAYER : 0) |
				(compiled.functions.includes('unlit') ? SHADING_EXTRA_UNLIT : 0) |
				(compiled.readsTime === false ? SHADING_EXTRA_TIMELESS : 0),
		);
		// The copy of the opaque depth draws with the particle depth shaders, so the file loads
		// with the material, before its first frame.
		if (sceneDepth) this.shaders.need('particles');
		const material = new ShaderMaterial(
			id,
			this.core,
			`${call}.set`,
			uniforms,
			shading,
			declared,
			this,
		);
		this.made.add(material);
		if (features & BLENDS_LIGHT || lets(compiled)) this.blending.add(material);
		material.givenName = nameOf(options, call);
		if (DEV) noteListsRead(material, compiled.attributes);
		material.shapesVertices = compiled.functions.includes('vertexOffset');
		material.wholeOnly = wholeOnly || lets(compiled);
		material.facesBoth = facesBoth;
		material.bakeScale = bakeScale;
		material.lightMapIntensity[0] = lightMapIntensity;
		material.lightMapMinRadiance[0] = lightMapMinRadiance;
		if (options.uvTransform !== undefined) material.recordUv(options.uvTransform);
		writeUniforms(this.core, id, uniforms, uniformValues, call);
		material.startTextures(textures, call);
		return material;
	}

	/**
	 * A custom material's compiled WGSL, or throws E1215 for WGSL that the plugin did not compile
	 * and for a whole shader.
	 */
	private compiledMaterial(wgsl: string | CompiledWgsl, call: string): CompiledMaterial {
		if (typeof wgsl !== 'object' || wgsl?.kind !== 'material') {
			throw new EngineError(
				'E1215',
				typeof wgsl === 'object' && wgsl?.kind === 'shader'
					? `${call}() got a whole shader whose @vertex entry point takes no InstanceIn. A full shader of a custom material finds each instance with InstanceIn and find_instance from null3d::mesh.`
					: `${call}() got WGSL as ${typeof wgsl === 'string' ? 'text' : String(wgsl)}, which the null3D Vite plugin did not compile.`,
			);
		}
		return wgsl as CompiledMaterial;
	}

	/**
	 * The template of a custom material's WGSL, which goes to the thread that draws once. WGSL of
	 * the same content shares one template. On the dev server, a template takes the newest WGSL
	 * under its hot update key.
	 */
	private templateOf(compiled: CompiledMaterial): number {
		return this.templates.of(compiled, () => [customShader(compiled)], loaderOf(compiled));
	}

	/**
	 * @internal Swaps the shader of every custom material made from WGSL under the keys of hot
	 * updates. The plugin sends an update only when the new WGSL keeps the material's uniforms,
	 * textures and vertex inputs, so the materials keep their values.
	 */
	updateShaders(updates: readonly WgslUpdate[]): void {
		if (!DEV) return;
		for (const { key, shader } of updates) {
			if (shader.kind !== 'material') continue;
			const compiled = shader as CompiledMaterial;
			this.templates.update(key, [customShader(compiled)], loaderOf(compiled));
		}
	}
}

/**
 * A material that shows a mesh's first texture coordinates as colors: u in red and v in green,
 * with no color encoding. Only meshes with texture coordinates draw with it. The engine's own
 * tests use it to check vertex formats.
 */
export function texCoordsMaterial(materials: Materials): Material {
	return materials.create(SHADING_TEXCOORDS, {}, 'texCoordsMaterial');
}
