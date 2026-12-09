// The types of the half-float conversions (half-float.js), which are plain JavaScript, so that Node
// runs them as they stand in the asset tool.

/** The bits of the half float nearest to `value`, no larger than the largest finite one. */
export declare function toHalfFloat(value: number): number;

/** The float that a 16-bit float's bits give. */
export declare function halfToFloat(half: number): number;
