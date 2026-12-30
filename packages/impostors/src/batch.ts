// The impostor cards: one quad per card, drawn by the package's own material. Each quad faces the
// screen, and the material blends the three atlas views nearest the direction from the card toward
// the eye and lights the blend with the normal that the bake stored. So a scene whose sun moves
// relights its cards as it relights its meshes, and no card data changes as the camera moves: the
// shader reads the eye from the frame's camera.

import type {
	ColorInput,
	EngineCapabilities,
	InstanceBatch,
	Materials,
	MeshArrays,
	MeshGeometry,
	Scene,
	Texture,
} from '@null3d/engine';
import type { ImpostorLeafLight } from './bake';
import cardsShader from './cards.wgsl';
import cardsFlatShader from './cards-flat.wgsl';
import { heightFit, type OctahedralAtlas } from './octahedral';

/**
 * What `createImpostors` needs of the sketch: the scene, and the factories it draws with.
 *
 * @category api/impostors
 */
export interface ImpostorContext {
	/** The scene that the cards join, and that the material reads the frame's camera from. */
	readonly scene: Scene;
	/** The sketch's materials factory, which makes the card material. */
	readonly materials: Materials;
	/** The sketch's geometry factory, which makes the quad that every card draws. */
	readonly geometry: { fromArrays(arrays: MeshArrays): MeshGeometry };
	/**
	 * The engine, whose capabilities say whether the GPU can read a texture in a vertex shader.
	 * Where it cannot, cards draw without the relief that shapes their corners by the atlas's
	 * stored depth: the Adreno WebGPU driver loses the device compiling a vertex stage that
	 * reads a texture. Every sketch context has the engine.
	 */
	readonly engine: { readonly capabilities: Pick<EngineCapabilities, 'vertexTextures'> };
}

/**
 * Options of `createImpostors`: the atlases, the cards and their look.
 *
 * @category api/impostors
 */
