// Residency groups: the sets of textures that a scene's loads name, so the first frame waits only
// for the first view's textures and later groups load behind them. Each group has an id from 0, the
// first view, in the order that the scene first names it. The core counts the textures of each
// group that wait to upload; this module counts the loads of each group that still run, from the
// call to its end, and each group's texture progress for the page. A group is resident when no load
// of it runs and none of its textures waits.
//
// A load counts from its call, before it knows its textures, so a model whose images it reads only
// once its file has arrived keeps its group busy meanwhile. A load keeps counting after the setup
// ends: one that the setup started and did not await still finishes its count.

import { EngineError } from '../errors/engine-error';
import { TEXTURE_RESIDENCY_GROUPS } from '../generated/core';
import {
	FIRST_VIEW_GROUP,
	groupName,
	type TextureProgressFigures,
} from '../shared/texture-progress';
import {
	type RunningLoad,
	TextureLoadProgress,
	type TextureProgressPhase,
	type UploadTracked,
} from './texture-progress';

/** Reports one group's texture counts, as a progress reporter does, with the group's name. */
export type GroupProgressReporter = (
	phase: TextureProgressPhase,
	done: number,
	total: number,
	figures: TextureProgressFigures | undefined,
	group: string,
) => void;

/** A texture as a load hands it to its group: its place in the core, and its group there. */
export interface GroupedTexture extends UploadTracked {
	readonly handle: number;
}

/** Moves textures between groups in the core. */
export interface GroupSetter {
	/** Puts `texture` into group `id`. */
	setGroup(texture: GroupedTexture, id: number, call: string): void;
	/** Puts `texture` into group `id` when that group comes before the texture's own. */
	joinGroup(texture: GroupedTexture, id: number, call: string): void;
	/** Sets `texture`'s order among its group's own: higher uploads earlier. */
	setPriority(texture: GroupedTexture, priority: number, call: string): void;
	/** The residency groups that hold a texture whose first map is not on the GPU yet. */
	readonly waitingGroups: number;
	/** The residency groups that hold a texture whose full chain is not on the GPU yet. */
	readonly waitingFullGroups: number;
}

/**
 * @internal One call that loads files and makes textures, from its start to its end. It keeps its
 * group busy until it ends, counts itself and its textures in the group's progress, and puts each
 * texture that it makes or takes into its group. A load that the first view's counts no longer
 * take, because it started after the start's textures were resident, still keeps the group busy,
 * but reports no progress.
 */
export class TextureLoad {
	private ended = false;
	/** The load as the group's progress follows it, while the progress counts it. */
	private readonly running: RunningLoad | undefined;
	/** The addresses of the textures that the load counted and that have not decoded or failed. */
	private readonly undecided: string[] = [];
	/** The textures that decoded and that the load has not made yet. */
	private unmade = 0;

	/** @internal */
	constructor(
		private readonly groups: ResidencyGroups,
		/** The group's id. */
		readonly group: number,
		/** The group's name. */
		readonly groupName: string,
		/** The progress that counts the load's textures, or undefined when none does. */
		private readonly progress: TextureLoadProgress | undefined,
		/** The scene that the load belongs to: a load of a scene that a swap freed counts nothing. */
		private readonly scene: number,
		private readonly call: string,
		/** The order that the load's textures take among their group's own, or undefined. */
		private readonly priority: number | undefined,
		/** The address of the load's file. */
		address: string,
	) {
		this.running = this.counts ? progress?.loadStarted(address) : undefined;
	}

	/** True while the load's counts still reach its scene's progress. */
	private get counts(): boolean {
		return this.progress !== undefined && this.groups.scene === this.scene;
	}

	/** Counts one texture of the load that started, which `address` names. */
	expect(address = ''): void {
		if (!this.counts) return;
		this.undecided.push(address);
		this.progress?.expect(address, this.running);
	}

	/** Counts one texture of the load that decoded. */
	decodeFinished(address = ''): void {
		if (!this.counts) return;
		this.decide(address);
		this.unmade++;
		this.progress?.decodeFinished(address);
	}

	/**
	 * Counts one texture of the load that failed. A texture that the load already counted, as one
	 * that decoded and then could not be made, is not counted twice.
	 */
	failedTexture(address = ''): void {
		if (!this.counts || !this.decide(address)) return;
		this.progress?.failedTexture(address);
	}

