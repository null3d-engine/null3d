// The layout of the scene of colored posts in front of gray strips, in pixels of a picture 320 by
// 180. The sketch draws it and the spec reads the pixels between the posts by it.

/** The picture in pixels. Its height is also the height of the camera's view in world units. */
export const POSTS_VIEW = [320, 180] as const;
/** The width of a post, and the distance between the left edges of two of them. */
export const POST_WIDTH = 4;
export const POST_STEP = 20;
/** The height of a gray strip, and how much a strip climbs for each pixel to the right. */
export const STRIP_HEIGHT = 10;
export const STRIP_SLOPE = 0.1;
