// The calibration's own result type: the public preset check plus the shader store's no-result mark.

import type { PresetCheck } from '../quality/check';

/**
 * A calibration check. `withoutStore` marks a calibration that stored no level because a device
 * that had read old shader pieces lost its GPU, or because the start followed a crash the guard saw.
 */
export type CalibrationCheck = PresetCheck & { withoutStore?: true };