export interface ImpostorOptions {
	/**
	 * The color of every view, in sRGB: one cell per view, in the cells of `atlas`. Its alpha holds
	 * the part of the normal toward the viewer, from -1 at 0 to 1. Give both atlases mipmaps. Without
	 * them, a far card reads single texels, and leaves that catch the sun sparkle.
	 */
	readonly color: Texture;
	/**
	 * The surface of every view, in the same cells as `color`: red and green hold the parts of the
	 * normal across and up the picture, from -1 at 0 to 1, blue its depth from the view's front to
	 * its back, and alpha how far the texel lies from the view's outline: one half on it, more inside
	 * and less outside. `bakeImpostorAtlas` writes one.
	 */
	readonly surface: Texture;
	/** The cells of the atlases: the frames across and down. */
	readonly atlas: OctahedralAtlas;
	/**
	 * The cards: three numbers each, x, y and z, in world units. Each stands on its position, like
	 * a tree on the ground. Their count is the batch's size.
	 */
	readonly positions: ArrayLike<number>;
	/**
	 * The turn of each card about the world's up, in radians, one number a card. A bake draws each
	 * view in the tree's local frame, so a turned copy picks the views its turned mesh would show
	 * and lights from the normal that the turn gives it. The default turns every card by 0.
	 */
	readonly turn?: ArrayLike<number>;
	/**
	 * The width and height of every card, in world units. One number makes a square card. The
	 * default is the atlas's cells, one unit each, which suits a bake at one unit per cell.
	 */
	readonly size?: number | readonly [number, number];
	/** A color that multiplies every card's view. */
	readonly tint?: ColorInput;
	/** The roughness that the cards light with, as the standard material's. */
	readonly roughness?: number;
	/**
	 * The light that the object's leaves let through: the bake's `leafLight`. The default is none. With
	 * `receiveShadows`, only the crown's side toward the sun passes the sun's light on. Without it, the
	 * whole crown does, as an object that receives no shadows.
	 */
	readonly leafLight?: ImpostorLeafLight;
	/** The metalness that the cards light with, as the standard material's. */
	readonly metalness?: number;
	/** How the cards use their alpha: `mask` by default, since a bake cuts its object out. */
	readonly alphaMode?: 'opaque' | 'blend' | 'mask';
	/**
	 * How many times taller a view's picture is than a card's height: the bake's `room`. The default,
	 * 1, is a picture that fills its card.
	 */
	readonly room?: number;
	/**
	 * The outline value under which a masked card draws nothing. The default, 0.5, is the outline, and
	 * a lower one widens the card's shape.
	 */
	readonly alphaCutoff?: number;
	/** The layers every card is on, as a 32-bit mask. The default, 1, is layer 0. */
	readonly layers?: number;
	/**
	 * The object's depth along a view on a card of `size`, in world units: the distance that the
	 * surface atlas's stored depth spans. A card that receives shadows reads them where that depth
	 * puts the surface that it shows, rather than on its own plane, so its own cast does not fall
	 * on it. A card that `batch.scales` makes taller or shorter than `size` scales its depth with
	 * its height. Pass the bake's `depth` with the bake's `size`. The default is the card's width,
	 * for a painted picture with no stored depth.
	 */
	readonly depth?: number;
	/**
	 * The middle of the object's bounds in its own frame, which every view's picture is centred on:
	 * the bake's `offset`. The card moves its picture by that offset, turned about the world's up
	 * by the card's turn and scaled with the card, so a crown that leans off its trunk or reaches
	 * below the origin stands where its mesh does. Pass the bake's `offset` with the bake's `size`.
	 * The default centres the picture halfway up the card, where a picture painted to fill its card
	 * stands.
	 */
	readonly offset?: readonly [number, number, number];
	/**
	 * True makes the cards cast the sun's shadow, cut to the crown's shape that the bake stored. A
	 * card batch that only casts draws on a layer that the light sees and no camera does, so it
	 * costs nothing in the camera's view. The default is false.
	 */
	readonly castShadows?: boolean;
	/** True makes the shadows of other objects fall on the cards. The default is false. */
	readonly receiveShadows?: boolean;
	/**
	 * True keeps the cards' casters in place while the sun stands still, so a far shadow cascade
	 * stays cached. The default is true, which suits a card that turns to the eye of each pass. A
	 * scene that turns a card whose batch casts from frame to frame moves its caster while the light
	 * stands still, and the far cascades then keep a stale shadow: pass false for such a scene.
	 */
	readonly castsStill?: boolean;
}

/**
 * A batch of impostor cards, which `createImpostors` makes. The cards need no per-frame work: the
 * material reads the eye from the frame's camera and picks each card's views itself. Write the
 * cards' positions, sizes, turns or colors through `batch`, then call `markDirty` for those cards.
 *
 * @category api/impostors
 */
export class ImpostorBatch {
	/** @internal */
	constructor(
		/** The instance batch whose rows are the cards. */
		readonly batch: InstanceBatch,
		/** Writes the number of views that the material draws each card from into its uniforms. */
		private readonly writeViews: (views: 1 | 3) => void,
		/** Frees what only this batch's cards draw with: their quad and their material. */
		private readonly free: () => void,
	) {}

	/** The number of cards. */
	get count(): number {
		return this.batch.count;
	}

	/**
	 * Sets how many atlas views a card draws: the three nearest it, which blend so no seam shows as
	 * the eye turns, or its nearest view alone, which is cheaper and hops from view to view. The
	 * default is three.
	 */
	setViews(views: 1 | 3): void {
		if (views !== 1 && views !== 3)
			throw new RangeError(`setViews() got ${views}; it takes 1 or 3 views.`);
		this.writeViews(views);
	}

	/**
	 * Marks `count` cards from `start` as changed, after you write their positions, sizes or colors
	 * through `batch`. The default marks every card.
	 */
	markDirty(start = 0, count = this.batch.count - start): void {
		this.batch.markDirty(start, count);
	}

	/**
	 * Removes the cards and frees their rows, their quad and their material. The atlases stay, since
	 * other cards can draw with them. The cards are not valid after this.
	 */
	destroy(): void {
		this.batch.destroy();
		this.free();
	}
}

/**
 * The corners along each side of a near card. The shader moves each one to the crown's stored
 * depth, and more corners than this bring the crowns' cuts no closer to their meshes'.
 */
const RELIEF_CORNERS = 9;

