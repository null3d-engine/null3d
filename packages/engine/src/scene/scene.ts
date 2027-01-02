// The scene API: objects with transforms, cameras, lights and instance batches. Setters write
// straight into engine memory. Structural changes (create, destroy, reparent, visibility, layers,
// flags) go into the command ring as 16-byte records, which the engine applies when the next frame
// starts.

import {
	checkLayers,
	checkLive,
	checkModeFault,
	checkNumber,
	checkRuns,
	checkVector,
	DEV,
	type Described,
} from '../errors/checks';
import { QUEUED_CHANGE } from '../errors/core-failure';
import { EngineError } from '../errors/engine-error';
import type { ErrorCode } from '../errors/fixes';
import { reasonOf } from '../errors/message';
import { raiseWarning } from '../errors/warn';
import * as C from '../generated/core';
import {
	compose as composeMatrix,
	copy as copyMatrix,
	decompose,
	identity as identityMatrix,
	multiply as multiplyMatrices,
} from '../math/mat4';
import {
	fromEuler as quaternionFromEuler,
	rotateX,
	rotateY,
	rotateZ,
	rotationTo,
} from '../math/namespaces/quat';
import type { EulerOrder, Mat4Like, QuatLike, Vec3Like } from '../math/types';
import { transformQuat } from '../math/vec3';
import { rowLimitWarning } from '../page/limits';
import type { SceneWatcher } from '../quality/scene-composition';
import { controlViews, createControlBuffer, nextFrame } from '../shared/control';
import { importOnce } from '../shared/import-once';
import type { Animator, SceneAnimations } from './animation';
import type { AreaLightTables } from './area-light-tables';
import {
	type BackgroundOptions,
	type BackgroundSource,
	type CloudLayers,
	Cubemap,
	checkNumber as checkInRange,
	isAtmosphereBackground,
	isSkyBackground,
	SceneBackground,
	SceneSkyLayer,
	type SkyLayer,
	type SkyLayerOptions,
} from './background';
import type { ChunkRowWriter } from './chunk-rows';
import { BRIGHTEST, type ColorInput, linearColor, writeLinearColor } from './color';
import { Environment, type EnvironmentOptions, SceneEnvironment } from './environment';
import type {
	FeatureDraw,
	FeatureDrawOptions,
	FeatureInstances,
	FeatureInstancesOptions,
} from './feature-draws';
import type { ComputeInstances, ComputeInstancesOptions } from './feature-instances';
import type { FeatureDescription } from './features';
import { type FogOptions, setSceneFog } from './fog';
import {
	FrameCameras,
	LENS_CENTER_X,
	LENS_CENTER_Y,
	LENS_FAR,
	LENS_FLOATS,
	LENS_HALF_HEIGHT,
	LENS_HALF_WIDTH,
	LENS_NEAR,
	LENS_ORTHO,
	LENS_SHIFT_X,
	LENS_SHIFT_Y,
	type Ray,
} from './frame-cameras';
import { GroundCover, type GroundCoverOptions } from './ground-cover';
import {
	checkFov,
	checkNearFar,
	checkOrthographicSize,
	checkSize,
	DEFAULT_FAR,
	DEFAULT_FOV,
	DEFAULT_NEAR,
	HALF_SENSOR_MM,
	newCamera,
	type OrthographicView,
	orthographicView,
	setViewHeight,
} from './lens';
import type { LightImagePixels, LightPattern } from './light-images';
import type { LightingCheck, LightingHost, LightingReport, SceneLighting } from './lighting';
import {
	LIGHTING_AREA,
	LIGHTING_DIRECTIONAL,
	LIGHTING_FILL,
	LIGHTING_MESH,
	LIGHTING_NONE,
	LIGHTING_RANGE,
} from './lighting-roles';
import type { LineBatch, LineChecks, LineMode, LineOptions, LineValues } from './lines';
import type { CoreMemory, ViewHolder } from './memory';
import { checkOverlayOptions, Overlay, OverlayCheck, type OverlayOptions } from './overlay';
import type { ParticleBuffer, ParticleBufferOptions } from './particles';
import { type PickHit, ScenePicks } from './picks';
import {
	type ObjectEventHandler,
	type ObjectEventType,
	PointerEvents,
	type PointerInput,
	type PointerListeners,
	type PointerTarget,
} from './pointer-events';
import type { InstancingTemplate, PartTemplate, Prefab, TemplateNode } from './prefab';
import { type LightProbeGridOptions, SceneLightProbeGrid } from './probe-grid';
import {
	type ProbeHost,
	type ReflectionProbe,
	type ReflectionProbeOptions,
	ReflectionProbes,
} from './probes';
import {
	PROPERTY_CAMERA_FAR,
	PROPERTY_CAMERA_FOV,
	PROPERTY_CAMERA_HEIGHT,
	PROPERTY_CAMERA_NEAR,
	PROPERTY_LIGHT_ANGLE,
	PROPERTY_LIGHT_COLOR,
	PROPERTY_LIGHT_DECAY,
	PROPERTY_LIGHT_INTENSITY,
	PROPERTY_LIGHT_PENUMBRA,
	PROPERTY_LIGHT_RANGE,
	PROPERTY_MATERIAL,
	PROPERTY_POSITION,
	PROPERTY_ROTATION,
	PROPERTY_SCALE,
	PROPERTY_VISIBLE,
	PropertyAnimation,
	type PropertyBinding,
	type PropertyInterpolation,
	type PropertyKeyframes,
	PropertySystem,
	type PropertyTrack,
} from './property-animation';
import {
	type OverlapHit,
	type QueryOptions,
	type QueryTargets,
	type RaycastBatchHits,
	type RaycastHit,
	type RaycastOptions,
	SceneQueries,
} from './queries';
import {
	type AlphaMode,
	type CompiledWgsl,
	Material,
	type MeshGeometry,
	materialValueComponents,
	mostOf,
	type ShaderOptions,
} from './resources';
import { quaternionLookAt } from './rotation';
import { ShaderTemplates } from './shader-templates';
import type {
	PointBatch,
	PointChecks,
	PointOptions,
	SpriteBatch,
	SpriteLook,
	SpriteMakers,
	SpriteOptions,
} from './sprites';
import { Texture } from './textures';
import { type RowField, UnmarkedRows, UnmarkedWrites } from './unmarked-writes';
import { VertexDraw, type VertexDrawOptions } from './vertex-draws';

/**
 * A vector (x, y, z).
 *
 * @category api/objects
 */
export type Vec3 = readonly [number, number, number];
/**
 * A rotation as a quaternion (x, y, z, w).
 *
 * @category api/objects
 */
export type Quat = readonly [number, number, number, number];

const SLOT_MASK = (1 << C.HANDLE_SLOT_BITS) - 1;
/** The bit of the ids that custom materials read for the rows of instance batches, above every slot. */
const BATCH_SHADER_ID = 1 << C.HANDLE_SLOT_BITS;

/**
 * Options every node takes when it is created.
 *
 * @category api/scene
 */
export interface NodeOptions {
	/** A name for error messages and for `scene.find`. Names need not be unique. */
	name?: string;
	/** The position relative to the parent. The default is (0, 0, 0). */
	position?: Vec3;
	/**
	 * The rotation relative to the parent, as a quaternion (x, y, z, w). The default is none. Give a
	 * unit quaternion. One within about one per cent of unit length is used as written and can
	 * stretch the object slightly; one further off is scaled to unit length.
	 */
	rotation?: Quat;
	/** The scale on each axis. The default is (1, 1, 1). */
	scale?: Vec3;
	/** The node to attach this one to. The default, null, makes a root node. */
	parent?: Object3D | null;
	/**
	 * True recomputes the node every frame without checks. A static node, the default for all but
	 * cameras, updates only when it changes.
	 */
	dynamic?: boolean;
	/**
	 * The layers the node is on, as a 32-bit mask: bit n puts it on layer n. A camera draws the
	 * objects that share a layer with it. The default, 1, is layer 0.
	 */
	layers?: number;
}

/**
 * Options for `scene.createMesh`.
 *
 * @category api/scene
 */
export interface MeshOptions extends NodeOptions {
	/** The shape to draw, from `ctx.geometry`. */
	mesh: MeshGeometry;
	/** How the surface looks, from `ctx.materials`. */
	material: Material;
	/**
	 * True makes the mesh cast the shadows of the lights that cast them, like `setCastShadows(true)`.
	 * The default is false.
	 */
	castShadows?: boolean;
	/**
	 * True makes shadows fall on the mesh, like `setReceiveShadows(true)`. The default is false.
	 * Unlit materials show no shadows.
	 */
	receiveShadows?: boolean;
	/**
	 * Whether the mesh blocks the view for occlusion culling, like `setOccluder`. True makes it a
	 * blocker on WebGL2 too. False keeps it from hiding anything on WebGPU. Left out, the mesh blocks
	 * nothing on WebGL2, and on WebGPU it hides what lies behind it whenever it looks large enough.
	 */
	occluder?: boolean;
}

/**
 * Options for `setParent`.
 *
 * @category api/objects
 */
export interface ParentOptions {
	/**
	 * True keeps the object's place, rotation and size in the world: the engine gives it the
	 * position, rotation and scale that do that under the new parent. The default, false, keeps the
	 * values relative to the parent.
	 */
	keepWorld?: boolean;
}

/**
 * An object class, which a scene creates with a handle, a name and any further arguments, such
 * as a camera's lens.
 */
type ObjectClass<T extends Object3D, A extends unknown[] = []> = new (
	scene: Scene,
	handle: number,
	name: string,
	...rest: A
) => T;

/** A function from the quaternion helpers that turns a rotation about one of its own axes. */
type Turn = (out: QuatLike, a: QuatLike, rad: number) => QuatLike;

/**
 * Options that both kinds of camera take.
 *
 * @category api/cameras
 */
export interface CameraOptions extends NodeOptions {
	/** The distance to the near clipping plane. The default is 0.1. */
	near?: number;
	/** The distance to the far clipping plane. The default is 2000. */
	far?: number;
	/** A point the camera turns toward. */
	target?: Vec3;
}

/**
 * Options for `scene.createPerspectiveCamera`.
 *
 * @category api/cameras
 */
export interface PerspectiveCameraOptions extends CameraOptions {
	/** The vertical field of view in degrees. The default is 50. */
	fov?: number;
}

/**
 * Options for `scene.createOrthographicCamera`. Give `height`, and the width follows the canvas's
 * aspect ratio. Or give all four edges, for a view that keeps its shape on any canvas.
 *
 * @category api/cameras
 */
export interface OrthographicCameraOptions extends CameraOptions {
	/** The view's height in world units. The default is 2. Leave it out when you give the edges. */
	height?: number;
	/** The view's left edge, in world units from the camera's axis. */
	left?: number;
	/** The view's right edge, in world units from the camera's axis. */
	right?: number;
	/** The view's top edge, in world units from the camera's axis. */
	top?: number;
	/** The view's bottom edge, in world units from the camera's axis. */
	bottom?: number;
}

/**
 * A rectangle of the canvas as `[x, y, width, height]`, in fractions of the canvas's width and
 * height from its top-left corner: `[0, 0, 0.5, 1]` is its left half.
 *
 * @category api/cameras
 */
export type SceneViewRect = readonly [x: number, y: number, width: number, height: number];

/**
 * Options for `scene.createView`.
 *
 * @category api/cameras
 */
export interface SceneViewOptions {
	/** The camera that the view draws from. */
	readonly camera: Camera;
	/**
	 * The rectangle of the canvas that the view draws into, from its top-left corner. Its width
	 * and height are above 0, and its right and bottom edges lie within the canvas.
	 */
	readonly rect: SceneViewRect;
}

/**
 * A view of the scene from its own camera, drawn into a rectangle of the canvas after the
 * camera's view: a split screen or a picture in picture. `scene.createView` makes it. The active
 * camera, which `scene.setActiveCamera` picks, still draws the whole canvas first, and the view's
 * image covers its rectangle. The engine culls the scene for the view on its own, and draws it
 * once more, at the rectangle's pixels.
 *
 * @category api/cameras
 */
export class SceneView {
	/** @internal Its place in the engine core's list of views, or 0 once removed. */
	place: number;
	private cameraValue: Camera;
	private rectValue: [number, number, number, number];

	/** @internal */
	constructor(
		private readonly scene: Scene,
		place: number,
		camera: Camera,
		rect: SceneViewRect,
	) {
		this.place = place;
		this.cameraValue = camera;
		this.rectValue = [rect[0], rect[1], rect[2], rect[3]];
	}

	/** True until `destroy` removes the view. */
	get live(): boolean {
		return this.place > 0;
	}

	/** The camera that the view draws from. */
	get camera(): Camera {
		return this.cameraValue;
	}

	/** The rectangle of the canvas that the view draws into. */
	get rect(): SceneViewRect {
		return this.rectValue;
	}

	/**
	 * Draws the view from `camera` from the next frame on. It takes the camera's layers, and
	 * follows them when they change.
	 */
	setCamera(camera: Camera): void {
		const call = 'setCamera';
		if (DEV) {
			checkViewCamera(call, camera);
			checkViewLive(call, this);
		}
		this.cameraValue = camera;
		this.scene.setPassCamera(this.place, camera, undefined);
	}

	/**
	 * Draws the view into `rect` from the next frame on. It allocates nothing, so a sketch can
	 * change the rectangle in any frame. Development builds throw E1203 for a number that is not
	 * finite, and E1213 for a rectangle outside the canvas.
	 */
	setRect(rect: SceneViewRect): void {
		const call = 'setRect';
		if (DEV) {
			checkViewLive(call, this);
			checkViewRect(call, rect);
		}
		const values = this.scene.core.callValues();
		const own = this.rectValue;
		own[0] = values[0] = rect[0];
		own[1] = values[1] = rect[1];
		own[2] = values[2] = rect[2];
		own[3] = values[3] = rect[3];
		this.scene.core.check(this.scene.core.glue.setSceneViewRect(this.place), call, undefined, true);
	}

	/**
	 * Writes the ray from the view's camera through a point of the view's image into `out`: `x` and
	 * `y` are CSS pixels from the canvas's top-left corner, as `camera.screenToRay` takes them, and
	 * as `input.pointer` gives them. The lens takes the shape of the view's rectangle, as the view
	 * draws it, so a click on the view's image picks what the view shows. A perspective ray starts
	 * at the camera, and an orthographic ray on the near plane. The direction has length 1.
	 *
	 * It uses the camera of the frame that last ran, with its lens as it is now. A point outside
	 * the rectangle gives the ray that the view's lens would give there. `scene.viewAt` finds the
	 * view under a point. Development builds throw E1101 for a view that was removed, and E1203 for
	 * a number that is not finite.
	 */
	screenToRay(x: number, y: number, out: Ray): void {
		const call = 'screenToRay';
		if (DEV) {
			checkViewLive(call, this);
			checkNumber(call, 'x', x, this.cameraValue);
			checkNumber(call, 'y', y, this.cameraValue);
		}
		this.scene.frameCameras.viewRay(this.cameraValue, this.rectValue, x, y, out, call);
	}

	/**
	 * Writes where a point in the world lies in the view's image into `out`: x and y in CSS pixels
	 * from the canvas's top-left corner, then the point's depth, its distance in front of the
	 * view's camera along the view. A depth below 0 puts the point behind the camera, where x and
	 * y have no meaning. The lens takes the shape of the view's rectangle. A point outside the
	 * view's sight lands outside the rectangle. Development builds throw E1101 for a view that was
	 * removed, and E1203 for a number that is not finite.
	 */
	worldToScreen(point: Vec3Like, out: Vec3Like): void {
		const call = 'worldToScreen';
		if (DEV) {
			checkViewLive(call, this);
			checkVector(
				call,
				this.cameraValue,
				point[0] as number,
				point[1] as number,
				point[2] as number,
			);
		}
		this.scene.frameCameras.viewToScreen(this.cameraValue, this.rectValue, point, out, call);
	}

	/**
	 * True when the point (`x`, `y`) in CSS pixels from the canvas's top-left corner lies in the
	 * view's rectangle, its left and top edges included.
	 */
	contains(x: number, y: number): boolean {
		return this.scene.viewHolds(this.rectValue, x, y);
	}

	/**
	 * Removes the view from the next frame on. The camera's view draws the canvas alone again.
	 * Development builds throw E1101 for a view that was removed.
	 */
	destroy(): void {
		const call = 'destroy';
		if (DEV) checkViewLive(call, this);
		this.scene.core.check(this.scene.core.glue.removeSceneView(this.place), call, undefined, true);
		this.scene.setPassCamera(this.place, undefined, undefined);
		this.scene.forgetView(this);
		this.place = 0;
	}
}

/** Throws E1203 or E1213 for a camera or a rectangle that `scene.createView` does not take. */
/**
 * The flags of an object's `occluder` option: a blocker on both paths for true, no occluder on
 * WebGPU for false, and none for an option left out, which lets WebGPU choose.
 */
function occluderFlags(occluder: boolean | undefined): number {
	if (occluder === undefined) return 0;
	return occluder ? C.FLAG_OCCLUDER : C.FLAG_NOT_OCCLUDER;
}

function checkViewOptions(options: SceneViewOptions, call: string): void {
	if (typeof options !== 'object' || options === null)
		throw new EngineError('E1213', `${call}() got ${String(options)}, which is not options.`);
	checkViewCamera(call, options.camera);
	if (options.rect === undefined) throw new EngineError('E1213', `${call}() got no rect.`);
	checkViewRect(call, options.rect);
}

/** Throws E1213 for a value that is not a live camera of the engine. */
function checkViewCamera(call: string, camera: unknown): void {
	if (typeof (camera as Camera | undefined)?.sendLens !== 'function')
		throw new EngineError(
			'E1213',
			`${call}() got no camera. Give the camera that the view draws from.`,
		);
	checkLive(call, camera as Camera, true);
}

/** Throws E1203 or E1213 for a rectangle that a view does not take. */
function checkViewRect(call: string, rect: unknown): void {
	const outside = (values: readonly unknown[]) =>
		new EngineError(
			'E1213',
			`${call}() got the rect [${values.join(', ')}]; it takes [x, y, width, height] as fractions of the canvas from 0 to 1, with a width and a height above 0, inside the canvas.`,
		);
	if (!Array.isArray(rect) || rect.length !== 4) throw outside(Array.isArray(rect) ? rect : [rect]);
	const [x, y, width, height] = rect as number[];
	for (const value of [x, y, width, height])
		if (!Number.isFinite(value))
			throw new EngineError(
				'E1203',
				`${call}() got ${String(value)} in the rect. Its numbers must be finite.`,
			);
	if ((x as number) < 0 || (y as number) < 0) throw outside(rect as number[]);
	if (!((width as number) > 0) || !((height as number) > 0)) throw outside(rect as number[]);
	if ((x as number) + (width as number) > 1 || (y as number) + (height as number) > 1)
		throw outside(rect as number[]);
}

/** Throws E1101 for a view that `destroy` removed. */
function checkViewLive(call: string, view: SceneView): void {
	if (!view.live)
		throw new EngineError(
			'E1101',
			`${call}() was called on a view that was removed. Make a new view with scene.createView().`,
		);
}

/**
 * Options for `scene.createInstances`.
 *
 * @category api/scene
 */
export interface InstanceOptions {
	/** The material of every row. */
	material: Material;
	/** Every row updates and uploads every frame; a static batch updates rows marked dirty only. */
	dynamic?: boolean;
	/**
	 * Adds a color per row (RGBA, linear) in `batch.colors`, white at first. It multiplies the
	 * material's base color and opacity, as a mesh's vertex colors do. A material that lets light
	 * through draws its rows without it.
	 */
	colors?: boolean;
	/**
	 * Adds four numbers per row of the sketch's own in `batch.values`, 0 at first, such as a wind
	 * phase, an age or a tint. A custom material's `surface`, `vertexOffset` and `lobe` functions
	 * read the row's as `object.values`. A masked material tests its alpha as it does without rows.
	 */
	values?: boolean;
	/**
	 * Adds a start and an end distance per row in `batch.ranges`, so each row draws in a band of
	 * its own. Leave it out for a range that every row shares, which costs no memory.
	 */
	ranges?: boolean;
	/** The layers every row is on, as a 32-bit mask. The default, 1, is layer 0. */
	layers?: number;
	/**
	 * The point that every row's position is relative to. The default is (0, 0, 0). The engine keeps
	 * the origin at full precision, so rows near it keep the precision of 32-bit floats at any
	 * distance from the world's origin. Give a batch far from the origin, such as a forest on a
	 * planet, an origin among its rows.
	 */
	origin?: Vec3;
	/**
	 * True makes every row cast the shadows of the lights that cast them, as `castShadows` does for
	 * a mesh. The default is false.
	 */
	castShadows?: boolean;
	/** True makes shadows fall on every row, as `receiveShadows` does for a mesh. The default is false. */
	receiveShadows?: boolean;
	/**
	 * False keeps every row from hiding what lies behind it in GPU occlusion culling on WebGPU, like
	 * `setOccluder(false)`. Left out, or true, a row of an opaque mesh hides what lies behind it
	 * whenever it looks large enough. Rows never block on WebGL2.
	 */
	occluder?: boolean;
}

/**
 * Options for `scene.instantiate`: where the copy's group goes, and settings for all its meshes.
 *
 * @category api/scene
 */
export interface InstantiateOptions extends NodeOptions {
	/**
	 * True makes every mesh of the copy, and every row of its instance batches, cast the shadows of
	 * the lights that cast them. The default is false.
	 */
	castShadows?: boolean;
	/**
	 * True makes shadows fall on every mesh of the copy, and on every row of its instance batches.
	 * The default is false.
	 */
	receiveShadows?: boolean;
	/**
	 * True makes every mesh of the copy block the view for occlusion culling, like
	 * `setOccluder(true)`, and false makes none block, on WebGL2 or WebGPU, nor any row of its
	 * instance batches on WebGPU. Left out, the meshes that the asset tool gave blockers block on
	 * WebGL2, and on WebGPU every opaque mesh and row may hide what lies behind it.
	 */
	occluder?: boolean;
	/**
	 * The layers of every object of the copy and of its instance batches, as a 32-bit mask. Left
	 * out, they keep the default, 1, which is layer 0.
	 */
	layers?: number;
}

/**
 * Options every light takes, besides the options of every node.
 *
 * @category api/lights
 */
export interface LightOptions extends NodeOptions {
	/** The light's color. The default is white. */
	color?: ColorInput;
	/**
	 * A factor that scales the color: lux for directional and ambient lights, candela for point
	 * and spot lights, and nits for rectangle and tube lights, unless the options name another
	 * unit. The default is 1.
	 */
	intensity?: number;
}

/**
 * Options for `scene.createAmbientLight`.
 *
 * @category api/lights
 */
export interface AmbientLightOptions extends LightOptions {
	/**
	 * The unit of the intensity: `'lux'`, the light that reaches every surface. The intensity is
	 * in lux already, so it stays as it is.
	 */
	intensityUnit?: 'lux';
}

/**
 * Options for `scene.createDirectionalLight`.
 *
 * @category api/lights
 */
export interface DirectionalLightOptions extends LightOptions {
	/**
	 * The unit of the intensity: `'lux'`, the light that reaches a surface facing the light, such
	 * as 100,000 for direct sunlight. The intensity is in lux already, so it stays as it is.
	 */
	intensityUnit?: 'lux';
	/**
	 * The direction the light travels, relative to the parent. The default, (0, -1, 0), points
	 * straight down. It sets the light's rotation, so it wins over `rotation`.
	 */
	direction?: Vec3;
	/**
	 * True makes the light cast shadows, like `setCastShadows(true)`. The default is false. The
	 * first directional light created casts them.
	 */
	castShadows?: boolean;
	/** How the light's shadows draw, like `setShadow`. Each setting has a default. */
	shadow?: DirectionalShadowOptions;
}

/**
 * The shadows of a directional light. The camera's view splits into cascades by distance, and
 * each cascade has a shadow map of its own.
 *
 * @category api/lights
 */
export interface DirectionalShadowOptions {
	/**
	 * The cascades, a whole number from 1 to 4. More cascades keep shadows sharp further from the
	 * camera, and each draws the shadow casters once more. The default is the quality preset's
	 * `shadowCascades`.
	 */
	cascades?: number;
	/**
	 * Texels on each side of each cascade's shadow map: 256, 512, 1,024, 2,048 or 4,096. The default
	 * is the quality preset's `shadowMapSize`.
	 */
	mapSize?: number;
	/**
	 * How far each receiving surface moves toward the light before its shadow test, in world units,
	 * at least 0. One texel of the surface's cascade caps it. A surface takes this times the tangent
	 * of its angle to the light, up to twice it. Raise it when surfaces show stripes of shadow on
	 * themselves. The default is 0.01, 1 cm when a world unit is a meter, as the engine takes it. A
	 * scene in another unit, such as inches, scales it or scales its models to meters.
	 */
	bias?: number;
	/**
	 * How far each receiving surface moves along its normal before its shadow test, in world units,
	 * at least 0. One texel of the surface's cascade caps it. A surface takes this times the sine of
	 * its angle to the light. The default is 0.02, 2 cm when a world unit is a meter. A scene in
	 * another unit scales it or scales its models to meters.
	 */
	normalBias?: number;
	/**
	 * The distance from the camera in meters, along its view, out to which shadows fall, above 0,
	 * or `'auto'`, the default. `'auto'` follows the farthest visible receiver: the engine finds the
	 * farthest surface that receives shadows in the camera's view each frame and rounds it up on a
	 * ladder of 1.25 times per step, so shadows in a small scene get much finer texels. A number
	 * fixes the distance. The engine finds the receiver on the CPU, in the frame that it draws.
	 * The camera's far plane ends the shadows sooner, and they fade out over the last tenth of the
	 * distance.
	 */
	distance?: number | 'auto';
	/**
	 * How far contact shadows reach from each surface toward the light, in world units, at least 0.
	 * They are short shadows found in the camera's depth, which show where small objects touch the
	 * ground: stones, feet, wheels, crates. 0 turns them off for this light. The quality preset's
	 * `contactShadowSteps` decides whether they draw. The default is 0.3, 30 cm when a world unit is
	 * a meter. A scene in another unit scales it or scales its models to meters.
	 */
	contactDistance?: number;
	/**
	 * An object whose shadow the light draws into a tile of its own, at a much finer scale than the
	 * cascades, or `null` for none. The tile fits the object's bounds along the light, and surfaces
	 * near the object read it in place of the coarser cascades, so a car, a character or a product
	 * keeps a sharp shadow. The object must cast shadows. The tile takes a layer of the shadow
	 * atlas, which the point and spot lights share, and every layer of the atlas takes the tile's
	 * size. The default is none.
	 */
	hero?: Object3D | null;
	/**
	 * Texels on each side of the hero's tile: 1,024, 2,048 or 4,096. The default is the quality
	 * preset's `heroTileSize`. The tile's texels are finer as the number grows. A larger object
	 * needs a larger number to keep the ratio of its shadow's detail to the cascades'. The atlas
	 * holds the tile, so a larger number takes more memory for every tile of the atlas, and a hero
	 * that moves draws the larger tile again in every frame.
	 */
	heroTileSize?: 1024 | 2048 | 4096;
	/**
	 * How much of the light's shadow it draws, from 0 for none to 1, the default, for all of it.
	 * The shader mixes each shadow lookup toward full light by the rest, so a change needs no new
	 * shader.
	 */
	intensity?: number;
	/**
	 * The size of the light in the sky, as the angle in radians across its disc, from 0 to 0.2.
	 * Above 0, each shadow's edge is sharp where the caster touches the surface and widens with the
	 * distance between them, as real shadows do. The real sun's angle is 0.0093, which widens an
	 * edge by about 1 cm for each meter to the caster. A larger angle gives the softer light of a
	 * hazy sun. The quality setting `softShadowSamples` gives the samples of each edge, and 0 there
	 * keeps every edge at the fixed width of `shadowFilter`. The default is 0, which costs nothing.
	 */
	angularSize?: number;
}

/**
 * Options for `scene.setCloudShadows`.
 *
 * @category api/environment
 */
export interface CloudShadowOptions {
	/**
	 * How much of the clouds' shade the scene draws, from 0 for none to 2. At 1, the default, a flat cloud
	 * that hides the blue behind it leaves the ground about a quarter of the sun's light, and a marched
	 * cloud, which looks denser, leaves about half. A veil takes a small part. Under a closed sky whose light the scene takes, a cloud leaves less, since
	 * the sky's light holds the rest. Above 1, the shade counts the clouds as so many times deeper, for patches
	 * that stand out more. The light of `assets.skyEnvironment()` and of a live bounce dims with it
	 * under a closed sky; the other lights stay. At 0 the shaders stay ready, so a scene that fades
	 * the shadows uses this and not `null`.
	 */
	intensity?: number;
	/**
	 * How far from the main camera the shadows reach, in the scene's units, from 1 to 1,000,000. It
	 * counts in every direction, so a camera that flies high needs a longer one. Past it, the land takes
	 * the mean shade of the clouds. The default is 4,000. A shorter distance gives the shadows finer
	 * edges.
	 */
	distance?: number;
	/**
	 * The height of the clouds above the ground, in meters, from 1 to 50,000, for a sky that draws
	 * them from `cloudCoverage`, which has no height for them. The default is 1,500. The layers of
	 * the sky's `clouds` block have heights of their own, and leave it out.
	 */
	height?: number;
	/**
	 * Layers of clouds that cast the shadows in the place of the sky's, for a scene that draws clouds
	 * of its own or whose background is not the physical sky. Nothing draws these layers, so give
	 * them the heights, the pattern size and the drift of the clouds that the scene shows. The
	 * default is none: the shadows come from the physical sky's clouds.
	 */
	clouds?: CloudLayers;
	/** The time in seconds that moves the layers of `clouds`, such as the sketch's `time`. The default is 0. */
	time?: number;
}

/**
 * Options for `scene.setHeightMap`.
 *
 * @category api/environment
 */
export interface HeightMapOptions {
	/**
	 * The width and depth of the square ground, in meters, centered on the origin, from more than 0
	 * to 1,000,000.
	 */
	size: number;
	/**
	 * The samples along each side, from 2 to 4,096. The default is 256. More than 256 samples are
	 * blended down to 256 for the shadow, which has half a meter of softness at its edge.
	 */
	resolution?: number;
	/**
	 * The height of the ground at each sample, in meters, row by row from the ground's low z corner
	 * upward, with `resolution` heights in each row. The samples read bilinearly.
	 */
	heights: Float32Array;
	/**
	 * The share of the far sun shadow that the terrain draws, from 0 for none to 1, the default,
	 * for all of it. The shader mixes the lookup toward full light by the rest, so a change needs
	 * no new shader. The default is 1.
	 */
	intensity?: number;
}

/**
 * Options for `scene.createPointLight`.
 *
 * @category api/lights
 */
export interface PointLightOptions extends LightOptions {
	/**
	 * The unit of the intensity and of `setIntensity`: `'lumen'`, the light's whole output, such
	 * as 800 for a 60 W bulb. The engine divides it by 4π for a point light, and by π for a spot
	 * light at any cone angle, as Filament does. Without it, the intensity is in candela.
	 */
	intensityUnit?: 'lumen';
	/**
	 * The distance in meters where the light ends, above 0. Every point light needs one, because the
	 * engine finds the lights near each surface by their ranges.
	 */
	range: number;
	/** How fast the light fades with distance, at least 0. The default, 2, is the physical rate. */
	decay?: number;
	/**
	 * True makes the light cast shadows, like `setCastShadows(true)`. The default is false. Point
	 * lights cast them where the quality preset's `pointLightShadows` is on, as on High and Ultra.
	 */
	castShadows?: boolean;
	/** How the light's shadows draw, like `setShadow`. Each setting has a default. */
	shadow?: LightShadowOptions;
	/**
	 * The pattern that the light throws in every direction, as `setMap` takes it: the `pattern` of a
	 * lamp file that `readLampFile` of `@null3d/engine/lamps` read. The color and intensity scale
	 * it. Without it, the light is the same in every direction.
	 */
	map?: LightPattern;
}

/**
 * The shadows of a point or spot light. A spot light draws its casters' depth into a tile of the
 * shadow atlas, a view from the light that holds its cone. A point light draws into six tiles, one
 * for each face of a cube around it.
 *
 * @category api/lights
 */
export interface LightShadowOptions {
	/**
	 * How far each receiving surface moves toward the light before its shadow test, in world units,
	 * at least 0. A spot or point light applies it in full, however fine its tile's texels are. A
	 * surface takes this times the tangent of its angle to the light, up to twice it. Raise it when
	 * surfaces show stripes of shadow on themselves. The default is 0.01, 1 cm when a world unit is
	 * a meter, as the engine takes it. A scene in another unit, such as inches, scales it or scales
	 * its models to meters.
	 */
	bias?: number;
	/**
	 * How far each receiving surface moves along its normal before its shadow test, in world units,
	 * at least 0. A spot or point light applies it in full, however fine its tile's texels are. A
	 * surface takes this times the sine of its angle to the light. The default is 0.02, 2 cm when a
	 * world unit is a meter. A scene in another unit scales it or scales its models to meters.
	 */
	normalBias?: number;
	/**
	 * How much of the light's shadow it draws, from 0 for none to 1, the default, for all of it.
	 * The shader mixes each shadow lookup toward full light by the rest, so a change needs no new
	 * shader.
	 */
	intensity?: number;
	/**
	 * The size of the light as a glowing disc, as the angle in radians across it, from 0 to 0.2.
	 * Above 0, each shadow's edge is sharp where the caster touches the surface and widens with
	 * the distance between them, as real shadows do. A street lamp's globe, about 0.2 m across at
	 * 3 m, is 0.067 rad. The quality setting `softShadowSamples` gives the samples of each edge,
	 * and 0 there keeps every edge at the fixed width of `shadowFilter`. The default is 0, which
	 * costs nothing.
	 */
	angularSize?: number;
}

/**
 * Options for `scene.createSpotLight`.
 *
 * @category api/lights
 */
export interface SpotLightOptions extends Omit<PointLightOptions, 'map'> {
	/**
	 * The direction the light travels, relative to the parent. The default, (0, -1, 0), points
	 * straight down. It sets the light's rotation, so it wins over `rotation`.
	 */
	direction?: Vec3;
	/** A point the light turns toward. It wins over `direction`. */
	target?: Vec3;
	/**
	 * The angle in radians from the light's direction to the edge of its cone, above 0 and at most
	 * π/2. The default is π/3.
	 */
	angle?: number;
	/**
	 * The part of the cone, from 0 to 1, over which the light fades out toward the edge. The
	 * default, 0, gives a sharp edge.
	 */
	penumbra?: number;
	/**
	 * A picture that the light projects over its cone, such as a window frame, a gobo pattern or a
	 * projected photograph, as `setMap` takes it: sRGB pixels, or a texture. The color and
	 * intensity tint it. Without it, the light has one color in the cone.
	 */
	map?: LightImagePixels | Texture;
	/**
	 * True makes the light cast shadows, like `setCastShadows(true)`. The default is false. The
	 * quality preset's `shadowTiles` caps the lights that cast them at once.
	 */
	castShadows?: boolean;
	/** How the light's shadows draw, like `setShadow`. Each setting has a default. */
	shadow?: LightShadowOptions;
}

/**
 * Options for `scene.createHemisphereLight`.
 *
 * @category api/lights
 */
export interface HemisphereLightOptions extends NodeOptions {
	/** The color of the light from above. The default is white. */
	skyColor?: ColorInput;
	/** The color of the light from below. The default is white. */
	groundColor?: ColorInput;
	/** A factor that scales both colors. The default is 1. */
	intensity?: number;
	/**
	 * The unit of the intensity: `'lux'`, the light that reaches a surface. The intensity is in lux
	 * already, so it stays as it is.
	 */
	intensityUnit?: 'lux';
}

/**
 * Options for `scene.createRectAreaLight`.
 *
 * @category api/lights
 */
export interface RectAreaLightOptions extends LightOptions {
	/**
	 * The width in meters, along the light's X axis, above 0. The default is 1. The light's scale
	 * does not change it.
	 */
	width?: number;
	/** The height in meters, along the light's Y axis, above 0. The default is 1. */
	height?: number;
	/**
	 * The distance in meters from the light's middle where its light ends, above 0. Every area light
	 * needs one, because the engine finds the lights near each surface by their ranges.
	 */
	range: number;
	/**
	 * The direction the light leaves the rectangle in, relative to the parent: its -Z axis. The
	 * default, (0, -1, 0), points straight down. It sets the light's rotation, so it wins over
	 * `rotation`.
	 */
	direction?: Vec3;
	/** A point the light faces. It wins over `direction`. */
	target?: Vec3;
	/**
	 * A picture that the light shows over its area, such as a shop window or a screen, as
	 * `setImage` takes it. Without it, the light has one color.
	 */
	image?: LightImagePixels;
}

/**
 * Options for `scene.createTubeLight`.
 *
 * @category api/lights
 */
export interface TubeLightOptions extends LightOptions {
	/**
	 * The tube's length in meters, along the light's -Z axis, above 0. The default is 1. The
	 * light's scale does not change it.
	 */
	length?: number;
	/** The tube's radius in meters, above 0. The default is 0.025, a thin neon tube. */
	radius?: number;
	/**
	 * The distance in meters from the tube's middle where its light ends, above 0. Every area light
	 * needs one, because the engine finds the lights near each surface by their ranges.
	 */
	range: number;
	/**
	 * The direction the tube runs along, relative to the parent: its -Z axis. The default,
	 * (0, -1, 0), stands the tube upright. It sets the light's rotation, so it wins over `rotation`.
	 */
	direction?: Vec3;
	/** A point the tube points toward. It wins over `direction`. */
	target?: Vec3;
}

/** The options of any light, as the scene's shared create path reads them. */
type AnyLightOptions = LightOptions &
	Partial<Omit<SpotLightOptions, keyof LightOptions | 'intensityUnit'>> &
	Partial<Omit<RectAreaLightOptions & TubeLightOptions, keyof LightOptions>> &
	Pick<DirectionalLightOptions, 'shadow'> & { intensityUnit?: 'lumen' | 'lux' };

