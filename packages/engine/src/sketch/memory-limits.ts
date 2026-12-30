// The preset's fixed limits on the memory of the meshes and the shadow maps, as the sketch thread
// gives them to the core, and what the engine says when content meets a limit. The core keeps the
// limits: past them, meshes draw a coarser level and shadow maps shrink. A development build says so
// at the first cut of each limit, and names once the content that cannot shrink and so goes over.

import {
	MEMORY_COST_DROPPED_MESH_LEVELS,
	MEMORY_COST_GEOMETRY_WANTED,
	MEMORY_COST_PASS_TARGETS,
	MEMORY_COST_SHADOWS,
	MEMORY_COST_SHADOWS_WANTED,
	MEMORY_COST_TEXTURES_WANTED,
	MEMORY_LIMIT_GEOMETRY,
	MEMORY_LIMIT_SHADOWS,
} from '../generated/core';
import {
	type LimitSetting,
	limitBytes,
	limitKiB,
	limitWarning,
	type QualitySettings,
} from '../quality/presets';
import type { Geometry } from '../scene/resources';
import type { Textures } from '../scene/textures';
import type { CoreGlue } from '../shared/core';
import { DEV } from '../shared/dev';

const MIB = 1024 * 1024;
/** The frames in a row for which a limit does the same to the scene before a development build warns. */
const SETTLED_FRAMES = 60;
/**
 * The frames in a row under a cut after which the warning waits no longer. A scene that streams all
 * the time never settles, and its cut must not stay unsaid.
 */
const LONGEST_WAIT = 600;
/** The largest meshes or textures that a warning names. */
const NAMED = 3;

/** Bytes as MiB with at most one decimal. */
const mib = (bytes: number, round = Math.round) =>
	`${(round((bytes / MIB) * 10) / 10).toLocaleString('en-US')} MiB`;

/** What content asks for or takes past a limit, rounded up, so the text never gives the limit itself. */
const past = (bytes: number) => mib(bytes, Math.ceil);

/** What the figures and the overlay show of a cost beside its limit. */
export class MemoryLimits {
	/** The setting `geometryMemoryMiB` in bytes, or `Infinity`. */
	geometryBytes = Number.POSITIVE_INFINITY;
	/** The setting `shadowMemoryMiB` in bytes, or `Infinity`. */
	shadowBytes = Number.POSITIVE_INFINITY;
	private droppedLevels = 0;
	private readonly textures = new Settling();
	private readonly meshes = new Settling();
	/** The limits whose last warning came: shadow maps shrank, or content stays past the limit. */
	private readonly warned = new Set<LimitSetting>();
	/** The limits whose first cut a warning named. */
	private readonly cut = new Set<LimitSetting>();

	constructor(
		private readonly glue: CoreGlue,
		private readonly warn: (message: string) => void = (message) => console.warn(message),
	) {}

	/** Gives the core the limits of `settings`, from the next frame on. */
	apply(settings: QualitySettings): void {
		const { glue } = this;
		const geometry = limitKiB(settings.geometryMemoryMiB);
		const shadows = limitKiB(settings.shadowMemoryMiB);
		this.geometryBytes = limitBytes(geometry * 1024);
		this.shadowBytes = limitBytes(shadows * 1024);
		glue.setMemoryLimit(MEMORY_LIMIT_GEOMETRY, geometry);
		glue.setMemoryLimit(MEMORY_LIMIT_SHADOWS, shadows);
	}

	/** The levels of detail that the geometry limit dropped, over every mesh. */
	get droppedMeshLevels(): number {
		return this.glue.memoryCost(MEMORY_COST_DROPPED_MESH_LEVELS);
	}

	/** The GPU bytes that the shadow maps of the last recorded frame take. */
	get shadowMapBytes(): number {
		return this.glue.memoryCost(MEMORY_COST_SHADOWS);
	}

	/** The GPU bytes that those shadow maps would take without their limit. */
	get wantedShadowBytes(): number {
		return this.glue.memoryCost(MEMORY_COST_SHADOWS_WANTED);
	}

	/** The GPU bytes that the meshes would take without their limit. */
	get wantedGeometryBytes(): number {
		return this.glue.memoryCost(MEMORY_COST_GEOMETRY_WANTED);
	}

	/** The GPU bytes that the textures would take without their limit. */
	get wantedTextureBytes(): number {
		return this.glue.memoryCost(MEMORY_COST_TEXTURES_WANTED);
	}

	/**
	 * True when the geometry limit dropped levels of a mesh, or gave some back, since the last call.
	 * The sketch thread calls it once in each frame.
	 */
	poll(): boolean {
		const dropped = this.droppedMeshLevels;
		if (dropped === this.droppedLevels) return false;
		this.droppedLevels = dropped;
		return true;
	}

	/**
	 * In a development build, says what each limit does to the scene. The first cut of each limit gets
	 * one warning, and so does content that cannot shrink and stays past its limit. The engine drops
	 * levels over several frames, so a warning waits until textures and meshes keep the levels they
	 * have. It speaks only while the content asks for more than the limit, and not of levels that went
	 * for content which left since. The page warns of the limit on the canvas's pixels (`watchCanvas`).
	 *
	 * It runs in every frame. So it reads a few figures first, and sums what the content asks for,
	 * finds the largest and builds a text only for a warning that comes now.
	 */
	check(textures: Textures, geometry: Geometry): void {
		if (!DEV) return;
		const { warned } = this;
		if (!warned.has('shadowMemoryMiB')) this.checkShadows();
		if (!warned.has('textureMemoryMiB')) this.checkTextures(textures);
		if (!warned.has('geometryMemoryMiB')) this.checkGeometry(geometry);
	}