/**
 * The height in pixels under which a card draws as one flat quad, at a level threshold of one
 * pixel. The crown's depth moves its cuts with its neighbors by little there.
 */
const FLAT_BELOW_PIXELS = 40;

/**
 * A card's sheet: one unit square standing on its bottom edge, facing +z, with `corners` corners
 * along each side and its texture coordinates from (0, 0) at the bottom left to (1, 1) at the top
 * right. The engine plans no levels for it, since the shader turns and shapes it.
 */
function sheet(corners: number): MeshArrays {
	const steps = corners - 1;
	const positions = new Float32Array(corners * corners * 3);
	const normals = new Float32Array(corners * corners * 3);
	const uvs = new Float32Array(corners * corners * 2);
	const indices = new Uint16Array(steps * steps * 6);
	for (let row = 0; row < corners; row++)
		for (let column = 0; column < corners; column++) {
			const at = row * corners + column;
			const u = column / steps;
			const v = row / steps;
			positions.set([u - 0.5, v, 0], at * 3);
			normals[at * 3 + 2] = 1;
			uvs.set([u, v], at * 2);
			if (column < steps && row < steps)
				indices.set(
					[at, at + 1, at + corners + 1, at, at + corners + 1, at + corners],
					(row * steps + column) * 6,
				);
		}
	return { positions, normals, uvs, indices, levels: false };
}

/**
 * Makes a batch of impostor cards: one card per position, drawn from the three atlas views nearest
 * the direction from the card toward the eye, and lit by the scene's lights. The cards need no
 * `update` call: the material reads the eye from the frame's camera.
 *
 * A card's turn, in `turn`, turns its views and its light by the same angle about the world's up,
 * so a turned tree hands
 * over to a card whose crown matches it. A batch that casts the sun's shadow cuts that shadow to
 * the crown's shape, and a batch that receives shadows reads them at the surface that it shows.
 *
 * @category api/impostors
 */