	/** Puts a texture that the load made into its group, and counts its upload. */
	trackUpload(texture: GroupedTexture, address = ''): void {
		if (this.groups.scene !== this.scene) return;
		this.groups.textures?.setGroup(texture, this.group, this.call);
		if (this.priority !== undefined)
			this.groups.textures?.setPriority(texture, this.priority, this.call);
		this.counted(texture, address);
	}

	/**
	 * Puts a texture that the load took from another load into its group when that group comes
	 * first, and counts its upload.
	 */
	trackShared(texture: GroupedTexture, address = ''): void {
		if (this.groups.scene !== this.scene) return;
		this.groups.textures?.joinGroup(texture, this.group, this.call);
		this.counted(texture, address);
	}

	/** Counts the upload of a texture that the load made or took. */
	private counted(texture: GroupedTexture, address: string): void {
		if (!this.counts) return;
		if (this.unmade > 0) this.unmade--;
		this.progress?.trackUpload(texture, address);
	}

	/**
	 * Forgets one counted texture of `address` that decoded or failed. Returns false when the load
	 * holds no such texture undecided.
	 */
	private decide(address: string): boolean {
		const at = this.undecided.indexOf(address);
		if (at >= 0) this.undecided.splice(at, 1);
		else if (address === '' && this.undecided.length > 0) this.undecided.shift();
		else return false;
		return true;
	}

	/** Counts a texture that decoded and was made at once, and puts it into the load's group. */
	decodedTexture(texture: GroupedTexture, address = ''): void {
		this.decodeFinished(address);
		this.trackUpload(texture, address);
	}

	/**
	 * Resolves once this later group's load may read its files, so its data does not arrive while
	 * an earlier group still loads or uploads. The group's progress names the load meanwhile.
	 */
	async waitForTurn(): Promise<void> {
		const turn = this.groups.turnWait(this.group);
		if (turn === undefined) return;
		const running = this.running;
		if (running && this.counts) this.progress?.loadTurn(running, true);
		try {
			await turn;
		} finally {
			if (running && this.counts) this.progress?.loadTurn(running, false);
		}
	}

	/**
	 * Ends the load, which frees its group to be resident. A texture that the load counted and
	 * never decoded counts as failed, and one that decoded and that it never made counts as done,
	 * so the group's bars fill. Later calls change nothing.
	 */
	end(): void {
		if (this.ended) return;
		this.ended = true;
		if (this.counts) {
			for (const address of this.undecided.splice(0)) this.progress?.failedTexture(address);
			this.progress?.droppedTextures(this.unmade);
			this.unmade = 0;
			if (this.running) this.progress?.loadEnded(this.running);
		}
		this.groups.endLoad(this.group, this.scene);
	}
}

/**
 * @internal The residency groups of the scene that a sketch thread runs: their names and ids, the
 * loads of each that run, and each group's texture progress. The runner begins it with each setup
 * and polls it once a frame. A swap frees it with the old scene.
 */
export class ResidencyGroups {
	/** The names of the groups, by id. */
	private readonly names: string[] = [FIRST_VIEW_GROUP];
	private readonly ids = new Map<string, number>([[FIRST_VIEW_GROUP, 0]]);
	/** The loads of each group that run, by id. */
	private readonly running: number[] = [0];
	/**
	 * Every group that a load or a texture of the scene named, with bit `n` for group `n`. It
	 * changes only as a group is named, so a frame that reads it computes nothing.
	 */
	private namedGroups = 1;
	/** Each group's texture progress, by id, when the page reads progress. */
	private readonly progress: (TextureLoadProgress | undefined)[] = [];
	/** The groups whose progress waits for an upload, with bit `n` for group `n`. */
	private uploading = 0;
	/** The groups with a load that runs, with bit `n` for group `n`. */
	private loading = 0;
	/** The calls that wait for the loader's code, which may load textures of any group. */
	private waitingCalls = 0;
	/** True while the setup runs, when a later group's load needs no turn. */
	private setupRunning = false;
	/**
	 * True from the setup's start until the start's textures are resident, while the first view's
	 * progress takes new loads: the page's start waits for each of them.
	 */
	private firstViewOpen = false;
	/** @internal True while the full chains of reduced first maps wait for the first frame. */
	fullChainsHeld = false;
	/** True in hold mode, where a load after the setup is not gated. */
	holdsFrames = false;
	/** The later groups' loads that wait for an earlier group to go quiet before they read files. */
	private readonly turns: { id: number; resolve: () => void; reject: (error: Error) => void }[] =
		[];
	/** @internal The number of the scene: a swap gives the next scene another. */
	scene = 0;
	/** @internal Moves textures between groups in the core, once the textures exist. */
	textures: GroupSetter | undefined;
	/** @internal Hears of each group as a load or a texture first names it, with its id. */
	onNamed: ((name: string, id: number) => void) | undefined;

