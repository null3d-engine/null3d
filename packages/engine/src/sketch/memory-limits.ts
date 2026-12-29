// The preset's fixed limits on the memory of the meshes and the shadow maps, as the sketch thread
// gives them to the core, and what the engine says when content meets a limit. The core keeps the
// limits: past them, meshes draw a coarser level and shadow maps shrink. A development build names,
// once for each limit, the content that cannot shrink and so goes over.

import {
	MEMORY_COST_DROPPED_MESH_LEVELS,
	MEMORY_COST_GEOMETRY_WANTED,
	MEMORY_COST_SHADOWS,
	MEMORY_COST_SHADOWS_WANTED,
	MEMORY_COST_TEXTURES_WANTED,
	MEMORY_LIMIT_GEOMETRY,
	MEMORY_LIMIT_SHADOWS,
} from '../generated/core';
import { limitBytes, limitKiB, type QualitySettings } from '../quality/presets';
import type { Geometry } from '../scene/resources';
import type { Textures } from '../scene/textures';
import type { CoreGlue } from '../shared/core';
import { DEV } from '../shared/dev';

const MIB = 1024 * 1024;
/** The frames in a row for which content stays past its limit before a development build warns. */
const OVER_FRAMES = 60;
/** The largest meshes or textures that a warning names. */
const NAMED = 3;

/** Bytes as MiB with at most one decimal. */
const mib = (bytes: number) => `${Number((bytes / MIB).toFixed(1)).toLocaleString('en-US')} MiB`;

/** What the figures and the overlay show of a cost beside its limit. */
export class MemoryLimits {
	/** The setting `geometryMemoryMiB` in bytes, or `Infinity`. */
	geometryBytes = Number.POSITIVE_INFINITY;
	/** The setting `shadowMemoryMiB` in bytes, or `Infinity`. */
	shadowBytes = Number.POSITIVE_INFINITY;
	private droppedLevels = 0;
	/** The frames in a row for which textures and meshes were past their limits. */
	private texturesOver = 0;
	private geometryOver = 0;
	/** The dropped levels at the last check. */
	private checkedLevels = 0;
	/** The limits that a warning named already. */
	private readonly warned = new Set<string>();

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
	 * In a development build, says once for each limit that shadow maps shrank to fit it, and that
	 * textures or meshes that cannot shrink stay past it. Textures drop their levels over several
	 * frames, so only content that stays past its limit counts.
	 */
	check(textures: Textures, geometry: Geometry): void {
		if (!DEV) return;
		const { warned } = this;
		if (!warned.has('shadowMemoryMiB')) {
			const wanted = this.wantedShadowBytes;
			const drawn = this.shadowMapBytes;
			if (wanted > drawn)
				this.tell(
					'shadowMemoryMiB',
					`the shadow maps ask for ${mib(wanted)}, past the limit of ${mib(this.shadowBytes)}, so they draw at smaller sizes that take ${mib(drawn)}. Fewer cascades, fewer lights that cast or smaller sizes fit. A hero shadow gives its size to the tiles of every light`,
				);
		}
		if (!warned.has('textureMemoryMiB')) {
			const { bytes, budgetBytes } = textures.memory;
			this.texturesOver =
				bytes > budgetBytes && textures.pendingUploads === 0 ? this.texturesOver + 1 : 0;
			if (this.texturesOver >= OVER_FRAMES)
				this.tell(
					'textureMemoryMiB',
					`the textures take ${mib(bytes)}, past the limit of ${mib(budgetBytes)}, and no texture can drop another level. The largest: ${listed(textures.largest(NAMED))}. Make them smaller, or load them from files with mip levels`,
				);
		}
		if (!warned.has('geometryMemoryMiB')) {
			const bytes = geometry.memoryBytes;
			const dropped = this.droppedMeshLevels;
			// The core drops a part of the levels in each frame, so the count stops only at the end.
			const settled = dropped === this.checkedLevels;
			this.checkedLevels = dropped;
			this.geometryOver = bytes > this.geometryBytes && settled ? this.geometryOver + 1 : 0;
			if (this.geometryOver >= OVER_FRAMES)
				this.tell(
					'geometryMemoryMiB',
					`the meshes and their morph targets take ${mib(bytes)}, past the limit of ${mib(this.geometryBytes)}, and no mesh can drop another level of detail. The largest: ${listed(geometry.largest(NAMED))}. Give them levels of detail, or fewer triangles`,
				);
		}
	}

	private tell(setting: string, message: string): void {
		this.warned.add(setting);
		this.warn(
			`null3D: ${message}. The limit is the quality setting ${setting}, one number for each preset. engine.measure() gives each cost beside its limit.`,
		);
	}
}

/** Names in a list, or words that say that the engine has none. */
function listed(names: readonly string[]): string {
	return names.length === 0 ? 'none that this sketch made' : names.join('; ');
}
