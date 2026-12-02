import {
  PRECISE_TYPES,
  MODEL_CAPS,
  MEDIUM_FIXED,
  NEW_WORK_DEFAULTS,
  validParameterNumber,
  SAMPLERS,
  NOISE_SCHEDULES,
} from '../src/shared/params.ts';
import { readPoint } from '../src/shared/positions.ts';
import { generationModel } from './generation.js';
import { fingerprintVibe } from './vibes.js';

export const HINTS = {
  None: 0,
  Standard: 1,
  Heavy: 2,
  Light: 3,
  'Human Focus': 4,
  'Furry Focus': 5,
};
const KEPT = [
  'skip_cfg_above_sigma',
  'straight_alpha',
  'tag_hint_transparent_background',
  'deliberate_euler_ancestral_bug',
  'prefer_brownian',
  'legacy_v3_extend',
];
export function rawParameters(project) {
  try {
    return JSON.parse(project.metadata?.extra_json || '{}').parsed || {};
  } catch {
    return {};
  }
}
const validNumber = (key, ...values) => values.find((value) => validParameterNumber(key, value));
export function normalizePromptSize(width, height) {
  const dimension = (n) => {
    if (!Number.isFinite(n) || n <= 0) throw new Error('尺寸无效');
    return Math.min(2048, Math.max(64, Math.round(n / 64) * 64));
  };
  if (width * height > 1536 * 2048) throw new Error('面积最大 1536×2048');
  const size = { width: dimension(width), height: dimension(height) };
  if (size.width * size.height > 1536 * 2048) throw new Error('面积最大 1536×2048');
  return size;
}
export function normalizeSettings(settings = {}, fallback = {}) {
  const p = { ...fallback, ...settings };
  p.model =
    [p.model, fallback.model].find((model) => Object.hasOwn(MODEL_CAPS, model)) ||
    'nai-diffusion-5-full';
  const caps = MODEL_CAPS[p.model];
  p.steps = validNumber('steps', p.steps, fallback.steps, caps.defaults.steps);
  p.scale = validNumber('scale', p.scale, fallback.scale, caps.defaults.scale);
  p.effort = caps.effort ? (p.effort === 'Medium' ? 'Medium' : 'High') : null;
  p.sampler = SAMPLERS.some((s) => s.id === p.sampler) ? p.sampler : 'k_euler_ancestral';
  p.rescale = p.effort !== 'Medium' ? validNumber('rescale', p.rescale, fallback.rescale, 0) : null;
  p.noise = caps.noise
    ? NOISE_SCHEDULES.includes(p.noise)
      ? p.noise
      : p.sampler === 'k_dpmpp_2m'
        ? 'exponential'
        : 'karras'
    : null;
  p.aiPositions = typeof p.aiPositions === 'boolean' ? p.aiPositions : true;
  p.positions = Object.fromEntries(
    Object.entries(p.positions || {}).flatMap(([id, value]) => {
      const point = readPoint(value);
      return point ? [[id, point]] : [];
    }),
  );
  if (!caps.qualities.includes(p.quality)) p.quality = 'Standard';
  if (!caps.ucPresets.includes(p.uc)) p.uc = 'Heavy';
  if (p.effort === 'Medium') Object.assign(p, MEDIUM_FIXED);
  return p;
}
export function hydrateParameters(project) {
  if (!project) return project;
  if (!project.metadata)
    return {
      ...project,
      params: normalizeSettings(project.params),
      references: project.references || { vibes: [], precise: [] },
      keptParameters: project.keptParameters || [],
    };
  let saved = {};
  try {
    saved = JSON.parse(project.metadata.extra_json || '{}').studio_generation || {};
  } catch {
    /* Original metadata may be absent. */
  }
  const raw = rawParameters(project),
    m = project.metadata;
  const source = raw.model_name || raw.model || m.model;
  const recognized = generationModel(source);
  const model = recognized?.replace(/-medium$/, '') || 'nai-diffusion-5-full';
  const caps = MODEL_CAPS[model];
  const hasGeneration =
    Object.keys(raw).length > 0 ||
    [m.model, m.steps, m.guidance, m.sampler, m.prompt_raw, m.negative_prompt, m.seed].some(
      (value) => value !== undefined && value !== null && value !== '',
    );
  const defaults = hasGeneration ? caps.defaults : NEW_WORK_DEFAULTS;
  const medium = /medium|93f4bd30|70ab5786/i.test(String(source));
  const uc = Object.entries(HINTS).find(([, n]) => n === raw.tag_hint_uc_preset)?.[0];
  const params = normalizeSettings({
    model,
    effort: medium ? 'Medium' : caps.effort ? 'High' : null,
    steps: validNumber('steps', raw.steps, m.steps, defaults.steps),
    scale: validNumber('scale', raw.scale, m.guidance, defaults.scale),
    rescale: raw.cfg_rescale ?? null,
    sampler: raw.sampler || m.sampler || 'k_euler_ancestral',
    noise: raw.noise_schedule || null,
    quality: !hasGeneration
      ? NEW_WORK_DEFAULTS.quality
      : raw.tag_hint_qt !== undefined
        ? { 0: 'None', 1: 'Standard', 3: 'Light' }[raw.tag_hint_qt] || 'None'
        : raw.qualityToggle === true
          ? 'Standard'
          : 'None',
    uc: !hasGeneration
      ? NEW_WORK_DEFAULTS.uc
      : raw.tag_hint_uc_preset !== undefined
        ? uc && uc !== 'Standard'
          ? uc
          : 'None'
        : caps.ucPresets[raw.ucPreset] || 'None',
    aiPositions: !(
      raw.v4_prompt?.use_coords ??
      raw.use_coords ??
      project.prompt_structure?.use_coords
    ),
    positions: Object.fromEntries(
      (Array.isArray(project.prompt_structure?.characters)
        ? project.prompt_structure.characters
        : []
      ).flatMap((c, i) => {
        if (typeof c?.id !== 'string') return [];
        const point =
          readPoint(raw.v4_prompt?.caption?.char_captions?.[i]?.centers?.[0]) ??
          readPoint(c.center);
        return point ? [[c.id, point]] : [];
      }),
    ),
  });
  const encodings = Array.isArray(raw.reference_image_multiple) ? raw.reference_image_multiple : [];
  const vibeCount = Math.max(
    encodings.length,
    Array.isArray(raw.reference_information_extracted_multiple)
      ? raw.reference_information_extracted_multiple.length
      : 0,
    Array.isArray(raw.reference_strength_multiple) ? raw.reference_strength_multiple.length : 0,
  );
  const vibes = Array.from({ length: vibeCount }, (_, i) => ({
    id: `embedded-vibe-${i}`,
    name: `Vibe ${i + 1}`,
    thumbnail: null,
    file: encodings[i] ? `${fingerprintVibe(encodings[i])}.naiv4vibe` : null,
    strength: raw.reference_strength_multiple?.[i] ?? 0.6,
    information: raw.reference_information_extracted_multiple?.[i] ?? null,
    encode: null,
    encoding: encodings[i],
    model,
  }));
  const images = raw.director_reference_images;
  const descriptions = raw.director_reference_descriptions;
  const strengths = raw.director_reference_strengths;
  const secondary = raw.director_reference_secondary_strengths;
  const oldStrengths = raw.director_reference_strength_values;
  const oldSecondary = raw.director_reference_secondary_strength_values;
  const count = Math.max(
    ...[images, descriptions, strengths, secondary, oldStrengths, oldSecondary].map((a) =>
      Array.isArray(a) ? a.length : 0,
    ),
  );
  const precise = Array.from({ length: count }, (_, i) => {
    const type = descriptions?.[i]?.caption?.base_caption;
    return {
      id: `embedded-precise-${i}`,
      name: `参考 ${i + 1}`,
      thumbnail: images?.[i] ? `data:image/png;base64,${images[i]}` : null,
      type: PRECISE_TYPES.includes(type) ? type : 'character&style',
      strength: strengths?.[i] ?? oldStrengths?.[i] ?? 1,
      fidelity: 1 - (secondary?.[i] ?? oldSecondary?.[i] ?? 0),
    };
  });
  return {
    ...project,
    params: normalizeSettings(project.params || saved.params || {}, params),
    references: project.references || saved.references || { vibes, precise },
    keptParameters: project.keptParameters ||
      saved.keptParameters || [
        ...KEPT.filter((k) => raw[k] !== undefined && raw[k] !== null).map((k) => [
          k,
          String(raw[k]),
        ]),
        ...(!recognized && source ? [['model', String(source)]] : []),
        ...(raw.tag_hint_uc_preset === 1 ? [['tag_hint_uc_preset', '1']] : []),
      ],
  };
}