	private checkShadows(): void {
		const wanted = this.wantedShadowBytes;
		const drawn = this.shadowMapBytes;
		// The figures are the last frame's, which a change of preset may have drawn at another limit.
		if (wanted <= drawn || wanted <= this.shadowBytes) return;
		this.tell(
			'shadowMemoryMiB',
			`the shadow maps ask for ${past(wanted)}, past the limit of ${mib(this.shadowBytes)}, so they draw at smaller sizes that take ${mib(drawn)}. Fewer cascades, fewer lights that cast or smaller sizes fit. A hero shadow gives its size to the tiles of every light`,
		);
	}

	private checkTextures(textures: Textures): void {
		const { bytes, budgetBytes, droppedLevels } = textures.memory;
		// No limit shrinks the target of a render pass, but the device holds it beside the textures.
		const targets = this.glue.memoryCost(MEMORY_COST_PASS_TARGETS);
		const full = bytes > budgetBytes;
		const over = bytes + targets > budgetBytes;
		// Without a limit, the levels that an earlier preset's limit took are on their way back.
		const cut =
			!full &&
			droppedLevels > 0 &&
			Number.isFinite(budgetBytes) &&
			!this.cut.has('textureMemoryMiB');
		// Uploads on their way may still bring the smaller levels.
		const busy = textures.pendingUploads > 0;
		if (!this.textures.holds(over || cut, over && !cut, droppedLevels, busy)) return;
		const asked = cut ? this.wantedTextureBytes : 0;
		if (asked > budgetBytes)
			this.tellCut(
				'textureMemoryMiB',
				`the textures ask for ${past(asked)}, and the limit is ${mib(budgetBytes)}, so they draw without ${droppedLevels} of their largest mip levels and take ${mib(bytes)}. Smaller or compressed textures fit`,
			);
		else if (full)
			this.tell(
				'textureMemoryMiB',
				`the textures take ${past(bytes)}, past the limit of ${mib(budgetBytes)}, and no texture can drop another level. The largest: ${listed(textures.largest(NAMED))}. Make them smaller, or load them from files with mip levels`,
			);
		else if (over)
			this.tell(
				'textureMemoryMiB',
				`the textures take ${mib(bytes)} and the targets of render passes ${mib(targets)}, together ${past(bytes + targets)}, past the limit of ${mib(budgetBytes)}. The engine never shrinks a target, so give the passes a smaller size`,
			);
		else this.textures.restart();
	}

	private checkGeometry(geometry: Geometry): void {
		const { memoryBytes: bytes, waitingBytes } = geometry;
		const { geometryBytes: limit, droppedMeshLevels: dropped } = this;
		const over = bytes > limit;
		const cut =
			!over &&
			dropped + waitingBytes > 0 &&
			Number.isFinite(limit) &&
			!this.cut.has('geometryMemoryMiB');
		if (!this.meshes.holds(over || cut, over, dropped)) return;
		if (over) {
			this.tell(
				'geometryMemoryMiB',
				`the meshes and their morph targets take ${past(bytes)}, past the limit of ${mib(limit)}, and no mesh can drop another level of detail. The largest: ${listed(geometry.largest(NAMED))}. Give them levels of detail, or fewer triangles`,
			);
			return;
		}
		const asked = this.wantedGeometryBytes + waitingBytes;
		if (asked <= limit) this.meshes.restart();
		else
			this.tellCut(
				'geometryMemoryMiB',
				`the meshes and their morph targets ask for ${past(asked)}, and the limit is ${mib(limit)}, so some models draw without their finest levels of detail, and the meshes take ${mib(bytes)}. Fewer triangles in the finest levels fit`,
			);
	}

	/** Warns that content which cannot shrink stays past the limit, or that shadow maps shrank. */
	private tell(setting: LimitSetting, message: string): void {
		this.warned.add(setting);
		this.warn(limitWarning(setting, message));
	}

	/** Warns of the first cut of a limit. Content that later stays past it still gets its own warning. */
	private tellCut(setting: LimitSetting, message: string): void {
		this.cut.add(setting);
		this.warn(limitWarning(setting, message));
	}
}

/** Counts the frames in a row for which a limit does the same to the scene. */
class Settling {
	/** The frames in a row under a cut, and those in which nothing changed. */
	private cut = 0;
	private same = 0;
	private over = false;
	private dropped = 0;

	/**
	 * True once `over` and `dropped` stayed the same for `SETTLED_FRAMES` calls that `met` the limit
	 * and were not `busy`. A cut that brings the scene within its limit counts after `LONGEST_WAIT`
	 * calls too, whatever changed.
	 */
	holds(met: boolean, over: boolean, dropped: number, busy = false): boolean {
		const same = over === this.over && dropped === this.dropped;
		this.cut = met && !over ? this.cut + 1 : 0;
		this.same = !met || busy ? 0 : same ? this.same + 1 : 1;
		this.over = over;
		this.dropped = dropped;
		return this.same >= SETTLED_FRAMES || this.cut >= LONGEST_WAIT;
	}

	/** Counts again from the next frame, so a question that costs a sum waits as long once more. */
	restart(): void {
		this.same = 0;
		this.cut = 0;
	}
}

/** Names in a list, or words that say that the engine has none. */
function listed(names: readonly string[]): string {
	return names.length === 0 ? 'none that this sketch made' : names.join('; ');
}
