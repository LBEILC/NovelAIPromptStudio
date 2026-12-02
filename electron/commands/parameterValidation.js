import {
  MODEL_CAPS,
  SAMPLERS,
  NOISE_SCHEDULES,
  validParameterNumber,
} from '../../src/shared/params.ts';
import { readPoint } from '../../src/shared/positions.ts';

export function validSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
  const checks = {
    model: (v) => Object.hasOwn(MODEL_CAPS, v),
    effort: (v) => v === null || ['High', 'Medium'].includes(v),
    steps: (v) => validParameterNumber('steps', v),
    scale: (v) => validParameterNumber('scale', v),
    rescale: (v) => v === null || validParameterNumber('rescale', v),
    sampler: (v) => SAMPLERS.some((s) => s.id === v),
    noise: (v) => v === null || NOISE_SCHEDULES.includes(v),
    quality: (v) => ['None', 'Standard', 'Light'].includes(v),
    uc: (v) => ['Heavy', 'Light', 'Furry Focus', 'Human Focus', 'None'].includes(v),
    aiPositions: (v) => typeof v === 'boolean',
    positions: (v) =>
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      Object.entries(v).every(
        ([id, value]) =>
          id.length > 0 &&
          readPoint(value) !== null &&
          (typeof value === 'string' ||
            (!Array.isArray(value) &&
              Object.keys(value).every((key) => key === 'x' || key === 'y'))),
      ),
  };
  return Object.entries(patch).every(([k, v]) => Object.hasOwn(checks, k) && checks[k](v));
}
