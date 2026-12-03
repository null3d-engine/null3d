// Figures that a setup's texture loads share between the thread that loads and the page that draws
// the loading screen: how long a load may wait without progress before it is a stall, how often a
// running load reports, and the shape of the figures a report carries.

/** The seconds without a change of counts after which a texture load is stalled. */
export const TEXTURE_STALL_SECONDS = 30;

/** The milliseconds between two reports of a running load, even while its counts hold still. */
export const TEXTURE_HEARTBEAT_MS = 1000;

/**
 * The texture that a texture stage waits for, as `onProgress` reports it.
 *
 * @category api/engine
 */
export interface TextureProgressCurrent {
	/** A file's address, or a label such as `<gltf> image 3` for an image that a model embeds. */
	address: string;
	/** How many seconds the texture has waited. */
	seconds: number;
	/**
	 * True when this stage's finished count has not moved for 30 seconds. Each stage keeps its own
	 * clock, so progress in one stage does not clear the other's stall.
	 */
	stalled: boolean;
}

/** The figures of one texture stage beyond its counts. */
export interface TextureProgressFigures {
	/** Textures that the stage finished each second, measured over its recent reports. */
	perSecond?: number;
	/** Seconds that the stage needs to finish its known work at `perSecond`, when it moves. */
	etaSeconds?: number;
	/** Texel bytes that the GPU holds now: an upload-stage figure, below the decoded bytes when levels drop. */
	texelBytesDone?: number;
	/** The full-level texel bytes of the textures that decoded so far: the upload stage's known work. */
	texelBytesTotal?: number;
	/** The texture that the stage waits for now. */
	current?: TextureProgressCurrent;
}
