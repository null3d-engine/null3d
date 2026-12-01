// Facades: an interior-mapping material that draws a building's wall with a room behind every lit
// window, and pulses of light that roll across a scene's walls.
//
// Copied from the null3D engine's example add-ons (MIT OR Apache-2.0). This copy draws two pulses
// of light in place of the original power-on wave. The wall finishes and the window codes are made
// in code at the sketch's start, so the add-on ships no image file.
//
// A facade maps its windows from the world position, so one material draws every wall of an
// instanced batch and a window keeps its size whatever a building's scale. A window maps one cell
// across the mesh's own coordinates, for the windows that a scene already places on a wall.
//
// Both materials share the same surface function and the same atlases. The add-on reaches the
// engine only through the public entry points, so another project can copy it.
import type { ColorInput, Material, SketchContext } from '@null3d/engine';
import {
	ATLAS_SIZE,
	buildCodeAtlas,
	buildWallAtlas,
	CODE_SIZE,
	FACADE_KINDS,
	type GlassRect,
} from './atlases';
import shader from './facade.wgsl';

/** A wall finish that the add-on generates, drawn from the wall page's four tiles. */
export type FacadeKind = (typeof FACADE_KINDS)[number];

/** A facade's window pattern, in metres. A value that a look leaves out keeps its default. */
export interface FacadeWindow {
	/** The glass's width. The default is 1.7 m. */
	width?: number;
	/** The glass's height. The default is 1.5 m. */
	height?: number;
	/** The pier between two windows. The default is 1.1 m. */
	spacing?: number;
	/** The floor-to-floor height. The default is 3.4 m. */
	floorHeight?: number;
	/** The frame's band around the glass. The default is 0.13 m. */
	frame?: number;
	/**
	 * The height of the first floor's cell above the mesh's base, in metres. The default is 0.9 m.
	 * It places the window rows against a wall whose base stands on the ground.
	 */
	sill?: number;
}

/** The rooms behind the windows. A value that a look leaves out keeps its default. */
export interface FacadeRoom {
	/** How deep a room reaches behind its glass, in metres. The default is 2.2 m. */
	depth?: number;
	/** How strongly a lit room glows. The default is 2.4. */
	light?: number;
	/** How much a room's light flickers, from 0 for steady to 1 for candles and televisions. The default is 0.4. */
	flicker?: number;
	/** The share of a facade's windows that are lit. A window's own value overrides it. The default is 0.45. */
	litShare?: number;
	/** False leaves the furniture out of every room. The default draws it. */
	furniture?: boolean;
	/** False draws every room without blinds. The default draws them where a code asks. */
	blinds?: boolean;
}

/** The shop fronts along a facade's street level. */
export interface FacadeShops {
	/** The street level's height above the mesh's base, in metres. The default is 6 m. */
	height?: number;
}

/** The pulses of light that roll across the ground. */
export interface FacadeWave {
	/** How fast a pulse crosses the ground, in metres a second. The default is 210. */
	speed?: number;
}

/** The two pulse slots: a cool pulse that the scene sends itself, and a warm one for a tap. */
export type PulseSlot = 'cool' | 'warm';

/** The look of a facade's walls, windows and rooms. A part that a look leaves out keeps its default. */
export interface FacadeLook {
	/** The wall finish, or `seed` to let each building's own value pick one. The default is `seed`. */
	kind?: FacadeKind | 'seed';
	/** The wall's tint, which multiplies the finish's own color. The default is white. */
	color?: ColorInput;
	/** The window pattern, in metres. */
	window?: FacadeWindow;
	/** The rooms behind the windows. */
	room?: FacadeRoom;
	/** The pulses of light. */
	power?: FacadeWave;
	/** Bright shop fronts along the street level, or `false` for wall alone. The default is `false`. */
	shops?: FacadeShops | false;
	/**
	 * Where the rooms give way to the wall's average light, as the share of a cell that one pixel
	 * covers: they begin to fade at `fade` and are gone by `full`. The defaults suit a street; a
	 * skyline seen from far away fades sooner, so its small windows do not sparkle.
	 */
	far?: { fade: number; full: number };
	/**
	 * Draw the sun's contact shadows where the material meets the ground. A wall's face stands off
	 * the ground, so the default is `false`.
	 */
	contactShadows?: boolean;
}

/** A facade material, and the controls that its scene drives. */
export interface Facade {
	/** The material to give to the walls. */
	readonly material: Material;
	/** Sets the share of the scene's own light that burns, from 0 by day to 1 by night. */
	setPower(share: number): void;
	/** Sets the share of the windows that are lit, from 0 to 1: rooms light one by one as it rises. */
	setLitShare(share: number): void;
	/** Sends a pulse from a point of the ground, as x and z, at the sketch's time. */
	pulse(slot: PulseSlot, x: number, z: number): void;
	/** Sets how strongly the pulses show, from 0 for none. */
	setPulse(strength: number): void;
}

/** The window pattern that a facade starts with. */
const DEFAULT_WINDOW: Required<FacadeWindow> = {
	width: 1.7,
	height: 1.5,
	spacing: 1.1,
	floorHeight: 3.4,
	frame: 0.13,
	sill: 0.9,
};

/** The rooms that a facade starts with. */
const DEFAULT_ROOM: Required<FacadeRoom> = {
	depth: 2.2,
	light: 2.4,
	flicker: 0.4,
	litShare: 0.45,
	furniture: true,
	blinds: true,
};

