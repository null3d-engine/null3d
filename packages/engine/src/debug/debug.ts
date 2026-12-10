// The debug API that a sketch reaches as ctx.debug. sketch-debug.ts gives release builds calls that
// draw nothing, with the stats overlay and the frame figures. Only development builds keep draw.ts,
// which adds the drawing, so a release build holds none of it.

import type { Vec3Like } from '../math/types';
import type { ColorInput } from '../scene/color';
import type { Camera, DirectionalLight, Object3D } from '../scene/scene';
import type { FrameStats } from './stats';
import type { StatsOverlayOptions } from './stats-options';
import type { DebugMetalEnvironment, DebugViewName } from './view-names';

export type {
	DebugMetalEnvironment,
	DebugStartOptions,
	DebugView,
	DebugViewName,
} from './view-names';

/**
 * A texture map that the probed material draws, by its slot in the material's row.
 *
 * @category api/debug
 */
export interface PixelProbeMap {
	/** The texture array slot that the map fills, from 0 to 7: base color, metal-rough, normal, occlusion, emissive, light, specular intensity and specular color. */
	slot: number;
	/** The material option that fills the slot, such as `lightMap`, `normalMap` or `map`. */
	map: string;
	/** The texels across of the texture. */
	width: number;
	/** The texels down of the texture. */
	height: number;
	/** How the texture stores its texels. */
	format: string;
	/** The texture coordinate set that the slot reads. */
	uvSet: 0 | 1;
}

/**
 * The light around the probed point: the scene's environment and the material's switches for it.
 *
 * @category api/debug
 */
export interface PixelProbeEnvironment {
	/** The scene's environment intensity, or 0 without an environment. */
	intensity: number;
	/** The material's `envIntensity`. */
	materialIntensity: number;
	/** The material's `environmentDiffuse`. */
	environmentDiffuse: boolean;
	/** The material's `probeReflections`. */
	probeReflections: boolean;
	/** The slot of the reflection probe whose box holds the point, or null for none. */
	probe: number | null;
	/**
	 * The environment's irradiance at the point's mesh normal, in linear light, or null without an
	 * environment. The value comes from the environment's spherical harmonics, which the sketch
	 * thread reads.
	 */
	irradiance: [number, number, number] | null;
}

/**
 * The first cause that the pixel probe found for a dark surface, or null when it found none.
 *
 * @category api/debug
 */
export type PixelProbeVerdict =
	| 'near-black radiance'
	| 'direction opposes the normal'
	| 'metal with no environment'
	| 'mesh lacks the light map UV set'
	| 'no light regime'
	| null;

/**
 * What `debug.probePixel` reports at a point of the canvas: what the light map gives the surface
 * there, the guarded direction and its weight, the light around the surface, and the pixel that the
 * frame drew. Development builds only.
 *
 * @category api/debug
 */