	constructor(private readonly report?: GroupProgressReporter) {}

	/**
	 * The id of the group that a load or a texture names, which the first name of a group gives it
	 * in the order of the names: the first view's 0 for none. Throws E1226 for a name that is not a
	 * non-empty string, and for a name that would make more groups than a scene takes.
	 */
	id(group: unknown, call: string): number {
		if (group === undefined) return 0;
		const name = groupName(group, call);
		const known = this.ids.get(name);
		if (known !== undefined) return known;
		const id = this.names.length;
		if (id >= TEXTURE_RESIDENCY_GROUPS)
			throw new EngineError(
				'E1226',
				`${call}() got the group '${name}', but the scene already names ${TEXTURE_RESIDENCY_GROUPS} groups, the most it takes. Put more loads into one group.`,
			);
		this.names.push(name);
		this.ids.set(name, id);
		this.running.push(0);
		this.namedGroups = (this.namedGroups | (1 << id)) >>> 0;
		this.onNamed?.(name, id);
		return id;
	}

	/** The id of a group that a load or a texture has named, or undefined for a name that none has. */
	known(name: string): number | undefined {
		return this.ids.get(name);
	}

	/** The name of group `id`. */
	nameOf(id: number): string {
		return this.names[id] ?? FIRST_VIEW_GROUP;
	}

	/** Every group that a load or a texture of the scene named, with bit `n` for group `n`. */
	get named(): number {
		return this.namedGroups;
	}

	/**
	 * The groups that a load keeps busy, with bit `n` for group `n`. A call that waits for the
	 * loader's code may load any group, so it keeps every named group busy.
	 */
	get loads(): number {
		return this.waitingCalls > 0 ? this.named : this.loading;
	}

	/**
	 * Starts a load of the group that `name` names, from its call, of the file at `address`. Throws
	 * E1226 for a name that `id` refuses.
	 */
	begin(name: unknown, call: string, priority?: number, address = ''): TextureLoad {
		// The loader's priority reaches the core after the texture is made, so it is checked here,
		// before the load reads a file, and in every build. The options carry the same check.
		if (
			priority !== undefined &&
			!(Number.isInteger(priority) && priority >= -128 && priority <= 127)
		)
			throw new EngineError(
				'E1208',
				`${call}() got the priority ${priority}: give a whole number from -128 to 127.`,
			);
		const id = this.id(name, call);
		this.running[id] = (this.running[id] ?? 0) + 1;
		this.loading |= 1 << id;
		// The first view's progress takes the loads that the start waits for, and later groups'
		// progress takes loads at any time, since their textures arrive after the first frame.
		const progress = id === 0 && !this.firstViewOpen ? undefined : this.progressOf(id);
		return new TextureLoad(
			this,
			id,
			this.nameOf(id),
			progress,
			this.scene,
			call,
			priority,
			address,
		);
	}

	/** @internal Ends one load of group `id`, of scene `scene`. */
	endLoad(id: number, scene: number): void {
		if (scene !== this.scene) return;
		const left = (this.running[id] ?? 1) - 1;
		this.running[id] = left;
		if (left === 0) this.loading &= ~(1 << id);
		this.openTurns();
	}

	/**
	 * The promise that a later group's load waits for before it reads its files, so a later
	 * group's data does not arrive in engine memory while an earlier group still loads or
	 * uploads. It is undefined where the load need not wait: during the setup, in hold mode, and
	 * for the first view, since a gate there would wait for frames that the setup does not run.
	 */
	turnWait(id: number): Promise<void> | undefined {
		if (id === 0 || this.setupRunning || this.holdsFrames || this.earlierIdle(id)) return undefined;
		return new Promise<void>((resolve, reject) => this.turns.push({ id, resolve, reject }));
	}

