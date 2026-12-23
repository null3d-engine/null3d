// The words that carry a baked grid's file from a demo's console to `bun tools/bake-grid.ts`, in a module
// of their own, so that the command reads them without the engine.

/** The words that start each part of the file. */
export const BAKED_PART = 'null3d baked grid part:';
/** The words that end the file, before the count of its characters. */
export const BAKED_END = 'null3d baked grid end:';