/**
 * The candela of one lumen of a point or spot light, by kind, as three.js's `power` and Filament
 * convert them: a point light spreads its lumens over the whole sphere, 4π steradians, and a spot
 * light over π, whatever its cone, so a narrower cone keeps the light's brightness.
 */
const CANDELA_PER_LUMEN: Readonly<Record<number, number>> = {
	[C.LIGHT_KIND_POINT]: 1 / (4 * Math.PI),
	[C.LIGHT_KIND_SPOT]: 1 / Math.PI,
};

/** The unit that each kind of light takes besides three.js's own. */
const LIGHT_UNITS: Readonly<Record<number, 'lumen' | 'lux'>> = {
	[C.LIGHT_KIND_DIRECTIONAL]: 'lux',
	[C.LIGHT_KIND_POINT]: 'lumen',
	[C.LIGHT_KIND_SPOT]: 'lumen',
	[C.LIGHT_KIND_HEMISPHERE]: 'lux',
	[C.LIGHT_KIND_AMBIENT]: 'lux',
};

/** The number of the next light in the scenes' lighting states. */
let nextLitKey = 1;

/**
 * The level of light of `values[index]` in steps of half a doubling, from 1 up, or 0 for none: what
 * the lighting state takes of a light's intensity or of a channel of its color. A change of less
 * than a factor of about 1.4 often keeps its step, so a light that flickers a little does not change
 * the state at each frame, and one that brightens or dims by more does. It reads the number from its
 * array and gives a small whole number, so no fraction crosses a call: on the browser's middle tier,
 * a fraction that crosses a call that is not inlined is boxed in a new object, in every frame of a
 * light whose intensity the sketch sets.
 */
function levelStep(values: Float64Array, index: number): number {
	const value = values[index] as number;
	if (!(value > 0)) return 0;
	const step = (Math.round(Math.log2(value) * 2) + 512) | 0;
	return step < 1 ? 1 : step > 1023 ? 1023 : step;
}

/**
 * The factor that turns an intensity in `unit` into three.js's unit for a light of `kind`: candela
 * for point and spot lights, and lux for the others. Without a unit, or in lux, the factor is 1.
 */
function intensityScale(kind: number, unit: 'lumen' | 'lux' | undefined): number {
	return unit === 'lumen' ? (CANDELA_PER_LUMEN[kind] ?? 1) : 1;
}

/** The numbers of a light's options, and their codes in the light table. */
const LIGHT_NUMBERS = [
	['intensity', C.LIGHT_VALUE_INTENSITY],
	['range', C.LIGHT_VALUE_RANGE],
	['decay', C.LIGHT_VALUE_DECAY],
	['angle', C.LIGHT_VALUE_ANGLE],
	['penumbra', C.LIGHT_VALUE_PENUMBRA],
	['width', C.LIGHT_VALUE_WIDTH],
	['height', C.LIGHT_VALUE_HEIGHT],
	['length', C.LIGHT_VALUE_WIDTH],
	['radius', C.LIGHT_VALUE_RADIUS],
] as const;

/**
 * Each light number's name, lowest and highest value, and its range in words, by its code, for the
 * development checks.
 */
const LIGHT_LIMITS: Record<number, readonly [string, number, number, string]> = {
	[C.LIGHT_VALUE_INTENSITY]: ['intensity', -Infinity, Infinity, 'a finite number'],
	[C.LIGHT_VALUE_RANGE]: ['range', Number.MIN_VALUE, Number.MAX_VALUE, 'above 0'],
	[C.LIGHT_VALUE_DECAY]: ['decay', 0, Number.MAX_VALUE, 'at least 0'],
	[C.LIGHT_VALUE_ANGLE]: ['angle', Number.MIN_VALUE, Math.PI / 2, 'above 0 and at most π/2'],
	[C.LIGHT_VALUE_PENUMBRA]: ['penumbra', 0, 1, 'from 0 to 1'],
	[C.LIGHT_VALUE_SHADOW_BIAS]: ['shadow bias', 0, Number.MAX_VALUE, 'at least 0'],
	[C.LIGHT_VALUE_SHADOW_NORMAL_BIAS]: ['shadow normal bias', 0, Number.MAX_VALUE, 'at least 0'],
	[C.LIGHT_VALUE_SHADOW_INTENSITY]: ['shadow intensity', 0, 1, 'from 0 to 1'],
	[C.LIGHT_VALUE_SHADOW_ANGULAR_SIZE]: [
		'shadow angular size',
		0,
		0.2,
		"from 0 to 0.2 radians. The real sun's is 0.0093",
	],
	[C.LIGHT_VALUE_SHADOW_CASCADES]: ['shadow cascades', 1, 4, 'a whole number from 1 to 4'],
	[C.LIGHT_VALUE_SHADOW_MAP_SIZE]: [
		'shadow map size',
		256,
		4096,
		'256, 512, 1,024, 2,048 or 4,096',
	],
	[C.LIGHT_VALUE_SHADOW_DISTANCE]: [
		'shadow distance',
		Number.MIN_VALUE,
		Number.MAX_VALUE,
		'above 0',
	],
	[C.LIGHT_VALUE_SHADOW_CONTACT]: ['contact shadow distance', 0, Number.MAX_VALUE, 'at least 0'],
	[C.LIGHT_VALUE_HERO_SIZE]: ['hero shadow tile size', 1024, 4096, '1,024, 2,048 or 4,096'],
	[C.LIGHT_VALUE_WIDTH]: ['width or length', Number.MIN_VALUE, Number.MAX_VALUE, 'above 0'],
	[C.LIGHT_VALUE_HEIGHT]: ['height', Number.MIN_VALUE, Number.MAX_VALUE, 'above 0'],
	[C.LIGHT_VALUE_RADIUS]: ['radius', Number.MIN_VALUE, Number.MAX_VALUE, 'above 0'],
};

/**
 * Checks one of a light's numbers against its limits in the light table, in development builds. It
 * is a module function, so a release build, which never calls it, leaves it out.
 */
function checkLightValue(light: Light, call: string, which: number, value: number): void {
	checkLive(call, light);
	const limits = LIGHT_LIMITS[which] as (typeof LIGHT_LIMITS)[number];
	// A required setting that the options left out arrives as undefined, which the range
	// test below reports in the light's own terms.
	if (typeof value === 'number') checkNumber(call, limits[0], value, light);
	// The shadow distance 0 is 'auto', and it stands in for the default.
	const auto = which === C.LIGHT_VALUE_SHADOW_DISTANCE && value === 0;
	// Cascades are whole, and map and tile sizes are powers of two.
	const whole =
		which === C.LIGHT_VALUE_SHADOW_CASCADES
			? Number.isInteger(value)
			: (which !== C.LIGHT_VALUE_SHADOW_MAP_SIZE && which !== C.LIGHT_VALUE_HERO_SIZE) ||
				(value & (value - 1)) === 0;
	if (!auto && !(value !== undefined && value >= limits[1] && value <= limits[2] && whole))
		throw new EngineError(
			'E1108',
			`${call}() got the ${limits[0]} ${value} on ${light.describe()}, which must be ${limits[3]}.`,
		);
}

/** The options of a directional light's shadows, and their codes in the light table. */
const SHADOW_NUMBERS = [
	['cascades', C.LIGHT_VALUE_SHADOW_CASCADES],
	['mapSize', C.LIGHT_VALUE_SHADOW_MAP_SIZE],
	['bias', C.LIGHT_VALUE_SHADOW_BIAS],
	['normalBias', C.LIGHT_VALUE_SHADOW_NORMAL_BIAS],
	['distance', C.LIGHT_VALUE_SHADOW_DISTANCE],
	['contactDistance', C.LIGHT_VALUE_SHADOW_CONTACT],
	['heroTileSize', C.LIGHT_VALUE_HERO_SIZE],
	['intensity', C.LIGHT_VALUE_SHADOW_INTENSITY],
	['angularSize', C.LIGHT_VALUE_SHADOW_ANGULAR_SIZE],
] as const;

/**
 * The light table's default numbers, by `LIGHT_VALUE_*`, which each light keeps in step with its
 * setters for the probe bake.
 */
const LIGHT_VALUE_DEFAULTS = new Float64Array(C.LIGHT_VALUE_SHADOW_ANGULAR_SIZE + 1);
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_INTENSITY] = 1;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_DECAY] = 2;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_ANGLE] = Math.PI / 3;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_SHADOW_NORMAL_BIAS] = 0.02;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_SHADOW_CASCADES] = 3;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_SHADOW_MAP_SIZE] = 2048;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_SHADOW_CONTACT] = 0.3;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_WIDTH] = 1;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_HEIGHT] = 1;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_RADIUS] = 0.025;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_HERO_SIZE] = 1024;
LIGHT_VALUE_DEFAULTS[C.LIGHT_VALUE_SHADOW_INTENSITY] = 1;

/** The direction a new directional or spot light points: straight down. */
const DOWN: Vec3 = [0, -1, 0];
/** The axis that a light's light travels along before the light turns: -Z, as a camera looks. */
const LIGHT_AXIS: Vec3 = [0, 0, -1];

/** The point (0, 0, 0), for objects created without a position. */
const ORIGIN: Vec3 = [0, 0, 0];

/**
 * Writes `value` at `i` as a whole number of cells in `cells` and the rest in `rest`, as the engine
 * core splits a 64-bit position: the nearest whole number of cells, so the rest is about half a
 * cell long at most, and a 32-bit float holds it to 0.03 mm or better.
 */
/**
 * The position that `writePosition` passes on as an array, made once: a caller's numbers go into it,
 * and the write reads them by index.
 */
const POSITION: Float64Array = new Float64Array(3);

function splitPosition(rest: Float32Array, cells: Int32Array, i: number, value: number): void {
	const cell = Math.floor(value / C.CELL_SIZE + 0.5);
	cells[i] = cell;
	rest[i] = value - cell * C.CELL_SIZE;
}

/** Views of the per-slot arrays and the command ring, which the scene keeps until the memory grows. */
interface SceneViews {
	/** Positions, 3 per slot: in large-world mode, the part that `positionCells` leaves. */
	readonly positions: Float32Array;
	/**
	 * In large-world mode, the whole cells of each position, 3 per slot: a position is these cells
	 * times the cell's size plus its 32-bit part. Undefined without the mode.
	 */
	readonly positionCells: Int32Array | undefined;
	readonly rotations: Float32Array;
	readonly scales: Float32Array;
	readonly radii: Float32Array;
	/** The centers of the local bounding spheres, 3 floats per slot. */
	readonly centers: Float32Array;
	readonly dirty: Uint32Array;
	readonly records: Uint32Array;
	readonly writeIndex: Uint32Array;
	readonly readIndex: Uint32Array;
	readonly ringCapacity: number;
}

/** The views of the per-slot arrays and the command ring, as the memory is now. */
function sceneViews(core: CoreMemory): SceneViews {
	const { glue } = core;
	const rows = glue.sceneCapacity() + 1;
	const cells = glue.sceneArrays(C.SCENE_FIELD_POSITION_CELLS);
	const ringCapacity = glue.commandRing(C.RING_FIELD_CAPACITY);
	return {
		positions: core.f32(glue.sceneArrays(C.SCENE_FIELD_POSITIONS), rows * 3),
		positionCells: cells ? core.i32(cells, rows * 3) : undefined,
		rotations: core.f32(glue.sceneArrays(C.SCENE_FIELD_ROTATIONS), rows * 4),
		scales: core.f32(glue.sceneArrays(C.SCENE_FIELD_SCALES), rows * 3),
		radii: core.f32(glue.sceneArrays(C.SCENE_FIELD_LOCAL_RADII), rows),
		centers: core.f32(glue.sceneArrays(C.SCENE_FIELD_LOCAL_CENTERS), rows * 3),
		dirty: core.u32(glue.sceneArrays(C.SCENE_FIELD_DIRTY_WORDS), Math.ceil(rows / 32)),
		ringCapacity,
		records: core.u32(glue.commandRing(C.RING_FIELD_RECORDS), ringCapacity * C.COMMAND_WORDS),
		writeIndex: core.u32(glue.commandRing(C.RING_FIELD_WRITE_INDEX), 1),
		readIndex: core.u32(glue.commandRing(C.RING_FIELD_READ_INDEX), 1),
	};
}

/** @internal Bits of a light's `shine`: its intensity is above 0. */
export const LIGHT_SHINE_INTENSITY = 1;
/** @internal Its color is above black. */
export const LIGHT_SHINE_COLOR = 2;
/** @internal Its ground color is above black: a hemisphere light's second color. */
export const LIGHT_SHINE_GROUND = 4;

/**
 * A node in the scene: position, rotation and scale, a parent, visibility.
 *
 * @category api/objects
 */
export class Object3D implements Described {
	/** @internal */
	destroyedFrame = -1;
	/**
	 * @internal The row of the scene arrays that the object's calls read and write: its slot, or,
	 * once it is destroyed, row 0, which no object has. So a call on a destroyed object never
	 * reaches the object that takes its slot, in any build, and costs nothing more.
	 */
	row: number;
	/**
	 * @internal The object's parent, as its create options or its last `setParent` gave it. A
	 * destroyed parent leaves the object a root, as in the engine core. `attachTo` sets it.
	 */
	parentObject: Object3D | null = null;
	/**
	 * @internal The objects whose `parentObject` this object is, from its first child on, so
	 * `scene.clone` walks a tree without a pass over the scene. Destroyed children leave it.
	 */
	childObjects: Set<Object3D> | undefined;
	/** @internal The object's flags (`FLAG_*`), as its create options and its setters gave them. */
	flags: number = C.FLAG_VISIBLE;
	/** @internal The object's layer mask, as its create options and `setLayers` gave it. */
	layerMask: number = C.LAYERS_DEFAULT;
	/** @internal The object's animator, when a model with animations created the object. */
	animation: Animator | undefined;
	/** @internal The object's pointer event handlers, from its first `on`. */
	pointerListeners: PointerListeners | undefined = undefined;

	/** @internal */
	constructor(
		/** @internal */ readonly scene: Scene,
		/**
		 * @internal The object's handle. Once the object is destroyed, it holds a generation that the
		 * core never gives a live object, so a later call never reaches another object in its slot.
		 */
		public handle: number,
		/** The name from the create options, or an empty string. */
		readonly name: string,
	) {
		this.row = handle & SLOT_MASK;
	}

	/** @internal */
	get slot(): number {
		return this.handle & SLOT_MASK;
	}

	/** @internal Cameras and lights point their -Z axis where they look; other objects +Z. */
	protected get looksDownMinusZ(): boolean {
		return false;
	}

	/** @internal What the object is to the scene's lighting rules: a mesh, a light, or neither. */
	get lightingRole(): number {
		return LIGHTING_NONE;
	}

	/** @internal The object's name in quotes, or "an object", as error messages show it. */
	get label(): string {
		return this.name ? `"${this.name}"` : 'an object';
	}

	/** The object's name and slot, as error messages show them. */
	describe(): string {
		return `${this.label} (slot ${this.slot})`;
	}

	/** Sets the position relative to the parent. */
	setPosition(x: number, y: number, z: number): void {
		if (DEV) {
			checkLive('setPosition', this);
			checkVector('setPosition', this, x, y, z);
		}
		this.scene.writePosition(this.row, x, y, z);
		this.scene.markDirty(this.row);
	}

	/**
	 * Sets the position and, when `rotation` is given, the rotation (a quaternion, x y z w), each
	 * from an array of numbers. A caller that keeps a pose in arrays of its own writes it this way:
	 * passing an array crosses the call without a number, where a number passed to a setter that
	 * the browser does not inline becomes an object of its own. The controls write a camera's pose
	 * so in every frame.
	 */
	setPose(position: Vec3Like, rotation?: QuatLike): void {
		if (DEV) {
			checkLive('setPose', this);
			checkVector(
				'setPose',
				this,
				position[0] as number,
				position[1] as number,
				position[2] as number,
			);
			if (rotation)
				checkVector(
					'setPose',
					this,
					rotation[0] as number,
					rotation[1] as number,
					rotation[2] as number,
					rotation[3] as number,
				);
		}
		const { scene } = this;
		if (rotation) {
			const r = scene.views.rotations;
			const i = this.row * 4;
			r[i] = rotation[0] as number;
			r[i + 1] = rotation[1] as number;
			r[i + 2] = rotation[2] as number;
			r[i + 3] = rotation[3] as number;
		}
		scene.writePositionFrom(this.row, position);
		scene.markDirty(this.row);
	}

	/** Sets the rotation as a quaternion (x, y, z, w). */
	setRotation(x: number, y: number, z: number, w: number): void {
		if (DEV) {
			checkLive('setRotation', this);
			checkVector('setRotation', this, x, y, z, w);
		}
		const r = this.scene.views.rotations;
		const i = this.row * 4;
		r[i] = x;
		r[i + 1] = y;
		r[i + 2] = z;
		r[i + 3] = w;
		this.scene.markDirty(this.row);
	}

	/** Sets the rotation from Euler angles in radians, turned about the axes in `order`. */
	setRotationEuler(x: number, y: number, z: number, order: EulerOrder = 'XYZ'): void {
		if (DEV) {
			checkLive('setRotationEuler', this);
			checkVector('setRotationEuler', this, x, y, z);
		}
		const r = this.scene.views.rotations;
		const i = this.row * 4;
		quaternionFromEuler(this.scene.scratch, x, y, z, order);
		r.set(this.scene.scratch, i);
		this.scene.markDirty(this.row);
	}

	/** Sets the scale on each axis. */
	setScale(x: number, y: number, z: number): void {
		if (DEV) {
			checkLive('setScale', this);
			checkVector('setScale', this, x, y, z);
		}
		const s = this.scene.views.scales;
		const i = this.row * 3;
		s[i] = x;
		s[i + 1] = y;
		s[i + 2] = z;
		this.scene.markDirty(this.row);
	}

	/**
	 * Turns the object toward a point. The point is in the parent's space: for a root object that is
	 * the world. Under a parent that is moved, turned or scaled, convert a world point with the
	 * parent's inverse world matrix first.
	 */
	lookAt(x: number, y: number, z: number): void {
		if (DEV) {
			checkLive('lookAt', this);
			checkVector('lookAt', this, x, y, z);
		}
		const eye = this.scene.eye;
		this.scene.readPosition(this.row, eye);
		const target = this.scene.target;
		target[0] = x;
		target[1] = y;
		target[2] = z;
		quaternionLookAt(this.scene.scratch, eye, target, this.looksDownMinusZ);
		this.scene.views.rotations.set(this.scene.scratch, this.row * 4);
		this.scene.markDirty(this.row);
	}

	/** Turns the object by `angle` radians about its own X axis. */
	rotateX(angle: number): void {
		this.turn('rotateX', rotateX, angle);
	}

	/** Turns the object by `angle` radians about its own Y axis. */
	rotateY(angle: number): void {
		this.turn('rotateY', rotateY, angle);
	}

	/** Turns the object by `angle` radians about its own Z axis. */
	rotateZ(angle: number): void {
		this.turn('rotateZ', rotateZ, angle);
	}

	/** Turns the object's rotation with one of the quaternion helpers' turns about its own axes. */
	private turn(call: string, by: Turn, angle: number): void {
		if (DEV) {
			checkLive(call, this);
			checkNumber(call, 'angle', angle, this);
		}
		const q = this.scene.scratch;
		this.scene.readRotation(this.row, q);
		by(q, q, angle);
		this.scene.views.rotations.set(q, this.row * 4);
		this.scene.markDirty(this.row);
	}

	/**
	 * Moves the object by (x, y, z) along its own axes. The object's rotation turns the vector, and
	 * its scale leaves it as it is, so `translate(0, 0, -1)` moves a camera 1 m forward.
	 */
	translate(x: number, y: number, z: number): void {
		if (DEV) {
			checkLive('translate', this);
			checkVector('translate', this, x, y, z);
		}
		const { scene } = this;
		const q = scene.scratch;
		scene.readRotation(this.row, q);
		const v = scene.eye;
		v[0] = x;
		v[1] = y;
		v[2] = z;
		transformQuat(v, v, q);
		const p = scene.target;
		scene.readPosition(this.row, p);
		scene.writePosition(
			this.row,
			(p[0] as number) + (v[0] as number),
			(p[1] as number) + (v[1] as number),
			(p[2] as number) + (v[2] as number),
		);
		scene.markDirty(this.row);
	}

	/** Copies the position relative to the parent into `out`. */
	getPosition(out: Vec3Like): void {
		if (DEV) checkLive('getPosition', this);
		this.scene.readPosition(this.row, out);
	}

	/** Copies the rotation relative to the parent into `out`, as a quaternion (x, y, z, w). */
	getRotation(out: QuatLike): void {
		if (DEV) checkLive('getRotation', this);
		this.scene.readRotation(this.row, out);
	}

	/** Copies the world position of the frame that last ran into `out`. */
	getWorldPosition(out: Vec3Like): void {
		if (DEV) checkLive('getWorldPosition', this);
		const m = this.scene.worldMatrix(this, 'getWorldPosition');
		out[0] = m[3] as number;
		out[1] = m[7] as number;
		out[2] = m[11] as number;
	}

	/**
	 * Copies the world rotation of the frame that last ran into `out`, as a quaternion (x, y, z, w).
	 * It is the rotation part of the world matrix, which `mat4.decompose` splits off.
	 */
	getWorldQuaternion(out: QuatLike): void {
		if (DEV) checkLive('getWorldQuaternion', this);
		const { scene } = this;
		const m = scene.worldColumns(this, 'getWorldQuaternion');
		decompose(scene.eye, out, scene.target, m);
	}

	/**
	 * Copies the world matrix of the frame that last ran into `out`: 16 numbers, column by column,
	 * as `mat4` holds them. Its translation keeps full precision far from the origin when `out` is
	 * a plain array or a `Float64Array`.
	 */
	getWorldMatrix(out: Mat4Like): void {
		if (DEV) checkLive('getWorldMatrix', this);
		copyMatrix(out, this.scene.worldColumns(this, 'getWorldMatrix'));
	}

	/**
	 * Moves the object under another, or to the root with null, from the next frame. By default it
	 * keeps its position, rotation and scale relative to the parent, so its place in the world
	 * changes with the new parent. With `keepWorld: true` it keeps its place in the world instead.
	 */
	setParent(parent: Object3D | null, options?: ParentOptions): void {
		if (DEV) {
			checkLive('setParent', this);
			if (parent) {
				checkLive('setParent', parent, true);
				if (parent.scene !== this.scene)
					throw new EngineError(
						'E1103',
						`setParent() got ${parent.describe()}, which is not from this engine.`,
					);
				if (parent === this)
					throw new EngineError('E1104', `setParent() would put ${this.describe()} under itself.`);
			}
		}
		const keep = options?.keepWorld ? C.COMMAND_KEEP_WORLD : 0;
		this.scene.command(C.COMMAND_SET_PARENT, this.handle, parent?.handle ?? 0, keep, 'setParent');
		this.attachTo(parent);
		this.scene.lightingEdits++;
	}

	/**
	 * The object's parent, or null for a root object. A destroyed parent leaves the object a
	 * root object.
	 */
	getParent(): Object3D | null {
		if (DEV) checkLive('getParent', this);
		return this.liveParent;
	}

	/** @internal Records `parent` as the object's parent, in both objects. */
	attachTo(parent: Object3D | null): void {
		this.parentObject?.childObjects?.delete(this);
		this.parentObject = parent;
		if (parent) {
			parent.childObjects ??= new Set();
			parent.childObjects.add(this);
		}
	}

	/** @internal The live parent, or null for a root. */
	get liveParent(): Object3D | null {
		const parent = this.parentObject;
		return parent && parent.destroyedFrame === -1 ? parent : null;
	}

	/**
	 * @internal A new wrapper of the same kind for the object with `handle`, with the settings that
	 * live on the wrapper, for `scene.clone`.
	 */
	twin(handle: number): Object3D {
		const kind = this.constructor as ObjectClass<Object3D>;
		return new kind(this.scene, handle, this.name);
	}

	/** @internal Sets or clears flags on the wrapper's copy of the object's flags. */
	keepFlag(flag: number, on: boolean): void {
		this.flags = on ? this.flags | flag : this.flags & ~flag;
	}

	/** Hides or shows the object and everything under it. */
	setVisible(visible: boolean): void {
		if (DEV) checkLive('setVisible', this);
		this.scene.command(C.COMMAND_SET_VISIBLE, this.handle, visible ? 1 : 0, 0, 'setVisible');
		if ((this.flags & C.FLAG_VISIBLE) !== (visible ? C.FLAG_VISIBLE : 0))
			this.scene.lightingEdits++;
		this.keepFlag(C.FLAG_VISIBLE, visible);
		if (this instanceof Light) this.scene.noteLight(this);
	}

	/**
	 * Puts the object on the layers of a 32-bit mask: bit n puts it on layer n, so `1 << 2` is
	 * layer 2 and `0b101` is layers 0 and 2. A camera draws the object only when their masks share
	 * a layer. The object's children keep their own layers. A new mask needs no rebuild.
	 */
	setLayers(mask: number): void {
		if (DEV) {
			checkLive('setLayers', this);
			checkLayers('setLayers', mask, this);
		}
		this.scene.command(C.COMMAND_SET_LAYERS, this.handle, mask >>> 0, 0, 'setLayers');
		if (this.layerMask !== mask >>> 0) this.scene.lightingEdits++;
		this.layerMask = mask >>> 0;
	}

	/**
	 * The object's layer mask, as `setLayers` or its create options set it: bit n puts it on layer
	 * n.
	 */
	getLayers(): number {
		if (DEV) checkLive('getLayers', this);
		return this.layerMask;
	}

	/** Makes the object dynamic or static from the next frame. See `NodeOptions.dynamic`. */
	setDynamic(dynamic: boolean): void {
		if (DEV) {
			checkLive('setDynamic', this);
			this.scene.unmarkedWrites?.watch(this, !dynamic);
		}
		this.scene.command(C.COMMAND_SET_DYNAMIC, this.handle, dynamic ? 1 : 0, 0, 'setDynamic');
		this.keepFlag(C.FLAG_DYNAMIC, dynamic);
	}

	/**
	 * The object's animator, which plays the clips of the model that created the object. An object
	 * without animation clips has none, and the call throws.
	 */
	animator(): Animator {
		if (DEV) checkLive('animator', this);
		if (this.animation === undefined)
			throw new EngineError(
				'E1218',
				`animator() was called on ${this.describe()}, which has no animation clips.`,
			);
		return this.animation;
	}

	/** Removes the object at the next frame. Its children become roots. */
	destroy(): void {
		if (DEV) {
			checkLive('destroy', this);
			this.scene.unmarkedWrites?.watch(this, false);
		}
		this.animation?.release();
		this.scene.forgetListeners(this);
		// The core checks the handle's generation, so a second destroy frees no other object, even
		// once the slot's generations have come round.
		this.scene.command(C.COMMAND_DESTROY, this.handle, 0, 0, 'destroy');
		if (this.destroyedFrame === -1) this.scene.watcher?.remove(this);
		this.destroyedFrame = this.scene.frame;
		if (this instanceof Light) this.scene.noteLight(this);
		this.scene.lightingEdits++;
		this.row = 0;
		this.parentObject?.childObjects?.delete(this);
		this.scene.forget(this);
		this.handle |= C.HANDLE_DEAD_GENERATION << C.HANDLE_SLOT_BITS;
	}

	/**
	 * Calls `handler` for each pointer event of `type` on the object: 'click', 'pointerdown',
	 * 'pointerup', 'pointermove', 'pointerenter' or 'pointerleave'. An event on a child goes on to
	 * its parents, so a handler on a model's group hears clicks on all its parts. The engine casts
	 * a ray from the frame that was on screen at each event, against objects where they are now.
	 * Handlers run on the sketch's thread at the start of the next frame, before `onUpdate`.
	 */
	on(type: ObjectEventType, handler: ObjectEventHandler): void {
		if (DEV) checkLive('on', this);
		this.scene.pointerEvents.add(this, type, handler);
	}

	/** Removes a handler that `on` added for events of `type`. */
	off(type: ObjectEventType, handler: ObjectEventHandler): void {
		this.scene.pointerEvents.remove(this, type, handler);
	}

	/** @internal The parent that the object's pointer events go on to. */
	pointerParent(): PointerTarget | null {
		return this.liveParent;
	}

	/** @internal Sets or clears one of the object's flags from the next frame. */
	protected setFlag(call: string, flag: number, on: boolean): void {
		if (DEV) checkLive(call, this);
		this.scene.command(C.COMMAND_SET_FLAGS, this.handle, flag, on ? flag : 0, call);
		if (
			((this.flags & flag) !== 0) !== on &&
			(flag === C.FLAG_CAST_SHADOWS || flag === C.FLAG_RECEIVE_SHADOWS)
		)
			this.scene.lightingEdits++;
		this.keepFlag(flag, on);
	}

	/**
	 * Replaces the object's bounding sphere, which culling and the light's hero shadow test, with a
	 * sphere of your own: `center` relative to the object's origin, and `radius`, both before the
	 * object's scale. Use it when a shader moves vertices outside a mesh's sphere. A mesh takes its
	 * mesh's sphere at first, and `setMesh` gives that back; a group has none, so it needs a sphere
	 * of its own wherever one is read, as the hero shadow that names it reads it. In development
	 * builds, throws E1203 for a value that is not finite, and E1108 for a negative radius.
	 */
	setBounds(center: Vec3Like, radius: number): void {
		const x = center[0] as number;
		const y = center[1] as number;
		const z = center[2] as number;
		if (DEV) {
			checkLive('setBounds', this);
			checkVector('setBounds', this, x, y, z);
			checkNumber('setBounds', 'radius', radius, this);
			if (radius < 0)
				throw new EngineError(
					'E1108',
					`setBounds() got the radius ${radius} on ${this.describe()}, below 0.`,
				);
		}
		this.scene.writeBounds(this.row, x, y, z, radius);
		if (DEV) this.scene.unmarkedWrites?.boundsWritten(this);
		// A new bounds can move a light's reach and the large-surface rule.
		this.scene.lightingEdits++;
		this.setFlag('setBounds', C.FLAG_CUSTOM_BOUNDS, true);
	}
}

/**
 * An empty node, for hierarchy.
 *
 * @category api/objects
 */
export class Group extends Object3D {}

/**
 * The group that holds a copy of a model, which `scene.instantiate` returns. Its children are the
 * copies of the file's root nodes.
 *
 * @category api/scene
 */
export class PrefabInstance extends Group {
	/** @internal The copy's objects: this group, then one for each node, in the file's order. */
	objects: readonly Object3D[] = [];
	/**
	 * The instance batches of the nodes with instancing of their own, as the file gives them. Their
	 * rows are placed in the world when the copy is created, and they do not move with the group.
	 */
	batches: readonly InstanceBatch[] = [];
	/**
	 * The rows each batch drew with when the copy was hidden, by the batch's place in `batches`. The
	 * array is made once, at the first hide of a copy that has batches, and kept, so a sketch that
	 * toggles visibility every frame allocates nothing.
	 */
	private shownRows: number[] | undefined;
	/** True while the copy's batch rows are hidden. */
	private rowsHidden = false;

	/**
	 * Hides or shows the whole copy: this group, every object that it holds, and the rows of its
	 * instance batches, which draw apart from the group. A batch draws the row count that it had
	 * when the copy was hidden once the copy shows again. A copy without instance batches, or one
	 * that is already in this state, makes nothing.
	 */
	override setVisible(visible: boolean): void {
		super.setVisible(visible);
		if (visible === !this.rowsHidden) return;
		if (!visible) {
			if (this.batches.length === 0) return;
			let shown = this.shownRows;
			if (shown === undefined) shown = this.shownRows = new Array<number>(this.batches.length);
			for (let k = 0; k < this.batches.length; k++) {
				const batch = this.batches[k] as InstanceBatch;
				shown[k] = batch.activeRows;
				if (batch.destroyedFrame < 0) batch.setActiveCount(0);
			}
			this.rowsHidden = true;
			return;
		}
		this.rowsHidden = false;
		const shown = this.shownRows as number[];
		for (let k = 0; k < this.batches.length; k++) {
			const batch = this.batches[k] as InstanceBatch;
			if (batch.destroyedFrame < 0) batch.setActiveCount(shown[k] ?? batch.count);
		}
	}

	/**
	 * The copy's first object with `name`, in the file's order, which is not destroyed, or
	 * undefined. It searches the copy's objects, so call it at setup.
	 */
	find(name: string): Object3D | undefined {
		for (const object of this.objects)
			if (object !== this && object.name === name && object.destroyedFrame === -1) return object;
		return undefined;
	}

	/**
	 * Removes the whole copy at the next frame: this group, every object that the copy created and
	 * that is not destroyed yet, and its instance batches. Objects that the sketch put under the
	 * copy later become roots, as children of any destroyed object do.
	 */
	override destroy(): void {
		super.destroy();
		for (const object of this.objects)
			if (object !== this && object.destroyedFrame < 0) object.destroy();
		for (const batch of this.batches) if (batch.destroyedFrame < 0) batch.destroy();
	}

	/**
	 * Outlines every mesh of the copy, or stops, as `Mesh.setOutlined` does for one mesh: the
	 * whole model takes one outline. The copy's instance batches take none.
	 */
	setOutlined(outlined: boolean): void {
		for (const object of this.objects)
			if (object instanceof Mesh && object.destroyedFrame < 0) object.setOutlined(outlined);
	}
}

/**
 * A drawn object: a mesh and a material.
 *
 * @category api/objects
 */
export class Mesh extends Object3D {
	/** @internal The shape, as the create options or `setMesh` gave it. */
	mesh: MeshGeometry | undefined;
	/** @internal The material, as the create options or `setMaterial` gave it. */
	material: Material | undefined;
	/** @internal The render order, as `setRenderOrder` gave it. */
	renderOrder = 0;
	/** @internal The bias of the threshold that picks the levels, as `setLevelBias` gave it. */
	levelBias = 1;
	/** @internal The distances between which the mesh draws, as `setDrawRange` gave them. */
	drawRange: readonly [number, number] = [0, Number.POSITIVE_INFINITY];
	/** @internal The mesh's block of morph weights in the engine core, plus one, or 0 for none. */
	morphBlock = 0;
	/** @internal The place of the block's first weight in the core's table of morph weights. */
	morphFirst = 0;
	/** @internal The weights that the block holds: the mesh's morph targets, or 0. */
	morphCount = 0;
	/**
	 * @internal The first joint of the model's skeleton that animates the weights, or -1 when no
	 * clip of the model animates them.
	 */
	morphJoint = -1;

	/**
	 * The number that a custom material's WGSL reads as `object.id` for this mesh. No other live
	 * mesh or batch has it. Pass it to a uniform to pick out this mesh in a shader. It is 0 once the
	 * mesh is destroyed.
	 */
	get shaderId(): number {
		return this.row;
	}

	/** @internal */
	override get lightingRole(): number {
		return LIGHTING_MESH;
	}

	/** @internal */
	override twin(handle: number): Object3D {
		const twin = super.twin(handle) as Mesh;
		twin.mesh = this.mesh;
		twin.material = this.material;
		twin.renderOrder = this.renderOrder;
		twin.levelBias = this.levelBias;
		twin.drawRange = this.drawRange;
		twin.morphJoint = this.morphJoint;
		return twin;
	}

	/**
	 * Sets how far the mesh moves toward one of its morph targets, from the next frame: 0 keeps
	 * the target's shape out, 1 adds all of it, and other numbers scale it. `target` is the target's
	 * number, from 0, or its name. A clip that animates the weight blends its own value with this
	 * one while it plays, and this one holds when no clip moves it. A WebGL2 device draws a
	 * preset's count of each mesh's largest weights (the `morphTargets` quality setting). Throws
	 * E1218 for a target that the mesh does not have, and E1203 for a weight that is not a finite
	 * number.
	 */
	setMorphWeight(target: number | string, weight: number): void {
		const k = this.morphIndex('setMorphWeight', target);
		if (DEV) checkNumber('setMorphWeight', 'weight', weight, this);
		this.scene.morphWeights()[this.morphFirst + k] = weight;
	}

	/**
	 * The weight of one of the mesh's morph targets, as `setMorphWeight` or the model's file set
	 * it, without what a playing clip adds. Throws E1218 for a target that the mesh does not have.
	 */
	getMorphWeight(target: number | string): number {
		return this.scene.morphWeights()[
			this.morphFirst + this.morphIndex('getMorphWeight', target)
		] as number;
	}

	/**
	 * The number of the morph target that `target` names. A whole number below the target count
	 * takes the short path, which the browser can inline into a sketch's frame code.
	 */
	private morphIndex(call: string, target: number | string): number {
		return typeof target === 'number' && target >>> 0 === target && target < this.morphCount
			? target
			: this.morphTarget(call, target);
	}

	/** The number of a morph target that `target` names, or E1218 when the mesh lacks it. */
	private morphTarget(call: string, target: number | string): number {
		if (DEV) checkLive(call, this);
		const names = this.mesh?.morphTargetNames ?? [];
		const k = typeof target === 'string' ? names.indexOf(target) : target;
		if (Number.isInteger(k) && k >= 0 && k < this.morphCount) return k;
		const has =
			this.morphCount === 0
				? 'which has no morph targets'
				: `which has ${this.morphCount} morph targets${names.length > 0 ? `: ${names.join(', ')}` : ''}`;
		throw new EngineError(
			'E1218',
			`${call}() got ${typeof target === 'string' ? `"${target}"` : target}, which names no morph target of ${this.describe()}, ${has}.`,
		);
	}

	/** Removes the object at the next frame, and frees its morph weights. Its children become roots. */
	override destroy(): void {
		const held = this.destroyedFrame < 0 ? this.material : undefined;
		super.destroy();
		this.scene.moveMaterialUser(held, undefined, 'destroy');
		this.scene.releaseMorph(this);
	}