	/**
	 * Fails every later group's waiting turn with `error`, as a stalled earlier upload does. The
	 * load that waits then fails with the engine's stall error rather than waiting for ever.
	 */
	failTurns(error: Error): void {
		for (const turn of this.turns.splice(0)) turn.reject(error);
	}

	/**
	 * Resolves the later groups' loads whose earlier groups hold no load and no texture that waits
	 * to upload. A frame calls it, and a load that ends opens the next.
	 */
	private openTurns(): void {
		if (this.turns.length === 0) return;
		for (let k = this.turns.length - 1; k >= 0; k--) {
			const turn = this.turns[k];
			if (!turn || !this.earlierIdle(turn.id)) continue;
			this.turns.splice(k, 1);
			turn.resolve();
		}
	}

	/** True when no group before `id` has a load running or a texture whose full chain waits. */
	private earlierIdle(id: number): boolean {
		const earlier = (1 << id) - 1;
		const uploading = (this.textures?.waitingGroups ?? 0) | (this.textures?.waitingFullGroups ?? 0);
		return (this.loading & earlier) === 0 && (uploading & earlier) === 0;
	}

	/**
	 * Counts a call that waits for the loader's code, which may load any group's textures, until
	 * the returned function runs: once the loader's own call has begun, which then counts its load.
	 */
	holdCall(): () => void {
		const scene = this.scene;
		this.waitingCalls++;
		let held = true;
		return () => {
			if (!held) return;
			held = false;
			if (scene === this.scene) this.waitingCalls--;
		};
	}

	/** The progress of group `id`, made when the group's first load counts. */
	private progressOf(id: number): TextureLoadProgress | undefined {
		const report = this.report;
		if (!report) return undefined;
		let progress = this.progress[id];
		if (!progress) {
			const name = this.nameOf(id);
			progress = new TextureLoadProgress(
				(phase, done, total, figures) => report(phase, done, total, figures, name),
				() => {
					this.uploading |= 1 << id;
				},
				() => this.fullChainsHeld,
			);
			progress.begin();
			this.progress[id] = progress;
		}
		return progress;
	}

	/**
	 * When the setup's texture loads, which the first view's progress counts, had all decoded or
	 * failed, on the `performance.now()` clock: -1 where none finished or no progress counts them,
	 * and undefined while one still decodes.
	 */
	setupDecodedAt(): number | undefined {
		const progress = this.progress[0];
		if (progress === undefined) return -1;
		return progress.decodesSettled ? progress.decodesSettledAt : undefined;
	}

	/** Starts a setup: a new scene's groups, with the first view's alone. */
	beginSetup(): void {
		this.abandon();
		this.setupRunning = true;
		this.firstViewOpen = true;
		this.progressOf(0);
	}

	/**
	 * Ends the setup, after one last report of the first view's progress. Every load that it took
	 * still counts to its end, and it takes new loads until the start's textures are resident.
	 */
	endSetup(): void {
		this.setupRunning = false;
		this.progress[0]?.end();
	}

	/**
	 * Closes the first view's progress to new loads once the start's textures are resident: a load
	 * of the first view during play counts in no start.
	 */
	closeFirstView(): void {
		this.firstViewOpen = false;
	}

	/**
	 * Frees the scene's groups at once, with no last report: a scene that a swap frees reports
	 * nothing more, and the loads that it started count nothing in the next scene.
	 */
	abandon(): void {
		for (const progress of this.progress) progress?.abandon();
		this.progress.length = 0;
		this.names.length = 1;
		this.namedGroups = 1;
		this.ids.clear();
		this.ids.set(FIRST_VIEW_GROUP, 0);
		this.running.length = 1;
		this.running[0] = 0;
		this.uploading = 0;
		this.loading = 0;
		this.waitingCalls = 0;
		this.setupRunning = false;
		this.firstViewOpen = false;
		for (const turn of this.turns) turn.resolve();
		this.turns.length = 0;
		this.scene++;
	}

	/**
	 * Counts the uploads that finished since the last poll, in each group whose progress waits for
	 * one. A frame calls it; with no upload to wait for, it reads one number.
	 */
	poll(): void {
		let groups = this.uploading;
		while (groups !== 0) {
			const id = 31 - Math.clz32(groups);
			groups &= ~(1 << id);
			const progress = this.progress[id];
			progress?.poll();
			if (!progress?.uploading) this.uploading &= ~(1 << id);
		}
		this.openTurns();
	}
}