export interface PixelProbe {
	/** The object or batch that the pixel shows, as its description, or null where it shows nothing. */
	object: string | null;
	/** The row of a batch, or -1 for an object of the scene. */
	instance: number;
	/** The index of the hit triangle in its mesh, or -1. */
	triangle: number;
	/** Where on the surface the pixel landed, in world space. */
	point: [number, number, number];
	/**
	 * Where on the surface, as the light map's texture coordinates at the hit: the second set where
	 * the map reads it, else the first. Null when the mesh has neither.
	 */
	uv: [number, number] | null;
	/**
	 * The light map's radiance at the point, in linear light, after the engine's padding, the
	 * material's map transform, the map's own `lightMapRepeat` and `lightMapOffset`, and the file's
	 * scale, before `lightMapIntensity` and before any least-radiance floor, or null without a
	 * light map. `flooredRadiance` gives the value after the floor, which the frame reads.
	 */
	radiance: [number, number, number] | null;
	/**
	 * The material's least radiance for its light map, in the map's decoded light, as the lit
	 * shader applies it: 0 when the material draws the map as the file holds it, or when the light
	 * map's bake scale is 0, which is an `rgb8` file at scale 0 and draws no light. Null where the
	 * probe cannot sample the map, including without a light map.
	 */
	leastRadiance: number | null;
	/**
	 * The light map's radiance after the material's least-radiance floor: the value that the lit
	 * shader multiplies by `lightMapIntensity`. Equal to `radiance` when the material sets no floor,
	 * or null where the probe cannot sample the map, including without a light map.
	 */
	flooredRadiance: [number, number, number] | null;
	/**
	 * The direction that the light map stores at the point, as the GPU reads it, or null without a
	 * directional map.
	 */
	direction: [number, number, number] | null;
	/** The mesh's interpolated vertex normal at the point, or null. */
	meshNormal: [number, number, number] | null;
	/** The shading normal that the frame drew, read back from the lit channel, or null. */
	shadingNormal: [number, number, number] | null;
	/** The stored direction after the guard: mirrored into the hemisphere and leaned. */
	guardedDirection: [number, number, number] | null;
	/** The direction weight that the frame drew, read back from the lit channel, or null. */
	weight: number | null;
	/**
	 * The share of the light that the environment and the reflection probes give: their diffuse
	 * light and their reflection, with the reflection's multiple scattering, over the light that
	 * the channel's shading drew. The numerator leaves out the bounce light, the grid's light and
	 * any screen-space or planar reflection, and the total leaves out the surface's own emissive
	 * light. The channel carries the standard material's skin, morph, instance, tangent,
	 * displacement, parallax, bump and shadow features. It leaves out an area light, a coat and
	 * sheen, a vertex colour, light through the surface, weighted blending, row values, an alpha
	 * test and a light probe grid, so while `limits` is not empty the share is of the light that
	 * the channel drew, not of the frame's pixel. 0 to 1, or null.
	 */
	environmentShare: number | null;
	/**
	 * The features that the pair uses, the channels' builds leave out and the probe checks, in
	 * this order: `'an area light'`, `'a coat'`, `'a sheen'`, `'vertex colours'`, `'light through
	 * the surface'`, `'weighted blending'`, `'row values'`, `'an alpha test'` and `'a light probe
	 * grid'`. Each one is a feature that the channel's build does not carry, so it can change the
	 * frame's light without changing the light that the channel drew, and it makes the environment
	 * share a share of the channel's shading rather than of the final pixel. The channel also
	 * leaves out iridescence, anisotropy and an instance batch's row
	 * colours, which the probe does not check, so an empty list does not by itself prove that the
	 * share is of the frame's pixel. The area-light and grid checks are scene-level: an area light
	 * must be visible, share a layer with the camera and reach the point, and the grid is named
	 * only for a lit pair that takes diffuse light, not for a metal or a layered pair. Empty when
	 * the pair uses none of the checked features.
	 */
	limits: string[];
	/** The light around the point. */
	environment: PixelProbeEnvironment;
	/** The maps that the material draws, by slot. */
	maps: PixelProbeMap[];
	/** The final pixel's red, green, blue and alpha, from 0 to 255, or null when unread. */
	pixel: [number, number, number, number] | null;
	/** The first cause of a dark surface, or null. */
	verdict: PixelProbeVerdict;
}

/**
 * Options for `debug.grid`.
 *
 * @category api/debug
 */
export interface DebugGridOptions {
	/** The center of the grid. The default is the origin. */
	center?: Vec3Like;
	/** The color of the grid's lines. The default is gray, `'#888888'`. */
	color?: ColorInput;
	/**
	 * The color of the two lines through the center, which an even number of divisions draws. The
	 * default is `'#444444'`.
	 */
	centerColor?: ColorInput;
}

/**
 * Options for `debug.light`.
 *
 * @category api/debug
 */
export interface DebugLightOptions {
	/**
	 * Where to draw the light, such as a place in view for a directional light, whose own position
	 * does not change its light. The default is the light's position.
	 */
	position?: Vec3Like;
	/** The size of the drawing in meters. The default is 1. */
	size?: number;
	/** The color of the drawing. The default is the light's own color. */
	color?: ColorInput;
}

/**
 * Debug drawing and frame figures. The drawing calls draw lines that show where things are, such
 * as bounds, directions and axes. Each draws for one frame only, so call it in `onUpdate` in every
 * frame that needs the drawing. Lines are one pixel wide, and objects in front of them hide them.
 * Colors take the same forms as material colors, and positions are in world space. The overlay of
 * `stats` shows frame figures on the page, and `frameStats` gives the sketch the same figures.
 *
 * Only development builds draw. In a release build every drawing call does nothing, and the build
 * holds none of the drawing code, apart from one traversal of the scene's objects whose meshes have
 * levels, which the culling spheres read. The calls `stats` and `frameStats` work in every build.
 *
 * @category api/debug
 */