	/** Changes the material from the next frame. */
	setMaterial(material: Material): void {
		if (DEV) {
			checkLive('setMaterial', this);
			checkSameEngine('setMaterial', 'material', material.core, this.scene);
		}
		// A displaced material moves vertices past the mesh's sphere, so the bounds grow to hold them.
		const margin = material.boundsMargin;
		const { mesh } = this;
		const own = this.flags & C.FLAG_CUSTOM_BOUNDS;
		if (mesh && !own && margin !== (this.material?.boundsMargin ?? 0)) {
			const [x, y, z] = mesh.center;
			this.scene.writeBounds(this.row, x, y, z, mesh.radius + margin);
			if (DEV) this.scene.unmarkedWrites?.boundsWritten(this);
		}
		this.scene.command(C.COMMAND_SET_MATERIAL, this.handle, material.id, 0, 'setMaterial');
		if (this.destroyedFrame < 0)
			this.scene.moveMaterialUser(this.material, material, 'setMaterial');
		// A copy that drew with a material that draws the base level alone was not counted.
		const counted = this.material !== undefined && !this.material.wholeOnly;
		if (material !== this.material) this.scene.lightingEdits++;
		this.material = material;
		mesh?.drawnWith(material, counted ? 0 : 1, 'setMaterial');
		this.scene.warnOfRestShape(this);
	}

	/**
	 * Changes the shape from the next frame. The mesh's bounds replace the object's, so call
	 * `setBounds` again after this when the object needs bounds of its own.
	 */
	setMesh(mesh: MeshGeometry): void {
		if (DEV) {
			checkLive('setMesh', this);
			checkSameEngine('setMesh', 'mesh', mesh.core, this.scene);
		}
		const [x, y, z] = mesh.center;
		this.scene.writeBounds(this.row, x, y, z, mesh.radius + (this.material?.boundsMargin ?? 0));
		if (DEV) this.scene.unmarkedWrites?.boundsWritten(this);
		this.scene.command(C.COMMAND_SET_MESH, this.handle, mesh.id, 0, 'setMesh');
		if (mesh !== this.mesh) this.scene.lightingEdits++;
		this.mesh = mesh;
		if (this.material) mesh.drawnWith(this.material, 1, 'setMesh');
		this.keepFlag(C.FLAG_CUSTOM_BOUNDS, false);
		// A mesh of as many morph targets keeps its weights; another gets weights of its own.
		if (mesh.morphTargets !== this.morphCount) {
			this.scene.releaseMorph(this);
			const block = this.scene.makeMorph(this, mesh, undefined, 'setMesh');
			if (block !== 0) this.scene.command(C.COMMAND_SET_MORPH, this.handle, block, 0, 'setMesh');
		}
	}

	/**
	 * Makes the mesh cast the shadows of the lights that cast them, or stop. The default is false.
	 * A change rebuilds the engine's tables of what it draws, as a new material does.
	 */
	setCastShadows(cast: boolean): void {
		this.setFlag('setCastShadows', C.FLAG_CAST_SHADOWS, cast);
	}

	/**
	 * Makes shadows fall on the mesh, or stop. The default is false. Unlit materials show no
	 * shadows. A change rebuilds the engine's tables of what it draws, as a new material does.
	 */
	setReceiveShadows(receive: boolean): void {
		this.setFlag('setReceiveShadows', C.FLAG_RECEIVE_SHADOWS, receive);
	}

	/**
	 * Draws an outline around the mesh, or stops. The outline shows while `post.set({ outline })`
	 * turns outlines on, and every outlined mesh takes its settings. The default is false. A change
	 * rebuilds the engine's tables of what it draws, as a new material does.
	 */
	setOutlined(outlined: boolean): void {
		this.setFlag('setOutlined', C.FLAG_OUTLINED, outlined);
	}

	/**
	 * Makes the mesh block the view, or keeps it from blocking. On WebGL2, while the
	 * `softwareOcclusion` quality setting is on, the job workers draw each blocker into a small
	 * depth buffer every frame, and the engine skips every object that lies wholly behind the
	 * blockers. Only meshes marked true block there, and the meshes of a model file that the asset
	 * tool gave blockers. Mark large, solid meshes that hide much of the scene, such as buildings
	 * and walls, whose mesh has at most 4,096 triangles. A mesh that the asset tool gave a blocker
	 * draws that blocker instead, a few boxes inside the mesh, whatever the mesh's own size. A
	 * blocker's mesh must lie inside what the object draws, as the object's own mesh does. On WebGPU,
	 * while the `gpuOcclusion` setting is on, every opaque mesh may block without a mark: the GPU
	 * draws the depth of those that showed in the last frame and look large on the screen, and
	 * skips every object wholly behind them. False keeps the mesh from blocking there too. Objects
	 * that blend, cut holes with an alpha mask or use a custom material never block, whatever this
	 * says, nor do skinned ones on WebGL2. A change needs no rebuild of the engine's tables.
	 */
	setOccluder(occluder: boolean): void {
		const call = 'setOccluder';
		if (DEV) checkLive(call, this);
		const mask = C.FLAG_OCCLUDER | C.FLAG_NOT_OCCLUDER;
		const value = occluder ? C.FLAG_OCCLUDER : C.FLAG_NOT_OCCLUDER;
		this.scene.command(C.COMMAND_SET_FLAGS, this.handle, mask, value, call);
		this.keepFlag(C.FLAG_OCCLUDER, occluder);
		this.keepFlag(C.FLAG_NOT_OCCLUDER, !occluder);
	}

	/**
	 * Sets the order in which the mesh draws among blended objects, lower first. Objects of one
	 * order draw farthest first. The default is 0. The engine orders opaque and masked objects
	 * itself.
	 */
	setRenderOrder(order: number): void {
		if (DEV) {
			checkLive('setRenderOrder', this);
			checkNumber('setRenderOrder', 'order', order, this);
		}
		const bits = this.scene.floatBits(order);
		this.scene.command(C.COMMAND_SET_RENDER_ORDER, this.handle, bits, 0, 'setRenderOrder');
		this.renderOrder = order;
	}

	/**
	 * Raises or lowers the threshold that picks this mesh's levels of detail, as the inverse of
	 * Godot's `lod_bias`: a Godot bias of 2 is about a null3D bias of 0.5. A bias above 1 makes
	 * every switch happen nearer, so the object draws
	 * coarser levels. A bias below 1 keeps its detail, which a hero object wants. The bias
	 * multiplies the threshold of the level switches and of the distance at which the object
	 * hides, so both move by the same factor. The default is 1. The object's mesh needs levels
	 * (`setLevels`). A change rebuilds the engine's tables of what it draws, as a new material
	 * does. Throws E1203 for a value that is not finite, and E1108 for a bias of 0 or below.
	 */
	setLevelBias(bias: number): void {
		if (DEV) {
			checkLive('setLevelBias', this);
			checkNumber('setLevelBias', 'bias', bias, this);
			if (bias <= 0)
				throw new EngineError(
					'E1108',
					`setLevelBias() got ${bias} on ${this.describe()}, not a number above 0.`,
				);
		}
		const bits = this.scene.floatBits(bias);
		this.scene.command(C.COMMAND_SET_LEVEL_BIAS, this.handle, bits, 0, 'setLevelBias');
		this.levelBias = bias;
	}

	/**
	 * Sets the distances between which the mesh draws, as Godot's visibility range and Bevy's
	 * `VisibilityRange` do: nothing nearer than `start`, which is 0 for none, and nothing past
	 * `end`, which is `Infinity` for none. Each edge fades over a short band, so a mesh that fades
	 * in or out does not pop. A mesh whose bounds leave the range costs no draw at all. The
	 * default draws at every distance. The `lodFade` quality setting turns the bands off on Low.
	 * Throws E1203 for a start that is not finite, or an end that is neither finite nor `Infinity`.
	 * Throws E1108 for a start below 0 or an end not above the start.
	 */
	setDrawRange(start: number, end: number): void {
		if (DEV) {
			checkLive('setDrawRange', this);
			checkDrawRange('setDrawRange', start, end, this);
		}
		this.scene.command(
			C.COMMAND_SET_DRAW_RANGE,
			this.handle,
			this.scene.floatBits(start),
			this.scene.floatBits(end),
			'setDrawRange',
		);
		this.drawRange = [start, end];
	}

	/**
	 * With false, the engine draws the mesh even where its bounds are out of view. The default is
	 * true. For vertices that a shader moves, larger bounds from `setBounds` cost less.
	 */
	setFrustumCulled(culled: boolean): void {
		this.setFlag('setFrustumCulled', C.FLAG_UNCULLED, !culled);
	}
}

/** True for a mesh whose draw range is not the default, which draws at every distance. */
function hasDrawRange({ drawRange: [start, end] }: Mesh): boolean {
	return start !== 0 || end !== Number.POSITIVE_INFINITY;
}

/**
 * Throws E1108 when a draw range is not a start at or above 0 below its end. The end may be
 * infinite, which means no far edge. Call it inside `if (DEV)`.
 */
function checkDrawRange(call: string, start: number, end: number, target: Described): void {
	checkNumber(call, 'start', start, target);
	if (end !== Number.POSITIVE_INFINITY) checkNumber(call, 'end', end, target);
	if (!(start >= 0 && start < end))
		throw new EngineError(
			'E1108',
			`${call}() got ${start} and ${end} on ${target.describe()}, not a start at or above 0 and below the end.`,
		);
}

/** Throws E1103 when a mesh or a material comes from another engine. Call it inside `if (DEV)`. */
function checkSameEngine(
	call: string,
	kind: 'mesh' | 'material' | 'model',
	core: CoreMemory,
	scene: Scene,
): void {
	if (core !== scene.core)
		throw new EngineError('E1103', `${call}() got a ${kind} that is not from this engine.`);
}

/** What a material's shading draws besides a mesh, or undefined for a material that draws meshes. */
function batchOnlyShading(shading: number): string | undefined {
	if (shading === C.SHADING_SPRITE) return 'sprite';
	if (shading === C.SHADING_LINE || shading === C.SHADING_LINE_LIT) return 'line';
	if (
		shading === C.SHADING_PARTICLE ||
		shading === C.SHADING_PARTICLE_LIT ||
		shading === C.SHADING_PARTICLE_STRIP ||
		shading === C.SHADING_PARTICLE_STRIP_LIT
	)
		return 'particle';
	return undefined;
}

/**
 * An object that the scene can be drawn from. `scene.setActiveCamera` picks the camera that the
 * canvas shows. A camera is a `PerspectiveCamera` or an `OrthographicCamera`, and
 * `isOrthographic` tells them apart.
 *
 * @category api/cameras
 */
export abstract class Camera extends Object3D {
	/** True for an `OrthographicCamera`, false for a `PerspectiveCamera`. */
	abstract readonly isOrthographic: boolean;

	/** @internal The layers of the objects the camera draws. */
	layers: number = C.LAYERS_DEFAULT;
	/** @internal The lens as the frame cameras keep it, which `updateLens` writes. */
	readonly lens = new Float64Array(LENS_FLOATS);
	/** @internal The lens shift across and up, which `lensShift` gives. */
	protected readonly shift: [number, number] = [0, 0];

	/** @internal */
	constructor(
		scene: Scene,
		handle: number,
		name: string,
		private nearPlane: number,
		private farPlane: number,
	) {
		super(scene, handle, name);
	}

	protected override get looksDownMinusZ(): boolean {
		return true;
	}

	/** The distance to the near clipping plane. */
	get near(): number {
		return this.nearPlane;
	}

	/** The distance to the far clipping plane. */
	get far(): number {
		return this.farPlane;
	}

	/**
	 * Sets the layers the camera draws, as a 32-bit mask: it draws the objects whose masks share a
	 * layer with it. The default, 1, draws layer 0, where every object starts.
	 */
	override setLayers(mask: number): void {
		super.setLayers(mask);
		this.layers = mask >>> 0;
		this.scene.lensChanged(this);
	}

	/** Sets the distances to the near and far clipping planes. */
	setNearFar(near: number, far: number): void {
		if (DEV) {
			checkLive('setNearFar', this);
			checkNearFar('setNearFar', near, far, !this.isOrthographic, this);
		}
		this.nearPlane = near;
		this.farPlane = far;
		this.scene.lensChanged(this);
	}

	/**
	 * The lens shift: how far the view sits right of and above the camera's axis, as fractions of the
	 * view's width and height. The array is the camera's own and changes with `setLensShift`, so
	 * copy it to keep a value.
	 */
	get lensShift(): readonly [number, number] {
		return this.shift;
	}

	/**
	 * Moves the view off the camera's axis, as a shift lens on a real camera does: right by `x`
	 * times the view's width, and up by `y` times its height. The perspective stays as it is, so the
	 * image is a crop of a wider view from the same place. A shift of 0.25 across puts the camera's
	 * axis, and a `target` it looks at, a quarter of the width left of the middle. Culling,
	 * shadows, picking, `screenToRay`, `worldToScreen`, views and labels all follow the shifted
	 * view. The default is no shift. It allocates nothing.
	 */
	setLensShift(x: number, y: number): void {
		if (DEV) {
			checkLive('setLensShift', this);
			checkNumber('setLensShift', 'x', x, this);
			checkNumber('setLensShift', 'y', y, this);
		}
		this.shift[0] = x;
		this.shift[1] = y;
		this.scene.lensChanged(this);
	}

	/**
	 * Writes the ray from the camera through a point on the canvas into `out`: `x` and `y` are CSS
	 * pixels from the canvas's top-left corner, as `input.pointer` gives them. A perspective ray
	 * starts at the camera, and an orthographic ray on the near plane. The direction has length 1.
	 *
	 * When the point is the position of the pointer or a finger from `input`, the ray uses the
	 * camera of the frame that was on screen at that event, if the engine still keeps it. It keeps
	 * the last four views, and frames in a row with the same view count as one. So a click during
	 * a fast pan picks what the user saw. Any other point uses the camera of the
	 * frame that last ran, with its lens as it is now. Objects stay where they are now, so a moving
	 * object can be up to a frame of its motion away from where the user saw it.
	 */
	screenToRay(x: number, y: number, out: Ray): void {
		if (DEV) {
			checkLive('screenToRay', this);
			checkNumber('screenToRay', 'x', x, this);
			checkNumber('screenToRay', 'y', y, this);
		}
		this.scene.frameCameras.screenToRay(this, x, y, out, 'screenToRay');
	}

	/**
	 * Writes where a point in the world lies on the canvas into `out`: x and y in CSS pixels from the
	 * canvas's top-left corner, then the point's depth, its distance in front of the camera along the
	 * view. A depth below 0 puts the point behind the camera, where x and y have no meaning. It uses
	 * the camera of the frame that last ran, with its lens as it is now, so in `onLateUpdate` it
	 * places points where the frame draws them.
	 */
	worldToScreen(point: Vec3Like, out: Vec3Like): void {
		if (DEV) {
			checkLive('worldToScreen', this);
			checkVector(
				'worldToScreen',
				this,
				point[0] as number,
				point[1] as number,
				point[2] as number,
			);
		}
		this.scene.frameCameras.worldToScreen(this, point, out, 'worldToScreen');
	}

	/** @internal Writes the lens into `lens`, after each change of its values. */
	updateLens(): void {
		const lens = this.lens;
		this.writeLensShape(lens);
		lens[LENS_NEAR] = this.nearPlane;
		lens[LENS_FAR] = this.farPlane;
		lens[LENS_SHIFT_X] = this.shift[0];
		lens[LENS_SHIFT_Y] = this.shift[1];
	}

	/** @internal Gives a copy of this camera the layers and the lens shift that this one has. */
	protected copyLensTo(twin: Camera): void {
		twin.layers = this.layers;
		twin.shift[0] = this.shift[0];
		twin.shift[1] = this.shift[1];
		twin.updateLens();
	}

	/** @internal Writes the lens's kind, its view's size and its center into `lens`. */
	protected abstract writeLensShape(lens: Float64Array): void;

	/**
	 * @internal Gives the engine core this camera's lens and layers, which the active camera draws
	 * with, or with `target` set to `CAMERA_TARGET_SHADOWS`, the lens that fits the shadow
	 * cascades, or past `CAMERA_TARGET_PASS_VIEWS`, the lens of a scene pass's view, with the
	 * pass's `layers`.
	 */
	abstract sendLens(core: CoreMemory, target?: number, layers?: number): void;
}

/**
 * A camera that shows near things larger than far things, as the eye does.
 *
 * @category api/cameras
 */
export class PerspectiveCamera extends Camera {
	/** False: a perspective camera. */
	readonly isOrthographic = false;
	/**
	 * The vertical field of view in degrees, in a typed array: a sketch may set it in every frame, and
	 * a fraction stored in a field of a class instance becomes a new object at each store.
	 */
	private readonly verticalFov = new Float64Array(1);

	/** @internal */
	constructor(scene: Scene, handle: number, name: string, fov: number, near: number, far: number) {
		super(scene, handle, name, near, far);
		this.verticalFov[0] = fov;
		this.updateLens();
	}

	/** The vertical field of view in degrees. */
	get fov(): number {
		return this.verticalFov[0] as number;
	}

	/** Sets the vertical field of view in degrees. */
	setFov(degrees: number): void {
		if (DEV) {
			checkLive('setFov', this);
			checkFov('setFov', degrees, this);
		}
		this.verticalFov[0] = degrees;
		this.scene.lensChanged(this);
	}

	/**
	 * The focal length in millimeters of a lens with this field of view on a full-frame sensor, 24
	 * mm tall. The default field of view of 50 degrees is about 25.7 mm.
	 */
	get focalLength(): number {
		return HALF_SENSOR_MM / Math.tan(((this.verticalFov[0] as number) * Math.PI) / 360);
	}

	/**
	 * Sets the field of view of a lens of `millimeters` on a full-frame sensor, 24 mm tall, as a
	 * photographer picks a lens: 24 is wide, 50 normal and 85 a portrait lens. Depth of field takes
	 * the same focal length unless its settings give another. Throws E1108 for a length that is not
	 * above 0.
	 */
	setFocalLength(millimeters: number): void {
		if (DEV) checkSize('setFocalLength', 'focal length', millimeters, this);
		this.setFov((360 / Math.PI) * Math.atan(HALF_SENSOR_MM / millimeters));
	}

	/** @internal */
	protected writeLensShape(lens: Float64Array): void {
		lens[LENS_ORTHO] = 0;
		lens[LENS_HALF_HEIGHT] = Math.tan(((this.verticalFov[0] as number) * Math.PI) / 360);
		lens[LENS_HALF_WIDTH] = 0;
		lens[LENS_CENTER_X] = 0;
		lens[LENS_CENTER_Y] = 0;
	}

	/** @internal */
	override twin(handle: number): Object3D {
		const twin = new PerspectiveCamera(
			this.scene,
			handle,
			this.name,
			this.verticalFov[0] as number,
			this.near,
			this.far,
		);
		this.copyLensTo(twin);
		return twin;
	}

	/** @internal */
	sendLens(core: CoreMemory, target: number = C.CAMERA_TARGET_VIEW, layers = this.layers): void {
		const values = core.callValues();
		values[0] = this.verticalFov[0] as number;
		values[1] = this.near;
		values[2] = this.far;
		values[3] = this.shift[0];
		values[4] = this.shift[1];
		core.glue.setPerspectiveCamera(this.handle, layers, target);
	}
}

/**
 * A camera whose view is a box: things keep their size at every distance, as in maps and
 * isometric games.
 *
 * @category api/cameras
 */
export class OrthographicCamera extends Camera {
	/** True: an orthographic camera. */
	readonly isOrthographic = true;

	/** @internal */
	constructor(
		scene: Scene,
		handle: number,
		name: string,
		/** @internal The view's box across the camera's axis. */ readonly view: OrthographicView,
		near: number,
		far: number,
	) {
		super(scene, handle, name, near, far);
		this.updateLens();
	}

	/** The view's height in world units. */
	get height(): number {
		return this.view.height;
	}

	/**
	 * The view's width in world units, or undefined when the width follows the canvas's aspect
	 * ratio.
	 */
	get width(): number | undefined {
		return this.view.width > 0 ? this.view.width : undefined;
	}

	/**
	 * Sets the view's height in world units. A width that follows the canvas keeps following it.
	 * A view made from four edges scales about its center and keeps its shape.
	 */
	setOrthoHeight(height: number): void {
		if (DEV) {
			checkLive('setOrthoHeight', this);
			checkSize('setOrthoHeight', 'height', height, this);
		}
		setViewHeight(this.view, height);
		this.scene.lensChanged(this);
	}

	/** @internal */
	protected writeLensShape(lens: Float64Array): void {
		const view = this.view;
		lens[LENS_ORTHO] = 1;
		lens[LENS_HALF_HEIGHT] = view.height / 2;
		lens[LENS_HALF_WIDTH] = view.width / 2;
		lens[LENS_CENTER_X] = view.centerX;
		lens[LENS_CENTER_Y] = view.centerY;
	}

	/** @internal */
	override twin(handle: number): Object3D {
		const twin = new OrthographicCamera(
			this.scene,
			handle,
			this.name,
			{ ...this.view },
			this.near,
			this.far,
		);
		this.copyLensTo(twin);
		return twin;
	}

	/** @internal */
	sendLens(core: CoreMemory, target: number = C.CAMERA_TARGET_VIEW, layers = this.layers): void {
		const { view } = this;
		const values = core.callValues();
		values[0] = view.height;
		values[1] = view.width;
		values[2] = view.centerX;
		values[3] = view.centerY;
		values[4] = this.near;
		values[5] = this.far;
		values[6] = this.shift[0];
		values[7] = this.shift[1];
		core.glue.setOrthographicCamera(this.handle, layers, target);
	}
}

/**
 * A light: a scene object that lights the objects around it. Each kind of light has a class of its
 * own. Setters allocate nothing, colors included, so `onUpdate` can animate lights.
 *
 * In development builds, a setter with a value out of its range throws E1108, one that is not
 * finite throws E1203, and a call on a destroyed light throws E1101. A color that `setColor` cannot
 * read throws E1204. A light's picture throws E1112 for a texture that cannot serve as one, and
 * E1501 when the 32 places are full.
 *
 * @category api/lights
 */
export class Light extends Object3D {
	/**
	 * @internal The light's row in the engine's light table, or 0, which holds no light, once the
	 * light is destroyed. The core then refuses its calls, so they never reach the light that
	 * takes the row.
	 */
	id = 0;
	/** @internal The light's `LIGHT_KIND_*` code, from its creation. */
	lightKind = 0;
	/**
	 * @internal The light's numbers by `LIGHT_VALUE_*`, from its creation and its setters, so the
	 * probe bake reads them without reading the core's light table.
	 */
	readonly numbers = new Float64Array(LIGHT_VALUE_DEFAULTS);
	/** @internal The light's color in linear RGB, before the intensity scales it. */
	readonly linear = new Float64Array([1, 1, 1]);
	/**
	 * @internal What an intensity in the light's unit is in three.js's unit: 1, or the candela of
	 * one lumen for a point or spot light in lumens. It sits in a typed array so a per-frame
	 * `setIntensity` reads it without boxing a number.
	 */
	readonly unitScale = new Float64Array(1).fill(1);
	/**
	 * @internal The light's intensity in its own unit, from its creation and kept current by
	 * `setIntensity`. The setter stores it in the light's own typed array rather than in the core's
	 * call values, whose view takes calls to reach, so its bytecode stays within the size that the
	 * browser's middle tier inlines at any depth: a sketch's step that the browser inlines into a
	 * larger callback then still inlines the setter, and the fraction never becomes a number
	 * object of its own.
	 */
	readonly intensityIn = new Float64Array(1);
	/**
	 * @internal The light's place in the order in which the scene's lights were created, which the
	 * engine core keeps too: a view draws the directional lights that came first.
	 */
	order = 0;
	/**
	 * @internal Whether the light gives light, as bits of `LIGHT_SHINE_*`: its intensity is above 0,
	 * and its color and its ground color are above black. A new light is white at intensity 1.
	 */
	shine = LIGHT_SHINE_INTENSITY | LIGHT_SHINE_COLOR | LIGHT_SHINE_GROUND;
	/** @internal True while the light counts in the scene's lighting state (`Scene.noteLight`). */
	lit = false;
	/** @internal The light's number in the scene's lighting state, which no other light has. */
	readonly litKey = nextLitKey++;
	/**
	 * @internal The light's intensity in the steps of `levelStep`, which the scene's lighting state
	 * takes. It starts at an intensity of 1.
	 */
	intensityStep = 512;
	/**
	 * @internal The three channels of the light's main color in the steps of `levelStep`, ten bits
	 * each, which the scene's lighting state takes. They start at white.
	 */
	colorSteps = (512 << 20) | (512 << 10) | 512;
	/**
	 * @internal The distance in meters past which the light gives no light, from its creation and
	 * kept current by `setRange`. Only the lights that fade with distance read it.
	 */
	readonly rangeIn = new Float64Array(1);
	/**
	 * @internal The picture that `setImage` or `setMap` set and that is not written yet, if any, so
	 * a task that writes it can tell whether a later call has replaced it, and a copy of the light
	 * can write it too.
	 */
	pendingImage: LightPicture | null = null;
	/** @internal The key of `pendingImage`, which the light keeps in `shownKey` once it is written. */
	pendingKey: PictureKey | null = null;
	/**
	 * @internal Names the picture that the light shows, or null for none. Lights with one key show
	 * one picture from one place: a lamp's pattern is its own key, and any other picture gets a new
	 * key with each call that sets it, which copies of the light carry on.
	 */
	shownKey: PictureKey | null = null;

	/** @internal The light's own choice of cast shadows, which the quality setting may hold off. */
	protected cast = false;
	/** @internal True while the light's shadow has an angular size, so its edges draw soft. */
	protected soft = false;

	protected override get looksDownMinusZ(): boolean {
		return true;
	}

	/** @internal */
	override get lightingRole(): number {
		return LIGHTING_RANGE;
	}

	/** @internal Records the light's own choice, for creating a light whose flag already follows the quality setting's hold. */
	rememberCastShadows(cast: boolean): void {
		this.cast = cast;
	}

	/** @internal Takes over the shadow choices of the light that this one is a copy of. */
	copyShadowChoices(source: Light): void {
		this.cast = source.cast;
		this.soft = source.soft;
	}

	/** @internal Notes the light's angular size and asks for soft edges when it casts shadows. */
	protected noteShadowSoft(angularSize: number | undefined): void {
		if (angularSize !== undefined) this.soft = angularSize > 0;
		this.askSoftEdges();
	}

	/** @internal Asks for the code of soft edges, when the light casts shadows that need it. */
	protected askSoftEdges(): void {
		if (this.cast && this.soft) this.scene.needSoftSun();
	}

	/** @internal True when the light gives light: its intensity is above 0, with a color above black. */
	get shines(): boolean {
		const { shine } = this;
		return (shine & LIGHT_SHINE_INTENSITY) !== 0 && (shine & this.shineColors) !== 0;
	}

	/** @internal The `LIGHT_SHINE_*` bits of the colors that the light gives. */
	protected get shineColors(): number {
		return LIGHT_SHINE_COLOR;
	}

	/**
	 * @internal Sets one bit of `shine` to `on`. A bit that flips counts as a change that can move a
	 * light path, so a value that stays above 0 costs a compare.
	 */
	noteShine(bit: number, on: boolean): void {
		const shine = on ? this.shine | bit : this.shine & ~bit;
		if (shine === this.shine) return;
		this.shine = shine;
		this.scene.lightingEdits++;
		this.scene.noteLight(this);
	}

	/**
	 * @internal Notes the light's intensity for the scene's lighting state, from the core's call
	 * values, which hold it for the call that set it.
	 */
	noteIntensity(): void {
		const step = levelStep(this.scene.core.callValues(), 0);
		if (step === this.intensityStep) return;
		this.intensityStep = step;
		this.scene.noteLight(this, true);
	}

	/** @internal Notes the light's main color, as `linear` holds it, for the lighting state. */
	noteColor(): void {
		const { linear } = this;
		const steps =
			(levelStep(linear, 0) << 20) | (levelStep(linear, 1) << 10) | levelStep(linear, 2);
		if (steps === this.colorSteps) return;
		this.colorSteps = steps;
		this.scene.noteLight(this, true);
	}

	/** @internal */
	override twin(handle: number): Object3D {
		const twin = super.twin(handle) as Light;
		const { core } = this.scene;
		twin.id = core.checkGrowth(core.glue.copyLight(this.id, handle), 'clone', this.label);
		twin.lightKind = this.lightKind;
		twin.numbers.set(this.numbers);
		twin.order = this.scene.nextLightOrder();
		twin.shine = this.shine;
		twin.intensityStep = this.intensityStep;
		twin.colorSteps = this.colorSteps;
		twin.linear.set(this.linear);
		twin.unitScale[0] = this.unitScale[0] as number;
		return twin;
	}

	/**
	 * @internal Gives `twin`, a copy of this light, the picture that this light shows, from the same
	 * place. For a picture that is not written yet, whichever of the two comes first writes it, and
	 * the other shares its place.
	 */
	protected shareImageWith(twin: Light): void {
		const { scene, pendingImage, pendingKey, shownKey } = this;
		// A copy that also shared the picture that this light is about to leave would hold its place,
		// and the next picture would need one more. Where the next picture then fails, this light keeps
		// its old one and the copy has none, and the next frame reports why.
		if (pendingImage && pendingKey) writeLightPicture(twin, pendingImage, pendingKey, 'clone');
		else if (shownKey && scene.sharePlace(this, twin)) scene.noteShown(twin, shownKey);
	}

	/** @internal Forgets the light's picture, and frees its place when no other light shows it. */
	dropImage(): void {
		this.pendingImage = null;
		this.pendingKey = null;
		this.scene.noteShown(this, null);
		if (this.id !== 0) this.scene.core.glue.removeLightImage(this.id);
	}

	/** Sets the color. It allocates nothing, so a sketch can change the color in every frame. */
	setColor(color: ColorInput): void {
		this.paint('setColor', C.LIGHT_COLOR_MAIN, color);
	}

	/** Sets the factor that scales the color, in the unit that the light was created with. */
	setIntensity(intensity: number): void {
		this.intensityIn[0] = intensity;
		this.writeIntensity();
	}

	/**
	 * @internal Sets the intensity that `setIntensity` stored, in the unit that the light was
	 * created with. The unit's scale and the core's call values are reached here and not in the
	 * setter, so the setter stays small enough for the browser to inline even on its middle tier.
	 */
	writeIntensity(): void {
		this.scene.core.callValues()[0] =
			(this.intensityIn[0] as number) * (this.unitScale[0] as number);
		this.write('setIntensity', C.LIGHT_VALUE_INTENSITY);
	}

	/** Removes the light at the next frame. Its children become roots. */
	override destroy(): void {
		const { id } = this;
		super.destroy();
		if (id === 0) return;
		this.id = 0;
		const { core } = this.scene;
		core.check(core.glue.destroyLight(id), 'destroy', this.label, true);
	}

	/** @internal Sets one of the light's colors, by its code in the light table. */
	paint(call: string, which: number, color: ColorInput): void {
		if (DEV) checkLive(call, this);
		const { core } = this.scene;
		const rgb = writeLinearColor(core.callValues(), color, call);
		if (which === C.LIGHT_COLOR_MAIN) {
			const { linear } = this;
			linear[0] = rgb[0] as number;
			linear[1] = rgb[1] as number;
			linear[2] = rgb[2] as number;
			this.noteColor();
		}
		core.glue.setLightColor(this.id, which);
		const lit = (rgb[0] as number) > 0 || (rgb[1] as number) > 0 || (rgb[2] as number) > 0;
		this.noteShine(which === C.LIGHT_COLOR_MAIN ? LIGHT_SHINE_COLOR : LIGHT_SHINE_GROUND, lit);
	}

	/** @internal Sets each of the shadow settings that `shadow` gives. */
	shadow(call: string, shadow: DirectionalShadowOptions | LightShadowOptions): void {
		for (const [key, which] of SHADOW_NUMBERS) {
			const value = (shadow as DirectionalShadowOptions)[key];
			if (value === undefined) continue;
			// The light table's 0 means 'auto', the automatic distance.
			if (
				DEV &&
				key === 'distance' &&
				typeof value === 'number' &&
				Number.isFinite(value) &&
				!(value > 0)
			)
				throw new EngineError(
					'E1108',
					`${call}() got the shadow distance ${value} on ${this.describe()}, which must be above 0 or 'auto'.`,
				);
			this.writeValue(call, which, value === 'auto' ? 0 : value);
		}
	}

	/**
	 * @internal Sets one of the light's numbers, by its code in the light table, from the first of
	 * the core's call values. A per-frame setter writes the number there in its own small body and
	 * calls this with whole numbers only, so no fraction crosses a call that the browser may not
	 * inline.
	 */
	write(call: string, which: number): void {
		const { core } = this.scene;
		const value = core.callValues()[0] as number;
		if (DEV) checkLightValue(this, call, which, value);
		core.glue.setLightValue(this.id, which);
		if (which < this.numbers.length) this.numbers[which] = value;
		if (which === C.LIGHT_VALUE_INTENSITY) {
			this.noteIntensity();
			this.noteShine(LIGHT_SHINE_INTENSITY, value > 0);
		}
	}

	/**
	 * @internal Sets one of the light's numbers from `value`: creating a light, its shadow settings
	 * and its copy pass the number itself.
	 */
	writeValue(call: string, which: number, value: number): void {
		const { core } = this.scene;
		core.callValues()[0] = value;
		if (DEV) checkLightValue(this, call, which, value);
		core.glue.setLightValue(this.id, which);
		if (which < this.numbers.length) this.numbers[which] = value;
		if (which === C.LIGHT_VALUE_INTENSITY) {
			this.noteIntensity();
			this.noteShine(LIGHT_SHINE_INTENSITY, value > 0);
		}
	}

	/**
	 * @internal Turns the light so that its light travels along (x, y, z), relative to its parent.
	 */
	aim(call: string, x: number, y: number, z: number): void {
		if (DEV) {
			checkLive(call, this);
			checkVector(call, this, x, y, z);
			if (x === 0 && y === 0 && z === 0)
				throw new EngineError(
					'E1108',
					`${call}() got the direction (0, 0, 0) on ${this.describe()}, which points nowhere.`,
				);
		}
		const { scene } = this;
		const d = scene.target;
		const k = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
		d[0] = x * k;
		d[1] = y * k;
		d[2] = z * k;
		rotationTo(scene.scratch, LIGHT_AXIS, d);
		scene.views.rotations.set(scene.scratch, this.row * 4);
		scene.markDirty(this.row);
	}
}

/**
 * Light from one direction, like sunlight. It travels along the light's -Z axis, which
 * `setDirection`, `lookAt` and the light's parents turn. Its position does not matter.
 *
 * Up to four directional lights light surfaces at once. The first one you created among those that
 * are visible and share a layer with the camera casts the shadows, when `castShadows` is on, and
 * up to three more light as fill and rim lights, without shadows. A fifth directional light gives
 * no light.
 *
 * @category api/lights
 */
export class DirectionalLight extends Light {
	/** @internal */
	override get lightingRole(): number {
		return LIGHTING_DIRECTIONAL;
	}

	/** Turns the light so that its light travels along (x, y, z), relative to its parent. */
	setDirection(x: number, y: number, z: number): void {
		this.aim('setDirection', x, y, z);
	}

	/**
	 * Makes the light cast shadows, or stop. The default is false. The first directional light you
	 * created among those that are visible and share a layer with the camera casts them. The light
	 * draws none while the quality setting `castShadows` is false. The light draws them again when
	 * the setting returns.
	 */
	setCastShadows(cast: boolean): void {
		this.cast = cast;
		this.applyQualityShadows();
		this.askSoftEdges();
	}

	/** @internal Sets the core's flag from the light's own choice and the quality setting's hold. */
	applyQualityShadows(): void {
		this.setFlag('setCastShadows', C.FLAG_CAST_SHADOWS, this.cast && this.scene.qualityShadows);
	}

	/**
	 * Gives `hero` its own shadow map, or takes it away with `null`. The map is a tile of the
	 * shadow atlas, fitted tightly to the object along the light, so its shadow keeps far finer
	 * texels than the cascades give it. Surfaces near the object read that tile in place of the
	 * cascades. The object casts shadows; its light is this light.
	 *
	 * `tileSize` gives the tile's texels on each side, 1,024, 2,048 or 4,096. Leaving it out keeps
	 * the light's value, which starts as the quality preset's `heroTileSize`.
	 */
	setHeroShadow(hero: Object3D | null, tileSize?: 1024 | 2048 | 4096): void {
		if (DEV) {
			checkLive('setHeroShadow', this);
			if (hero !== null) {
				if (!(hero instanceof Object3D))
					throw new EngineError(
						'E1213',
						`setHeroShadow() got ${String(hero)}, which is not an object. Give an object that casts shadows, or null.`,
					);
				checkLive('setHeroShadow', hero, true);
			}
		}
		if (tileSize !== undefined) this.writeValue('setHeroShadow', C.LIGHT_VALUE_HERO_SIZE, tileSize);
		const { core } = this.scene;
		const object = hero === null ? 0 : hero.handle >>> 0;
		// The core's light setters report nothing the page can act on, like every other one here.
		core.glue.setLightHero(this.id, object);
	}

	/**
	 * Changes how the light's shadows draw. Settings that `shadow` leaves out keep their values. A
	 * new cascade count or map size makes the shadow map again, so set them at setup.
	 */
	setShadow(shadow: DirectionalShadowOptions): void {
		this.shadow('setShadow', shadow);
	}

	/** @internal Sets each of the shadow settings that `shadow` gives, the hero among them. */
	override shadow(call: string, shadow: DirectionalShadowOptions | LightShadowOptions): void {
		super.shadow(call, shadow);
		const { hero, angularSize } = shadow as DirectionalShadowOptions;
		this.noteShadowSoft(angularSize);
		if (hero !== undefined) this.setHeroShadow(hero);
	}
}

/**
 * Light from a point in every direction, which fades with distance and ends at its range.
 *
 * @category api/lights
 */
export class PointLight extends Light {
	/** Sets the distance in meters where the light ends, above 0. */
	setRange(range: number): void {
		this.rangeIn[0] = range;
		this.scene.core.callValues()[0] = range;
		this.write('setRange', C.LIGHT_VALUE_RANGE);
	}

	/** Sets how fast the light fades with distance, at least 0: 2 is the physical rate. */
	setDecay(decay: number): void {
		this.scene.core.callValues()[0] = decay;
		this.write('setDecay', C.LIGHT_VALUE_DECAY);
	}

	/**
	 * Makes the light cast shadows, or stop. The default is false. Point lights cast them where the
	 * quality preset's `pointLightShadows` is on, and each takes six tiles of `shadowTiles`.
	 */
	setCastShadows(cast: boolean): void {
		this.cast = cast;
		this.setFlag('setCastShadows', C.FLAG_CAST_SHADOWS, cast);
		this.askSoftEdges();
	}

