// The messages that carry a video's frames from the page to the sketch. `engine.registerVideo`
// follows a video element on the page, which is the only thread that has one, and the sketch shows
// it with `textures.fromVideo`. The sketch asks for the frames, so a video that nothing shows costs
// nothing, and a paused video presents no frames, so neither does its texture.
//
// Both names are the engine's own: the sketch takes the frames before its message handlers see
// them, and the page takes the ask before its handlers see it.

/** The page's message that carries a video's newest frame to the sketch, under the video's name. */
export const VIDEO_FRAME = 'null3d:video-frame';

/** The sketch's message that asks the page for a video's frames, or stops them. */
export const VIDEO_FOLLOW = 'null3d:video-follow';

/**
 * A video's frame, as the page sends it: the video's name, and the image of the frame. An array,
 * not an object: the sketch's thread receives a copy of each message, and V8 gives a copied object
 * a hidden class that it holds only weakly. A full garbage collection with no such object alive
 * frees the class and discards the optimized code that read it, so the code that takes each frame
 * would compile again after every collection. V8 holds an array's hidden class for the life of the
 * page.
 */
export type VideoFrameMessage = readonly [name: string, image: ImageBitmap];

/** A video that the sketch follows, or stops following, by name. */
export interface VideoFollowMessage {
	readonly name: string;
	/** True to send the video's frames, and false to stop them. */
	readonly follow: boolean;
}