/** The pulses that a facade starts with. */
const DEFAULT_WAVE: Required<FacadeWave> = { speed: 210 };

/** A start time long past, so a slot draws no pulse until the scene sends one. */
const LONG_AGO = -1e6;

/**
 * Makes a facade material: a wall of a chosen finish, with a window in each bay, and a room drawn
 * behind each lit window by interior mapping. The wall finishes and the rooms' codes are generated
 * in code and upload with the material, so a scene works offline and ships no image.
 */
export function createFacade(ctx: SketchContext, look: FacadeLook = {}): Facade {
	const window = { ...DEFAULT_WINDOW, ...look.window };
	// The cell holds the glass, a frame on each side and the pier between two windows.
	const cellWidth = window.width + 2 * window.frame + window.spacing;
	const left = (window.spacing / 2 + window.frame) / cellWidth;
	const below = 0.5 - window.height / (2 * window.floorHeight);
	const glass: GlassRect = { x0: left, y0: below, x1: 1 - left, y1: 1 - below };
	return build(ctx, look, window, cellWidth, window.floorHeight, glass, false);
}

/**
 * Makes a material for windows that a scene places itself: one cell across the mesh's own texture
 * coordinates, with the frame inside the mesh's edges. Give the mesh the glass's size plus the
 * frame on each side.
 */
export function createWindow(ctx: SketchContext, look: FacadeLook = {}): Facade {
	const window = { ...DEFAULT_WINDOW, ...look.window };
	const cellWidth = window.width + 2 * window.frame;
	const cellHeight = window.height + 2 * window.frame;
	const inside = { x: window.frame / cellWidth, y: window.frame / cellHeight };
	const glass: GlassRect = { x0: inside.x, y0: inside.y, x1: 1 - inside.x, y1: 1 - inside.y };
	return build(ctx, look, window, cellWidth, cellHeight, glass, true);
}

/**
 * Makes the material and its atlases, for one of the two mappings, and returns the controls that
 * drive its power.
 */
function build(
	{ textures, materials, time }: SketchContext,
	look: FacadeLook,
	window: Required<FacadeWindow>,
	cellWidth: number,
	floorHeight: number,
	glass: GlassRect,
	oneWindow: boolean,
): Facade {
	const room = { ...DEFAULT_ROOM, ...look.room };
	const wave = { ...DEFAULT_WAVE, ...look.power };
	const shops = look.shops === false || look.shops === undefined ? 0 : (look.shops.height ?? 6);
	const kind = look.kind ?? 'seed';
	const atlas = buildWallAtlas(glass);
	const codes = buildCodeAtlas();
	const wall = textures.fromData({
		width: atlas.size,
		height: atlas.size,
		data: atlas.color,
		colorSpace: 'srgb',
		mipmaps: true,
	});
	const surface = textures.fromData({
		width: atlas.size,
		height: atlas.size,
		data: atlas.orm,
		colorSpace: 'linear',
		mipmaps: true,
	});
	const code = textures.fromData({
		width: codes.size,
		height: codes.size,
		data: codes.data,
		colorSpace: 'linear',
		filter: 'nearest',
	});
	const material = materials.shader({
		wgsl: shader,
		textures: { wallMap: wall, wallOrm: surface, codeMap: code },
		uniforms: {
			power: 1,
			litShare: room.litShare,
			cellWidth,
			floorHeight,
			sill: oneWindow ? 0 : window.sill,
			glassX0: glass.x0,
			glassY0: glass.y0,
			glassX1: glass.x1,
			glassY1: glass.y1,
			windowWidth: window.width,
			windowHeight: window.height,
			roomDepth: room.depth,
			roomLight: room.light,
			flicker: room.flicker,
			waveStart: LONG_AGO,
			waveSpeed: wave.speed,
			waveOriginX: 0,
			waveOriginZ: 0,
			tapStart: LONG_AGO,
			tapX: 0,
			tapZ: 0,
			pulse: 1,
			farFade: look.far?.fade ?? (oneWindow ? 0.5 : 0.3),
			farFull: look.far?.full ?? (oneWindow ? 1.2 : 0.75),
			wallTile: kind === 'seed' ? -1 : FACADE_KINDS.indexOf(kind),
			shopHeight: oneWindow ? 0 : shops,
			mode: oneWindow ? 1 : 0,
			furniture: room.furniture ? 1 : 0,
			blinds: room.blinds ? 1 : 0,
		},
		color: look.color ?? '#ffffff',
		contactShadows: look.contactShadows ?? false,
	});
	return {
		material,
		setPower(share) {
			material.setUniform('power', share);
		},
		setLitShare(share) {
			material.setUniform('litShare', share);
		},
		pulse(slot, x, z) {
			if (slot === 'cool') material.set({ waveStart: time.now, waveOriginX: x, waveOriginZ: z });
			else material.set({ tapStart: time.now, tapX: x, tapZ: z });
		},
		setPulse(strength) {
			material.setUniform('pulse', strength);
		},
	};
}

/** The texels on each side of a wall atlas, for a caller that budgets its textures. */
export const WALL_ATLAS_SIZE = ATLAS_SIZE;

/** The texels on each side of the window code atlas, for a caller that budgets its textures. */
export const CODE_ATLAS_SIZE = CODE_SIZE;