	/** Changes how the light's shadows draw. Settings that `shadow` leaves out keep their values. */
	setShadow(shadow: LightShadowOptions): void {
		this.shadow('setShadow', shadow);
	}

	/**
	 * Throws a real lamp's pattern in every direction, or `null` to go back to even light. The
	 * pattern comes from a lamp maker's file, which `readLampFile` of `@null3d/engine/lamps` reads.
	 * It is 1 where the lamp is brightest, so an intensity in candela is the light's strength there.
	 * The pattern's straight down lies along the light's own -Y axis, and its horizontal angles
	 * start at the light's -Z axis, so the light's rotation turns it. Lights that show the same
	 * pattern object share one of the 32 places for pictures, so keep the pattern as it is while a
	 * light shows it. Set it at setup or now and then, not in every frame.
	 */
	setMap(map: LightPattern | null): void {
		setLightPicture(this, map, 'setMap', true, false);
	}

	/** @internal A copy shows the same pattern. */
	override twin(handle: number): Object3D {
		const twin = super.twin(handle) as PointLight;
		this.shareImageWith(twin);
		return twin;
	}

	/** Removes the light at the next frame, and its hold on its pattern's place. */
	override destroy(): void {
		this.dropImage();
		super.destroy();
	}

	/** @internal */
	override shadow(call: string, shadow: DirectionalShadowOptions | LightShadowOptions): void {
		super.shadow(call, shadow);
		this.noteShadowSoft((shadow as LightShadowOptions).angularSize);
	}
}

/**
 * Light from a point in a cone, which fades with distance and ends at its range. The cone points
 * along the light's -Z axis, which `setDirection`, `lookAt` and the light's parents turn.
 *
 * @category api/lights
 */
export class SpotLight extends Light {
	/** Sets the distance in meters where the light ends, above 0. */
	setRange(range: number): void {
		this.rangeIn[0] = range;
		this.scene.core.callValues()[0] = range;
		this.write('setRange', C.LIGHT_VALUE_RANGE);
	}

	/** Sets how fast the light fades with distance, at least 0: 2 is the physical rate. */
	setDecay(decay: number): void {
		this.scene.core.callValues()[0] = decay;
		this.write('setDecay', C.LIGHT_VALUE_DECAY);
	}

	/** Sets the angle in radians from the light's direction to the edge of its cone: up to π/2. */
	setAngle(angle: number): void {
		this.scene.core.callValues()[0] = angle;
		this.write('setAngle', C.LIGHT_VALUE_ANGLE);
	}

	/** Sets the part of the cone, from 0 to 1, over which the light fades out toward the edge. */
	setPenumbra(penumbra: number): void {
		this.scene.core.callValues()[0] = penumbra;
		this.write('setPenumbra', C.LIGHT_VALUE_PENUMBRA);
	}

	/**
	 * Projects a picture over the light's cone, such as a window frame, a gobo pattern or a
	 * projected photograph, or `null` to go back to one color. The color and intensity tint it.
	 * The picture fills the square around the cone: a circle in its middle lands on the cone's
	 * edge, where the light ends. The picture's top row lies along the world's up, so rolling the
	 * light about its own axis leaves the picture as it is. The engine keeps the picture's detail
	 * up to 512 texels a side, so a small gobo costs less memory than a detailed photograph. Give
	 * sRGB pixels, or a texture that the engine copies once: a texture larger than 512 texels a
	 * side is reduced, and one that changes every frame, such as a video's or a render pass's,
	 * throws E1112, because the copy would show a single frame. The picture blurs where its detail
	 * is finer than the screen's pixels, as on a surface far from the camera. Up to 32 pictures
	 * show at once, and every kind of light shares those places. A copy that `scene.clone` makes
	 * shares its light's place, and every other light that you give a map takes a place of its own. A
	 * new picture takes up to a few tens of milliseconds, so set it at setup or now and then, not in
	 * every frame.
	 */
	setMap(map: LightImagePixels | Texture | null): void {
		setLightPicture(this, map, 'setMap', false, true);
	}

	/** @internal A copy shows the same picture. */
	override twin(handle: number): Object3D {
		const twin = super.twin(handle) as SpotLight;
		this.shareImageWith(twin);
		return twin;
	}

	/** Removes the light at the next frame, and frees its picture's place. */
	override destroy(): void {
		this.dropImage();
		super.destroy();
	}

	/** Turns the light so that its light travels along (x, y, z), relative to its parent. */
	setDirection(x: number, y: number, z: number): void {
		this.aim('setDirection', x, y, z);
	}

	/**
	 * Makes the light cast shadows, or stop. The default is false. The quality preset's
	 * `shadowTiles` caps the lights that cast them at once: the lights that look largest from the
	 * camera cast them first.
	 */
	setCastShadows(cast: boolean): void {
		this.cast = cast;
		this.setFlag('setCastShadows', C.FLAG_CAST_SHADOWS, cast);
		this.askSoftEdges();
	}

	/** Changes how the light's shadows draw. Settings that `shadow` leaves out keep their values. */
	setShadow(shadow: LightShadowOptions): void {
		this.shadow('setShadow', shadow);
	}

	/** @internal */
	override shadow(call: string, shadow: DirectionalShadowOptions | LightShadowOptions): void {
		super.shadow(call, shadow);
		this.noteShadowSoft((shadow as LightShadowOptions).angularSize);
	}
}

/**
 * Light from the sky above and the ground below, which fades from one color to the other with the
 * way a surface faces. The sky lies along the light's +Y axis. `setColor` sets the sky color.
 *
 * @category api/lights
 */
export class HemisphereLight extends Light {
	/** Sets the ground color. It allocates nothing. */
	setGroundColor(color: ColorInput): void {
		this.paint('setGroundColor', C.LIGHT_COLOR_GROUND, color);
	}

	/** @internal */
	protected override get shineColors(): number {
		return LIGHT_SHINE_COLOR | LIGHT_SHINE_GROUND;
	}

	/** @internal */
	override get lightingRole(): number {
		return LIGHTING_FILL;
	}
}

/**
 * Light that reaches every surface equally.
 *
 * @category api/lights
 */
export class AmbientLight extends Light {
	/** @internal */
	override get lightingRole(): number {
		return LIGHTING_FILL;
	}
}

/**
 * Light from a rectangle of even brightness, such as a window, a screen or a studio panel. Its
 * light leaves the side that its -Z axis points to, and ends at its range. Surfaces show its whole
 * shape in their highlights, and soft light near it. Its intensity is the rectangle's brightness
 * in nits. It casts no shadows.
 *
 * @category api/lights
 */
export class RectAreaLight extends Light {
	/** @internal */
	override get lightingRole(): number {
		return LIGHTING_AREA;
	}

	/** Sets the distance in meters from the light's middle where its light ends, above 0. */
	setRange(range: number): void {
		this.rangeIn[0] = range;
		this.scene.core.callValues()[0] = range;
		this.write('setRange', C.LIGHT_VALUE_RANGE);
	}

	/** Sets the width along the light's X axis and the height along its Y axis, in meters. */
	setSize(width: number, height: number): void {
		const values = this.scene.core.callValues();
		values[0] = width;
		this.write('setSize', C.LIGHT_VALUE_WIDTH);
		values[0] = height;
		this.write('setSize', C.LIGHT_VALUE_HEIGHT);
	}

	/** Turns the light so that its light leaves along (x, y, z), relative to its parent. */
	setDirection(x: number, y: number, z: number): void {
		this.aim('setDirection', x, y, z);
	}

	/**
	 * Shows a picture over the light's area, such as a shop window or a screen, or `null` to go back
	 * to one color. The color and intensity tint it. The light gives out its intensity times the
	 * picture's average color, so a mostly dark picture lights little around it. The picture's top
	 * row lies along the light's +Y axis, and it reads the right way round from the lit side. The
	 * engine keeps the picture's detail up to 512 texels a side, so shiny surfaces show it sharp
	 * and rough ones blurred. Up to 32 pictures show at once, and every kind of light shares those
	 * places. A copy shares its light's place. A new picture allocates and takes up to a few tens
	 * of milliseconds, so set it at setup or now and then, not in every frame.
	 */
	setImage(image: LightImagePixels | null): void {
		setLightPicture(this, image, 'setImage', false, false);
	}

	/** @internal A copy shows the same picture. */
	override twin(handle: number): Object3D {
		const twin = super.twin(handle) as RectAreaLight;
		this.shareImageWith(twin);
		return twin;
	}

	/** Removes the light at the next frame, and frees its picture's place. */
	override destroy(): void {
		this.dropImage();
		super.destroy();
	}
}

/** What a light's picture comes from: pixels, a lamp's pattern, or a texture. */
export type LightPicture = LightImagePixels | Texture;

/** Names one picture of the lights that show it: a lamp's pattern itself, or a new object. */
export type PictureKey = LightPattern | Readonly<Record<string, never>>;

/**
 * Shows `picture` on `light` in place of the one it shows, or frees its place for `null`.
 * `everyDirection` says whether the light takes a picture of every direction, as a lamp's pattern
 * is, or a flat one. `takesTexture` says whether the light accepts a still texture as its picture.
 */
function setLightPicture(
	light: Light,
	picture: LightPicture | null,
	call: string,
	everyDirection: boolean,
	takesTexture: boolean,
): void {
	if (DEV) checkLive(call, light);
	if (picture === null) {
		light.dropImage();
		return;
	}
	if (picture instanceof Texture) {
		if (DEV && !takesTexture)
			throw new EngineError(
				'E1108',
				`${call}() got a texture on ${light.describe()}, which takes a picture of pixels. Give the picture's pixels instead.`,
			);
		if (takesTexture) checkMapTexture(call, picture, light);
	} else if (DEV) checkLightImage(call, picture, light, everyDirection);
	const key = everyDirection ? (picture as LightPattern) : {};
	writeLightPicture(light, picture, key, call);
}

/**
 * Asks for `picture`, which `key` names, on `light`. The module that writes it loads on first use,
 * so a page that sets no picture downloads none of it. The light keeps the picture until a task
 * writes it, which `imagesSettled` waits for.
 */
function writeLightPicture(
	light: Light,
	picture: LightPicture,
	key: PictureKey,
	call: string,
): void {
	light.pendingImage = picture;
	light.pendingKey = key;
	const { id } = light;
	light.scene.queueImage(
		import('./light-images').then(({ writeLightImage }) => {
			if (light.id === id && light.pendingKey === key) writeLightImage(light, picture, key, call);
		}),
	);
}

/**
 * Throws E1108 for pixels whose size or data a light's image cannot take, and for a picture of the
 * other kind: one of every direction for a light that takes a flat one, or the other way round.
 */
function checkLightImage(
	call: string,
	image: LightImagePixels,
	light: Light,
	everyDirection: boolean,
): void {
	const { width, height, data } = image;
	const whole = (n: number) => Number.isInteger(n) && n > 0;
	if (!whole(width) || !whole(height) || !data || data.length < width * height * 4)
		throw new EngineError(
			'E1108',
			`${call}() got an image of ${width} x ${height} pixels with ${data?.length ?? 0} numbers on ${light.describe()}, which needs a whole width and height above 0 and 4 numbers per pixel.`,
		);
	if ('everyDirection' in image !== everyDirection)
		throw new EngineError(
			'E1108',
			everyDirection
				? `${call}() got a flat picture on ${light.describe()}, which shines in every direction. Give the pattern of a lamp file that readLampFile read, or use a spot light.`
				: `${call}() got a pattern of every direction on ${light.describe()}, which takes a flat picture. Give a point light the pattern, or a spot light the picture that the lamp file's cone() makes.`,
		);
}

/** Throws E1112 for a texture that a spot light's map cannot copy into its image. */
function checkMapTexture(call: string, texture: Texture, light: Light): void {
	if (!texture.live)
		throw new EngineError(
			'E1112',
			`${call}() got a texture that texture.destroy() destroyed on ${light.describe()}. Give a live texture.`,
		);
	if (texture.pass || texture.video)
		throw new EngineError(
			'E1112',
			`${call}() got a texture that changes every frame on ${light.describe()}, which a spot light's map copies once. Give a still texture, such as one that assets.loadTexture loaded.`,
		);
	if (texture.depth !== 1)
		throw new EngineError(
			'E1112',
			`${call}() got a texture of ${texture.depth} layers on ${light.describe()}, which a spot light's map cannot project. Give a 2D texture.`,
		);
	if (texture.droppedLevels > 0)
		throw new EngineError(
			'E1112',
			`${call}() got a texture whose largest mip levels the texture memory budget dropped on ${light.describe()}, so it has no picture to copy. Free texture memory, or give another texture.`,
		);
}

/**
 * Light from a glowing tube, such as a neon or fluorescent tube, in every direction around it,
 * out to its range. The tube runs along the light's -Z axis. Its intensity is the tube's
 * brightness in nits, as for a rectangle light. It casts no shadows.
 *
 * @category api/lights
 */
export class TubeLight extends Light {
	/** @internal */
	override get lightingRole(): number {
		return LIGHTING_AREA;
	}

	/** Sets the distance in meters from the tube's middle where its light ends, above 0. */
	setRange(range: number): void {
		this.rangeIn[0] = range;
		this.scene.core.callValues()[0] = range;
		this.write('setRange', C.LIGHT_VALUE_RANGE);
	}

	/** Sets the tube's length along the light's -Z axis and its radius, in meters. */
	setSize(length: number, radius: number): void {
		const values = this.scene.core.callValues();
		values[0] = length;
		this.write('setSize', C.LIGHT_VALUE_WIDTH);
		values[0] = radius;
		this.write('setSize', C.LIGHT_VALUE_RADIUS);
	}

	/** Turns the tube so that it runs along (x, y, z), relative to its parent. */
	setDirection(x: number, y: number, z: number): void {
		this.aim('setDirection', x, y, z);
	}
}

/**
 * Many copies of one mesh and material. Write rows straight into the typed arrays; a dynamic batch
 * updates every row every frame, and a static batch updates the rows you mark dirty.
 *
 * @category api/scene
 */
export class InstanceBatch implements ViewHolder {
	private generation = -1;
	private rows!: {
		positions: Float32Array;
		rotations: Float32Array;
		scales: Float32Array;
		colors: Float32Array | undefined;
		values: Float32Array | undefined;
		ranges: Float32Array | undefined;
	};
	/** @internal */
	destroyedFrame = -1;
	/** @internal The batch's pointer event handlers, from its first `on`. */
	pointerListeners: PointerListeners | undefined = undefined;
	/**
	 * @internal The sprite, point or line batch whose rows this batch holds, which hits and pointer
	 * events name in its place.
	 */
	face: SpriteBatch | PointBatch | LineBatch | undefined = undefined;
	/** @internal The rows that draw, from the first. */
	activeRows: number;
	/** @internal The batch's layer mask, as `setLayers` gave it. */
	layerMask: number = C.LAYERS_DEFAULT;

	/** @internal */
	constructor(
		private readonly scene: Scene,
		/** @internal */ readonly id: number,
		/** The number of rows: the batch's capacity. */
		readonly count: number,
		private readonly own: RowValueArrays = NO_ROW_VALUES,
		/** @internal The batches of a model's other meshes, which read this batch's rows. */
		readonly parts: readonly number[] = [],
		/** @internal The meshes and materials that the batch and its parts draw. */
		readonly uses: BatchUses = NO_USES,
	) {
		this.activeRows = count;
		scene.core.holdViews(this);
	}

	/** Forgets the row arrays, which the next read makes again. */
	dropViews(): void {
		if (this.generation === -1) return;
		this.generation = -1;
		this.rows = NO_ROWS;
	}

	/** @internal The batch, as error messages name it. */
	describe(): string {
		return `${this.face ? 'a sprite or point batch' : 'an instance batch'} of ${this.count} rows`;
	}

	/**
	 * The number that a custom material's WGSL reads as `object.id` for every row of the batch.
	 * No other live batch or mesh has it. The WGSL tells the rows apart by `input.instance`.
	 */
	get shaderId(): number {
		return BATCH_SHADER_ID | (this.id & SLOT_MASK);
	}

	/**
	 * The row arrays, made again after the engine's memory grew. Sketches read rows every frame, so
	 * this check creates no closure: one would allocate on each call until the browser optimizes
	 * the code.
	 */
	private views(): InstanceBatch['rows'] {
		if (this.generation !== this.scene.core.generation) this.makeViews();
		return this.rows;
	}

	private makeViews(): void {
		const { core } = this.scene;
		if (this.own.ranges)
			core.check(core.glue.reserveBatchRanges(this.id), 'instance arrays', 'an instance batch');
		const address = (field: number) =>
			core.check(core.glue.batchArrays(this.id, field), 'instance arrays', 'an instance batch');
		this.rows = {
			positions: core.f32(address(C.BATCH_FIELD_POSITIONS), this.count * 3),
			rotations: core.f32(address(C.BATCH_FIELD_ROTATIONS), this.count * 4),
			scales: core.f32(address(C.BATCH_FIELD_SCALES), this.count * 3),
			colors: this.own.colors ? core.f32(address(C.BATCH_FIELD_COLORS), this.count * 4) : undefined,
			values: this.own.values ? core.f32(address(C.BATCH_FIELD_VALUES), this.count * 4) : undefined,
			ranges: this.own.ranges ? core.f32(address(C.BATCH_FIELD_RANGES), this.count * 2) : undefined,
		};
		this.generation = core.generation;
	}

	/** Positions, 3 floats per row. */
	get positions(): Float32Array {
		return this.views().positions;
	}

	/** Rotations as quaternions (x, y, z, w), 4 floats per row. */
	get rotations(): Float32Array {
		return this.views().rotations;
	}

	/** Scales, 3 floats per row. */
	get scales(): Float32Array {
		return this.views().scales;
	}

	/**
	 * Linear RGBA colors, 4 floats per row, when the batch was created with `colors`. Each multiplies
	 * its row's base color and opacity.
	 */
	get colors(): Float32Array | undefined {
		return this.views().colors;
	}

	/**
	 * The rows' own values, 4 floats per row, when the batch was created with `values`. A custom
	 * material's WGSL reads its row's as `object.values`.
	 */
	get values(): Float32Array | undefined {
		return this.views().values;
	}

	/**
	 * The rows' distance ranges, two floats per row: the start distance at `2i` and the end
	 * distance at `2i + 1`, when the batch was created with `ranges`. A row draws between them,
	 * with a fade at each edge. `setDrawRange` sets every row's, and a later write to this array
	 * changes one row. Mark the rows that you change with `markDirty`, and the next frame takes
	 * their new ranges.
	 */
	get ranges(): Float32Array | undefined {
		return this.views().ranges;
	}

	/**
	 * Sets the distances between which every row draws, as `Mesh.setDrawRange` does for one mesh:
	 * nothing nearer than `start`, which is 0 for none, and nothing past `end`, which is
	 * `Infinity` for none. The rows take a fade at each edge. A batch created with `ranges` gets
	 * the same range in its own array. Throws E1203 for a start that is not finite, or an end that
	 * is neither finite nor `Infinity`. Throws E1108 for a start below 0 or an end not above the
	 * start.
	 */
	setDrawRange(start: number, end: number): void {
		if (DEV) checkDrawRange('setDrawRange', start, end, this);
		const { core } = this.scene;
		const values = core.callValues();
		values[0] = start;
		values[1] = end;
		core.check(core.glue.setBatchDrawRange(this.id), 'setDrawRange', undefined, true);
		for (const part of this.parts) core.glue.setBatchDrawRange(part);
	}

	/**
	 * Keeps every row of the batch whatever a camera's frustum says, or culls its rows again. An
	 * add-on whose own cull or count decides what draws marks its batch unculled. A change
	 * recomputes every row's bounds and takes effect in the frame that makes it; it rebuilds no
	 * draw table.
	 */
	setFrustumCulled(culled: boolean): void {
		const { core } = this.scene;
		core.check(core.glue.setBatchUnculled(this.id, !culled), 'setFrustumCulled', undefined, true);
	}

	/**
	 * Makes the writer that packs chunks of rows into this batch's rows, for an add-on whose rows
	 * arrive as chunks. The writer stores each chunk once when it arrives, then packs the chosen
	 * prefix of each into the rows in the core's memory, so a frame copies no rows through the
	 * sketch's heap. The batch must own its rows' transforms: a pack on a part of a model, or on a
	 * sprite or line batch, writes nothing. The code loads on first use.
	 *
	 * @category api/scene
	 */
	async createChunkRows(): Promise<ChunkRowWriter> {
		const { ChunkRowWriter } = await loadChunkRows('createChunkRows');
		return new ChunkRowWriter(this.scene.core, this);
	}

	/** Draws only the first `count` rows. */
	setActiveCount(count: number): void {
		const { core } = this.scene;
		core.check(core.glue.setBatchActiveCount(this.id, count), 'setActiveCount', undefined, true);
		this.noteActiveRows(count);
	}

	/**
	 * @internal Keeps the count of rows that draw. A count that reaches 0, or leaves it, counts as a
	 * change that can move a light path.
	 */
	noteActiveRows(count: number): void {
		if (count > 0 !== this.activeRows > 0) this.scene.lightingEdits++;
		this.activeRows = count;
	}

	/**
	 * Makes every row's bounding sphere, which culling tests, hold the sphere of `radius` meters
	 * around the row's origin, in place of the mesh's own sphere. Each sphere keeps the mesh's
	 * center (`mesh.center`), so its radius grows by that center's distance from the origin. A
	 * vertex shader that carries rows away from their origins, such as traffic along a lane, needs
	 * this: the engine culls a row moved beyond the mesh's own sphere while it is still on the
	 * screen. A later change of the mesh's radius, which a displaced material makes, replaces it.
	 * Every row is marked for update, and the call builds the engine's draw tables again, so make it
	 * at setup. Throws E1203 for a value that is not a finite number, and E1108 for 0 or below.
	 */
	setBoundingRadius(radius: number): void {
		if (DEV) {
			checkNumber('setBoundingRadius', 'radius', radius, this);
			if (radius <= 0)
				throw new EngineError(
					'E1108',
					`setBoundingRadius() got the radius ${radius} on ${this.describe()}, not a number above 0.`,
				);
		}
		const { core } = this.scene;
		core.callValues()[0] = radius;
		core.check(core.glue.setBatchBounds(this.id), 'setBoundingRadius', undefined, true);
	}

	/**
	 * Puts every row on the layers of a 32-bit mask, as `Object3D.setLayers` does for one object. A
	 * new mask needs no rebuild.
	 */
	setLayers(mask: number): void {
		if (DEV) checkLayers('setLayers', mask);
		const { core } = this.scene;
		core.check(core.glue.setBatchLayers(this.id, mask >>> 0), 'setLayers', undefined, true);
		for (const part of this.parts) core.glue.setBatchLayers(part, mask >>> 0);
		this.layerMask = mask >>> 0;
		this.scene.lightingEdits++;
	}

	/**
	 * Sets where the rows draw among the blended objects, and on an overlay, lower first, as
	 * `Mesh.setRenderOrder` does for a mesh. The default is 0. Rows of one order draw farthest
	 * first in the scene, and in their row order on an overlay. It allocates nothing.
	 */
	setRenderOrder(order: number): void {
		const call = 'setRenderOrder';
		if (DEV) checkNumber(call, 'order', order, this);
		const { core } = this.scene;
		core.callValues()[0] = order;
		core.check(core.glue.setBatchRenderOrder(this.id), call, undefined, true);
		for (const part of this.parts) {
			core.callValues()[0] = order;
			core.glue.setBatchRenderOrder(part);
		}
	}

	/**
	 * Makes every row cast the shadows of the lights that cast them, or stop, as
	 * `Mesh.setCastShadows` does for a mesh. The default is false. A change rebuilds the engine's
	 * tables of what it draws.
	 */
	setCastShadows(cast: boolean): void {
		this.setShadowBit('setCastShadows', C.FLAG_CAST_SHADOWS, cast);
	}

	/**
	 * Makes shadows fall on every row, or stop, as `Mesh.setReceiveShadows` does for a mesh. The
	 * default is false. Unlit materials show no shadows. A change rebuilds the engine's tables of
	 * what it draws.
	 */
	setReceiveShadows(receive: boolean): void {
		this.setShadowBit('setReceiveShadows', C.FLAG_RECEIVE_SHADOWS, receive);
	}

	/**
	 * Lets every row hide what lies behind it in GPU occlusion culling on WebGPU, or keeps every row
	 * from it. Rows of an opaque mesh may hide others by default, when they look large enough on the
	 * screen. Rows never block on WebGL2. A change rebuilds the engine's tables of what it draws.
	 */
	setOccluder(occluder: boolean): void {
		this.setShadowBit('setOccluder', C.FLAG_NOT_OCCLUDER, !occluder);
	}

	private shadowBits = 0;

	private setShadowBit(call: string, bit: number, on: boolean): void {
		const bits = on ? this.shadowBits | bit : this.shadowBits & ~bit;
		const { core } = this.scene;
		core.check(core.glue.setBatchShadows(this.id, bits), call, undefined, true);
		for (const part of this.parts) core.glue.setBatchShadows(part, bits);
		this.shadowBits = bits;
	}

	/**
	 * Calls `handler` for each pointer event of `type` on a row of the batch, as `Object3D.on` does.
	 * The event's `instance` names the row.
	 */
	on(type: ObjectEventType, handler: ObjectEventHandler): void {
		this.listen(this, type, handler);
	}

	/** Removes a handler that `on` added for events of `type`. */
	off(type: ObjectEventType, handler: ObjectEventHandler): void {
		this.unlisten(this, type, handler);
	}

	/**
	 * @internal Adds `handler` for events of `type` on `target`: this batch, or the sprite, point or
	 * line batch whose rows it holds.
	 */
	listen(target: PointerTarget, type: ObjectEventType, handler: ObjectEventHandler): void {
		if (DEV) checkLive('on', { destroyedFrame: this.destroyedFrame, describe: () => 'a batch' });
		this.scene.pointerEvents.add(target, type, handler);
	}

	/** @internal Removes a handler that `listen` added. */
	unlisten(target: PointerTarget, type: ObjectEventType, handler: ObjectEventHandler): void {
		this.scene.pointerEvents.remove(target, type, handler);
	}

	/** @internal A batch has no parent for its pointer events to go on to. */
	pointerParent(): PointerTarget | null {
		return null;
	}

	/** @internal Places the origin that the rows of the batch and of its parts are relative to. */
	setOrigin([x, y, z]: Vec3, call: string): void {
		const { core } = this.scene;
		const values = core.callValues();
		values[0] = x;
		values[1] = y;
		values[2] = z;
		core.check(core.glue.setBatchOrigin(this.id), call, undefined, true);
		for (const part of this.parts) core.glue.setBatchOrigin(part);
	}

	/** Marks rows of a static batch to update and upload. */
	markDirty(start = 0, count = this.count - start): void {
		const { core } = this.scene;
		core.check(core.glue.markBatchDirty(this.id, start, count), 'markDirty', undefined, true);
	}

	/**
	 * Removes the batch and frees its rows. Its typed arrays are not valid after this: another
	 * batch can take their memory.
	 */
	destroy(): void {
		const { core } = this.scene;
		core.checkGrowth(core.glue.destroyBatch(this.id, this.scene.frame), 'destroy', undefined, true);
		for (const part of this.parts) core.glue.destroyBatch(part, this.scene.frame);
		if (DEV) {
			this.scene.countBatchRows(-this.count * (1 + this.parts.length));
			this.scene.unmarkedRows?.forget(this);
		}
		this.scene.forgetListeners(this);
		if (this.face) this.scene.forgetListeners(this.face);
		if (this.destroyedFrame === -1) this.scene.watcher?.remove(this);
		this.destroyedFrame = this.scene.frame;
		this.scene.lightingEdits++;
		// The next read of the arrays asks the core for them again, and the core refuses a
		// destroyed batch.
		this.generation = -1;
	}
}

/** @internal The row arrays of an instance batch besides its transforms, as its options ask. */
export interface RowValueArrays {
	readonly colors: boolean;
	readonly values: boolean;
	readonly ranges: boolean;
}

/** @internal An instance batch with neither colors nor values. */
export const NO_ROW_VALUES: RowValueArrays = { colors: false, values: false, ranges: false };

/** The row arrays that an instance batch's options ask for. */
function rowValueArrays(options: Partial<InstanceOptions>): RowValueArrays {
	const colors = options.colors ?? false;
	const values = options.values ?? false;
	const ranges = options.ranges ?? false;
	return colors || values || ranges ? { colors, values, ranges } : NO_ROW_VALUES;
}

/** @internal The meshes and materials that an instance batch draws, which their destroy checks. */
export interface BatchUses {
	readonly meshes: readonly MeshGeometry[];
	readonly materials: readonly Material[];
}

const NO_USES: BatchUses = { meshes: [], materials: [] };

/** A view of no floats, which objects keep in place of views that they dropped. */
const NO_FLOATS = new Float32Array(0);

/** The row arrays of a batch that dropped its views, until its next read makes them again. */
const NO_ROWS = {
	positions: NO_FLOATS,
	rotations: NO_FLOATS,
	scales: NO_FLOATS,
	colors: undefined,
	values: undefined,
	ranges: undefined,
};

/** The row fields of an instance batch, which the check of unmarked row writes hashes. */
const MESH_ROW_FIELDS: readonly RowField[] = [
	[C.BATCH_FIELD_POSITIONS, 3],
	[C.BATCH_FIELD_ROTATIONS, 4],
	[C.BATCH_FIELD_SCALES, 3],
];
/** The row fields of an instance batch with the row arrays of `own`. */
const meshRowFields = (own: RowValueArrays): readonly RowField[] => [
	...MESH_ROW_FIELDS,
	...(own.colors ? [[C.BATCH_FIELD_COLORS, 4] as RowField] : []),
	...(own.values ? [[C.BATCH_FIELD_VALUES, 4] as RowField] : []),
];

/** The row fields of a sprite or point batch. */
const SPRITE_ROW_FIELDS: readonly RowField[] = [
	[C.BATCH_FIELD_POSITIONS, 3],
	[C.BATCH_FIELD_SIZES, 2],
	[C.BATCH_FIELD_ROTATIONS, 1],
	[C.BATCH_FIELD_COLORS, 4],
	[C.BATCH_FIELD_FRAMES, 1],
];

/** The class of each kind of light that a model's node can create, by the core's light kind. */
const LIGHT_CLASSES: Readonly<Record<number, ObjectClass<Light>>> = {
	[C.LIGHT_KIND_DIRECTIONAL]: DirectionalLight,
	[C.LIGHT_KIND_POINT]: PointLight,
	[C.LIGHT_KIND_SPOT]: SpotLight,
	[C.LIGHT_KIND_RECT]: RectAreaLight,
	[C.LIGHT_KIND_TUBE]: TubeLight,
};

/**
 * The modules that the scene imports on first use, each shared by every call, so calls that wait for
 * one together go on in the order they were made.
 */
const spriteCode = importOnce(() => import('./sprites'));
const chunkRowCode = importOnce(() => import('./chunk-rows'));
const particleCode = importOnce(() => import('./particles'));
const lineCode = importOnce(() => import('./lines'));
const featureInstanceCode = importOnce(() => import('./feature-instances'));
const featureDrawCode = importOnce(() => import('./feature-draws'));
const lightingCode = importOnce(() => import('./lighting'));

/** Imports the sprite code, which a page downloads with its first sprite batch, or throws E1406. */
async function loadSprites(call: string): Promise<typeof import('./sprites')> {
	try {
		return await spriteCode();
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the sprite code did not download for ${call}(): ${reasonOf(error)}.`,
		);
	}
}

/** What the lighting rules take from the engine, which their module does not import. */
const LIGHTING_HOST: LightingHost = {
	runs: checkRuns,
	warn: raiseWarning,
	error: (code, message) => new EngineError(code, message),
};

/**
 * Imports the lighting report's and check's rules, which a page downloads with its first report or
 * its first check, or throws E1406 naming `what`.
 */
async function loadLighting(what: string): Promise<typeof import('./lighting')> {
	try {
		return await lightingCode();
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the lighting rules did not download for ${what}: ${reasonOf(error)}.`,
		);
	}
}

/** Imports the chunked-row code, which a page downloads with its first chunked batch, or throws E1406. */
async function loadChunkRows(call: string): Promise<typeof import('./chunk-rows')> {
	try {
		return await chunkRowCode();
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the chunked row code did not download for ${call}(): ${reasonOf(error)}.`,
		);
	}
}

/** Imports the particle code, which a page downloads with its first particle buffer, or throws E1406. */
async function loadParticles(call: string): Promise<typeof import('./particles')> {
	try {
		return await particleCode();
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the particle code did not download for ${call}(): ${reasonOf(error)}.`,
		);
	}
}

/** Imports the line code, which a page downloads with its first line batch, or throws E1406. */
async function loadLines(call: string): Promise<typeof import('./lines')> {
	try {
		return await lineCode();
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the line code did not download for ${call}(): ${reasonOf(error)}.`,
		);
	}
}

/** Imports the instance adapter, which a page downloads with its first instance draw, or throws E1406. */
async function loadFeatureInstances(call: string): Promise<typeof import('./feature-instances')> {
	try {
		return await featureInstanceCode();
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the feature instance code did not download for ${call}(): ${reasonOf(error)}.`,
		);
	}
}