export interface Debug {
	/**
	 * Reads what the frame shows at a point of the canvas, which the development build only draws:
	 * the object and triangle under the point, the light map's radiance, the material's least
	 * radiance and the radiance after it, the map's direction, the guarded direction and its weight,
	 * the light around the surface, the material's maps, and the pixel that the frame drew. `x` and `y` are CSS pixels from the canvas's top-left corner, as
	 * `scene.pick` takes them. The probe draws the lit channels for a few frames while it reads
	 * them, so the view flickers; it reads up to eight frames, so probe a scene that holds still.
	 * A development build keeps each light map's radiance payload in memory for it. A release
	 * build, and a held or paused page, refuses the call with E1213.
	 *
	 * The answer's `verdict` names the first cause that the probe found for a dark surface: near
	 * black radiance after the material's least-radiance floor, a direction that opposes the normal,
	 * a metal that takes no light around it, a mesh that lacks the light map's texture coordinates,
	 * or no light regime.
	 *
	 * The channel builds leave out some light that a frame draws. The answer's `limits` names each
	 * such feature that the pair uses and the probe checks: an area light, a coat, a sheen, vertex
	 * colours, light through the surface, weighted blending, row values, an alpha test or a light
	 * probe grid. It does not check iridescence, anisotropy or an instance batch's row colours,
	 * which the channel also leaves out. While that list is not empty, `environmentShare` is the
	 * environment's share of the light that the channel drew, not of the frame's pixel.
	 */
	probePixel(x: number, y: number): Promise<PixelProbe>;
	/**
	 * Shows an overlay of frame figures over a right-hand corner of the canvas, or hides it with
	 * `false`: the GPU path, the quality preset, the render scale, the frame rates, CPU time per
	 * frame of each thread and phase, GPU time, draw calls, triangles and objects drawn, memory, and
	 * the page thread's long tasks and input delay. Its header is a button with the frame rate,
	 * which shows and hides the other figures. Options pick whether the overlay starts collapsed to
	 * its header, and its corner: the top right by default, or the bottom right. The page draws the overlay and updates it a few times a second. Its code
	 * downloads at the first call. The page's `engine.stats` shows and hides the same overlay, and
	 * the last call wins. Each call sends a message to the page, so call it when the choice
	 * changes, not in every frame.
	 */
	stats(show?: boolean | StatsOverlayOptions): void;
	/**
	 * The figures that the stats overlay shows, for the sketch: means per frame over about the last
	 * half second. Call it each time you need figures, and read them from the object it returns. It
	 * allocates nothing, so a sketch can call it every frame. Its code downloads at the first call,
	 * so the figures are 0 until about half a second after that call. The first call also turns on
	 * the figures that the engine samples, for the engine's life: GPU time on one frame in eleven,
	 * the memory of textures and meshes, and on WebGPU the counts of the objects that the GPU culls.
	 */
	frameStats(): FrameStats;
	/**
	 * Draws the whole scene with one debug shading in place of every material, from the next frame
	 * on, until the next call. `'lit'` draws the materials again. `'normals'` shows each surface's
	 * world-space normal as a color, and `'depth'` its distance from the camera as a gray, white at
	 * the near plane and black at the far plane. `'overdraw'` adds light for each surface that
	 * covers a pixel, so bright pixels cost the most shading. `'wireframe'` draws each triangle's
	 * edges in its material's color. `'shadows'` shows how much of the main directional light's
	 * shadow falls on each surface, as a gray: black in full shadow, white in full light. Surfaces
	 * that face away from the sun are black, and surfaces that receive no shadows are white.
	 * `'shadows-local'` shows the same for the spot and point lights: the least shadow factor of
	 * the lights that reach a surface and light the side it shows, so a surface that no local
	 * light lights is white.
	 * `'motion'` shows how far each pixel's surface moved on the screen since the last frame, the
	 * camera's move included: its direction as the hue, red to the right, and its length as the
	 * brightness, full at 16 pixels. A still pixel is black. `'levels'` gives each level of detail
	 * a color of its own and dithers two colors where two levels hand over in a fading band. A
	 * source that the size rule or a draw range hid draws at its base level in a striped marker
	 * color, so the view shows what the culling dropped. The other views clear to black. Debug
	 * views use no tone mapping. A view may also be the name that an add-on registers in its
	 * feature description.
	 *
	 * The three light-map views show what each material's light map gives its surface, before the
	 * direction weights it. `'lightmap'` shows the light map's light times the material's
	 * intensity. `'lightmap-direction'` shows the stored direction as a color, 0.5 + 0.5 times each
	 * axis, so a zero direction is mid-gray. `'lightmap-zero'` shows the light of the texel under
	 * each pixel as a gray, and magenta where the texel holds exactly zero, so a bake's holes show
	 * texel by texel. It shows orange on a mesh whose light map reads the second texture
	 * coordinates, which the mesh lacks. The three views show dark blue where there is nothing to
	 * show: a material without a light map, or a light map without a direction in the direction
	 * view.
	 *
	 * Only development builds draw them: in a release build the call does nothing. A view's first
	 * frame builds its pipelines, so objects can be missing for a few frames after a change.
	 */
	view(view: DebugViewName): void;
	/**
	 * Draws every material without its light map with `false`, from the next frame on, until a
	 * call with `true`: the light map's intensity is 0 in the values that the GPU reads, so the
	 * surface takes no baked light. It holds for materials made later too. The sketch's own values
	 * stay, and `true` draws them again. The page's `?lightmaps=off` switch sets it from the start.
	 * Only development builds use it: in a release build the call does nothing.
	 */
	lightMaps(on?: boolean): void;
	/**
	 * Draws every light map without its direction with `false`, from the next frame on, until a
	 * call with `true`: the baked light then falls on each surface without the direction's weight,
	 * as from a light map without one. It holds for materials made later too, and `true` draws the
	 * sketch's own directions again. The page's `?lightmap-direction=off` switch sets it from the
	 * start. Only development builds use it: in a release build the call does nothing.
	 */
	lightMapDirections(on?: boolean): void;
	/**
	 * Sets every metal's share of the environment's light, from the next frame on, until the next
	 * call: `'off'` gives every metal an environment strength of 0, so a metal shows what it gets
	 * without the environment, and `'on'` gives every metal a strength of at least 1, so a metal
	 * that a strength of 0 made dark shows the environment's reflection. `'material'` draws each
	 * material's own strength again. A metal is a material whose metalness is above 0. It holds for
	 * materials made later too, and the sketch's own values stay. The page's `?metal-env=off` and
	 * `?metal-env=on` switches set it from the start. Only development builds use it: in a release
	 * build the call does nothing.
	 */
	metalEnvironment(mode: DebugMetalEnvironment): void;
	/**
	 * Draws the bounding sphere that culling tests for each object whose mesh has levels of
	 * detail, from the next frame on, until the next call. It draws the first 128 such objects, so
	 * a forest of many copies does not fill the frame. Call it beside the `'levels'` view to see
	 * where each copy's culling sphere lies, and why the size rule hid one. Only development
	 * builds draw it.
	 */
	cullingSpheres(show?: boolean): void;
	/**
	 * The culling spheres that the last frame drew, of the first 128 objects whose mesh has levels.
	 * Zero while `cullingSpheres(false)` holds the switch off, and in a release build, which draws
	 * none. A page reads it to tell that the switch drew the spheres rather than nothing.
	 */
	cullingSpheresDrawn(): number;
	/**
	 * Places the main directional light's shadow cascades from `camera` instead of from the active
	 * camera, from the next frame on, until the next call. The active camera still draws the frame,
	 * so it can watch from a fixed place how the cascades move as `camera` moves and turns: shadow
	 * edges that shimmer or crawl show at once. Call it with no camera to place the cascades from
	 * the active camera again. Only development builds use it: in a release build the call does
	 * nothing.
	 */
	shadowCamera(camera?: Camera): void;
	/** Draws a line from one point to another. The default color is yellow. */
	line(from: Vec3Like, to: Vec3Like, color?: ColorInput): void;
	/**
	 * Draws the edges of a box that lines up with the world's axes, from its lowest corner `min` to
	 * its highest corner `max`. The default color is yellow.
	 */
	box(min: Vec3Like, max: Vec3Like, color?: ColorInput): void;
	/**
	 * Draws a sphere as three circles around its center, one in each plane of the world's axes. The
	 * default color is yellow.
	 */
	sphere(center: Vec3Like, radius: number, color?: ColorInput): void;
	/**
	 * Draws an arrow from `origin` in `direction`, `length` meters long, with a head at its tip. The
	 * direction needs no unit length. The default length is 1, and the default color is yellow.
	 */
	arrow(origin: Vec3Like, direction: Vec3Like, length?: number, color?: ColorInput): void;
	/**
	 * Draws x, y and z axes, in red, green and blue, `size` meters long: at a position, or on an
	 * object. An object's axes take its position and rotation in the frame they draw in, so they
	 * never lag behind it. The default size is 1.
	 */
	axes(target: Object3D | Vec3Like, size?: number): void;
	/**
	 * Draws a square grid on the horizontal plane through its center, `size` meters wide, with
	 * `divisions` cells along each side. The defaults are 10 and 10.
	 */
	grid(size?: number, divisions?: number, options?: DebugGridOptions): void;
	/**
	 * Draws the space that a camera sees: its near and far planes and the edges between them, in the
	 * canvas's shape. The camera takes its place in the frame it draws in. The default color is
	 * orange.
	 */
	frustum(camera: Camera, color?: ColorInput): void;
	/**
	 * Draws a directional light as a square that faces its light, with an arrow in the direction its
	 * light travels. The light takes its place and direction in the frame it draws in.
	 */
	light(light: DirectionalLight, options?: DebugLightOptions): void;
	/**
	 * Draws the skeleton that animates an object, such as the copy of a model that
	 * `scene.instantiate` made: a line from each joint of the model's skins to its parent joint, in
	 * the pose of the frame it draws in. Each line is blue at the joint and green at its parent,
	 * unless `color` gives one color. An object without an animator draws nothing.
	 */
	skeleton(object: Object3D, color?: ColorInput): void;
}
