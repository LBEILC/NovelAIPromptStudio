import { resolveRandomProject } from './randomPrompt.js';
import { hydrateParameters, normalizeSettings, rawParameters, HINTS } from './params.js';
import {
  DEFAULT_POINT,
  minPositionCharacters,
  readPoint,
  sentPoint,
} from '../src/shared/positions.ts';
import {
  buildGenerationRequest,
  generationModel,
  validateGenerationRequest,
} from './generation.js';
import { getPromptScopes, promptForTransmission } from '../src/lib/promptStructure.js';
import {
  expandDraftAutomaticPrompt,
  stripAutomaticAtBoundary,
} from '../src/lib/novelaiAutoPrompt.js';
import { prepareBaseImage } from './baseImage.js';
import { preciseImage } from './vibeLibrary.js';
import { preciseKind, MODEL_CAPS } from '../src/shared/params.ts';
import { fitGenerationSize } from '../src/shared/generationSize.ts';

export async function buildProjectRequest(
  project,
  library,
  { seed, encode, pools = [], sample = true } = {},
) {
  const template = hydrateParameters(project);
  const resolved = resolveRandomProject(template, pools, sample ? undefined : () => 0);
  const p = hydrateParameters(resolved.project),
    settings = normalizeSettings(p.params),
    refs = p.references;
  const medium = settings.effort === 'Medium',
    model = settings.model + (medium ? '-medium' : '');
  const caps = MODEL_CAPS[settings.model];
  const precise = refs.precise.filter(
    (r) => r.thumbnail && (caps.precise?.outfit || r.type !== 'costume'),
  );
  if (medium && precise.length) throw new Error('使用精确参考时仅支持 High');
  if (refs.vibes.length && precise.length) throw new Error('Vibe 与精确参考不可同时使用');
  if (refs.vibes.length > 16 || precise.length > 16) throw new Error('参考图超过上限');
  if (
    // V4 can replay embedded Vibe encodings even though adding new Vibes is disabled.
    (refs.vibes.length && settings.model.startsWith('nai-diffusion-5-')) ||
    (refs.precise.some((r) => r.thumbnail) && !caps.precise)
  )
    throw new Error('此模型不支持参考图');
  const characters = p.prompt_structure?.characters || [];
  if (characters.length > caps.maxCharacters) throw new Error('角色数量超过模型上限');
  const raw = rawParameters(p);
  // Reference arrays are reconstructed from the draft; removed references must not reappear.
  for (const key of Object.keys(raw))
    if (key.startsWith('reference_') || key.startsWith('director_reference_')) delete raw[key];
  const scopes = getPromptScopes(p);
  const text = (key, fallback) => {
    const s = scopes.find((s) => s.key === key);
    const value = stripAutomaticAtBoundary(
      fallback,
      s?.automation,
      generationModel(
        p.prompt_structure?.novelai_auto?.model || raw.model_name || raw.model || p.metadata.model,
      ),
    );
    return promptForTransmission(value || '', p, key);
  };
  let prompt = text('base:prompt', p.metadata.prompt_raw),
    negative = medium ? '' : text('base:undesired', p.metadata.negative_prompt);
  ({ prompt, negative } = expandDraftAutomaticPrompt(
    prompt,
    negative,
    model,
    settings.quality,
    settings.uc,
  ));
  Object.assign(raw, {
    steps: settings.steps,
    scale: settings.scale,
    sampler: settings.sampler,
    noise_schedule: settings.noise || 'karras',
    tag_hint_qt: HINTS[settings.quality],
    tag_hint_uc_preset: HINTS[settings.uc],
  });
  // Unknown Standard UC has no known template; preserve its hint until explicitly changed.
  if (
    !medium &&
    settings.uc === 'None' &&
    p.keptParameters.some(([key, value]) => key === 'tag_hint_uc_preset' && value === '1')
  )
    raw.tag_hint_uc_preset = 1;
  if (settings.rescale === null) delete raw.cfg_rescale;
  else raw.cfg_rescale = settings.rescale;
  const edits = {
    prompt,
    negative,
    // 原图尺寸可能不是 64 的倍数（放大过的图），这里先取整，底图也按取整后的尺寸准备
    ...(p.metadata.width && p.metadata.height
      ? fitGenerationSize(p.metadata.width, p.metadata.height)
      : {}),
    ...(seed !== undefined ? { seed } : {}),
  };
  for (const [key, field, base] of [
    ['v4_prompt', 'prompt_raw', prompt],
    ['v4_negative_prompt', 'undesired_raw', negative],
  ]) {
    edits[key] = {
      caption: {
        base_caption: base,
        char_captions: characters.map((c) => ({
          char_caption:
            medium && field === 'undesired_raw'
              ? ''
              : promptForTransmission(
                  c[field] || '',
                  p,
                  `character:${c.id}:${field === 'prompt_raw' ? 'prompt' : 'undesired'}`,
                ),
          centers: [
            sentPoint(settings.model, readPoint(settings.positions[c.id]) ?? DEFAULT_POINT),
          ],
        })),
      },
      ...(key === 'v4_prompt'
        ? {
            use_coords:
              !settings.aiPositions && characters.length >= minPositionCharacters(settings.model),
            use_order: raw.v4_prompt?.use_order ?? true,
          }
        : {
            legacy_uc:
              settings.model.startsWith('nai-diffusion-4-') &&
              !settings.model.startsWith('nai-diffusion-4-5-'),
          }),
    };
  }
  if (refs.base) {
    if (!MODEL_CAPS[settings.model].img2img) throw new Error('此模型不支持底图');
    edits.action = 'img2img';
    edits.image = await prepareBaseImage(refs.base.path, edits.width, edits.height, model);
    edits.strength = refs.base.strength;
    edits.noise = refs.base.noise;
  }
  const request = buildGenerationRequest(raw, model, edits),
    parameters = request.parameters;
  if (!settings.model.startsWith('nai-diffusion-5-')) {
    delete parameters.straight_alpha;
    delete parameters.tag_hint_transparent_background;
  }
  if (medium) delete parameters.cfg_rescale;
  const pending = new Set();
  validateGenerationRequest(request);
  if (refs.vibes.length) {
    // 三个数组必须一样长（NovelAI 校验）；编码好的 Vibe 也带信息提取，原图没记录的按 1
    parameters.reference_image_multiple = [];
    parameters.reference_strength_multiple = [];
    parameters.reference_information_extracted_multiple = [];
    for (const ref of refs.vibes) {
      const resolved = await library.resolve(ref, settings.model, encode);
      if (resolved.pending) pending.add(resolved.cacheKey);
      parameters.reference_image_multiple.push(resolved.encoding || 'pending');
      parameters.reference_strength_multiple.push(ref.strength ?? 0.6);
      parameters.reference_information_extracted_multiple.push(ref.information ?? 1);
      if (encode) {
        ref.encode = null;
        ref.file = resolved.file || ref.file;
        ref.model = settings.model;
        ref.encoding = resolved.encoding;
        if (resolved.libraryId) ref.libraryId = resolved.libraryId;
      }
    }
  }
  if (precise.length) {
    parameters.director_reference_images = await Promise.all(
      precise.map((r) => preciseImage(r.thumbnail, settings.model)),
    );
    parameters.director_reference_descriptions = precise.map((r) => ({
      caption: {
        base_caption: caps.precise.outfit ? r.type : preciseKind(r.type),
        char_captions: [],
      },
      legacy_uc: false,
    }));
    parameters.director_reference_strength_values = precise.map((r) => r.strength);
    parameters.director_reference_secondary_strength_values = precise.map((r) =>
      caps.precise.fidelity ? 1 - r.fidelity : 0,
    );
    parameters.director_reference_information_extracted = precise.map(() => 1);
  }
  // Local estimate information is deliberately outside the API payload.
  return {
    request,
    pendingEncodes: pending.size,
    project: {
      ...p,
      metadata: template.metadata,
      prompt_structure: template.prompt_structure,
      tags: template.tags,
    },
    random: resolved.record,
  };
}