/** Imports the draw adapter, which a page downloads with its first feature draw, or throws E1406. */
async function loadFeatureDraws(call: string): Promise<typeof import('./feature-draws')> {
	try {
		return await featureDrawCode();
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the feature draw code did not download for ${call}(): ${reasonOf(error)}.`,
		);
	}
}

/** The segments that each line mode makes of a number of points. */
const LINE_SEGMENTS: Readonly<Record<LineMode, (points: number) => number>> = {
	segments: (points) => Math.floor(points / 2),
	strip: (points) => Math.max(points - 1, 0),
	loop: (points) => (points >= 2 ? points : 0),
};

/**
 * The number of points of `scene.createLines`, after checking that they make a line: whole points,
 * at least one segment, and one color for each point. Throws E1217 for an unknown mode and E1206
 * for points or colors that make no line, and in development builds, for numbers that are not
 * finite.
 */
function linePoints(
	call: string,
	mode: LineMode,
	positions: ArrayLike<number>,
	colors: ArrayLike<number> | undefined,
): number {
	if (!Object.hasOwn(LINE_SEGMENTS, mode))
		throw new EngineError(
			'E1217',
			`${call}() got the mode ${JSON.stringify(mode)}; it takes 'segments', 'strip' or 'loop'.`,
		);
	const points = positions.length / 3;
	const bad = (problem: string) => new EngineError('E1206', `${call}() got ${problem}.`);
	if (!Number.isInteger(points) || LINE_SEGMENTS[mode](points) < 1)
		throw bad(
			`${positions.length} numbers in positions; a ${mode} line takes 3 numbers per point, and at least 2 points`,
		);
	if (mode === 'segments' && points % 2 !== 0)
		throw bad(`${points} points for segments, which join points in pairs`);
	if (colors && colors.length !== positions.length)
		throw bad(`${colors.length} numbers in colors for ${points} points, not ${positions.length}`);
	checkFinitePoints(call, positions, colors);
	return points;
}

/**
 * The points of `scene.createPoints`'s arrays: 3 numbers per point in `positions`, and 3 or 4 in
 * `colors`. Throws E1206 for arrays that make no points.
 */
function pointCount(
	call: string,
	positions: ArrayLike<number>,
	colors: ArrayLike<number> | undefined,
): number {
	const points = positions.length / 3;
	if (!Number.isInteger(points) || points < 1)
		throw new EngineError(
			'E1206',
			`${call}() got ${positions.length} numbers in positions; points take 3 numbers each, and at least 1 point.`,
		);
	if (colors && colors.length !== points * 3 && colors.length !== points * 4)
		throw new EngineError(
			'E1206',
			`${call}() got ${colors.length} numbers in colors for ${points} points, not ${points * 3} or ${points * 4}.`,
		);
	checkFinitePoints(call, positions, colors);
	return points;
}

/** Development builds: throws E1206 for a number of `positions` or `colors` that is not finite. */
function checkFinitePoints(
	call: string,
	positions: ArrayLike<number>,
	colors: ArrayLike<number> | undefined,
): void {
	if (!DEV) return;
	for (const [name, values] of [
		['positions', positions],
		['colors', colors ?? []],
	] as const)
		for (let k = 0; k < values.length; k++)
			if (!Number.isFinite(values[k]))
				throw new EngineError('E1206', `${call}() got ${values[k]} at index ${k} of ${name}.`);
}

/** Development builds: throws E1203 for a `name` value that is not finite, and E1108 for one not above 0. */
function checkPositive(call: string, name: string, value: number): void {
	if (!DEV) return;
	if (!Number.isFinite(value))
		throw new EngineError('E1203', `${call}() got ${value} for ${name}.`);
	if (!(value > 0))
		throw new EngineError(
			'E1108',
			`${call}() got the ${name} ${value}; it takes a number above 0.`,
		);
}

/** The checks of line batches' calls, which the line code takes from the scene. */
const LINE_CHECKS: LineChecks = {
	width(width: number, call: string): void {
		checkPositive(call, 'width', width);
	},
	values(values: LineValues, call: string): void {
		if (!DEV) return;
		for (const key of ['dashSize', 'gapSize', 'dashScale', 'dashOffset'] as const) {
			const value = values[key];
			if (value === undefined) continue;
			if (!Number.isFinite(value))
				throw new EngineError('E1203', `${call}() got ${value} for ${key}.`);
			if (key !== 'dashOffset' && value < 0)
				throw new EngineError('E1108', `${call}() got the ${key} ${value}; it takes 0 or more.`);
		}
	},
};

/** The checks of a point batch's later calls. */
const POINT_CHECKS: PointChecks = {
	size(size: number, call: string): void {
		checkPositive(call, 'size', size);
	},
};

/**
 * The transform of a model's copy: the position, rotation and scale of `options`, with the position
 * at full precision.
 */
function rootTransform(options: NodeOptions): Float64Array {
	const transform = new Float64Array([0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
	if (options.position) transform.set(options.position, 0);
	if (options.rotation) transform.set(options.rotation, 3);
	if (options.scale) transform.set(options.scale, 7);
	return transform;
}

/**
 * @internal The scene API's checks and errors, which code that loads on first use, such as the
 * animator, takes from the scene. That code imports no engine module but constants, so a bundle
 * never moves these modules into a file of their own, which every page would download at its start.
 */
export const SCENE_CHECKS = {
	// Code that takes these calls them in development builds only, so release builds hold none.
	checkLive: DEV ? checkLive : () => {},
	checkNumber: DEV ? checkNumber : () => {},
	error: (code: ErrorCode, message: string): EngineError => new EngineError(code, message),
};

/** @internal The type of `SCENE_CHECKS`. */
export type SceneChecks = typeof SCENE_CHECKS;

/** The color that a property write fills for a material or a light, shared by every write. */
const PROPERTY_COLOR: [number, number, number] = [0, 0, 0];

/** The values of a hold script's step, shared by every step: a rotation takes the most, at four. */
const SCRIPT_VALUES = new Float32Array(4);

/** The value that a property had before a hold script wrote it, which a full-weight write ignores. */
const SCRIPT_BASE = new Float32Array(4);

/** The smallest positive value that a light's range, a camera's planes and its view take. */
const SMALLEST = 1e-6;

/** `value` kept between `low` and `high`: a key's curve can overshoot the values that a setter takes. */
function between(value: number, low: number, high = Infinity): number {
	return value < low ? low : value > high ? high : value;
}

/**
 * Writes a value that a property track sampled into its target, mixed by `weight` with the value
 * that the target held before any clip moved it, which is the binding's base. It keeps a value
 * within what the target takes, because a cubic key can overshoot, and writes nothing for a value
 * that is not a number or for a target that was destroyed. It allocates nothing, so a track writes
 * a value in every frame.
 */
function writeProperty(
	target: object,
	binding: PropertyBinding,
	values: Float32Array,
	at: number,
	weight: number,
): void {
	const { what, base } = binding;
	const rest = 1 - weight;
	/** The number of component `c`, mixed with the base, or the base for one that is no number. */
	const mixed = (c: number) => {
		const value = (values[at + c] as number) * weight + (base[c] as number) * rest;
		return Number.isFinite(value) ? value : (base[c] as number);
	};
	/** The color of components 0 to 2, each between 0 and `most`. */
	const color = (most: number) => {
		PROPERTY_COLOR[0] = between(mixed(0), 0, most);
		PROPERTY_COLOR[1] = between(mixed(1), 0, most);
		PROPERTY_COLOR[2] = between(mixed(2), 0, most);
		return PROPERTY_COLOR;
	};
	if (what === PROPERTY_MATERIAL) {
		const material = target as Material;
		if (!material.live) return;
		if (binding.components === 2) {
			// A pair is where a map sits on the texture coordinates: one map's, or every map's.
			if (binding.name === 'uvOffset' || binding.name === 'uvScale')
				material.writeUvPair(binding.name, mixed(0), mixed(1), binding.slot);
			return;
		}
		if (binding.components === 1) material.writeUniform(binding.name, mixed(0));
		else material.writeUniform(binding.name, color(mostOf(binding.name, material.shading)));
		return;
	}
	const object = target as Object3D;
	if (object.destroyedFrame !== -1) return;
	switch (what) {
		case PROPERTY_LIGHT_INTENSITY:
			(target as Light).setIntensity(between(mixed(0), 0));
			return;
		case PROPERTY_LIGHT_COLOR:
			(target as Light).setColor(color(1));
			return;
		case PROPERTY_LIGHT_RANGE:
			(target as PointLight).setRange(between(mixed(0), SMALLEST));
			return;
		case PROPERTY_LIGHT_DECAY:
			(target as PointLight).setDecay(between(mixed(0), 0));
			return;
		case PROPERTY_LIGHT_ANGLE:
			(target as SpotLight).setAngle(between(mixed(0), SMALLEST, Math.PI / 2));
			return;
		case PROPERTY_LIGHT_PENUMBRA:
			(target as SpotLight).setPenumbra(between(mixed(0), 0, 1));
			return;
		case PROPERTY_CAMERA_FOV:
			(target as PerspectiveCamera).setFov(between(mixed(0), 1e-3, 179.999));
			return;
		case PROPERTY_CAMERA_NEAR: {
			// The near plane stays below the far one, and above 0.
			const camera = target as Camera;
			camera.setNearFar(between(mixed(0), SMALLEST, camera.far), camera.far);
			return;
		}
		case PROPERTY_CAMERA_FAR: {
			const camera = target as Camera;
			camera.setNearFar(camera.near, between(mixed(0), camera.near * 1.001));
			return;
		}
		case PROPERTY_CAMERA_HEIGHT:
			(target as OrthographicCamera).setOrthoHeight(between(mixed(0), SMALLEST));
			return;
		case PROPERTY_POSITION:
			object.setPosition(mixed(0), mixed(1), mixed(2));
			return;
		case PROPERTY_ROTATION: {
			const x = mixed(0);
			const y = mixed(1);
			const z = mixed(2);
			const w = mixed(3);
			const length = Math.hypot(x, y, z, w);
			if (length === 0) object.setRotation(0, 0, 0, 1);
			else object.setRotation(x / length, y / length, z / length, w / length);
			return;
		}
		case PROPERTY_SCALE:
			object.setScale(mixed(0), mixed(1), mixed(2));
			return;
		case PROPERTY_VISIBLE:
			object.setVisible(mixed(0) >= 0.5);
			return;
	}
}

/** What a property path names: the value, the material name that holds it, and its size. */
interface PropertyPath {
	what: number;
	name: string;
	components: number;
}

/** The properties of a light, by the name that a path gives them. */
const LIGHT_PATHS: ReadonlyMap<string, PropertyPath> = new Map<string, PropertyPath>([
	['intensity', { what: PROPERTY_LIGHT_INTENSITY, name: '', components: 1 }],
	['color', { what: PROPERTY_LIGHT_COLOR, name: '', components: 3 }],
	['range', { what: PROPERTY_LIGHT_RANGE, name: '', components: 1 }],
	['decay', { what: PROPERTY_LIGHT_DECAY, name: '', components: 1 }],
	['angle', { what: PROPERTY_LIGHT_ANGLE, name: '', components: 1 }],
	['penumbra', { what: PROPERTY_LIGHT_PENUMBRA, name: '', components: 1 }],
]);

/** The properties of a camera, by the name that a path gives them. */
const CAMERA_PATHS: ReadonlyMap<string, PropertyPath> = new Map<string, PropertyPath>([
	['fov', { what: PROPERTY_CAMERA_FOV, name: '', components: 1 }],
	['near', { what: PROPERTY_CAMERA_NEAR, name: '', components: 1 }],
	['far', { what: PROPERTY_CAMERA_FAR, name: '', components: 1 }],
	['height', { what: PROPERTY_CAMERA_HEIGHT, name: '', components: 1 }],
]);

/** The properties of an object, by the name that a path gives them. */
const OBJECT_PATHS: ReadonlyMap<string, PropertyPath> = new Map<string, PropertyPath>([
	['position', { what: PROPERTY_POSITION, name: '', components: 3 }],
	['rotation', { what: PROPERTY_ROTATION, name: '', components: 4 }],
	['scale', { what: PROPERTY_SCALE, name: '', components: 3 }],
	['visible', { what: PROPERTY_VISIBLE, name: '', components: 1 }],
]);

/** A list of names for a message, such as "a, b and c". */
function listNames(names: Iterable<string>): string {
	const all = [...names];
	return all.length < 2 ? (all[0] ?? 'none') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}

/** The properties of a target that has none of its own, such as a plain object. */
const NO_OWN_PATHS: ReadonlyMap<string, PropertyPath> = new Map();

/** The light properties that a directional light lacks, and the ones that only a spot light has. */
const LIGHT_RANGE_PATHS: ReadonlySet<number> = new Set([
	PROPERTY_LIGHT_RANGE,
	PROPERTY_LIGHT_DECAY,
]);
const SPOT_PATHS: ReadonlySet<number> = new Set([PROPERTY_LIGHT_ANGLE, PROPERTY_LIGHT_PENUMBRA]);

/**
 * The property that `path` names on `target`: `'light.intensity'` or `'intensity'` for a light,
 * `'camera.fov'` or `'fov'` for a camera, `'material.opacity'` or `'opacity'` for a material, and
 * `'position'`, `'rotation'`, `'scale'` or `'visible'` for any object. Throws E1218 for a path that
 * the target does not take. `call` names the call in the message, such as a hold script's step.
 */
function propertyPath(
	target: object,
	path: string,
	error: (detail: string) => never,
	call = 'animateProperty',
): PropertyPath {
	const dot = path.indexOf('.');
	const head = dot > 0 ? path.slice(0, dot) : '';
	const name = dot > 0 ? path.slice(dot + 1) : path;
	if (target instanceof Material) {
		const components = materialValueComponents(name);
		if (components > 0 && (head === 'material' || head === ''))
			return { what: PROPERTY_MATERIAL, name, components };
		throw error(
			`${call}() got "${path}" on a material, which it does not take. A material animates the values that setUniform takes, such as "opacity" and "color", with or without the "material." prefix.`,
		);
	}
	const kind = target instanceof Light ? 'light' : target instanceof Camera ? 'camera' : '';
	const own = kind === 'light' ? LIGHT_PATHS : kind === 'camera' ? CAMERA_PATHS : NO_OWN_PATHS;
	const found =
		head === '' || head === 'object'
			? (OBJECT_PATHS.get(name) ?? (head === '' ? own.get(name) : undefined))
			: head === kind
				? own.get(name)
				: undefined;
	// A light or a camera takes only the values of its own kind: a directional light has no range,
	// and a perspective camera has no view height.
	const otherKind =
		target instanceof OrthographicCamera
			? found?.what === PROPERTY_CAMERA_FOV
			: target instanceof PerspectiveCamera
				? found?.what === PROPERTY_CAMERA_HEIGHT
				: target instanceof DirectionalLight
					? LIGHT_RANGE_PATHS.has(found?.what ?? -1)
					: target instanceof Light && !(target instanceof SpotLight)
						? SPOT_PATHS.has(found?.what ?? -1)
						: false;
	if (found !== undefined && !otherKind) return found;
	const where =
		kind === '' ? (target as Object3D).describe() : `${(target as Object3D).describe()}, a ${kind}`;
	if (otherKind)
		throw error(`${call}() got "${path}" on ${where}, which this kind of ${kind} does not have.`);
	const accepted = [
		...(kind === '' ? [] : [...own.keys()].map((key) => `${kind}.${key}`)),
		...[...OBJECT_PATHS.keys()].map((key) => (kind === '' ? key : `object.${key}`)),
	];
	throw error(
		`${call}() got "${path}" on ${where}, which it does not take. It animates ${listNames(accepted)}.`,
	);
}

/** Blends `heights` of `resolution` samples a side down to `side` samples a side, bilinearly. */
function downsampleHeights(heights: Float32Array, resolution: number, side: number): Float32Array {
	const out = new Float32Array(side * side);
	const last = resolution - 1;
	const target = side - 1;
	for (let row = 0; row < side; row++) {
		const z = (row / target) * last;
		const r0 = Math.min(Math.floor(z), last - 1);
		const tz = z - r0;
		for (let col = 0; col < side; col++) {
			const x = (col / target) * last;
			const c0 = Math.min(Math.floor(x), last - 1);
			const tx = x - c0;
			const at = (r: number, c: number) => heights[r * resolution + c] as number;
			const top = at(r0, c0) + (at(r0, c0 + 1) - at(r0, c0)) * tx;
			const bottom = at(r0 + 1, c0) + (at(r0 + 1, c0 + 1) - at(r0 + 1, c0)) * tx;
			out[row * side + col] = top + (bottom - top) * tz;
		}
	}
	return out;
}

/** The strength that capsule shadows start with, which the core's default gives, in 32 bits. */
const CAPSULE_SHADOW_STRENGTH = new Float32Array(
	new Uint32Array([C.CAPSULE_DEFAULT_STRENGTH_BITS]).buffer,
)[0] as number;

/**
 * The scene: every object, the active camera, the lights and the background.
 *
 * @category api/scene
 */
export class Scene implements ViewHolder {
	/** @internal The scene API's checks and errors, for code that loads on first use. */
	readonly checks: SceneChecks = SCENE_CHECKS;
	/** @internal Asks for the code of the soft edges of shadows. */
	needSoftSun: () => void = () => {};
	/** @internal Asks for the code that reads the shadows of the sky's clouds. */
	needCloudShadows: () => void = () => {};
	/** @internal Asks for the code that reads the height map's far sun shadow. */
	needLandShadows: () => void = () => {};
	private viewsGeneration = -1;
	private currentViews: SceneViews | undefined;
	private activeCameraValue: Camera | undefined;
	/** The camera that fits the shadow cascades in place of the active camera, for debugging. */
	private shadowCamera: Camera | undefined;
	/** @internal The area lights' tables, which load with the first rectangle or tube light. */
	private areaTables: AreaLightTables | undefined;
	/** @internal The load of the area lights' tables' code and their download, once started. */
	private areaTablesLoad: Promise<AreaLightTables> | undefined;
	/** @internal The area lights' tables' failure before the code arrived, once: the frame loop reports it. */
	private areaTablesFailure: EngineError | undefined;
	/** @internal The tasks that write the pictures that the lights' `setImage` and `setMap` set. */
	private readonly imageTasks = new Set<Promise<void>>();
	/** The lights that show each picture, by its key, so another light can show it from their place. */
	private readonly shownBy = new WeakMap<PictureKey, Set<Light>>();
	/** @internal The picture that failed to write, once: the frame loop reports it. */
	private imageFailure: unknown;
	/** @internal The draws that answer each frame whether their feature is ready. */
	private readonly readiness: Array<() => void> = [];

	/** @internal Starts the area lights' tables' load, once, which loads their code on first use. */
	private loadAreaTables(): void {
		this.areaTablesLoad ??= import('./area-light-tables').then(({ AreaLightTables }) => {
			const tables = new AreaLightTables(this.core);
			this.areaTables = tables;
			tables.load();
			return tables;
		});
	}

	/** @internal Settles when the area lights' tables have loaded, or at once when none started. */
	async areaTablesSettled(): Promise<void> {
		const load = this.areaTablesLoad;
		if (!load) return;
		const tables = await load.catch((error: unknown) => {
			this.areaTablesFailure =
				error instanceof EngineError ? error : new EngineError('E1431', String(error));
			return undefined;
		});
		await tables?.settled();
	}

	/** @internal The area lights' tables' failure, once: the frame loop reports it. */
	takeAreaTablesFailure(): EngineError | undefined {
		const failure = this.areaTablesFailure ?? this.areaTables?.takeFailure();
		this.areaTablesFailure = undefined;
		if (failure === undefined) return undefined;
		if (failure instanceof EngineError) return failure;
		return new EngineError(
			'E1431',
			`the area lights' tables did not load from ${failure.url}: ${failure.error instanceof Error ? failure.error.message : String(failure.error)}`,
		);
	}

	/** @internal Settles when every picture that `setImage` or `setMap` set has been written to engine memory. */
	async imagesSettled(): Promise<void> {
		while (this.imageTasks.size > 0) await Promise.all(this.imageTasks);
	}

	/** @internal Queues a picture's write, which loads its resampler on first use. */
	queueImage(task: Promise<void>): void {
		const settled = task.catch((error: unknown) => {
			this.imageFailure = error;
		});
		this.imageTasks.add(settled);
		void settled.finally(() => this.imageTasks.delete(settled));
	}

	/** @internal Notes that `light` shows the picture that `key` names, or none for `null`. */
	noteShown(light: Light, key: PictureKey | null): void {
		const { shownBy } = this;
		if (light.shownKey) shownBy.get(light.shownKey)?.delete(light);
		light.shownKey = key;
		if (key === null) return;
		const lights = shownBy.get(key);
		if (lights) lights.add(light);
		else shownBy.set(key, new Set([light]));
	}

	/**
	 * @internal Lets `to` show the picture of `from` from the same place, and returns whether `from`
	 * has one. The core's list of lights with pictures may grow its memory.
	 */
	sharePlace(from: Light, to: Light): boolean {
		const { core } = this;
		const shared = core.glue.shareLightImage(from.id, to.id) !== 0;
		core.refresh();
		return shared;
	}

	/** @internal A light that shows the picture that `key` names now, or undefined. */
	lightShowing(key: PictureKey): Light | undefined {
		return this.shownBy.get(key)?.values().next().value;
	}

	/** @internal The picture that failed to write, once: the frame loop reports it. */
	takeImageFailure(): unknown {
		const failure = this.imageFailure;
		this.imageFailure = undefined;
		return failure;
	}
	/**
	 * The camera of each scene pass's view, by the view's place, with the pass's own layers, or
	 * undefined to follow the camera's.
	 */
	private readonly passCameras: ({ camera: Camera; layers: number | undefined } | undefined)[] = [];
	/** The views of the canvas that `createView` made and that still live, for `viewAt`. */
	private readonly canvasViews: SceneView[] = [];
	/**
	 * The scene's own resources that are not objects or instance batches, such as particle buffers,
	 * vertex draws and feature draws, which a teardown frees before it frees the objects.
	 */
	private readonly disposables = new Set<{ destroy(): void }>();
	/** @internal Scratch arrays, so rotations and reads allocate nothing. */
	readonly scratch = new Float32Array(4);
	/** @internal */
	readonly eye = new Float64Array(3);
	/** @internal */
	readonly target = new Float64Array(3);
	/** A world matrix, whose translation keeps 64-bit precision far from the origin. */
	private readonly matrix = new Float64Array(C.CORE_MATRIX_FLOATS);
	/** The same world matrix as 16 numbers, column by column. */
	private readonly columns = new Float64Array(16);
	/** A 32-bit float and its bits, for commands that carry a float. */
	private readonly float = new Float32Array(1);
	private readonly floatWord = new Uint32Array(this.float.buffer);
	/**
	 * The live objects with each name: the object itself, or the objects with a name that several
	 * share, in the order of their creation.
	 */
	private readonly names = new Map<string, Object3D | Set<Object3D>>();
	/** The object that each slot holds, or last held, which queries name by slot. */
	private readonly objectSlots: (Object3D | undefined)[] = [];
	/** False while the quality setting holds the sun's shadows off, whatever the sketch asks for. */
	private shadowsAllowed = true;
	/** The height map object last given to setHeightMap, for a terrain's own clear. */
	private heightMapOwner: HeightMapOptions | null = null;
	/** The batch that each batch slot holds, or last held, which queries name by id. */
	private readonly batchSlots: (InstanceBatch | undefined)[] = [];
	/** The quad meshes of sprite batches, by their center, which batches with one center share. */
	private readonly spriteQuads = new Map<string, MeshGeometry>();
	/** @internal The particle buffers in the scene. */
	particleBuffers = 0;
	/** @internal The draws that make their own vertices. */
	vertexDraws = 0;
	/** The one triangle that particle buffers' objects draw with, made with the first buffer. */
	private particleMesh: MeshGeometry | undefined;
	/** The one triangle that such draws' objects hold, made with the first draw. */
	private vertexDrawMesh: MeshGeometry | undefined;
	/** The segment mesh of line batches, which every line batch shares, made with the first. */
	private lineMesh: MeshGeometry | undefined;
	/** @internal True when the device draws the screen texture's float render targets. */
	screenTargets = true;
	/** @internal Asks for the code of capsule shadows. */
	needCapsules: () => void = () => {};
	/** The strength that `setCapsuleShadows` last set. */
	private capsuleStrength = CAPSULE_SHADOW_STRENGTH;
	/** The capsules the array in the core has room for. */
	private capsuleCapacity = 0;
	/** The array of capsules in the core's memory, made again after it grows or moves. */
	private capsuleView: Float64Array | undefined;
	/** The memory's generation that `capsuleView` was made in. */
	private capsuleGeneration = -1;
	/** True while the core draws capsules that the scene gave. */
	private capsuleGiven = false;
	/** True once a development build warned that capsule shadows stay off on this device. */
	private warnedNoCapsules = false;
	/** Raycasts and overlap queries, made on the first query. */
	private sceneQueries: SceneQueries | undefined;
	/** GPU picking's queries, made on the first pick. */
	private scenePicks: ScenePicks | undefined;
	/** The ray and hit that a pick's raycast reuses. */
	private pickRay: Ray | undefined;
	private pickHit: RaycastHit | undefined;
	/** The point of a pick's ray, in CSS pixels, which the ray's math reads from an array. */
	private pickPoint: Float64Array | undefined;
	/** The command batches that the world took before the runner's first frame, or -1. */
	private settledCommands = -1;
	/** The environment's values in the core, made on the first `setEnvironment`. */
	private sceneEnvironment: SceneEnvironment | undefined;
	/** The light probe grid's values in the core, made on the first `setLightProbeGrid`. */
	private sceneProbeGrid: SceneLightProbeGrid | undefined;
	/** The background's values in the core, made on the first `setBackground`. */
	private sceneBackground: SceneBackground | undefined;
	/** The add-on's layer over the background, made on the first `setSkyLayer`. */
	private skyLayer: SceneSkyLayer | undefined;
	/** True while the fog is volumetric. */
	private fogVolume = false;
	/** True while the fog has no color of its own, so it takes the physical sky's. */
	private fogOfSky = false;
	/** Pointer events on objects, made on the first `on`. */
	private objectEvents: PointerEvents | undefined;
	/** Rows of the live instance batches, which development builds count. */
	private batchRows = 0;
	/** @internal The batches of command records published so far, which tests count. */
	commandBatches = 0;
	/**
	 * @internal The changes so far that can move a light path: an object that comes, goes, moves to
	 * another parent, or changes its visibility, layers, mesh or material; a light whose intensity
	 * or color reaches 0 or leaves it; a camera's layers, a view or a scene pass; an instance batch,
	 * and one whose rows that draw reach 0 or leave it; a probe; the probe grid; the override
	 * material; and an environment that comes or goes. The lighting check compares it to find a
	 * frame with a change. A move is not a change: the rules judge places when they run.
	 */
	lightingEdits = 0;
	/**
	 * @internal The changes that can move a light path: the scene's own, and each texture destroyed,
	 * as a light map may be among them. The lighting rules read the texture count here, so their
	 * module imports no texture code.
	 */
	get lightingChanges(): number {
		return this.lightingEdits + Texture.destroys;
	}
	/**
	 * @internal The changes so far of what lights the scene: a light that starts or stops giving
	 * light, as it comes, goes, hides, shows, or its intensity or color reaches 0 or leaves it;
	 * another environment; another kind or source of background; and a sky layer that comes or
	 * goes. The bounce light's verdict keys the lighting state on it.
	 */
	lightFacts = 0;
	/** @internal The lights that give light. */
	readonly litLights = new Set<Light>();
	/** The installs of a sky layer so far. */
	private skyLayerInstalls = 0;
	/** @internal The install of the sky layer that draws, or 0 for none. */
	skyLayerKey = 0;
	/**
	 * @internal What follows the objects and batches that come and go, which finds a change of the
	 * scene as a whole, once the bounce light's verdict has loaded it, or none.
	 */
	watcher: SceneWatcher | undefined = undefined;
	/** @internal The environment that lit the scene last, or none. */
	litEnvironment: Environment | null = null;
	/** @internal The background's source that lit the scene last, or none. */
	litBackground: unknown = null;
	/** The lighting report's and check's rules, once their module has loaded. */
	private lighting: SceneLighting | undefined;
	/** What the lighting check does, as the sketch's options set it. */
	private lightingMode: LightingCheck = 'off';
	/** The lights created so far, which gives each light its place in the order of creation. */
	private lightsCreated = 0;
	private warnedPastPortable = false;
	/**
	 * @internal Development builds: finds static objects whose transform changed without a setter.
	 * Declared without a value, so release builds hold no trace of it.
	 */
	declare readonly unmarkedWrites: UnmarkedWrites | undefined;
	/** @internal Development builds' check of static batch rows written without `markDirty`. */
	declare readonly unmarkedRows: UnmarkedRows | undefined;
	/** The live overlays, in the order that they draw. */
	private readonly overlays: Overlay[] = [];
	/** Development builds' check of the objects on an overlay's layers, from the first overlay. */
	private overlayCheck: OverlayCheck | undefined;
	/** @internal The scene's animated objects, from the first model with animations on. */
	animations: SceneAnimations | undefined;
	/** @internal The scene's property animations, from the first animated property. */
	properties: PropertySystem | undefined;
	/** @internal True once an object has morph weights, so each frame's animation step runs. */
	morphed = false;
	/** The core's table of morph weights, made again after the engine's memory grew. */
	private morphTable: Float32Array = NO_FLOATS;
	private morphGeneration = -1;
	/** In development builds, the custom materials whose meshes at rest the console has named. */
	private restShapes: WeakSet<Material> | undefined;

	/** @internal */
	constructor(
		/** @internal */ readonly core: CoreMemory,
		private readonly time: {
			readonly frame: number;
			readonly held?: boolean;
			readonly setUp?: boolean;
		},
		/** True when the engine draws with WebGL2, whose devices draw fewer rows than WebGPU's. */
		private readonly webgl2: boolean,
		private readonly warmUpScene: () => Promise<void> = () => Promise.resolve(),
		/** The cameras of the last frames, which the sketch runner gives; tests get a stand-in. */
		private cameras?: FrameCameras,
		/**
		 * What sprite and line batches make their meshes and materials with, which the sketch runner
		 * gives.
		 */
		private readonly makers?: SpriteMakers,
		/** The input reader, whose pointer events reach objects' handlers. */
		private readonly pointerInput?: PointerInput,
	) {
		if (DEV) {
			this.unmarkedWrites = new UnmarkedWrites(this);
			this.unmarkedRows = new UnmarkedRows(core);
		}
		core.holdViews(this);
	}

	/**
	 * @internal Lets a call that makes a scene resource outside the object table free it at teardown.
	 * A resource that the sketch destroys before then leaves the scene's list, so its memory goes.
	 */
	trackResource(resource: { destroy(): void }): void {
		const { destroy } = resource;
		this.disposables.add(resource);
		resource.destroy = () => {
			destroy.call(resource);
			this.disposables.delete(resource);
		};
	}

	/**
	 * @internal Frees everything the scene holds, as a swap does before another setup builds its
	 * scene into the same engine: the scene's own resources, its objects and batches, its views and
	 * probes, and its look, so none of it shows under the next scene or leaks its engine or GPU
	 * memory. The sketch's geometry, materials and textures go apart, after every user of them.
	 */
	destroyContents(): void {
		for (const resource of [...this.disposables]) {
			try {
				resource.destroy();
			} catch (error) {
				console.error(error);
			}
		}
		this.disposables.clear();
		// The objects first, so every mesh and material has no user when the runner frees them.
		for (const object of this.objectSlots)
			if (object !== undefined && object.destroyedFrame < 0) object.destroy();
		for (const batch of new Set(this.batchSlots))
			if (batch !== undefined && batch.destroyedFrame < 0) batch.destroy();
		for (const view of [...this.canvasViews]) if (view.live) view.destroy();
		for (const overlay of [...this.overlays]) overlay.destroy();
		this.reflectionProbes?.removeAll();
		// The look, so a scene that sets none of it draws as a new engine's does.
		this.sceneBackground?.clear();
		this.sceneEnvironment?.set(null, undefined);
		this.skyLayer?.clear();
		this.sceneProbeGrid?.set(null);
		this.heightMapOwner = null;
		this.core.glue.clearHeightMap();
		this.setFog(null);
		this.overrideMaterial = null;
		this.setDecalLayers(C.LAYERS_DEFAULT);
		this.groundCover?.destroy();
		this.groundCover = undefined;
		this.activeCameraValue = undefined;
		this.shadowCamera = undefined;
		this.passCameras.fill(undefined);
		this.objectSlots.length = 0;
		this.batchSlots.length = 0;
		this.names.clear();
		this.canvasViews.length = 0;
		this.spriteQuads.clear();
		this.particleMesh = undefined;
		this.vertexDrawMesh = undefined;
		this.lineMesh = undefined;
		this.capsuleCapacity = 0;
		this.capsuleView = undefined;
		this.capsuleGeneration = -1;
		if (this.capsuleGiven) {
			this.capsuleGiven = false;
			this.core.check(this.core.glue.setCapsules(0), 'destroy', undefined, true);
		}
		if (this.capsuleStrength !== CAPSULE_SHADOW_STRENGTH) {
			this.capsuleStrength = CAPSULE_SHADOW_STRENGTH;
			this.core.callValues()[0] = CAPSULE_SHADOW_STRENGTH;
			this.core.check(this.core.glue.setCapsuleStrength(), 'destroy', undefined, true);
		}
		this.particleBuffers = 0;
		this.vertexDraws = 0;
		this.batchRows = 0;
		this.sceneQueries = undefined;
		this.scenePicks = undefined;
		this.pickRay = undefined;
		this.pickHit = undefined;
		this.pickPoint = undefined;
		this.settledCommands = -1;
		this.fogVolume = false;
		this.readiness.length = 0;
		this.animations = undefined;
		this.properties = undefined;
		this.morphed = false;
		this.morphTable = NO_FLOATS;
		this.morphGeneration = -1;
	}

	/** Forgets the views of the scene's arrays and of the morph weights. */
	dropViews(): void {
		this.currentViews = undefined;
		this.morphGeneration = -1;
		this.morphTable = NO_FLOATS;
		this.capsuleView = undefined;
		this.capsuleGeneration = -1;
	}

	/** @internal The cameras of the last frames, for `screenToRay` and `worldToScreen`. */
	get frameCameras(): FrameCameras {
		this.cameras ??= new FrameCameras(this.core, controlViews(createControlBuffer(false)), {
			frameAt: () => -1,
		});
		return this.cameras;
	}

	/** @internal Pointer events on objects, made on the first call. */
	get pointerEvents(): PointerEvents {
		this.objectEvents ??= new PointerEvents(
			{ pick: (frame, numbers, ray) => this.pickForEvent(frame, numbers, ray) },
			this.pointerInput,
		);
		return this.objectEvents;
	}

	/**
	 * Casts the ray of a pointer event from the camera of engine frame `frame`, or from the active
	 * camera as it stands when the ring no longer holds the frame, on the camera's layers.
	 */
	private pickForEvent(frame: number, numbers: Float64Array, ray: Ray): PointerTarget | null {
		const camera = this.activeCameraValue;
		const live = camera !== undefined && camera.destroyedFrame === -1 ? camera : undefined;
		const layers = this.frameCameras.frameRay(frame, numbers, ray, live);
		return layers < 0 ? null : this.queries.pick(ray, layers, numbers);
	}

	/** @internal Calls the handlers of the pointer events that the input of this frame brought. */
	dispatchPointerEvents(report: (error: unknown) => void): void {
		this.objectEvents?.dispatch(report);
	}

	/** @internal Removes the pointer event handlers of an object or a batch that is destroyed. */
	forgetListeners(target: PointerTarget): void {
		if (target.pointerListeners !== undefined) this.objectEvents?.forget(target);
	}

	/**
	 * @internal Keeps the active camera of engine frame `frame`, which drew on a canvas of `width`
	 * by `height` device pixels, so rays from that frame's input use it. The engine's count includes
	 * the frames that ran no sketch code, such as the setup's.
	 */
	keepFrameCamera(frame: number, width: number, height: number): void {
		this.frameCameras.record(frame, this.activeCameraValue, width, height);
	}

	/** @internal */
	get frame(): number {
		return this.time.frame;
	}

	/**
	 * The camera that the canvas shows, which each frame draws from, or undefined before a camera
	 * is active or after the active one is removed.
	 */
	get activeCamera(): Camera | undefined {
		return this.activeCameraValue;
	}

	/** @internal */
	get views(): SceneViews {
		if (this.viewsGeneration !== this.core.generation || !this.currentViews) {
			this.currentViews = sceneViews(this.core);
			this.viewsGeneration = this.core.generation;
		}
		return this.currentViews;
	}

	/**
	 * @internal Writes the position of the object in `slot` from an array that holds it, relative to
	 * its parent. A caller that keeps a pose in an array writes it this way: the numbers stay in the
	 * array, where a number passed to a call that the browser does not inline becomes an object.
	 */
	writePositionFrom(slot: number, position: Vec3Like): void {
		const { positions, positionCells } = this.views;
		const i = slot * 3;
		const x = position[0] as number;
		const y = position[1] as number;
		const z = position[2] as number;
		if (positionCells === undefined) {
			positions[i] = x;
			positions[i + 1] = y;
			positions[i + 2] = z;
			return;
		}
		splitPosition(positions, positionCells, i, x);
		splitPosition(positions, positionCells, i + 1, y);
		splitPosition(positions, positionCells, i + 2, z);
	}

	/**
	 * @internal Writes the position of the object in `slot`, relative to its parent. In large-world
	 * mode it splits each number into whole cells and a rest of about half a cell at most, so the
	 * 32-bit rest keeps the number's full precision.
	 */
	writePosition(slot: number, x: number, y: number, z: number): void {
		// The numbers go into the array this file keeps, so the write below takes none of them: a
		// number passed to a call that the browser does not inline becomes an object of its own.
		POSITION[0] = x;
		POSITION[1] = y;
		POSITION[2] = z;
		this.writePositionFrom(slot, POSITION);
	}

	/** @internal Copies the position of the object in `slot`, relative to its parent, into `out`. */
	readPosition(slot: number, out: Vec3Like): void {
		const { positions, positionCells } = this.views;
		const i = slot * 3;
		out[0] = positions[i] as number;
		out[1] = positions[i + 1] as number;
		out[2] = positions[i + 2] as number;
		if (positionCells === undefined) return;
		out[0] = (out[0] as number) + (positionCells[i] as number) * C.CELL_SIZE;
		out[1] = (out[1] as number) + (positionCells[i + 1] as number) * C.CELL_SIZE;
		out[2] = (out[2] as number) + (positionCells[i + 2] as number) * C.CELL_SIZE;
	}

	/** @internal Flags a static object for recomputation. */
	markDirty(slot: number): void {
		const dirty = this.views.dirty;
		dirty[slot >>> 5] = (dirty[slot >>> 5] as number) | (1 << (slot & 31));
	}

	/**
	 * @internal Moves one object from material `from` to material `to`, either undefined for none,
	 * in the engine core's count of each material's users. An object's material changes through the
	 * command ring, which the core applies at the next frame, so the count changes here, at once: a
	 * destroyed material whose last user leaves gives its place back before the next material needs
	 * it.
	 */
	moveMaterialUser(from: Material | undefined, to: Material | undefined, call: string): void {
		if (from === to) return;
		const { core } = this;
		core.check(core.glue.moveMaterialUser(from?.place ?? 0, to?.place ?? 0), call, undefined, true);
	}

	/** @internal Appends a command record for the next frame. */
	command(op: number, handle: number, a: number, b: number, call: string): void {
		const write = this.reserveCommands(1, call);
		this.writeCommand(write, op, handle, a, b);
		this.publishCommands(write + 1);
	}

	/**
	 * The ring's write index, after a check that `count` more records fit. Throws E1102 when they
	 * do not, before anything is written.
	 */
	private reserveCommands(count: number, call: string): number {
		const v = this.views;
		const write = Atomics.load(v.writeIndex, 0);
		const read = Atomics.load(v.readIndex, 0);
		if (((write - read) >>> 0) + count > v.ringCapacity)
			throw new EngineError(
				'E1102',
				`${call}() failed: the command ring holds ${v.ringCapacity} changes for the next frame, and it has no room for ${count} more.`,
			);
		return write;
	}

	/** Writes a record at write index `at`, which the next publish makes visible. */
	private writeCommand(at: number, op: number, handle: number, a: number, b: number): void {
		const v = this.views;
		const i = (at & (v.ringCapacity - 1)) * C.COMMAND_WORDS;
		v.records[i] = op;
		v.records[i + 1] = handle;
		v.records[i + 2] = a;
		v.records[i + 3] = b;
	}

	/** Makes the records up to write index `end` visible to the core, as one batch. */
	private publishCommands(end: number): void {
		Atomics.store(this.views.writeIndex, 0, end >>> 0);
		this.commandBatches++;
	}

	/** @internal The world matrix of the frame that last ran: 12 numbers, row by row. */
	worldMatrix(object: Object3D, call: string): Float64Array {
		// The core's error adds the slot to the object's name.
		this.core.check(
			this.core.readWorldMatrix(object.handle, this.matrix),
			call,
			object.label,
			true,
		);
		return this.matrix;
	}

	/** @internal The world matrix of the frame that last ran: 16 numbers, column by column. */
	worldColumns(object: Object3D, call: string): Float64Array {
		const m = this.worldMatrix(object, call);
		const out = this.columns;
		for (let row = 0; row < 3; row++)
			for (let column = 0; column < 4; column++)
				out[column * 4 + row] = m[row * 4 + column] as number;
		out[3] = 0;
		out[7] = 0;
		out[11] = 0;
		out[15] = 1;
		return out;
	}

	/** @internal Copies the rotation of the object in `slot` into `out`. */
	readRotation(slot: number, out: QuatLike): void {
		const r = this.views.rotations;
		const i = slot * 4;
		out[0] = r[i] as number;
		out[1] = r[i + 1] as number;
		out[2] = r[i + 2] as number;
		out[3] = r[i + 3] as number;
	}

	/** @internal Copies the scale of the object in `slot` into `out`. */
	readScale(slot: number, out: Vec3Like): void {
		const s = this.views.scales;
		const i = slot * 3;
		out[0] = s[i] as number;
		out[1] = s[i + 1] as number;
		out[2] = s[i + 2] as number;
	}

	/**
	 * @internal Writes a value that a hold script's `set` step names, at once, with the property
	 * paths of `animateProperty`. Throws E1218 for a target that was destroyed, a path that the
	 * object does not take, and a count of values that the path does not take.
	 */
	setScriptPath(target: Object3D, path: string, values: readonly number[]): void {
		const fail = (detail: string): never => {
			throw this.checks.error('E1218', detail);
		};
		if (target.destroyedFrame !== -1) fail(`set() got ${target.describe()}, which was destroyed.`);
		const property = propertyPath(target, path, fail, 'set');
		if (values.length !== property.components)
			fail(
				`set() got ${values.length} ${values.length === 1 ? 'value' : 'values'} for "${path}" on ${target.describe()}, which takes ${property.components}.`,
			);
		const at = SCRIPT_VALUES;
		for (let k = 0; k < property.components; k++) at[k] = values[k] as number;
		SCRIPT_BASE.fill(0);
		writeProperty(
			target,
			{
				what: property.what,
				name: property.name,
				components: property.components,
				base: SCRIPT_BASE,
			},
			at,
			0,
			1,
		);
	}

	/**
	 * @internal The value that a hold script's `dump` step reads, with the property paths of
	 * `animateProperty`: the object's position, rotation, scale or visible flag, a camera's lens
	 * values, or a light's color. Throws E1218 for a target that was destroyed, a path that the
	 * object does not take, or a value that the engine does not keep to read back.
	 */
	readScriptPath(target: Object3D, path: string): number[] {
		const fail = (detail: string): never => {
			throw this.checks.error('E1218', detail);
		};
		if (target.destroyedFrame !== -1) fail(`dump() got ${target.describe()}, which was destroyed.`);
		const property = propertyPath(target, path, fail, 'dump');
		const out = new Array<number>(property.components).fill(0);
		const read = SCRIPT_VALUES;
		switch (property.what) {
			case PROPERTY_POSITION:
				this.readPosition(target.row, read);
				break;
			case PROPERTY_ROTATION:
				this.readRotation(target.row, read);
				break;
			case PROPERTY_SCALE:
				this.readScale(target.row, read);
				break;
			case PROPERTY_VISIBLE:
				read[0] = (target.flags & C.FLAG_VISIBLE) !== 0 ? 1 : 0;
				break;
			case PROPERTY_CAMERA_FOV:
				read[0] = (target as PerspectiveCamera).fov;
				break;
			case PROPERTY_CAMERA_NEAR:
				read[0] = (target as Camera).near;
				break;
			case PROPERTY_CAMERA_FAR:
				read[0] = (target as Camera).far;
				break;
			case PROPERTY_CAMERA_HEIGHT:
				read[0] = (target as OrthographicCamera).height;
				break;
			case PROPERTY_LIGHT_COLOR:
				read.set((target as Light).linear);
				break;
			default:
				fail(
					`dump() cannot read "${path}" on ${target.describe()}, which the engine does not keep. It reads position, rotation, scale, visible, a light's color, and a camera's fov, near, far and height.`,
				);
		}
		for (let k = 0; k < property.components; k++) out[k] = read[k] as number;
		return out;
	}

	/**
	 * @internal Up to `limit` names in the scene that contain `text`, in the order the objects were
	 * created, or the first names when none contains it. A message about a name that found no object
	 * shows them, so the wrong name in a script or a call is easy to fix.
	 */
	nearNames(text: string, limit = 3): string[] {
		const wanted = text.toLowerCase();
		const close: string[] = [];
		const all: string[] = [];
		for (const name of this.names.keys()) {
			if (name === '') continue;
			if (all.length < limit) all.push(name);
			if (close.length < limit && name.toLowerCase().includes(wanted)) close.push(name);
		}
		return close.length > 0 ? close : all;
	}

	/**
	 * @internal The core's table of morph weights. Sketches set weights every frame, so the check
	 * stays small enough for the browser to inline into their code.
	 */
	morphWeights(): Float32Array {
		if (this.morphGeneration !== this.core.generation) this.morphView();
		return this.morphTable;
	}

	private morphView(): void {
		const { core } = this;
		this.morphTable = core.f32(core.glue.morphWeightsAddress(), C.MORPH_MAX_WEIGHTS);
		this.morphGeneration = core.generation;
	}

	/**
	 * @internal Gives `mesh` a block of morph weights for `geometry`'s targets, which start at
	 * `weights` or at 0, and returns the block's id plus one for its `SET_MORPH` command, or 0 for
	 * a geometry without morph targets.
	 */
	makeMorph(
		mesh: Mesh,
		geometry: MeshGeometry,
		weights: ArrayLike<number> | undefined,
		call: string,
	): number {
		const count = geometry.morphTargets;
		if (!count) return 0;
		const { core } = this;
		const block = core.checkGrowth(core.glue.createMorphWeights(count), call, mesh.label);
		this.morphed = true;
		mesh.morphBlock = block;
		mesh.morphFirst = core.glue.morphWeightsFirst(block - 1);
		mesh.morphCount = count;
		this.morphView();
		if (weights)
			for (let k = 0; k < count; k++) this.morphTable[mesh.morphFirst + k] = weights[k] ?? 0;
		this.warnOfRestShape(mesh);
		return block;
	}

	/**
	 * @internal In development builds, warns once for each custom material that draws a mesh with
	 * morph targets on WebGL2: such a material has no build that moves the vertices by the targets,
	 * and its WGSL cannot read the weights, so the mesh keeps its shape at rest.
	 */
	warnOfRestShape(mesh: Mesh): void {
		if (!DEV) return;
		const { material } = mesh;
		if (!this.webgl2 || mesh.morphCount === 0 || !material) return;
		if (material.shading < C.SHADING_CUSTOM_FIRST || this.restShapes?.has(material)) return;
		this.restShapes ??= new WeakSet();
		this.restShapes.add(material);
		console.warn(
			`null3D: ${mesh.describe()} has morph targets, and a custom material draws it at rest on WebGL2, where its WGSL cannot read the weights. Draw it with a standard or an unlit material, or pose it with joints.`,
		);
	}

	/** @internal The weights of `mesh`'s block, copied, or none for a mesh without one. */
	morphWeightsOf(mesh: Mesh): Float32Array | undefined {
		if (mesh.morphBlock === 0) return undefined;
		return this.morphWeights().slice(mesh.morphFirst, mesh.morphFirst + mesh.morphCount);
	}

	/** @internal Frees `mesh`'s block of morph weights, if it has one. */
	releaseMorph(mesh: Mesh): void {
		if (mesh.morphBlock === 0) return;
		this.core.glue.destroyMorphWeights(mesh.morphBlock - 1);
		mesh.morphBlock = 0;
		mesh.morphCount = 0;
	}

	/**
	 * @internal Writes the local bounding sphere of the object in `slot`. The command that follows
	 * makes the engine recompute the object.
	 */
	writeBounds(slot: number, x: number, y: number, z: number, radius: number): void {
		const { centers, radii } = this.views;
		centers[slot * 3] = x;
		centers[slot * 3 + 1] = y;
		centers[slot * 3 + 2] = z;
		radii[slot] = radius;
	}

	/** @internal The bits of `value` as a 32-bit float, for a command's argument. */
	floatBits(value: number): number {
		this.float[0] = value;
		return this.floatWord[0] as number;
	}

	/**
	 * Adds a new object to the index of slots that queries read, and to the index of names after
	 * those with its name.
	 */
	private remember(object: Object3D): void {
		this.objectSlots[object.slot] = object;
		this.lightingEdits++;
		this.watcher?.add(object);
		if (object instanceof Light) this.noteLight(object);
		const { name } = object;
		if (!name) return;
		const known = this.names.get(name);
		if (known === undefined) this.names.set(name, object);
		else if (known instanceof Set) known.add(object);
		else this.names.set(name, new Set([known, object]));
	}

	/**
	 * @internal Visits each live object whose mesh has lower levels of detail, until `visit`
	 * returns false. The debug view of levels draws their culling spheres, so it reads the objects
	 * that have such a sphere of their own.
	 */
	forEachLevelMesh(visit: (object: Mesh) => boolean): void {
		for (const object of this.objectSlots) {
			if (object === undefined || object.destroyedFrame !== -1) continue;
			if (!(object instanceof Mesh) || object.mesh === undefined) continue;
			if (object.mesh.levels.length === 0) continue;
			if (!visit(object)) return;
		}
	}

	/** Adds a new batch to the index that queries read, by the slot of each of its core batches. */
	private rememberBatch(batch: InstanceBatch): void {
		this.batchSlots[batch.id & SLOT_MASK] = batch;
		for (const part of batch.parts) this.batchSlots[part & SLOT_MASK] = batch;
		this.lightingEdits++;
		this.watcher?.add(batch);
	}

	/**
	 * @internal The frame that the sketch ran last, and whether hold mode steps the frames, which a
	 * mesh reads to make its planned levels one a frame.
	 */
	get pace(): { readonly frame: number; readonly held?: boolean } {
		return this.time;
	}

	/**
	 * @internal The first live object or instance batch that uses one of `meshes` or `materials`,
	 * or whose animator plays `rig`, as error messages describe it, or undefined when none does.
	 * It looks at every object and batch, so destroys call it, never the frame loop.
	 */
	userOf(
		meshes: ReadonlySet<MeshGeometry>,
		materials: ReadonlySet<Material> = new Set(),
		rig?: object,
	): string | undefined {
		for (const object of this.objectSlots) {
			if (object === undefined || object.destroyedFrame !== -1) continue;
			if (rig !== undefined && object.animation?.rig === rig && object.animation.instance !== 0)
				return object.describe();
			if (!(object instanceof Mesh)) continue;
			const { mesh, material } = object;
			if ((mesh && meshes.has(mesh)) || (material && materials.has(material)))
				return object.describe();
		}
		for (const batch of this.batchSlots) {
			if (batch === undefined || batch.destroyedFrame !== -1) continue;
			const { uses } = batch;
			if (uses.meshes.some((m) => meshes.has(m)) || uses.materials.some((m) => materials.has(m)))
				return 'an instance batch';
		}
		return undefined;
	}

	/** @internal Takes a destroyed object out of the index of names. */
	forget(object: Object3D): void {
		const { name } = object;
		const known = this.names.get(name);
		if (known === object) this.names.delete(name);
		else if (known instanceof Set) {
			known.delete(object);
			if (known.size === 0) this.names.delete(name);
		}
	}

	/**
	 * The first object created with `name` that is not destroyed, or undefined when no object has
	 * the name. It looks the name up in an index, so its cost does not grow with the scene. Call it
	 * at setup and keep the object it returns.
	 */
	find(name: string): Object3D | undefined {
		const known = this.names.get(name);
		return known instanceof Set ? known.values().next().value : known;
	}

	/**
	 * Every object of the scene that is not destroyed, in the order of their slots, as a new array.
	 * The in-page inspector lists the scene with it. It walks the whole scene and allocates, so call
	 * it from tools and setup code, never in every frame.
	 */
	listObjects(): Object3D[] {
		const objects: Object3D[] = [];
		for (const object of this.objectSlots)
			if (object !== undefined && object.destroyedFrame === -1) objects.push(object);
		return objects;
	}

	/** @internal The live object in `slot`, or undefined. */
	objectAt(slot: number): Object3D | undefined {
		const object = this.objectSlots[slot];
		return object !== undefined && object.destroyedFrame === -1 ? object : undefined;
	}

	/** @internal True while the engine lets a directional light cast its shadows. */
	get qualityShadows(): boolean {
		return this.shadowsAllowed;
	}

	/**
	 * @internal Applies the quality setting `castShadows` to the sun's shadows, or gives each
	 * light's own choice back. The setting holds through every directional light's own
	 * `castShadows`.
	 */
	setQualityShadows(allowed: boolean): void {
		if (allowed === this.shadowsAllowed) return;
		this.shadowsAllowed = allowed;
		for (const object of this.objectSlots) {
			if (object === undefined || object.destroyedFrame !== -1) continue;
			if (object instanceof DirectionalLight) object.applyQualityShadows();
		}
	}

	/**
	 * @internal Counts the rows of batches as they are created and destroyed, and warns once when
	 * the scene passes the limit that every device of the engine's GPU path draws.
	 */
	countBatchRows(change: number): void {
		this.batchRows += change;
		if (this.warnedPastPortable) return;
		// The core counts every scene slot, used or not, toward the limit.
		const sources = this.core.glue.sceneCapacity() + 1 + this.batchRows;
		const warning = rowLimitWarning(sources, this.webgl2);
		if (warning === undefined) return;
		this.warnedPastPortable = true;
		console.warn(warning);
	}

	/** @internal */
	lensChanged(camera: Camera): void {
		camera.updateLens();
		if (camera === this.activeCameraValue) camera.sendLens(this.core);
		if (camera === this.shadowCamera) camera.sendLens(this.core, C.CAMERA_TARGET_SHADOWS);
		const passes = this.passCameras;
		for (let place = 1; place < passes.length; place++) {
			const pass = passes[place];
			if (pass?.camera === camera)
				camera.sendLens(this.core, C.CAMERA_TARGET_PASS_VIEWS + place, pass.layers);
		}
		const { overlays } = this;
		for (let k = 0; k < overlays.length; k++) {
			const overlay = overlays[k] as Overlay;
			if (overlay.camera === camera) overlay.sendLens(camera);
		}
	}

	/**
	 * @internal Draws the view of the scene pass at `place` from `camera`, with `layers`, or the
	 * camera's layers without them; or forgets the view's camera with `undefined`.
	 */
	setPassCamera(place: number, camera: Camera | undefined, layers: number | undefined): void {
		this.lightingEdits++;
		if (camera === undefined) {
			this.passCameras[place] = undefined;
			return;
		}
		this.passCameras[place] = { camera, layers };
		camera.sendLens(this.core, C.CAMERA_TARGET_PASS_VIEWS + place, layers);
	}

	/**
	 * @internal Fits the main directional light's shadow cascades to `camera` in place of the active
	 * camera, or to the active camera again without one, for `debug.shadowCamera`.
	 */
	setShadowCamera(camera: Camera | undefined): void {
		this.shadowCamera = camera;
		if (camera) camera.sendLens(this.core, C.CAMERA_TARGET_SHADOWS);
		else this.core.glue.clearShadowCamera();
	}

	/**
	 * Creates an object of class `kind` from the next frame: its slot with the transform of
	 * `options`, its create command with `flags` besides visibility and `dynamic`, its layers, the
	 * material `material` names when it is not 0, and its wrapper, built with any further
	 * constructor arguments, which the index of names learns. It checks that the command ring has
	 * room for every record before it reserves the slot, and publishes the records at once, so a
	 * failure leaves nothing behind.
	 */
	private create<T extends Object3D, A extends unknown[]>(
		kind: ObjectClass<T, A>,
		options: NodeOptions,
		mesh: number,
		radius: number,
		flags: number,
		material: number,
		call: string,
		center: readonly number[],
		...extra: A
	): T {
		const { layers } = options;
		if (DEV) {
			if (options.parent) checkLive(call, options.parent, true);
			if (layers !== undefined) checkLayers(call, layers);
		}
		const layered = layers !== undefined && layers >>> 0 !== C.LAYERS_DEFAULT;
		let write = this.reserveCommands(1 + (layered ? 1 : 0) + (material ? 1 : 0), call);
		const handle = this.core.checkGrowth(this.core.glue.reserveObject(), call, options.name);
		const slot = handle & SLOT_MASK;
		const v = this.views;
		const [x, y, z] = options.position ?? ORIGIN;
		this.writePosition(slot, x, y, z);
		v.rotations.set(options.rotation ?? [0, 0, 0, 1], slot * 4);
		v.scales.set(options.scale ?? [1, 1, 1], slot * 3);
		this.writeBounds(slot, center[0] as number, center[1] as number, center[2] as number, radius);
		const all = flags | C.FLAG_VISIBLE | (options.dynamic ? C.FLAG_DYNAMIC : 0);
		const parent = options.parent?.handle ?? 0;
		this.writeCommand(write++, C.COMMAND_CREATE | (all << 8), handle, parent, mesh);
		if (layered) this.writeCommand(write++, C.COMMAND_SET_LAYERS, handle, layers >>> 0, 0);
		if (material) this.writeCommand(write++, C.COMMAND_SET_MATERIAL, handle, material, 0);
		this.publishCommands(write);
		const object = new kind(this, handle, options.name ?? '', ...extra);
		object.attachTo(options.parent ?? null);
		object.flags = all;
		object.layerMask = (layers ?? C.LAYERS_DEFAULT) >>> 0;
		this.remember(object);
		if (DEV) this.unmarkedWrites?.watch(object, !options.dynamic);
		return object;
	}

	/** An empty node, for hierarchy. */
	createGroup(options: NodeOptions = {}): Group {
		return this.create(Group, options, C.CORE_NO_MESH, 0, 0, 0, 'createGroup', ORIGIN);
	}

	/** A drawn object. It is static unless `dynamic: true`. */
	createMesh(options: MeshOptions): Mesh {
		const { mesh, material } = options;
		if (DEV) {
			checkSameEngine('createMesh', 'mesh', mesh.core, this);
			checkSameEngine('createMesh', 'material', material.core, this);
		}
		const flags =
			(options.castShadows ? C.FLAG_CAST_SHADOWS : 0) |
			(options.receiveShadows ? C.FLAG_RECEIVE_SHADOWS : 0) |
			occluderFlags(options.occluder);
		const object = this.create(
			Mesh,
			options,
			mesh.id,
			mesh.radius + material.boundsMargin,
			flags,
			material.id,
			'createMesh',
			mesh.center,
		);
		object.mesh = mesh;
		object.material = material;
		this.moveMaterialUser(undefined, material, 'createMesh');
		mesh.drawnWith(material, 1, 'createMesh');
		const block = this.makeMorph(object, mesh, undefined, 'createMesh');
		if (block !== 0) this.command(C.COMMAND_SET_MORPH, object.handle, block, 0, 'createMesh');
		return object;
	}

	/**
	 * Creates the objects of a model that `assets.loadGltf` loaded, under one new group that
	 * `options` places, and returns that group. All the objects are created with one batch of
	 * commands, and every copy shares the model's meshes, materials and textures. The group's
	 * `find` gives the copy's object of a node, by the node's name. A model with clips or skins
	 * gives the group an animator, which plays the clips: `copy.animator().play('Walk')`. Throws
	 * E1102 when the scene, the animation table or the batch table has no room for the copy. Then
	 * no part of the copy stays. `destroy()` on the group removes the whole copy.
	 */
	instantiate(prefab: Prefab, options: InstantiateOptions = {}): PrefabInstance {
		const call = 'instantiate';
		prefab.checkLive(call);
		const { template } = prefab;
		if (DEV) {
			checkSameEngine(call, 'model', prefab.core, this);
			if (options.parent) checkLive(call, options.parent, true);
			if (options.layers !== undefined) checkLayers(call, options.layers);
		}
		const extra =
			(options.castShadows ? C.FLAG_CAST_SHADOWS : 0) |
			(options.receiveShadows ? C.FLAG_RECEIVE_SHADOWS : 0) |
			occluderFlags(options.occluder);
		const root: TemplateNode = {
			...(template[0] as TemplateNode),
			name: options.name ?? template[0]?.name ?? '',
			transform: rootTransform(options),
			flags: C.FLAG_VISIBLE | (options.dynamic ? C.FLAG_DYNAMIC : 0),
			layers: (options.layers ?? C.LAYERS_DEFAULT) >>> 0,
			root: true,
		};
		const cleared = options.occluder === false ? C.FLAG_OCCLUDER : 0;
		// Layers reach every object of the copy and its batches, as the shadow flags reach every mesh.
		const nodes =
			options.layers === undefined
				? template
				: template.map((node) => ({ ...node, layers: root.layers }));
		const objects = this.createNodes(nodes, call, options.parent ?? null, root, extra, cleared);
		const instance = objects[0] as PrefabInstance;
		instance.objects = objects;
		const batches: InstanceBatch[] = [];
		try {
			prefab.animate(objects);
			for (const spec of prefab.instancing)
				batches.push(this.placeInstancing(instance, spec, call, options));
		} catch (error) {
			// The animation table or the batch table is full: the copy goes whole, so the sketch
			// holds no part of it that it cannot reach.
			instance.batches = batches;
			instance.destroy();
			throw error;
		}
		instance.batches = batches;
		return instance;
	}

	/**
	 * Animates one value of a light, a camera, a material or an object from keyframes, such as a
	 * lamp that pulses or a color that changes, and returns an object that controls it. The engine
	 * writes the value in each frame, so the sketch has no update call to make. A glTF file
	 * animates the same kinds of value with its `KHR_animation_pointer` channels.
	 *
	 * `path` names the value. A light takes `'light.intensity'`, `'light.color'`, `'light.range'`,
	 * `'light.decay'`, `'light.angle'` or `'light.penumbra'`; a camera takes `'camera.fov'` (in
	 * degrees), `'camera.near'`, `'camera.far'` or `'camera.height'` (for an orthographic camera);
	 * a material takes the values that `setUniform` takes, such as `'material.opacity'` or
	 * `'material.color'`; and every object takes `'position'`, `'rotation'`, `'scale'` or
	 * `'visible'`. The prefix is optional, so `'intensity'` and `'position'` work too.
	 *
	 * Every object that uses the material changes with it, and an animation that writes every
	 * frame allocates nothing. `setTime` places the animation at a time; a frozen keyframes object
	 * is read once. Throws E1218 for a path that the target does not take, or for keyframes that
	 * do not fit the value's numbers per key.
	 *
	 * @category api/animation
	 */
	animateProperty(
		target: Light | Camera | Material | Object3D,
		path: string,
		keyframes: PropertyKeyframes,
	): PropertyAnimation {
		const call = 'animateProperty';
		const fail = (detail: string): never => {
			throw this.checks.error('E1218', detail);
		};
		if (DEV) {
			if (target === null || typeof target !== 'object') fail(`${call}() got no target.`);
			if (target instanceof Material) {
				checkSameEngine(call, 'material', target.core, this);
				if (!target.live) fail(`${call}() got a material that was destroyed.`);
			} else checkLive(call, target, true);
		}
		const property = propertyPath(target, path, fail);
		const { times, values } = keyframes;
		const interpolation: PropertyInterpolation = keyframes.interpolation ?? 'linear';
		if (DEV) {
			if (interpolation !== 'linear' && interpolation !== 'step' && interpolation !== 'cubic')
				fail(
					`${call}() got the interpolation ${String(interpolation)}; it takes 'linear', 'step' or 'cubic'.`,
				);
			if (times.length === 0) fail(`${call}() got no keys for "${path}". Name at least one.`);
			// A cubic key holds an in-tangent, the value and an out-tangent for each value.
			const parts = interpolation === 'cubic' ? 3 : 1;
			const perKey = property.components * parts;
			if (values.length !== times.length * perKey)
				fail(
					`${call}() got ${values.length} values for ${times.length} keys of "${path}", which takes ${perKey} ${perKey === 1 ? 'value' : 'values'} per key.`,
				);
			let previous = -Infinity;
			for (let k = 0; k < times.length; k++) {
				const time = times[k] as number;
				if (!Number.isFinite(time) || time < previous)
					fail(
						`${call}() got the key times of "${path}", which must be numbers from 0 up that never fall back.`,
					);
				previous = time;
			}
			for (let k = 0; k < values.length; k++)
				if (!Number.isFinite(values[k])) fail(`${call}() got a value that is not a number.`);
			const { speed, time } = keyframes;
			if (speed !== undefined) checkNumber(call, 'speed', speed, target as Object3D);
			if (time !== undefined) checkNumber(call, 'time', time, target as Object3D);
		}
		const system = this.propertySystem();
		const { what, name, components } = property;
		const binding: PropertyBinding = { what, name, components, base: new Float32Array(components) };
		const track: PropertyTrack = {
			binding: 0,
			interpolation,
			times: Float32Array.from(times),
			values: Float32Array.from(values),
		};
		const animation = new PropertyAnimation(system, target, binding, track, keyframes);
		system.add(animation);
		return animation;
	}

	/** @internal The scene's property animations, which the first one makes. */
	propertySystem(): PropertySystem {
		this.properties ??= new PropertySystem(writeProperty);
		return this.properties;
	}

	/**
	 * Copies an object and every object below it, with their meshes, materials, lights, cameras
	 * and settings, a mesh's draw range and a light's picture among them, and returns the copy of
	 * the object. The copy has the same parent, so it starts in the same place. The copies are
	 * created with one batch of commands. An animated object's copy gets an animator of its own,
	 * with no clip playing, which moves the copies of its meshes. Instance batches are not objects,
	 * so they are not copied. The handlers that `on` added and the animations that
	 * `animateProperty` started stay with the source. Throws E1102 when the scene or the animation
	 * table has no room for the copies. Then no copy stays. A light's copy that finds no free
	 * place for its picture lights with its color alone, and the next frame reports E1501. A copy
	 * of a spot light whose map comes from a destroyed texture keeps its color, and the next frame
	 * reports E1112.
	 */
	clone<T extends Object3D>(object: T): T {
		const call = 'clone';
		if (DEV) checkLive(call, object);
		const nodes = this.subtree(object);
		const objects = this.createNodes(nodes, call, object.liveParent);
		const copy = objects[0] as T;
		if (copy instanceof PrefabInstance) copy.objects = objects;
		// Animated objects in the tree give their copies animators, which skin the copied meshes.
		const copies = new Map(
			nodes.map((node, k) => [node.source as Object3D, objects[k] as Object3D]),
		);
		// A light's flag follows the quality setting's hold, which the copy takes from the light it
		// copies.
		for (const [source, made] of copies)
			if (source instanceof Light && made instanceof Light) made.copyShadowChoices(source);
		try {
			for (const [source, made] of copies) source.animation?.copyTo(made, copies);
		} catch (error) {
			// The animation table is full: the copies go, so the sketch holds none it cannot reach.
			for (const made of objects) if (made.destroyedFrame < 0) made.destroy();
			throw error;
		}
		return copy;
	}

	/**
	 * The objects at and below `object` as template nodes, parents first, each with its object as
	 * the source of its copy. It walks each object's children, so it visits only the tree.
	 */
	private subtree(object: Object3D): TemplateNode[] {
		const order: Object3D[] = [object];
		const parents: number[] = [-1];
		for (let k = 0; k < order.length; k++)
			for (const child of (order[k] as Object3D).childObjects ?? [])
				if (child.destroyedFrame < 0) {
					order.push(child);
					parents.push(k);
				}
		const v = this.views;
		return order.map((each, k): TemplateNode => {
			const row = each.row;
			const transform = new Float64Array(10);
			this.readPosition(row, transform);
			transform.set(v.rotations.subarray(row * 4, row * 4 + 4), 3);
			transform.set(v.scales.subarray(row * 3, row * 3 + 3), 7);
			const mesh = each instanceof Mesh ? each : undefined;
			const bounds = new Float32Array(4);
			bounds.set(v.centers.subarray(row * 3, row * 3 + 3));
			bounds[3] = v.radii[row] as number;
			return {
				name: each.name,
				parent: parents[k] as number,
				transform,
				mesh: mesh?.mesh,
				material: mesh?.material,
				flags: each.flags,
				layers: each.layerMask,
				renderOrder: mesh?.renderOrder ?? 0,
				levelBias: mesh?.levelBias ?? 1,
				drawRange: mesh && hasDrawRange(mesh) ? mesh.drawRange : undefined,
				bounds,
				source: each,
			};
		});
	}

	/**
	 * Creates an object for each template node, with one core call that reserves their slots and
	 * one batch of command records, and returns them in the nodes' order. A node whose parent is -1
	 * goes under `parent`. `root`, when given, takes the place of the first node, `extra` adds
	 * flags to every node with a mesh, and `cleared` takes flags away from them. Throws E1102 before it creates anything when the scene or
	 * the command ring has no room.
	 */
	private createNodes(
		nodes: readonly TemplateNode[],
		call: string,
		parent: Object3D | null,
		root?: TemplateNode,
		extra = 0,
		cleared = 0,
	): Object3D[] {
		const count = nodes.length;
		const node = (k: number) => (k === 0 && root ? root : (nodes[k] as TemplateNode));
		let records = 0;
		for (let k = 0; k < count; k++) {
			const { mesh, layers, renderOrder, levelBias, drawRange } = node(k);
			records += 1 + (mesh ? 1 : 0) + (layers !== C.LAYERS_DEFAULT ? 1 : 0);
			if (mesh && mesh.morphTargets > 0) records++;
			if (renderOrder !== 0) records++;
			if (levelBias !== 1) records++;
			if (drawRange) records++;
		}
		let write = this.reserveCommands(records, call);
		const { core } = this;
		const at = core.checkGrowth(core.glue.reserveObjects(count), call);
		const handles = core.u32(at, count).slice();
		const objects: Object3D[] = [];
		for (let k = 0; k < count; k++) {
			// A light's creation below can grow the memory, so each node takes the views anew.
			const v = this.views;
			const n = node(k);
			const handle = handles[k] as number;
			const slot = handle & SLOT_MASK;
			const t = n.transform;
			this.writePosition(slot, t[0] as number, t[1] as number, t[2] as number);
			for (let i = 0; i < 3; i++) v.scales[slot * 3 + i] = t[7 + i] as number;
			for (let i = 0; i < 4; i++) v.rotations[slot * 4 + i] = t[3 + i] as number;
			const flags = n.mesh ? (n.flags | extra) & ~cleared : n.flags;
			const bounds = n.bounds;
			if (bounds && flags & C.FLAG_CUSTOM_BOUNDS) {
				for (let i = 0; i < 3; i++) v.centers[slot * 3 + i] = bounds[i] as number;
				v.radii[slot] = bounds[3] as number;
			} else {
				const center = n.mesh?.center ?? ORIGIN;
				for (let i = 0; i < 3; i++) v.centers[slot * 3 + i] = center[i] as number;
				v.radii[slot] = (n.mesh?.radius ?? 0) + (n.material?.boundsMargin ?? 0);
			}
			const up = n.parent < 0 ? (parent?.handle ?? 0) : (handles[n.parent] as number);
			const mesh = n.mesh?.id ?? C.CORE_NO_MESH;
			this.writeCommand(write++, C.COMMAND_CREATE | (flags << 8), handle, up, mesh);
			if (n.mesh && n.material)
				this.writeCommand(write++, C.COMMAND_SET_MATERIAL, handle, n.material.id, 0);
			if (n.layers !== C.LAYERS_DEFAULT)
				this.writeCommand(write++, C.COMMAND_SET_LAYERS, handle, n.layers, 0);
			if (n.renderOrder !== 0) {
				const bits = this.floatBits(n.renderOrder);
				this.writeCommand(write++, C.COMMAND_SET_RENDER_ORDER, handle, bits, 0);
			}
			if (n.levelBias !== 1) {
				const bits = this.floatBits(n.levelBias);
				this.writeCommand(write++, C.COMMAND_SET_LEVEL_BIAS, handle, bits, 0);
			}
			if (n.drawRange) {
				const [start, end] = n.drawRange;
				const from = this.floatBits(start);
				this.writeCommand(write++, C.COMMAND_SET_DRAW_RANGE, handle, from, this.floatBits(end));
			}
			const object = this.makeObject(n, handle, call);
			if (n.mesh && n.mesh.morphTargets > 0) {
				const source = n.source as Mesh | undefined;
				const weights = source ? this.morphWeightsOf(source) : n.morph?.weights;
				const block = this.makeMorph(object as Mesh, n.mesh, weights, call);
				this.writeCommand(write++, C.COMMAND_SET_MORPH, handle, block, 0);
				if (n.morph) (object as Mesh).morphJoint = n.morph.joint;
			}
			object.attachTo(n.parent < 0 ? parent : (objects[n.parent] as Object3D));
			object.flags = flags;
			object.layerMask = n.layers;
			objects.push(object);
		}
		this.publishCommands(write);
		// Each object of the copy uses its material from the moment its commands are out, before
		// any step below that can throw.
		for (const object of objects)
			if (object instanceof Mesh) this.moveMaterialUser(undefined, object.material, call);
		for (const object of objects) {
			this.remember(object);
			if (DEV) this.unmarkedWrites?.watch(object, (object.flags & C.FLAG_DYNAMIC) === 0);
		}
		// Each object of the copy draws its mesh, which counts toward the mesh's automatic levels
		// and facing pieces as any other draw does.
		for (let k = 0; k < count; k++) {
			const n = node(k);
			if (n.mesh && n.material) n.mesh.drawnWith(n.material, 1, call);
		}
		return objects;
	}

	/** The wrapper of a new object for a template node, with the light row that a light needs. */
	private makeObject(node: TemplateNode, handle: number, call: string): Object3D {
		const { name, light } = node;
		if (node.root) return new PrefabInstance(this, handle, name);
		if (node.source) return node.source.twin(handle);
		if (light) {
			const kind = LIGHT_CLASSES[light.kind] as ObjectClass<Light>;
			const object = new kind(this, handle, name);
			const { core } = this;
			object.id = core.checkGrowth(core.glue.createLight(handle, light.kind), call, name);
			object.lightKind = light.kind;
			object.order = this.nextLightOrder();
			object.linear.set(light.color);
			object.noteColor();
			const values = core.callValues();
			values.set(light.color);
			core.glue.setLightColor(object.id, C.LIGHT_COLOR_MAIN);
			object.noteShine(
				LIGHT_SHINE_COLOR,
				light.color.some((c) => c > 0),
			);
			for (const [which, value] of light.values) {
				values[0] = value;
				core.glue.setLightValue(object.id, which);
				if (which < object.numbers.length) object.numbers[which] = value;
				if (which === C.LIGHT_VALUE_INTENSITY) {
					object.noteIntensity();
					object.noteShine(LIGHT_SHINE_INTENSITY, value > 0);
				}
			}
			return object;
		}
		if (!node.mesh) return new Group(this, handle, name);
		const mesh = new Mesh(this, handle, name);
		mesh.mesh = node.mesh;
		mesh.material = node.material;
		mesh.renderOrder = node.renderOrder;
		mesh.levelBias = node.levelBias;
		if (node.drawRange) mesh.drawRange = node.drawRange;
		return mesh;
	}

	/**
	 * The instance batch of a node of a model with instancing of its own. Each row takes its
	 * transform from the file, after the node's place in the world when the copy is created. The
	 * node's place is the batch's origin, so the rows keep their precision far from the world's
	 * origin. The copy's layers and shadow options reach every row.
	 */
	private placeInstancing(
		instance: PrefabInstance,
		spec: InstancingTemplate,
		call: string,
		{ layers, castShadows, receiveShadows, occluder }: InstantiateOptions,
	): InstanceBatch {
		const v = this.views;
		const world = identityMatrix(new Float64Array(16));
		const local = new Float64Array(16);
		const position = [0, 0, 0];
		const rotation = [0, 0, 0, 1];
		const scale = [1, 1, 1];
		const trs = (p: Vec3Like, q: Float32Array, s: Float32Array, row: number) =>
			composeMatrix(local, p, q.subarray(row * 4, row * 4 + 4), s.subarray(row * 3, row * 3 + 3));
		let object: Object3D | null = instance.objects[spec.node] as Object3D;
		while (object) {
			this.readPosition(object.row, position);
			multiplyMatrices(world, trs(position, v.rotations, v.scales, object.row), world);
			object = object.liveParent;
		}
		const origin: Vec3 = [world[12] as number, world[13] as number, world[14] as number];
		const batch = this.createParts(
			spec.parts,
			spec.count,
			{ origin, layers, castShadows, receiveShadows, occluder },
			call,
		);
		const { positions, rotations, scales } = batch;
		for (let r = 0; r < spec.count; r++) {
			trs(spec.positions.subarray(r * 3, r * 3 + 3), spec.rotations, spec.scales, r);
			decompose(position, rotation, scale, multiplyMatrices(local, world, local));
			for (let k = 0; k < 3; k++) position[k] = (position[k] as number) - (origin[k] as number);
			positions.set(position, r * 3);
			rotations.set(rotation, r * 4);
			scales.set(scale, r * 3);
		}
		batch.markDirty();
		return batch;
	}

	/**
	 * One instance batch for each part of a model, which share one set of rows: the first part owns
	 * them, and the others read them.
	 */
	private createParts(
		parts: readonly PartTemplate[],
		count: number,
		options: Omit<InstanceOptions, 'material'>,
		call: string,
	): InstanceBatch {
		const { core } = this;
		const own = rowValueArrays(options);
		const ids: number[] = [];
		try {
			for (const part of parts)
				ids.push(
					core.checkGrowth(
						core.glue.createBatchPart(
							ids[0] ?? 0,
							count,
							options.dynamic ?? false,
							own !== NO_ROW_VALUES,
							part.mesh.id,
							part.material.id,
							part.matrix,
						),
						call,
					),
				);
		} catch (error) {
			for (const id of ids.reverse()) core.glue.destroyBatch(id, this.frame);
			throw error;
		}
		if (DEV) this.countBatchRows(count * ids.length);
		const uses = { meshes: parts.map((p) => p.mesh), materials: parts.map((p) => p.material) };
		const batch = new InstanceBatch(this, ids[0] as number, count, own, ids.slice(1), uses);
		this.rememberBatch(batch);
		// Each row of a part draws its mesh, which counts toward the mesh's automatic levels and
		// facing pieces as any other draw does.
		for (const part of parts) part.mesh.drawnWith(part.material, count, call);
		if (DEV && !options.dynamic) this.unmarkedRows?.watch(batch, meshRowFields(own));
		if (options.layers !== undefined) batch.setLayers(options.layers);
		if (options.castShadows) batch.setCastShadows(true);
		if (options.receiveShadows) batch.setReceiveShadows(true);
		if (options.occluder === false) batch.setOccluder(false);
		if (options.origin) batch.setOrigin(options.origin, call);
		return batch;
	}

	/**
	 * Many copies of one mesh and material, with typed arrays of rows. Or many copies of a model
	 * that `assets.loadGltf` loaded, without a material: one batch for each mesh of the model, which
	 * share one set of rows, so one row places a whole copy. The model's lights are left out.
	 * Throws E1417 for a model with no meshes, or with instancing of its own.
	 */
	createInstances(mesh: MeshGeometry, count: number, options: InstanceOptions): InstanceBatch;
	createInstances(
		prefab: Prefab,
		count: number,
		options?: Omit<InstanceOptions, 'material'>,
	): InstanceBatch;
	createInstances(
		source: MeshGeometry | Prefab,
		count: number,
		options: Partial<InstanceOptions> = {},
	): InstanceBatch {
		const call = 'createInstances';
		const { core } = this;
		const { layers } = options;
		if (DEV && layers !== undefined) checkLayers(call, layers);
		if ('template' in source) {
			source.checkLive(call);
			const problem =
				source.instancing.length > 0
					? 'has instancing of its own. Use scene.instantiate for it'
					: source.parts.length === 0
						? 'has no meshes'
						: undefined;
			if (problem)
				throw new EngineError('E1417', `${call}() got ${source.describe()}, which ${problem}.`);
			if (DEV && source.parts.some((part) => part.bindPose))
				console.warn(
					`${call}() draws the skinned meshes of ${source.describe()} in their bind pose, because their rest pose differs from it and batches do not skin. Use scene.instantiate to draw them at rest.`,
				);
			return this.createParts(source.parts, count, options, call);
		}
		const mesh = source;
		const material = options.material as Material;
		const own = rowValueArrays(options);
		const id = core.checkGrowth(
			core.glue.createBatch(
				count,
				options.dynamic ?? false,
				own !== NO_ROW_VALUES,
				mesh.id,
				material.id,
			),
			call,
		);
		if (DEV) this.countBatchRows(count);
		const batch = new InstanceBatch(this, id, count, own, [], {
			meshes: [mesh],
			materials: [material],
		});
		mesh.drawnWith(material, count, call);
		this.rememberBatch(batch);
		if (DEV && !options.dynamic) this.unmarkedRows?.watch(batch, meshRowFields(own));
		batch.setActiveCount(count);
		if (layers !== undefined) batch.setLayers(layers);
		if (options.castShadows) batch.setCastShadows(true);
		if (options.receiveShadows) batch.setReceiveShadows(true);
		if (options.occluder === false) batch.setOccluder(false);
		if (options.origin) batch.setOrigin(options.origin, call);
		return batch;
	}

	/**
	 * Many sprites in one batch: quads that face the camera. Typed arrays give each sprite its
	 * position, size, rotation, color and atlas frame, as an instance batch's arrays give its rows.
	 * Sprites blend by default, and blended sprites draw back to front with the other blended
	 * objects. The first call downloads the sprite code. Throws E1108 for an atlas side that is not
	 * a whole number from 1 to 2048, E1203 for a center that is not two finite numbers, and E1406
	 * when the sprite code does not download.
	 */
	async createSprites(options: SpriteOptions): Promise<SpriteBatch> {
		const call = 'createSprites';
		const { columns = 1, rows = 1 } = options.atlas ?? {};
		for (const [name, side] of [
			['columns', columns],
			['rows', rows],
		] as const)
			if (!Number.isInteger(side) || side < 1 || side > C.SPRITE_MAX_ATLAS_SIDE)
				throw new EngineError(
					'E1108',
					`${call}() got ${side} atlas ${name}. An atlas has from 1 to ${C.SPRITE_MAX_ATLAS_SIDE} whole ${name}.`,
				);
		const { center } = options;
		if (DEV && center && !(Number.isFinite(center[0]) && Number.isFinite(center[1])))
			throw new EngineError('E1203', `${call}() got [${center}] for center.`);
		const [, batch] = await this.spriteBatch(call, options.count, options, [columns, rows], false);
		return batch;
	}

	/**
	 * Many points in one batch: squares that face the camera, all of one size. Each point is a
	 * sprite: typed arrays give each point its position and color, as an instance batch's arrays
	 * give its rows. Sizes above one pixel work on every GPU path. Points are opaque by default, and
	 * blended points draw back to front with the other blended objects. The first call downloads
	 * the sprite code. Throws E1206 for points or colors that make no points, E1108 for a size that
	 * is not above 0, E1203 for a size that is not finite, and E1406 when the sprite code does not
	 * download.
	 */
	async createPoints(options: PointOptions): Promise<PointBatch> {
		const call = 'createPoints';
		const { positions, colors, size = 1 } = options;
		const count = pointCount(call, positions, colors);
		POINT_CHECKS.size(size, call);
		const [sprites, batch, instances] = await this.spriteBatch(call, count, options, [1, 1], true);
		const points = sprites.pointBatch(batch, POINT_CHECKS, positions, colors, size);
		instances.face = points;
		return points;
	}

	/**
	 * An add-on's own kind of draw, declared by a feature description with the kind `'draw'`: its
	 * WGSL, its vertex data, its uniforms and the description's frame point, band and order. The
	 * engine draws the object on every GPU path and in every thread mode, as it draws the scene's
	 * other objects, and sorts a blended draw among the transparent pass's objects. The first call
	 * downloads the draw adapter.
	 *
	 * The description names the frame point: `'opaque'` with an opaque or masked material,
	 * `'transparent'` with a blended one, or `'resolve'` with a blended one that blends after the
	 * transparent pass's objects. With MSAA, a draw at `'resolve'` blends its surfaces back to
	 * front in a layer of one sample per pixel, which the engine then blends over the scene, so
	 * many overlapping surfaces, such as Gaussian splats, cost one blend per pixel instead of one
	 * per sample. Its surfaces show in front of every object of the transparent pass, and other
	 * views draw them in their own transparent pass. The band and order place a blended draw among
	 * the pass's objects. The adapter records in the main view alone, so a description with
	 * another view throws E1223. The draw binds no scene resource from the description, so a
	 * description that names a read or a write throws E1223 too: a blended draw reads the opaque
	 * scene's depth through its material's `sceneInputs: ['sceneDepth']`. The description's
	 * `outputs` and `provides` stay with the feature registry.
	 *
	 * Throws E1223 for a description that is not a draw the adapter can place, E1215, E1216 and
	 * E1217 for WGSL and values that `materials.shader` refuses, E1206 for vertex data that makes no
	 * mesh, and E1406 when the adapter does not download.
	 */
	async addFeatureDraw<const Wgsl extends string | CompiledWgsl>(
		description: FeatureDescription,
		options: FeatureDrawOptions<Wgsl>,
	): Promise<FeatureDraw<Wgsl>> {
		const call = 'addFeatureDraw';
		const { makers } = this;
		if (!makers) throw new Error(`${call}() needs a scene that the engine made`);
		const draws = await loadFeatureDraws(call);
		const draw = await draws.createFeatureDraw(
			description,
			options,
			{
				geometry: makers.geometry,
				materials: makers.materials,
				createMesh: (mesh, material, place) => this.createMesh({ mesh, material, ...place }),
				createInstances: (mesh, count, options) =>
					this.createInstances(mesh, count, options as InstanceOptions),
				fail: (detail) => new EngineError('E1223', detail),
			},
			call,
		);
		this.trackResource(draw);
		return draw;
	}

	/**
	 * An add-on's own kind of draw, repeated once for each row of an instance batch, declared by a
	 * feature description with the kind `'draw'`. It takes the options of `addFeatureDraw` and a
	 * number of copies; each row of `draw.batch` places one copy and brings its own color and four
	 * values. The engine culls and sorts the rows in each view as it does a batch's, so a blended
	 * draw of many copies draws back to front on both GPU paths.
	 *
	 * Throws E1223 for a description that the adapter cannot place, as `addFeatureDraw` says, for a
	 * place that belongs to one object, or for a count that is not a whole number from 1 up, E1215,
	 * E1216 and E1217 for WGSL and values that `materials.shader` refuses, E1206 for vertex data
	 * that makes no mesh, and E1406 when the adapter does not download.
	 */
	async addFeatureInstances<const Wgsl extends string | CompiledWgsl>(
		description: FeatureDescription,
		options: FeatureInstancesOptions<Wgsl>,
	): Promise<FeatureInstances<Wgsl>> {
		const call = 'addFeatureInstances';
		const { makers } = this;
		if (!makers) throw new Error(`${call}() needs a scene that the engine made`);
		// A batch of feature instances takes its rows in chunks, and its first `createChunkRows`
		// comes right after this call. Its code, which is small, downloads beside the draw adapter
		// rather than one round trip after it. A failure waits for the call that needs the code.
		import('./chunk-rows').catch(() => {});
		const draws = await loadFeatureDraws(call);
		const instances = await draws.createFeatureInstances(
			description,
			options,
			{
				geometry: makers.geometry,
				materials: makers.materials,
				createMesh: (mesh, material, place) => this.createMesh({ mesh, material, ...place }),
				createInstances: (mesh, count, options) =>
					this.createInstances(mesh, count, options as InstanceOptions),
				fail: (detail) => new EngineError('E1223', detail),
			},
			call,
		);
		this.trackResource(instances);
		return instances;
	}

	/**
	 * An add-on's own kind of draw whose instance count the GPU writes: the description places it,
	 * the options give its one shape, its shader and the most instances that it holds, and the
	 * add-on fills its per-instance data. On WebGPU the draw reads the add-on's instance buffer and
	 * the count word that its compute pass writes; the engine copies the count into the indirect
	 * draw each frame. WebGL2 has no compute, so the page sets the instances and the count on the
	 * CPU, which draws the same picture.
	 *
	 * The description names the frame point `'opaque'` and the main view alone, and reads and writes
	 * no scene resource. The draw is unculled: the add-on's own cull or count decides what draws. The
	 * first call downloads the adapter.
	 *
	 * Throws E1223 for a description that the adapter cannot place or a capacity that it cannot
	 * take, E1215, E1216 and E1217 for WGSL and values that `materials.shader` refuses, E1206 for
	 * vertex data that makes no mesh, and E1406 when the adapter does not download.
	 */
	async addComputeInstances<const Wgsl extends string | CompiledWgsl = string | CompiledWgsl>(
		description: FeatureDescription,
		options: ComputeInstancesOptions<Wgsl>,
	): Promise<ComputeInstances<Wgsl>> {
		const call = 'addComputeInstances';
		const { makers, core } = this;
		if (!makers) throw new Error(`${call}() needs a scene that the engine made`);
		const draws = await loadFeatureInstances(call);
		const draw = await draws.createComputeInstances(
			description,
			options,
			{
				webgl2: this.webgl2,
				core,
				geometry: makers.geometry,
				materials: makers.materials,
				createMesh: (mesh, material, place) => this.createMesh({ mesh, material, ...place }),
				createBatch: (mesh, material, count) => this.createInstances(mesh, count, { material }),
				watchReady: (poll) => this.watchReady(poll),
				fail: (detail) => new EngineError('E1223', detail),
			},
			call,
		);
		this.trackResource(draw);
		return draw;
	}

	/**
	 * @internal Asks `poll` before each frame's work, and forgets it when the returned function is
	 * called. A feature-instance draw reports each frame whether its feature's `ready` callback
	 * says that it draws.
	 */
	private watchReady(poll: () => void): () => void {
		this.readiness.push(poll);
		return () => {
			const at = this.readiness.indexOf(poll);
			if (at >= 0) this.readiness.splice(at, 1);
		};
	}

	/**
	 * @internal Asks each feature draw whether it draws now. The sketch's thread calls it before
	 * the frame's commands, so a feature that stops drawing takes no room in that frame.
	 */
	pollReadiness(): void {
		const polls = this.readiness;
		for (let k = 0; k < polls.length; k++) polls[k]?.();
	}

	/**
	 * Downloads the sprite code on first use, and creates a sprite batch of `count` rows with the
	 * look, layers and origin of `options` and an atlas of `columns` by `rows` frames. A batch of
	 * `points` is opaque when the options give no alpha mode, and sprites blend. Returns the batch
	 * and the instance batch that holds its rows.
	 */
	private async spriteBatch(
		call: string,
		count: number,
		options: SpriteLook,
		[columns, rows]: readonly [number, number],
		points: boolean,
	): Promise<[typeof import('./sprites'), SpriteBatch, InstanceBatch]> {
		const alphaMode: AlphaMode = points ? 'opaque' : 'blend';
		const { core, makers } = this;
		const { layers } = options;
		if (DEV && layers !== undefined) checkLayers(call, layers);
		if (!makers) throw new Error(`${call}() needs a scene that the engine made`);
		makers.materials.shaders.need('sprites');
		const sprites = await loadSprites(call);
		const parts = sprites.spriteParts(
			makers,
			this.spriteQuads,
			options,
			[columns, rows],
			alphaMode,
			call,
		);
		const id = core.checkGrowth(
			core.glue.createSpriteBatch(
				count,
				options.dynamic ?? false,
				parts.mesh.id,
				parts.material.id,
				columns,
				rows,
				options.sizeAttenuation === false,
				points,
			),
			call,
		);
		if (DEV) this.countBatchRows(count);
		const instances = new InstanceBatch(this, id, count, NO_ROW_VALUES, [], {
			meshes: [parts.mesh],
			materials: [parts.material],
		});
		this.rememberBatch(instances);
		if (DEV && !options.dynamic) this.unmarkedRows?.watch(instances, SPRITE_ROW_FIELDS);
		if (options.origin) instances.setOrigin(options.origin, call);
		const batch = new sprites.SpriteBatch(core, id, count, parts.material, instances);
		this.trackResource(batch);
		instances.face = batch;
		if (layers !== undefined) batch.setLayers(layers);
		return [sprites, batch, instances];
	}

	/**
	 * A draw that has a custom material and a vertex count but no mesh data: its shader makes every
	 * vertex of every copy from `@builtin(vertex_index)` and `@builtin(instance_index)`, so a draw
	 * of 50,000 rain streaks uploads nothing in a frame. The draw's object gives its place, its
	 * layers and the sphere that culls it. The engine writes no uniforms for its WGSL, so
	 * `frame.time` moves its shapes.
	 *
	 * The draw blends, so it draws in the transparent pass. The options take every option of
	 * `materials.shader` but the maps: a draw's WGSL declares no texture. The draw's culling sphere
	 * holds every shape, or a shape that leaves it stops drawing. A draw that uses the camera's
	 * position, such as rain around the camera, reads it in its WGSL, and `null3d::wrap` wraps a
	 * position relative to the camera into a box.
	 *
	 * Throws E1108 for a count or a sphere that the draw cannot take, or when the scene holds the
	 * most draws already, E1215 for WGSL that the plugin did not compile as a draw shader, and
	 * E1217 for a texture or an alpha mode that a draw does not take.
	 */
	createVertexDraw<const Wgsl extends string | CompiledWgsl = string | CompiledWgsl>(
		options: VertexDrawOptions<Wgsl>,
	): VertexDraw<Wgsl> {
		const call = 'createVertexDraw';
		const { makers, core } = this;
		const {
			shader,
			vertices,
			instances,
			bounds,
			position,
			rotation,
			scale,
			layers,
			alphaMode,
			...materialOptions
		} = options as VertexDrawOptions<Wgsl> & { alphaMode?: AlphaMode };
		if (!makers) throw new Error(`${call}() needs a scene that the engine made`);
		// A draw computes its vertices, so its WGSL has the draw shader's entry points, which the
		// plugin compiles as a custom material that reads no vertex buffer.
		if (typeof shader !== 'object' || shader.kind !== 'material' || shader.meshless !== true)
			throw new EngineError(
				'E1215',
				`${call}() got WGSL that is not a draw shader. Give it one @vertex entry point that takes the vertex and instance indices, as @builtin(vertex_index) and @builtin(instance_index), and one @fragment entry point.`,
			);
		if (alphaMode !== undefined && alphaMode !== 'blend')
			throw new EngineError(
				'E1217',
				`${call}() got the alpha mode '${alphaMode}'. A draw blends, so its material draws in the transparent pass, where its sphere culls it.`,
			);
		if (materialOptions.blending === 'weighted')
			throw new EngineError(
				'E1217',
				`${call}() got the weighted blending. A draw blends in the transparent pass, so it takes 'normal', 'additive' or 'multiply'.`,
			);
		const mostVertices = C.VERTEX_DRAW_MAX_VERTICES;
		const mostInstances = C.VERTEX_DRAW_MAX_INSTANCES;
		if (!Number.isInteger(vertices) || vertices < 1 || vertices > mostVertices)
			throw new EngineError(
				'E1108',
				`${call}() got ${vertices} vertices. A draw makes from 1 to ${mostVertices} vertices for each copy.`,
			);
		if (!Number.isInteger(instances) || instances < 1 || instances > mostInstances)
			throw new EngineError(
				'E1108',
				`${call}() got ${instances} copies. A draw makes from 1 to ${mostInstances} copies of its shape.`,
			);
		if (bounds === undefined || !(bounds.radius > 0) || !Number.isFinite(bounds.radius))
			throw new EngineError(
				'E1108',
				`${call}() got the sphere radius ${bounds?.radius}. Give the bounds, with the radius that holds every shape of the draw, above 0.`,
			);
		if (DEV && layers !== undefined) checkLayers(call, layers);
		if (this.vertexDraws >= C.VERTEX_DRAW_MAX_DRAWS)
			throw new EngineError(
				'E1108',
				`${call}() found ${C.VERTEX_DRAW_MAX_DRAWS} draws in the scene, the most it holds. Destroy one first.`,
			);
		const material = makers.materials.shader({
			...(materialOptions as Omit<ShaderOptions<Wgsl>, 'wgsl'>),
			// The check above narrowed the value to an object; the option keeps the caller's type.
			wgsl: shader as Wgsl,
			alphaMode: 'blend',
		});
		this.vertexDrawMesh ??= makers.geometry.fromArrays({
			positions: new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]),
			normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
			indices: [0, 1, 2],
		});
		const object = this.createMesh({
			mesh: this.vertexDrawMesh,
			material,
			position,
			rotation,
			scale,
			layers,
		});
		let id: number;
		try {
			id = core.checkGrowth(core.glue.createVertexDraw(object.slot, vertices, instances), call);
		} catch (error) {
			object.destroy();
			throw error;
		}
		this.vertexDraws++;
		const draw = new VertexDraw(core, id, object, material, call, vertices, instances);
		this.trackResource(draw);
		return draw.setBounds(bounds.center ?? [0, 0, 0], bounds.radius);
	}

	/**
	 * A particle buffer: a scene object that draws a quad for each live particle, which the GPU
	 * moves and colors at the particle's age in closed form. The `@null3d/particles` add-on's
	 * emitters fill it; use the add-on rather than this call. The first call downloads the particle
	 * code. Throws E1108 for a capacity that is not a whole number from 1 to 4,194,304, or when the
	 * scene holds 256 particle buffers already, E1217 for a `map` with `joined`, and E1406 when the
	 * particle code does not download.
	 */
	async createParticleBuffer(options: ParticleBufferOptions): Promise<ParticleBuffer> {
		const call = 'createParticleBuffer';
		const { core, makers } = this;
		const { capacity, layers } = options;
		if (!Number.isInteger(capacity) || capacity < 1 || capacity > C.PARTICLE_MAX_RECORDS)
			throw new EngineError(
				'E1108',
				`${call}() got the capacity ${capacity}. A particle buffer holds from 1 to ${C.PARTICLE_MAX_RECORDS} whole particles.`,
			);
		if (DEV && layers !== undefined) checkLayers(call, layers);
		if (!makers) throw new Error(`${call}() needs a scene that the engine made`);
		if (this.particleBuffers >= C.PARTICLE_MAX_SYSTEMS)
			throw new EngineError(
				'E1108',
				`${call}() found ${C.PARTICLE_MAX_SYSTEMS} particle buffers in the scene, the most it holds. Destroy one first.`,
			);
		makers.materials.shaders.need('particles');
		const { lit, joined } = options;
		if (joined && options.map)
			throw new EngineError(
				'E1217',
				`${call}() got a map for joined particles, which draw as one strip and take none. Leave out the map, or leave out joined to draw each particle with it.`,
			);
		if (joined) makers.materials.shaders.need('joined_particles');
		else if (lit) makers.materials.shaders.need('lit_particles');
		const strip = lit ? C.SHADING_PARTICLE_STRIP_LIT : C.SHADING_PARTICLE_STRIP;
		const quads = lit ? C.SHADING_PARTICLE_LIT : C.SHADING_PARTICLE;
		const particles = await loadParticles(call);
		const additive = options.blending !== 'normal';
		const material = makers.materials.create(
			joined ? strip : quads,
			{
				alphaMode: 'blend',
				blending: additive ? 'additive' : 'normal',
				depthWrite: false,
				doubleSided: true,
				forceSinglePass: true,
				map: options.map,
			},
			`${call}.material`,
		);
		this.particleMesh ??= makers.geometry.fromArrays({
			positions: new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]),
			normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
			indices: [0, 1, 2],
		});
		const object = this.createMesh({ mesh: this.particleMesh, material, layers });
		let id: number;
		try {
			id = core.checkGrowth(core.glue.createParticles(object.slot, capacity), call);
		} catch (error) {
			object.destroy();
			throw error;
		}
		this.particleBuffers++;
		const linear = (color: ColorInput) => linearColor(color, call);
		const buffer = new particles.ParticleBuffer(
			core,
			id,
			capacity,
			object,
			material,
			additive,
			linear,
		);
		this.trackResource(buffer);
		buffer.reset(options);
		return buffer;
	}

	/**
	 * Lines of any width in one batch: strips, loops or separate segments. Each segment between two
	 * points draws as a quad with round ends that faces the camera, `width` CSS pixels wide, or
	 * world units wide with `worldUnits`. A typed array gives each point its position and color, as
	 * an instance batch's arrays give its rows. The first call downloads the line code. Throws E1206
	 * for points or colors that make no line, E1217 for an unknown mode, E1108 for a width that is
	 * not positive or a dash or gap below 0, E1203 for a value that is not finite, and E1406 when the
	 * line code does not download.
	 */
	async createLines(options: LineOptions): Promise<LineBatch> {
		const call = 'createLines';
		const { core, makers } = this;
		const { positions, colors, layers, mode = 'strip', width = 1 } = options;
		if (DEV && layers !== undefined) checkLayers(call, layers);
		const points = linePoints(call, mode, positions, colors);
		LINE_CHECKS.width(width, call);
		LINE_CHECKS.values(options, call);
		if (DEV && (options.blending as string | undefined) === 'weighted')
			throw new EngineError(
				'E1217',
				`${call}() got the 'weighted' blending, which lines do not take. Give them the 'normal' blending, which draws back to front.`,
			);
		if (!makers) throw new Error(`${call}() needs a scene that the engine made`);
		makers.materials.shaders.need('lines');
		const lines = await loadLines(call);
		const parts = lines.lineParts(makers, core, this.lineMesh, options, LINE_CHECKS, call);
		this.lineMesh = parts.mesh;
		const id = core.checkGrowth(
			core.glue.createLineBatch(
				points,
				options.dynamic ?? false,
				parts.mesh.id,
				parts.material.id,
				lines.modeCode(mode),
				width,
				options.worldUnits ?? false,
				options.dashed ?? false,
			),
			call,
		);
		const rows = LINE_SEGMENTS[mode](points);
		if (DEV) this.countBatchRows(rows);
		const instances = new InstanceBatch(this, id, rows, NO_ROW_VALUES, [], {
			meshes: [parts.mesh],
			materials: [],
		});
		this.rememberBatch(instances);
		if (options.origin) instances.setOrigin(options.origin, call);
		const batch = new lines.LineBatch(core, id, points, parts.material, instances, LINE_CHECKS);
		instances.face = batch;
		batch.positions.set(positions);
		if (colors) batch.colors.set(colors);
		if (layers !== undefined) batch.setLayers(layers);
		return batch;
	}

	/** A perspective camera; `fov` is vertical, in degrees. Cameras are dynamic by default. */
	createPerspectiveCamera(options: PerspectiveCameraOptions = {}): PerspectiveCamera {
		const call = 'createPerspectiveCamera';
		const { fov = DEFAULT_FOV, near = DEFAULT_NEAR, far = DEFAULT_FAR } = options;
		if (DEV) {
			const camera = newCamera(options.name);
			checkFov(call, fov, camera);
			checkNearFar(call, near, far, true, camera);
		}
		return this.createCamera(PerspectiveCamera, options, call, fov, near, far);
	}

	/**
	 * An orthographic camera, whose view is a box: things keep their size at every distance. Give
	 * `height`, and the width follows the canvas, or give `left`, `right`, `top` and `bottom`.
	 * Cameras are dynamic by default.
	 */
	createOrthographicCamera(options: OrthographicCameraOptions = {}): OrthographicCamera {
		const call = 'createOrthographicCamera';
		const { near = DEFAULT_NEAR, far = DEFAULT_FAR } = options;
		if (DEV) {
			const camera = newCamera(options.name);
			checkOrthographicSize(call, options, camera);
			checkNearFar(call, near, far, false, camera);
		}
		const view = orthographicView(options);
		return this.createCamera(OrthographicCamera, options, call, view, near, far);
	}

	/**
	 * Creates a camera of the given class with its lens settings, dynamic unless the options say
	 * otherwise, gives it the options' layers to draw, and turns it toward the options' target.
	 */
	private createCamera<T extends Camera, A extends unknown[]>(
		kind: ObjectClass<T, A>,
		options: CameraOptions,
		call: string,
		...lens: A
	): T {
		const node = { dynamic: true, ...options };
		// A view reads its camera's world transform even below a hidden object.
		const camera = this.create(
			kind,
			node,
			C.CORE_NO_MESH,
			0,
			C.FLAG_TRACKED,
			0,
			call,
			ORIGIN,
			...lens,
		);
		camera.layers = (options.layers ?? C.LAYERS_DEFAULT) >>> 0;
		if (options.target) camera.lookAt(...options.target);
		return camera;
	}

	/** Draws the scene from this camera. */
	setActiveCamera(camera: Camera): void {
		this.activeCameraValue = camera;
		this.lensChanged(camera);
		this.lightingEdits++;
	}

	/**
	 * Draws the scene again from `camera`, into the rectangle of the canvas that `rect` gives,
	 * after the camera's view and in the same frame: a split screen or a picture in picture. The
	 * view draws the scene once more at the rectangle's pixels, with its own culling, so its cost
	 * follows the rectangle's area. It draws the sun and its shadows as the camera's view does,
	 * which costs nothing more, the background and the fog. Its objects take no ambient occlusion
	 * or screen-space reflections, which shade the camera's view; the camera's volumetric fog and
	 * outline reach the whole image, a view's rectangle included. An object whose material shows a
	 * render pass's texture does not draw in a view.
	 *
	 * The camera's view still draws the whole canvas first, so a split screen that covers the
	 * canvas draws the scene one more time than it needs for its two halves. The scene and its
	 * passes share 32 views, the camera's included.
	 *
	 * Throws E1501 when the 32 views are in use. Development builds throw E1213 for a camera or a
	 * rectangle that a view does not take, and E1203 for a number that is not finite.
	 */
	createView(options: SceneViewOptions): SceneView {
		const call = 'createView';
		if (DEV) checkViewOptions(options, call);
		const { camera, rect } = options;
		const values = this.core.callValues();
		values[0] = rect[0];
		values[1] = rect[1];
		values[2] = rect[2];
		values[3] = rect[3];
		const place = this.core.check(this.core.glue.addSceneView(), call);
		const view = new SceneView(this, place, camera, rect);
		this.setPassCamera(place, camera, undefined);
		this.canvasViews.push(view);
		return view;
	}

	/**
	 * The view whose image covers the point (`x`, `y`) in CSS pixels from the canvas's top-left
	 * corner, or undefined where only the camera's view shows. Where views overlap, it gives the one
	 * on top, which the engine draws last. Pass the view to `view.screenToRay` to pick in it, and
	 * use `camera.screenToRay` when it gives undefined. It allocates nothing.
	 */
	viewAt(x: number, y: number): SceneView | undefined {
		const views = this.canvasViews;
		let found: SceneView | undefined;
		for (let index = 0; index < views.length; index++) {
			const view = views[index] as SceneView;
			if ((found === undefined || view.place > found.place) && view.contains(x, y)) found = view;
		}
		return found;
	}

	/** @internal True when the point in CSS pixels lies in `rect`, as fractions of the canvas. */
	viewHolds(rect: readonly number[], x: number, y: number): boolean {
		return this.frameCameras.holds(rect, x, y);
	}

	/**
	 * Draws the objects on `layers` over the finished picture, at the canvas's own pixels: a menu, a
	 * score or a map. They show their own sRGB colors, and stay sharp at every render scale. The
	 * overlay measures in CSS pixels from the canvas's top-left corner, with y up, unless `camera`
	 * gives it a camera of the scene. Its objects draw in the order of their `setRenderOrder`, with
	 * no depth test, and leave the scene's views, shadows, reflections and passes.
	 *
	 * An overlay draws meshes, instance batches and sprites with unlit materials, and custom
	 * materials whose WGSL declares `fn unlit`. It draws nothing of lit materials, lines, particles
	 * and posed meshes, which development builds report as E1227. A later overlay covers an earlier
	 * one. The call downloads the overlay's shaders, and the objects show once they are built.
	 *
	 * Throws E1501 for a fifth overlay. Development builds throw E1207 for layers that are not a
	 * mask, and E1213 for a mask that is 0 or includes layer 0, or for a value that is no camera.
	 */
	createOverlay(options: OverlayOptions): Overlay {
		const call = 'createOverlay';
		if (DEV) {
			checkLayers(call, options.layers);
			checkOverlayOptions(call, options);
		}
		const layers = options.layers >>> 0;
		const place = this.core.glue.createOverlay(layers);
		if (place === 0)
			throw new EngineError(
				'E1501',
				`scene.${call}() failed: ${this.overlays.length} overlays exist already, the most that a scene takes.`,
			);
		this.makers?.materials.shaders.need('overlays');
		const overlay = new Overlay(this, place, layers, options.camera ?? null);
		this.overlays.push(overlay);
		this.lightingEdits++;
		return overlay;
	}

	/** @internal Takes an overlay that `overlay.destroy` removed off the scene's list. */
	forgetOverlay(overlay: Overlay): void {
		const index = this.overlays.indexOf(overlay);
		if (index >= 0) this.overlays.splice(index, 1);
		this.lightingEdits++;
	}

	/**
	 * @internal Development builds: the error of an object on an overlay's layers that no overlay
	 * draws, once for each object, or undefined.
	 */
	checkOverlays(): EngineError | undefined {
		const { overlays } = this;
		if (overlays.length === 0) return undefined;
		let layers = 0;
		for (let k = 0; k < overlays.length; k++) layers |= (overlays[k] as Overlay).layers;
		this.overlayCheck ??= new OverlayCheck(this);
		return this.overlayCheck.check(layers, this.objectSlots, this.batchSlots);
	}

	/** @internal Takes a view that `view.destroy` removed off the list that `viewAt` reads. */
	forgetView(view: SceneView): void {
		const index = this.canvasViews.indexOf(view);
		if (index >= 0) this.canvasViews.splice(index, 1);
	}

	/**
	 * Creates a light of class `kind` from the next frame: its object, its row in the light table,
	 * and the values of `options`. A directional or spot light turns to its target or direction.
	 */
	private createLight<T extends Light>(
		kind: ObjectClass<T>,
		type: number,
		options: AnyLightOptions,
		call: string,
	): T {
		const { intensityUnit } = options;
		if (DEV && intensityUnit !== undefined && intensityUnit !== LIGHT_UNITS[type])
			throw new EngineError(
				'E1213',
				`${call}() got the intensity unit ${JSON.stringify(intensityUnit)}, and this light takes only '${LIGHT_UNITS[type]}'.`,
			);
		const area = type === C.LIGHT_KIND_RECT || type === C.LIGHT_KIND_TUBE;
		if (area) this.core.useLighting('area_lights', call);
		else if (type === C.LIGHT_KIND_POINT || type === C.LIGHT_KIND_SPOT)
			this.core.useLighting('local_lights', call);
		const directional = type === C.LIGHT_KIND_DIRECTIONAL;
		const castShadows = options.castShadows === true;
		const flags = castShadows && (!directional || this.shadowsAllowed) ? C.FLAG_CAST_SHADOWS : 0;
		const light = this.create(kind, options, C.CORE_NO_MESH, 0, flags, 0, call, ORIGIN);
		light.rememberCastShadows(castShadows);
		const { core } = this;
		try {
			light.id = core.checkGrowth(core.glue.createLight(light.handle, type), call, options.name);
			light.lightKind = type;
			light.order = this.nextLightOrder();
		} catch (error) {
			// The object has no light row, so it goes before the sketch could reach it.
			light.destroy();
			throw error;
		}
		light.unitScale[0] = intensityScale(type, intensityUnit);
		// The creation intensity in the light's own unit, which `setIntensity` keeps current.
		light.intensityIn[0] = options.intensity ?? 1;
		if (options.color !== undefined) light.paint(call, C.LIGHT_COLOR_MAIN, options.color);
		const ranged = type === C.LIGHT_KIND_POINT || type === C.LIGHT_KIND_SPOT || area;
		if (ranged) light.rangeIn[0] = options.range ?? 0;
		if (area) this.loadAreaTables();
		for (const [key, which] of LIGHT_NUMBERS) {
			const value = options[key];
			if (which === C.LIGHT_VALUE_INTENSITY) {
				// An intensity in another unit, even the default of 1, is that unit's.
				if (value !== undefined || light.unitScale[0] !== 1)
					light.writeValue(call, which, (value ?? 1) * (light.unitScale[0] as number));
			} else if (value !== undefined || (ranged && which === C.LIGHT_VALUE_RANGE))
				light.writeValue(call, which, value as number);
		}
		if (options.shadow) light.shadow(call, options.shadow);
		if (type === C.LIGHT_KIND_DIRECTIONAL || type === C.LIGHT_KIND_SPOT || area) {
			if (options.target) light.lookAt(...options.target);
			else if (options.direction || !options.rotation)
				light.aim(call, ...(options.direction ?? DOWN));
		}
		return light;
	}

	/** Light from one direction, like sunlight: `direction` is the way it travels. */
	createDirectionalLight(options: DirectionalLightOptions = {}): DirectionalLight {
		return this.createLight(
			DirectionalLight,
			C.LIGHT_KIND_DIRECTIONAL,
			options,
			'createDirectionalLight',
		);
	}

	/** Light from a point in every direction, out to `range` meters, which it needs. */
	createPointLight(options: PointLightOptions): PointLight {
		const light = this.createLight(PointLight, C.LIGHT_KIND_POINT, options, 'createPointLight');
		if (options.map) light.setMap(options.map);
		return light;
	}

	/** Light from a point in a cone, out to `range` meters, which it needs. */
	createSpotLight(options: SpotLightOptions): SpotLight {
		const light = this.createLight(SpotLight, C.LIGHT_KIND_SPOT, options, 'createSpotLight');
		if (options.map) light.setMap(options.map);
		return light;
	}

	/**
	 * Light from a rectangle, `width` by `height` meters, out to `range` meters, which it needs. Its
	 * light leaves along `direction`.
	 */
	createRectAreaLight(options: RectAreaLightOptions): RectAreaLight {
		const light = this.createLight(
			RectAreaLight,
			C.LIGHT_KIND_RECT,
			options,
			'createRectAreaLight',
		);
		if (options.image) light.setImage(options.image);
		return light;
	}

	/** Light from a tube, `length` meters along `direction`, out to `range` meters, which it needs. */
	createTubeLight(options: TubeLightOptions): TubeLight {
		return this.createLight(TubeLight, C.LIGHT_KIND_TUBE, options, 'createTubeLight');
	}

	/** Light from the sky above and the ground below. */
	createHemisphereLight(options: HemisphereLightOptions = {}): HemisphereLight {
		const call = 'createHemisphereLight';
		const light = this.createLight(
			HemisphereLight,
			C.LIGHT_KIND_HEMISPHERE,
			{ ...options, color: options.skyColor },
			call,
		);
		if (options.groundColor !== undefined)
			light.paint(call, C.LIGHT_COLOR_GROUND, options.groundColor);
		return light;
	}

	/** Light on every surface, from no direction. */
	createAmbientLight(options: AmbientLightOptions = {}): AmbientLight {
		return this.createLight(AmbientLight, C.LIGHT_KIND_AMBIENT, options, 'createAmbientLight');
	}

	/**
	 * What the camera shows behind every object: a color, a texture, an environment from
	 * `assets.loadEnvironment`, `assets.environmentFromData`, `assets.builtinEnvironment` or
	 * `assets.skyEnvironment`, a cube map from `assets.loadCubemap`, the analytic sky with
	 * `{ sky: { sunPosition } }`, or the physical sky with `{ atmosphere: { sunPosition } }`, whose
	 * air also hazes distant objects. A texture fills the view and stretches to its shape. An
	 * environment or a cube map surrounds the scene, and `options` give its intensity, rotation
	 * and, for an environment, its blur. The color set before shows until a texture's texels are on
	 * the GPU, and again if the texture is destroyed. A color takes the place of any other
	 * background. Exposure and tone mapping change the background with the rest of the scene.
	 * Without a background, the canvas shows black, or the page behind it on a transparent canvas.
	 * A color's linear components run from 0 to 65504. Settings are values, not shader builds, and
	 * the call allocates nothing, so a sketch can move the sky's sun or turn a cube map every frame.
	 * Throws E1204 for a color it cannot read, E1203 for a number that is not finite, E1108 for a
	 * number out of its range, E1213 for an option that the background does not take, and E1101 for
	 * a texture, an environment or a cube map that was destroyed.
	 */
	setBackground(background: ColorInput | BackgroundSource, options?: BackgroundOptions): void {
		// No closure here: one that reads `this` would make every call allocate a context.
		this.sceneBackground ??= new SceneBackground(this.core, this.makers?.materials.shaders);
		if (
			background instanceof Texture ||
			background instanceof Environment ||
			background instanceof Cubemap ||
			isSkyBackground(background) ||
			isAtmosphereBackground(background)
		) {
			this.noteBackground(background);
			this.sceneBackground.set(background, options);
			this.askSkyFog();
			return;
		}
		this.noteBackground(null);
		writeLinearColor(this.core.callValues(), background, 'setBackground', 0, BRIGHTEST);
		this.core.glue.setBackground();
		this.sceneBackground.clear();
	}

	/** Counts a background of another kind or source than the last as a change of what lights the scene. */
	private noteBackground(source: unknown): void {
		if (source === this.litBackground) return;
		this.litBackground = source;
		this.lightFacts++;
	}

	/**
	 * @internal Counts `light` in the lighting state while it gives light: alive, shown, with an
	 * intensity and a color above 0. A light that starts or stops giving light changes the state.
	 */
	noteLight(light: Light, stepped = false): void {
		const lit = light.destroyedFrame === -1 && (light.flags & C.FLAG_VISIBLE) !== 0 && light.shines;
		if (lit === light.lit) {
			if (lit && stepped) this.lightFacts++;
			return;
		}
		light.lit = lit;
		if (lit) this.litLights.add(light);
		else this.litLights.delete(light);
		this.lightFacts++;
	}

	/**
	 * Lets the clouds of the physical sky shade the scene, or stops them for `null`. Each shadow has
	 * the shape of its cloud, drifts with it, and falls along the rays of the main directional light,
	 * so point the light as the sky's sun. The clouds shade everything that light reaches, also a mesh
	 * whose `receiveShadows` is off and a scene whose light casts no shadows. They leave unlit
	 * materials, the other lights and the light of the sky as they are, and a place above a cloud
	 * stays in the sun. The shadows fade out toward `distance`, and while the sun sinks from 12 to 5
	 * degrees above the horizon.
	 *
	 * The clouds of the five flat keys, such as `cloudCoverage`, stand at `height`. The sky draws
	 * them round the camera, and their shadows stay on the ground, so the two match near the scene's
	 * origin alone. A scene that already dims its light for the clouds by hand should stop, or set a
	 * lower `intensity`, or its ground darkens twice. The volumetric fog takes the same shadows
	 * where their map reaches.
	 *
	 * The shadows need shaders of their own, and the scene draws without them until these are built.
	 * A call may come every frame. Options that it leaves out take their defaults. Throws E1203 for a
	 * number that is not finite, E1108 for a number out of its range and E1213 for `clouds` of a wrong
	 * form.
	 */
	setCloudShadows(options: CloudShadowOptions | null): void {
		const {
			intensity = 1,
			distance = 4000,
			height = 1500,
			time = 0,
		} = options ?? { intensity: -1 };
		if (DEV && options) {
			checkInRange('intensity', intensity, 0, 2, 'setCloudShadows');
			checkInRange('distance', distance, 1, 1e6, 'setCloudShadows');
			checkInRange('height', height, 1, 5e4, 'setCloudShadows');
			checkInRange('time', time, -Infinity, Infinity, 'setCloudShadows');
		}
		if (options) this.needCloudShadows();
		this.sceneBackground ??= new SceneBackground(this.core, this.makers?.materials.shaders);
		this.sceneBackground.shade(intensity, distance, height, options?.clouds, time);
	}

	/**
	 * Sets the height map of the terrain that casts a sun shadow past the last shadow cascade, or
	 * clears it with `null`. The ground is centered on the origin, `size` meters along each side,
	 * with `resolution` samples along each side. A height map comes on by itself with a terrain
	 * (`createTerrain`), which clears it only when it is still that terrain's map. The shadow falls on lit
	 * surfaces past the last cascade and on the volumetric fog's air, where the sun stands behind a
	 * hill or a mountain, and it fades in over the last cascade's fade band. It leaves surfaces
	 * with `receiveShadows` off, the sun's light on the sky and the fog past the volumetric grid's
	 * reach as they are. With no shadow cascades it draws nothing. The trace runs at most the steps
	 * of the quality setting `landShadowSteps`, and 0 draws no such shadow. The first call loads the
	 * shaders of the sun's soft shadow edges where the setting is not 0, and the scene draws without
	 * the shadow until they are built. Throws E1203 for a number
	 * that is not finite, E1108 for a number out of its range, and E1213 for `heights` that is not a
	 * Float32Array of `resolution * resolution` numbers.
	 */
	setHeightMap(options: HeightMapOptions | null): void {
		if (!options) {
			this.heightMapOwner = null;
			this.core.glue.clearHeightMap();
			return;
		}
		const { size, heights } = options;
		const resolution = options.resolution ?? 256;
		const intensity = options.intensity ?? 1;
		if (DEV) {
			checkInRange('size', size, Number.MIN_VALUE, 1e6, 'setHeightMap');
			checkInRange('resolution', resolution, 2, 4096, 'setHeightMap');
			checkInRange('intensity', intensity, 0, 1, 'setHeightMap');
			if (!Number.isInteger(resolution))
				throw new EngineError(
					'E1213',
					`setHeightMap() got ${resolution} for resolution, which is not a whole number.`,
				);
			if (!(heights instanceof Float32Array) || heights.length !== resolution * resolution)
				throw new EngineError(
					'E1213',
					`setHeightMap() got ${heights instanceof Float32Array ? `${heights.length} heights` : String(heights)} for heights; give a Float32Array of ${resolution * resolution} numbers for a resolution of ${resolution}.`,
				);
			for (const height of heights)
				if (!Number.isFinite(height))
					throw new EngineError('E1203', `setHeightMap() got ${height} in heights.`);
		}
		this.needLandShadows();
		const side = Math.min(resolution, 256);
		const data = resolution === side ? heights : downsampleHeights(heights, resolution, side);
		const result = this.core.glue.setHeightMap(size, side, intensity, data);
		this.core.checkGrowth(result, 'setHeightMap', undefined, true);
		this.heightMapOwner = options;
	}

	/**
	 * Clears the height map only while it is still `options`, the map that a terrain passed to
	 * `setHeightMap`. The ground calls it when it destroys itself or fails to build, so a later
	 * custom or terrain map stays. A call with any other map, or with no height map, changes nothing.
	 */
	clearHeightMapIf(options: HeightMapOptions): void {
		if (this.heightMapOwner === options) this.setHeightMap(null);
	}

	/**
	 * Draws an add-on's sky layer over the background, under every object: the top of a sky, such
	 * as an aurora, a second layer of clouds or a space backdrop. The description is a feature
	 * description ([Add-on feature descriptions](../features.md)): it names the feature and
	 * records at the background point, as a draw, provides the sky, draws in the main view, the
	 * scene passes and the reflections, and reads and writes no scene resource. The layer's WGSL,
	 * compiled by the null3D Vite plugin, declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer`.
	 * The engine gives it the fragment's direction in the world, the core sky's cloud coverage,
	 * density, elevation and scale, the sketch time and the share of the sun that the layer hides,
	 * and it blends what the layer returns over the sky by the layer's coverage and opacity. A layer
	 * that hides part of the sun also dims the disc and glow that the core sky draws, through `sun`.
	 * The layer draws in the main view, in scene passes and in reflections, and draws nothing where
	 * the background draws nothing, as in a debug view. A second call replaces the layer.
	 *
	 * Throws E1223 for a description that the engine cannot place, E1215 for WGSL that the plugin
	 * did not compile as a sky layer, E1203 for a number that is not finite, and E1108 for a number
	 * out of its range.
	 */
	setSkyLayer(description: FeatureDescription, options: SkyLayerOptions): SkyLayer {
		this.skyLayer ??= new SceneSkyLayer(
			this.core,
			this.makers?.materials.shaderTemplates ?? new ShaderTemplates(),
		);
		this.skyLayer.install(description, options, 'setSkyLayer');
		this.skyLayerKey = ++this.skyLayerInstalls;
		this.lightFacts++;
		return this.skyLayer;
	}

	/**
	 * Removes the sky layer that `setSkyLayer` installed, from the next frame on, and gives the
	 * core sky its full sun back. A call with no layer installed does nothing.
	 */
	clearSkyLayer(): void {
		if (!this.skyLayer) return;
		this.skyLayer.clear();
		this.skyLayerKey = 0;
		this.lightFacts++;
	}

	/**
	 * Sets the layers whose objects decals mark, as a 32-bit mask as `setLayers` takes. An object
	 * that is also on a layer outside the mask shows no decals, so a character on a layer of its own
	 * walks through a puddle clean. Such objects draw a second time after the decals, over their own
	 * pixels, in each frame that has decals. The default is every layer.
	 */
	setDecalLayers(mask: number): void {
		if (DEV) checkLayers('setDecalLayers', mask);
		this.core.glue.setDecalLayers(mask >>> 0);
	}

	/**
	 * Gives the capsules whose soft shadows darken the ambient light on the ground and on walls near
	 * them, such as one for each person who stands in shade. `capsules` holds seven numbers for each
	 * one, in meters: the two ends of its segment in world space, `ax, ay, az, bx, by, bz`, then its
	 * radius. The ends are the centers of the capsule's two end balls. For a standing person, put the
	 * lower end one radius above the ground, and the upper end one radius below the top of the head.
	 * `count` gives how many of the array's capsules draw, all of them by default.
	 *
	 * Each call replaces the capsules and allocates nothing, so a sketch can fill one typed array and
	 * pass it in each frame. Null or a count of 0 removes them. The patch fades to nothing about 1.5 m
	 * from the capsule's surface. It never darkens the sun's direct light. Where ambient occlusion
	 * darkens the same surface, the darker of the two counts, and `ao.intensity` scales both.
	 *
	 * The shadows draw on every quality preset. They stay off on a device without float render targets,
	 * and on a page whose `leaveOut` names `'screen_light'`, where development builds throw E1449.
	 * Throws E1213 for a count out of range or an array whose length is not a multiple of seven.
	 * Development builds also throw E1213 for a radius that is not positive, and E1203 for a number
	 * that is not finite.
	 */
	setCapsuleShadows(capsules: ArrayLike<number> | null, count?: number): void {
		const call = 'setCapsuleShadows';
		const { core } = this;
		let drawn = 0;
		let most = 0;
		if (capsules !== null) {
			const floats = capsules.length;
			if (floats % C.CAPSULE_FLOATS !== 0)
				throw new EngineError(
					'E1213',
					`${call}() got ${floats} numbers; a capsule takes ${C.CAPSULE_FLOATS}, the two ends of its segment and its radius.`,
				);
			most = floats / C.CAPSULE_FLOATS;
			drawn = count ?? most;
			if (!Number.isInteger(drawn) || drawn < 0 || drawn > most)
				throw new EngineError(
					'E1213',
					`${call}() got ${String(drawn)} for count; it takes a whole number from 0 to ${most}, the array's capsules.`,
				);
			if (DEV) {
				for (let k = 0; k < drawn; k++) {
					const at = k * C.CAPSULE_FLOATS;
					for (let i = 0; i < 6; i++) {
						const value = capsules[at + i] as number;
						if (!Number.isFinite(value))
							throw new EngineError(
								'E1203',
								`${call}() got ${String(value)} for a capsule's segment; it takes finite numbers in meters.`,
							);
					}
					const radius = capsules[at + 6] as number;
					if (!(radius > 0 && Number.isFinite(radius)))
						throw new EngineError(
							'E1213',
							`${call}() got ${String(radius)} for the radius of capsule ${k}; it takes a positive number of meters.`,
						);
				}
			}
		}
		if (drawn > 0) core.useLighting('screen_light', call);
		// Shaders without the screen's light would never read what the pass draws.
		const available = this.screenTargets && !core.leftOut.includes('screen_light');
		if (DEV && drawn > 0 && !this.screenTargets && !this.warnedNoCapsules) {
			this.warnedNoCapsules = true;
			console.warn(
				'null3D: capsule shadows stay off on this device: they need float render targets, and the device has none. See the post-processing concepts page.',
			);
		}
		if (capsules === null || drawn === 0 || !available) {
			if (this.capsuleGiven) {
				this.capsuleGiven = false;
				core.check(core.glue.setCapsules(0), call, undefined, true);
			}
			return;
		}
		// The whole array goes over in one native copy, whatever the count: a view of its first part
		// would be an object in every frame.
		if (most > this.capsuleCapacity) {
			const capacity = Math.max(most, 16, this.capsuleCapacity * 2);
			core.checkGrowth(core.glue.reserveCapsules(capacity), call, undefined, true);
			this.capsuleCapacity = capacity;
			this.capsuleView = undefined;
		}
		this.capsuleArray().set(capsules);
		core.check(core.glue.setCapsules(drawn), call, undefined, true);
		this.capsuleGiven = true;
		if (this.capsuleStrength > 0) this.needCapsules();
	}

	/**
	 * Sets how much of the ambient light a capsule hides at most, from 0 to 1. It starts at 0.6 and
	 * stays until another call sets it. At 0 the capsule shadows turn off. Throws E1203 for
	 * a number that is not finite and E1213 for one outside 0 to 1.
	 */
	setCapsuleShadowStrength(strength: number): void {
		const call = 'setCapsuleShadowStrength';
		if (!(typeof strength === 'number' && Number.isFinite(strength)))
			throw new EngineError('E1203', `${call}() got ${String(strength)} for strength.`);
		if (strength < 0 || strength > 1)
			throw new EngineError('E1213', `${call}() got ${strength} for strength; it takes 0 to 1.`);
		this.capsuleStrength = strength;
		if (strength > 0 && this.capsuleGiven) this.needCapsules();
		const { core } = this;
		core.callValues()[0] = strength;
		core.check(core.glue.setCapsuleStrength(), call, undefined, true);
	}

	/** The capsules' array in the core's memory, made again after the memory grew or it moved. */
	private capsuleArray(): Float64Array {
		const { core } = this;
		if (this.capsuleView === undefined || this.capsuleGeneration !== core.generation) {
			this.capsuleView = core.f64(
				core.glue.capsuleRecords(),
				this.capsuleCapacity * C.CAPSULE_FLOATS,
			);
			this.capsuleGeneration = core.generation;
		}
		return this.capsuleView;
	}

	/** The ground that hides reflections' surfaces, while there is one. */
	private groundCover: GroundCover | undefined;

	/**
	 * Tells the engine about ground that hides what is behind it, such as a terrain drawn from a
	 * height field, so a reflection pass rests while the ground hides the surfaces of its `shownBy`.
	 * It draws nothing. The ground is a square about the world's origin, and `options` gives the
	 * lowest height of each of its cells. It hides nothing until `show` says how the ground draws.
	 * A scene holds one cover, so a new one ends the one before. The terrain add-on makes it for its
	 * ground. Throws E1208 for a size, a count of cells or a list of heights that it does not take.
	 */
	createGroundCover(options: GroundCoverOptions): GroundCover {
		const cover = new GroundCover(this.core, options);
		this.groundCover?.end();
		this.groundCover = cover;
		return cover;
	}

	/** The material that every mesh of the main pass draws with, or null while each uses its own. */
	private overrideMaterialValue: Material | null = null;

	/**
	 * Draws every mesh and instance batch of the main pass with this material in place of its own,
	 * or with their own materials with null. Each object keeps its mesh, its place and its
	 * instances, so a batch draws every row with it, and every camera view draws with it, the scene
	 * passes among them. Sprites, points, lines and particle systems keep their own materials, and
	 * the shadow maps keep each object's material, so a masked object still cuts its shadow. A
	 * change rebuilds the engine's draw tables in the next frame; after that it adds no draw call
	 * and builds no pipeline. Throws E1224 for a sprite, point or line material, E1101 for a
	 * material that is destroyed, and E1103 for a material of another engine.
	 */
	get overrideMaterial(): Material | null {
		return this.overrideMaterialValue;
	}

	set overrideMaterial(material: Material | null) {
		if (material === this.overrideMaterialValue) return;
		this.lightingEdits++;
		const { glue } = this.core;
		if (material === null) {
			this.core.check(glue.setOverrideMaterial(0), 'scene.overrideMaterial', undefined, true);
			this.overrideMaterialValue = null;
			return;
		}
		if (DEV) checkSameEngine('overrideMaterial', 'material', material.core, this);
		const batchOnly = batchOnlyShading(material.shading);
		if (batchOnly !== undefined)
			throw new EngineError(
				'E1224',
				`scene.overrideMaterial got a ${batchOnly} material. It takes a material that draws meshes, from materials.standard(), materials.unlit(), materials.shader() or materials.decal().`,
			);
		this.core.check(
			glue.setOverrideMaterial(material.id),
			'scene.overrideMaterial',
			undefined,
			true,
		);
		this.overrideMaterialValue = material;
	}

	/**
	 * Lights the scene with an environment from `assets.loadEnvironment`,
	 * `assets.environmentFromData`, `assets.builtinEnvironment` or `assets.skyEnvironment`, or with
	 * none for null. Standard materials reflect it, sharply when smooth and blurred when rough, and
	 * take its diffuse light, each times its `envIntensity`. The scene draws without a KTX2 file's
	 * environment until its map is on the GPU. Every other map is whole in the first frame that uses
	 * it: an HDR file's, one from pixels, the built-in room's and the sky's. It allocates nothing, so
	 * a sketch can turn the environment every frame. Throws E1203 for a number that is not finite,
	 * E1108 for a negative intensity, E1213 for a value that is not an environment, and E1101 for an
	 * environment that was destroyed.
	 */
	setEnvironment(environment: Environment | null, options?: EnvironmentOptions): void {
		if (environment) this.core.useLighting('environment', 'scene.setEnvironment');
		this.sceneEnvironment ??= new SceneEnvironment(this.core);
		const lit = this.sceneEnvironment.lights;
		this.sceneEnvironment.set(environment, options);
		// A sketch may turn the environment in every frame, so only one that comes or goes counts.
		if (this.sceneEnvironment.lights !== lit) this.lightingEdits++;
		if (environment !== this.litEnvironment) {
			this.litEnvironment = environment;
			this.lightFacts++;
		}
	}

	/** @internal What reflection probes need from the sketch, which the sketch runner gives. */
	probeHost?: ProbeHost;
	/** The scene's reflection probes, made with the first. */
	private reflectionProbes?: ReflectionProbes;

	/**
	 * Makes a reflection probe: the scene around a point, which the engine captures on the GPU and
	 * filters for each roughness, as an environment's map. It lights the surfaces inside its box in
	 * place of the environment, with reflections that meet the box's sides, as a room's walls or a
	 * street's houses stand. A probe captures in a frame soon after it is made, and frames before
	 * that draw with the environment. A scene has at most 16 probes. Their captures take 6 of the
	 * 32 views that the scene and its passes share. Throws E1430 past those limits, E1203 for a
	 * number that is not finite, E1108 for a negative blend or intensity or a box whose min does not
	 * lie below its max, and E1213 for an option that probes do not take.
	 */
	createReflectionProbe(options: ReflectionProbeOptions): ReflectionProbe {
		this.core.useLighting('probes', 'scene.createReflectionProbe');
		this.reflectionProbes ??= new ReflectionProbes(
			this.core,
			this.probeHost ?? { sendGenerator: () => {}, floatTargets: true, time: this.time },
			() => {
				this.lightingEdits++;
			},
		);
		return this.reflectionProbes.create(options, 'scene.createReflectionProbe');
	}

	/** @internal The scene's environment and its values, for the pixel probe. */
	probeEnvironment(): ReturnType<SceneEnvironment['state']> {
		return (
			this.sceneEnvironment?.state() ?? { environment: null, intensity: 0, rotation: [0, 0, 0] }
		);
	}

	/** @internal The live reflection probe whose box holds `point`, or null. */
	probeReflectionProbeAt(point: readonly number[]): ReflectionProbe | null {
		return this.reflectionProbes?.at(point) ?? null;
	}

	/** @internal True while the scene sets a light probe grid. */
	get probeGridOn(): boolean {
		return this.sceneProbeGrid?.on === true;
	}

	/**
	 * Lights the scene with a grid of irradiance probes, or with none for null. The grid's light
	 * takes the place of the environment's diffuse light where `environmentWeight` says so, so
	 * light that changes with a surface's place, bounced from colored walls or sky, reaches it.
	 * The probes' coefficients come from a 3D texture that `LightProbeGridData.toTexture` packs
	 * and uploads, from `bakeProbes` or from a grid baked elsewhere.
	 * Throws the errors that `scene.setEnvironment` throws for a value out of range, E1213 for
	 * something that is not a texture, and E1101 for a texture that was destroyed.
	 */
	setLightProbeGrid(grid: LightProbeGridOptions | null): void {
		if (grid) {
			this.core.useLighting('probes', 'scene.setLightProbeGrid');
			this.makers?.materials.shaders.need('probe_grid');
		}
		this.sceneProbeGrid ??= new SceneLightProbeGrid(this.core);
		this.sceneProbeGrid.set(grid);
		this.lightingEdits++;
	}

	/**
	 * Lists every mesh that the scene draws with the paths by which light reaches it, and every
	 * material that draws them, so a test or a page can find a surface that draws black before a
	 * frame shows it. The scene's environment, reflection probes and probe grid lead the report.
	 * Each mesh object and each part of an instance batch has its material, whether it is visible,
	 * its paths and the scene lights that reach it. A mesh with no path draws black. The warnings
	 * list W1446 for each visible mesh with no path, and W1443 for each visible mesh whose light map
	 * reads texture coordinates that the mesh lacks. A path counts only where it reaches a part of
	 * the material that carries its color, as `LightPath` describes. The report judges places as the
	 * last transform update left them, so a light's range and a reflection probe's box limit the
	 * meshes that they reach. It does not judge shadows, a spot light's cone or an area light's
	 * face, so a path is the least that a lit mesh needs. The first call downloads the report's
	 * code, which every build has. It allocates, so call it outside the frame loop.
	 */
	async lightingReport(): Promise<LightingReport> {
		return (await this.lightingRules('scene.lightingReport()')).report();
	}

	/**
	 * @internal Sets what the lighting check does, as the sketch's options give it: before the
	 * first frame and after each change, the sketch runner calls `checkLighting`. Throws E1214 for a
	 * value that is not a check's.
	 */
	setLightingCheck(mode: LightingCheck): void {
		const fault = checkModeFault(mode, 'defineSketch', 'lightingCheck');
		if (fault) throw new EngineError('E1214', fault);
		this.lightingMode = mode;
		const materials = this.makers?.materials;
		if (materials) {
			materials.lightingWatched = checkRuns(mode);
			for (const material of materials.lightingStale) material.lightingStale = false;
			materials.lightingStale.length = 0;
		}
		this.lighting?.setMode(mode);
	}

	/**
	 * @internal Downloads the lighting rules when the check runs in this build: with `'error'`, or
	 * with `'warn'` in a development build. The sketch runner awaits it before the check that ends
	 * the setup. When the code does not download, `'error'` throws E1406, and `'warn'` prints the
	 * cause once and turns the check off.
	 */
	async prepareLighting(): Promise<void> {
		if (!checkRuns(this.lightingMode)) return;
		try {
			await this.lightingRules('the lighting check');
		} catch (error) {
			if (this.lightingMode === 'error') throw error;
			console.warn(`null3D: the scene's lighting check is skipped. ${reasonOf(error)}`);
			this.setLightingCheck('off');
		}
	}

	/**
	 * @internal Runs the lighting check when the scene changed since its last run, and gives the
	 * error of `'error'` mode. A frame with no change compares a count and the length of a list.
	 */
	checkLighting(): EngineError | undefined {
		return this.lighting?.check();
	}

	/** The lighting report's and check's rules, made once their code has downloaded for `what`. */
	private async lightingRules(what: string): Promise<SceneLighting> {
		const { SceneLighting } = await loadLighting(what);
		this.lighting ??= new SceneLighting(
			this,
			this.makers?.materials,
			this.lightingMode,
			LIGHTING_HOST,
		);
		return this.lighting;
	}

	/** @internal The next light's place in the order of creation. */
	nextLightOrder(): number {
		return this.lightsCreated++;
	}

	/** @internal Every object slot, for the lighting rules: undefined where none lives. */
	get lightingObjects(): readonly (Object3D | undefined)[] {
		return this.objectSlots;
	}

	/** @internal Every batch slot, for the lighting rules: a batch with parts holds several. */
	get lightingBatches(): readonly (InstanceBatch | undefined)[] {
		return this.batchSlots;
	}

	/** @internal The scene's environment, for the lighting rules, or undefined before the first. */
	get lightingEnvironment(): SceneEnvironment | undefined {
		return this.sceneEnvironment;
	}

	/** @internal The scene's probe grid, for the lighting rules, or undefined before the first. */
	get lightingProbeGrid(): SceneLightProbeGrid | undefined {
		return this.sceneProbeGrid;
	}

	/** @internal The reflection probes that light the scene, for the lighting rules. */
	get lightingProbes(): number {
		return this.reflectionProbes?.lighting ?? 0;
	}

	/**
	 * @internal Writes the layers of each live camera that draws into `out`: the canvas's camera,
	 * then each view's and scene pass's. Returns how many it wrote. It allocates only to grow `out`.
	 */
	lightingCameras(out: number[]): number {
		let count = 0;
		const active = this.activeCameraValue;
		if (active !== undefined && active.destroyedFrame === -1) out[count++] = active.layers;
		const passes = this.passCameras;
		for (let place = 1; place < passes.length; place++) {
			const pass = passes[place];
			if (pass !== undefined && pass.camera.destroyedFrame === -1)
				out[count++] = pass.layers ?? pass.camera.layers;
		}
		return count;
	}

	/**
	 * Fog over every object, by each object's straight-line distance from the camera along a curve:
	 * exponential by default, exponential squared or linear. The fog can thin with height and glow
	 * toward the main directional light. With `volumetric`, the sun and the point and spot lights
	 * light the fog through their shadows. Null removes the fog. The background takes the share of
	 * the fog that `background` gives, none by default, and a material created with `fog: false`
	 * keeps its color. Throws E1108 for an unknown curve or a
	 * value out of its range, and E1203 for a value that is not finite. The call allocates nothing,
	 * so a sketch can change the fog in every frame.
	 */
	setFog(fog: FogOptions | null): void {
		this.fogVolume = setSceneFog(this.core, fog);
		if (this.fogVolume) this.makers?.materials.shaders.need('fog_volume');
		this.fogOfSky = fog !== null && fog.color === undefined;
		this.askSkyFog();
	}

	/** Asks for the shaders' code of a fog that takes the physical sky's color, where one does. */
	private askSkyFog(): void {
		if (this.fogOfSky && isAtmosphereBackground(this.litBackground))
			this.makers?.materials.shaders.needUsable('sky_fog');
	}

	/** @internal True while the scene's fog is volumetric, which needs HDR color. */
	get needsHdr(): boolean {
		return this.fogVolume;
	}

	/**
	 * @internal True while a sky layer draws over the background. The layer blends over the sky,
	 * which on the 8-bit path mixes display colors, so it needs HDR color as transparency does.
	 */
	get drawsSkyLayer(): boolean {
		return this.skyLayerKey !== 0;
	}

	/**
	 * @internal True while the background is a sky with clouds. Where the settings march the cloud
	 * tier, its clouds blend over the sky, so they need HDR color as a sky layer does.
	 */
	get skyHasClouds(): boolean {
		return this.sceneBackground?.clouds === true;
	}

	/**
	 * The raycasts and overlap queries, made on the first call. The closures that they take live in
	 * a method of their own: one in the getter would make each call allocate a context.
	 */
	private get queries(): SceneQueries {
		return this.sceneQueries ?? this.makeQueries();
	}

	/** Makes the raycasts and overlap queries. */
	private makeQueries(): SceneQueries {
		this.sceneQueries = new SceneQueries(this.core, this.queryTargets(), () => this.settleWorld());
		return this.sceneQueries;
	}

	/**
	 * The objects and batches that queries and picks name by their ids, and the cameras that their
	 * rays read.
	 */
	private queryTargets(): QueryTargets {
		return {
			objectAt: (slot) => this.objectSlots[slot],
			batchAt: (id) => {
				const batch = this.batchSlots[id & SLOT_MASK];
				return batch && (batch.id === id || batch.parts.includes(id)) ? batch : undefined;
			},
			writeCamera: (input) => {
				const camera = this.activeCameraValue;
				const live = camera !== undefined && camera.destroyedFrame === -1 ? camera : undefined;
				this.frameCameras.queryCamera(live, input);
			},
			writeRayCamera: (input) => this.frameCameras.rayCamera(input),
		};
	}

	/** GPU picking's queries, made on the first pick. */
	private get picks(): ScenePicks {
		if (!this.scenePicks) {
			this.scenePicks = new ScenePicks(this.core, this.queryTargets(), (x, y, frame) =>
				this.pickByRay(x, y, frame),
			);
		}
		return this.scenePicks;
	}

	/**
	 * Finds the object that the camera draws at a point of the canvas, or `null` where it draws
	 * nothing there. `x` and `y` are CSS pixels from the canvas's top-left corner, as
	 * `camera.screenToRay` takes them, and the point is tested at the pixel that the camera draws,
	 * not at a projected triangle: a cut-out material's holes and a surface thinner than a pixel
	 * answer as the image shows them.
	 *
	 * A hit carries `uv`, where on the surface the pixel landed in the mesh's first texture
	 * coordinates, blended across its triangle's three corners as a raycast's `uv` is, and `hasUv`,
	 * which says whether to read it. A ray from the camera of the frame that recorded the pick
	 * finds them from the same point, so the two ways of asking agree. A skinned or morphed
	 * character, and a custom material that offsets its vertices, draws a different shape than the
	 * mesh that the ray tests, so its coordinates can differ from the pose it drew.
	 *
	 * The answer arrives one or more frames later, through a promise, and a pick in every frame
	 * waits in a queue of its own. The frame that records the pick draws it, so the camera of that
	 * frame answers, and a camera that moves between the click and the frame can differ from the
	 * frame that the click saw. A scene with a source that the id target cannot hold, such as a
	 * custom material without a vertex offset, a blended surface or a sprite, answers with a
	 * raycast instead, which tests triangles and so ignores alpha masks.
	 */
	pick(x: number, y: number): Promise<PickHit | null> {
		if (DEV) {
			if (!Number.isFinite(x)) throw new EngineError('E1203', `pick() got ${x} for x.`);
			if (!Number.isFinite(y)) throw new EngineError('E1203', `pick() got ${y} for y.`);
		}
		return this.picks.pick(x, y);
	}

	/** @internal Answers each pick whose read landed, at the end of a frame. */
	pollPicks(slots: Int32Array): void {
		this.scenePicks?.poll(slots);
	}

	/** @internal Gives the picks the engine's control block, when the frame loop starts. */
	attachPickControl(slots: Int32Array): void {
		this.picks.attach(slots);
	}

	/** @internal Fails the picks that wait, when the engine stops. */
	stopPicks(): void {
		this.scenePicks?.stop();
	}

	/**
	 * Casts a ray through a point of the canvas: with the camera of `frame`, or with the camera as
	 * it stands and the frame of the point's input event when `frame` is -1. Answers a pick that the
	 * GPU pass cannot draw, and finds the texture coordinates of a pixel that it did pick.
	 */
	private pickByRay(x: number, y: number, frame: number): PickHit | null {
		const hit = this.rayHitAt(x, y, frame);
		if (hit === null) return null;
		const uv = hit.uv;
		return {
			object: hit.object as PickHit['object'],
			instance: hit.instance,
			uv: [uv?.[0] ?? Number.NaN, uv?.[1] ?? Number.NaN],
			hasUv: hit.hasUv === true,
		};
	}

	/**
	 * @internal The full ray hit at a point of the canvas, from the camera of `frame`, or of the
	 * camera as it stands for a frame below 0. The pixel probe reads the triangle, the point and the
	 * mesh's own normal and texture coordinates from it. The hit object is reused, so a caller copies
	 * what it keeps before another raycast.
	 */
	probeRayHit(x: number, y: number): RaycastHit | null {
		return this.rayHitAt(x, y, this.core.glue.pickFrame());
	}

	/**
	 * Casts the ray of a canvas point, as [`Self::pickByRay`] describes, and returns the hit object
	 * itself, which each call reuses.
	 */
	private rayHitAt(x: number, y: number, frame: number): RaycastHit | null {
		const active = this.activeCameraValue;
		const live = active !== undefined && active.destroyedFrame === -1 ? active : undefined;
		// The ray and hit are made once, when the first pick needs them.
		if (!this.pickRay) this.pickRay = { origin: [0, 0, 0], direction: [0, 0, 0] };
		if (!this.pickHit) {
			this.pickHit = {
				object: null,
				instance: -1,
				point: [0, 0, 0],
				normal: [0, 0, 0],
				uv: [0, 0],
				hasUv: false,
				uv1: [0, 0],
				hasUv1: false,
				meshNormal: [0, 0, 0],
				distance: 0,
				triangle: -1,
			};
		}
		const ray = this.pickRay;
		const hit = this.pickHit;
		let layers: number;
		if (frame < 0) {
			if (live === undefined) return null;
			live.screenToRay(x, y, ray);
			layers = live.layers;
		} else {
			if (!this.pickPoint) this.pickPoint = new Float64Array(2);
			const point = this.pickPoint;
			point[0] = x;
			point[1] = y;
			// A frame that the ring no longer holds answers no coordinates, rather than aim a camera
			// that has moved at the pixel that the older frame showed.
			layers = this.frameCameras.frameRay(frame, point, ray, undefined);
			if (layers < 0) return null;
		}
		// A camera that has not drawn cannot project the point, so the frame it would have answered
		// showed nothing there.
		if (!Number.isFinite(ray.direction[0])) return null;
		if (!Number.isFinite(ray.direction[1])) return null;
		if (!Number.isFinite(ray.direction[2])) return null;
		if (!this.raycast(ray.origin, ray.direction, { layers }, hit) || hit.object === null) {
			return null;
		}
		return hit;
	}

	/**
	 * @internal Brings the scene's world output up to date before a query that runs in a setup or
	 * before the runner's first frame, as a bake does, and before the lighting rules judge places
	 * then. A setup that warmed up has drawn frames already, and so has one that a scene swap runs: the commands that the sketch queued apply, and the transforms and instance
	 * batches update, as at the start of the frame that the runner would record next. The query
	 * then finds everything that the sketch has built so far. After the setup the runner
	 * keeps the world current, and this costs a compare.
	 *
	 * A settle with no new command since the last one is skipped: a bake casts many batches of
	 * rays, and only the objects that setup added since the last settle matter. Moves that setup
	 * makes after the first query count from the first frame, as moves in a frame count from the
	 * next.
	 */
	settleWorld(): void {
		if (this.time.frame !== 0 && this.time.setUp !== false) return;
		const commands = this.commandBatches;
		if (this.settledCommands === commands) return;
		this.settledCommands = commands;
		if (DEV) {
			// As the runner checks before each transform update, before the dirty bits go.
			const unmarked = this.unmarkedWrites?.check();
			if (unmarked) throw unmarked;
		}
		const { core } = this;
		const { glue } = core;
		const frame = nextFrame(this.time.frame);
		core.checkGrowth(glue.beginFrame(frame, 0, 0, false), QUEUED_CHANGE, undefined, true);
		core.checkGrowth(glue.updateTransforms(), 'the first query', undefined, true);
		if (DEV) {
			// As the runner checks before each batch update, which clears the rows' marks.
			const unmarked = this.unmarkedRows?.check();
			if (unmarked) throw unmarked;
		}
		core.checkGrowth(glue.updateBatches(frame), 'the first query', undefined, true);
	}

	/**
	 * Casts a ray from `origin` along `direction`, and writes its closest hit into `hit`. Returns
	 * true on a hit. On a miss it sets `hit.object` to null and leaves the other fields as they
	 * were. The direction needs no unit length. The ray tests the triangles of objects and
	 * instance rows on the layers of `options.layers`, as their materials draw them: front faces,
	 * or both faces for a double-sided material. Queries see the scene as the last frame's update
	 * left it, so a move, a new object or a destroy in this frame counts from the next frame, or
	 * from `onLateUpdate`. A query before the first frame, as a bake in a sketch's setup, first
	 * applies the changes queued so far and updates them, so it sees what the setup has built.
	 * Create `hit` and `options` once and pass them each time.
	 */
	raycast(
		origin: Vec3Like,
		direction: Vec3Like,
		options: RaycastOptions | undefined,
		hit: RaycastHit,
	): boolean {
		return this.queries.raycast(origin, direction, options, hit);
	}

	/**
	 * True when a ray from `origin` along `direction` hits anything on the layers of
	 * `options.layers`. It stops at the first hit it finds, so it is faster than `raycast`: use it
	 * for line-of-sight checks.
	 */
	raycastAny(origin: Vec3Like, direction: Vec3Like, options?: RaycastOptions): boolean {
		return this.queries.raycastAny(origin, direction, options);
	}

	/**
	 * Casts a ray as `raycast` does, writes every hit into `hits` nearest first, one hit for each
	 * triangle that the ray crosses, and returns how many. It fills the first entries of `hits`,
	 * adds hit objects when the array is too short, and leaves the entries after the hits as they
	 * were.
	 */
	raycastAll(
		origin: Vec3Like,
		direction: Vec3Like,
		options: RaycastOptions | undefined,
		hits: RaycastHit[],
	): number {
		return this.queries.raycastAll(origin, direction, options, hits);
	}

	/**
	 * Casts many rays at once on the job workers, and writes each one's closest hit into `out`.
	 * `rays` holds six numbers per ray: its origin, then its direction. Returns how many rays hit
	 * something. A miss writes -1 as its distance.
	 */
	raycastBatch(
		rays: ArrayLike<number>,
		options: RaycastOptions | undefined,
		out: RaycastBatchHits,
	): number {
		return this.queries.raycastBatch(rays, options, out);
	}

	/**
	 * Casts many rays as `raycastBatch` does, but tests both faces of every triangle and writes 1
	 * for each ray that met the back of a surface and 0 for one that met the front. The light probe
	 * bake reads it to find the probes that lie inside geometry.
	 *
	 * @internal
	 */
	raycastBatchFaces(
		rays: ArrayLike<number>,
		options: RaycastOptions | undefined,
		out: RaycastBatchHits,
		backFacing: Uint8Array,
	): number {
		return this.queries.raycastBatchFaces(rays, options, out, backFacing);
	}

	/**
	 * Finds the objects and instance rows on the layers of `options.layers` that have a triangle
	 * within `radius` meters of `center`, writes them into `out`, and returns how many. It fills
	 * `out` as `raycastAll` fills its hits, in no set order.
	 */
	overlapSphere(
		center: Vec3Like,
		radius: number,
		options: QueryOptions | undefined,
		out: OverlapHit[],
	): number {
		return this.queries.overlapSphere(center, radius, options, out);
	}

	/**
	 * Finds the objects and instance rows on the layers of `options.layers` that have a triangle
	 * inside the box from `min` to `max` or crossing it, as `overlapSphere` does. The box's sides
	 * lie along the world's axes.
	 */
	overlapBox(
		min: Vec3Like,
		max: Vec3Like,
		options: QueryOptions | undefined,
		out: OverlapHit[],
	): number {
		return this.queries.overlapBox(min, max, options, out);
	}

	/**
	 * Builds every GPU pipeline that the scene needs as it stands, and resolves once they are all
	 * built. Hidden objects count too. After the first frame, an object whose pipeline is still
	 * building draws nothing, so create a loading stage's objects hidden, warm up, then show them.
	 * The first frame waits for its pipelines anyway. In the setup, a warm-up draws that frame once
	 * they are built, before the setup goes on.
	 */
	warmUp(): Promise<void> {
		return this.warmUpScene();
	}
}