export function createImpostors(ctx: ImpostorContext, options: ImpostorOptions): ImpostorBatch {
	const { atlas, positions } = options;
	if (!(Number.isInteger(atlas.columns) && atlas.columns >= 1))
		throw new RangeError(
			`createImpostors() got ${atlas.columns} columns, not a whole number from 1.`,
		);
	if (!(Number.isInteger(atlas.rows) && atlas.rows >= 1))
		throw new RangeError(`createImpostors() got ${atlas.rows} rows, not a whole number from 1.`);
	if (positions.length % 3 !== 0)
		throw new RangeError(
			`createImpostors() got ${positions.length} positions, not three numbers per card.`,
		);
	const count = positions.length / 3;
	if (count === 0)
		throw new RangeError('createImpostors() got no positions. Give at least one card.');
	if (options.turn !== undefined && options.turn.length !== count)
		throw new RangeError(
			`createImpostors() got ${options.turn.length} turns for ${count} cards. Give one turn a card.`,
		);
	const [width, height] =
		typeof options.size === 'number'
			? [options.size, options.size]
			: (options.size ?? [atlas.columns, atlas.rows]);
	// The stored depth's span on a card one unit tall, which the shader scales by each card's height.
	const depth = (options.depth ?? width) / height;
	const room = options.room ?? 1;
	// The picture's middle in the object's frame, as a share of the card's width and height, which
	// the shader turns by each card's turn and scales with the card.
	// The shares that the shader fits the views' heights with. A painted picture says nothing about
	// its object, so its views keep their own heights.
	const fit = options.room === undefined ? [0, 0] : heightFit(width / (room * height));
	const offset = options.offset ?? [0, 0.5 * height, 0];
	// Adreno's WebGPU driver loses the device compiling a vertex stage that reads a texture, so
	// where the engine reports that limit the cards draw without the relief that moves a corner to
	// the atlas's stored depth. Other GPUs keep the relief.
	const readsTexturesInVertex = ctx.engine.capabilities.vertexTextures;
	const material = ctx.materials.shader({
		wgsl: readsTexturesInVertex ? cardsShader : cardsFlatShader,
		textures: { impostorColor: options.color, impostorSurface: options.surface },
		uniforms: {
			cells: [atlas.columns, atlas.rows, 0, depth],
			// The card's picture: how much taller it is than the object's top, the two shares that
			// fit the views' heights, and 1 for a card that blends over the scene.
			picture: [room, fit[0] as number, fit[1] as number, options.alphaMode === 'blend' ? 1 : 0],
			offset: [offset[0] / width, offset[1] / height, offset[2] / width, 0],
			leafMask: [...(options.leafLight?.mask ?? [0, 0, 0]), 0],
		},
		// Only a card whose leaves let light through draws with the builds that light its back.
		...(options.leafLight && {
			diffuseTransmission: options.leafLight.share,
			diffuseTransmissionColor: options.leafLight.color,
		}),
		alphaMode: options.alphaMode ?? 'mask',
		// A far card reads several texels a pixel, so its alpha changes within each pixel. A fade
		// centered on the cutoff keeps the cover that the cut gives the card near, where a fade
		// from the cutoff up thins the card as it shrinks.
		alphaToCoverage: 'centered',
		// A card is one flat quad, so a caster must draw it from either side: the shadow pass
		// culls front faces of single-sided geometry and would drop the card whole.
		doubleSided: true,
		...(options.alphaCutoff !== undefined && { alphaCutoff: options.alphaCutoff }),
		...(options.tint !== undefined && { color: options.tint }),
		...(options.roughness !== undefined && { roughness: options.roughness }),
		...(options.metalness !== undefined && { metalness: options.metalness }),
		// A card turns toward the view that draws it, so its casters hold their place while the
		// light stands still, and the far shadow cascades stay cached. A scene that turns its cards
		// every frame moves them, and withdraws the claim.
		castsStill: options.castsStill ?? true,
		// The contact shadows' march takes a flat card for a solid wall, as it takes a leaf card,
		// so the card takes the shadow map's shadows alone.
		contactShadows: false,
	});
	// A card that blends writes no depth, and a painted picture stores none, so both stay one quad.
	const relief = readsTexturesInVertex && (options.depth ?? 0) > 0 && options.alphaMode !== 'blend';
	const flat = ctx.geometry.fromArrays(sheet(2));
	const near = relief ? ctx.geometry.fromArrays(sheet(RELIEF_CORNERS)) : flat;
	// Every sheet lies square to the sun, so its shadow maps draw the one of fewest triangles.
	if (relief)
		near.setLevels([{ mesh: flat, error: 1 / FLAT_BELOW_PIXELS, flatToSun: true }], {
			fade: false,
		});
	const batch = ctx.scene.createInstances(near, count, {
		material,
		values: true,
		...(options.layers !== undefined && { layers: options.layers }),
		...(options.castShadows === true && { castShadows: true }),
		...(options.receiveShadows === true && { receiveShadows: true }),
	});
	// The quad's own sphere holds a picture as tall as the card. A picture with room reaches past
	// it, below the origin and, seen from above, out along the ground, and a picture centred off
	// the origin reaches farther still, so the sphere grows to the picture's reach from the origin,
	// for cards of the batch's shape. The corners that move to the crown's depth stay inside it, since
	// a picture with room holds the whole object's sphere.
	const radius =
		(Math.hypot(offset[0], offset[1], offset[2]) + 0.5 * Math.hypot(width, room * height)) /
		Math.max(width, height, 1);
	batch.setBoundingRadius(radius);
	batch.positions.set(positions);
	const values = batch.values as Float32Array;
	for (let i = 0; i < count; i++) {
		batch.scales[i * 3] = width;
		batch.scales[i * 3 + 1] = height;
		batch.scales[i * 3 + 2] = 1;
		values[i * 4] = options.turn?.[i] ?? 0;
	}
	batch.markDirty();
	const cellValues = (drawn: 1 | 3): readonly [number, number, number, number] => [
		atlas.columns,
		atlas.rows,
		drawn === 1 ? 1 : 0,
		depth,
	];
	return new ImpostorBatch(
		batch,
		(drawn) => material.setUniform('cells', cellValues(drawn)),
		() => {
			near.destroy();
			if (relief) flat.destroy();
			material.destroy();
		},
	);
}
