import fs from 'node:fs/promises';
import sharp from 'sharp';
import { buildInpaint } from './inpaint.js';
import { buildProjectRequest } from './parameterRequest.js';
import { estimateGeneration } from './generation.js';
import { MEDIUM_FIXED, MODEL_CAPS } from '../src/shared/params.ts';
import { resolveRandomProject } from './randomPrompt.js';
import { fitGenerationSize } from '../src/shared/generationSize.ts';
import { hydrateParameters } from './params.js';

export const VARIATION_SETTINGS = { strength: 0.8, noise: 0.1 };

const MAX_AREA = 3145728;
export const ENHANCE_MAGNITUDES = [
  { strength: 0.2, noise: 0 },
  { strength: 0.4, noise: 0 },
  { strength: 0.5, noise: 0 },
  { strength: 0.6, noise: 0 },
  { strength: 0.7, noise: 0.1 },
];
export function maxEnhanceResultSize(width, height) {
  const ratio = Math.min(2, Math.sqrt(MAX_AREA / (width * height)));
  return { width: Math.floor(width * ratio), height: Math.floor(height * ratio) };
}
export function maxEnhanceTargetSize(width, height) {
  const w = Math.floor(width / 16) * 32,
    h = Math.floor(height / 16) * 32;
  const ratio = Math.min(1, Math.sqrt(MAX_AREA / (w * h)));
  let result = {
    width: 32 * Math.round((w * ratio) / 32),
    height: 32 * Math.round((h * ratio) / 32),
  };
  if (result.width * result.height > MAX_AREA)
    result = {
      width: 32 * Math.floor((w * ratio) / 32),
      height: 32 * Math.floor((h * ratio) / 32),
    };
  if (result.width < 32 || result.height < 32) throw new Error('尺寸无效');
  return result;
}
export function enhanceSize(width, height, scale) {
  const snap = (n) => Math.max(64, Math.round(Math.floor(n * scale) / 64) * 64);
  return { width: snap(width), height: snap(height) };
}
export function enhanceScales(width, height, model) {
  if (!MODEL_CAPS[model]?.img2img) return [];
  const standard = (width === 832 && height === 1216) || (width === 1216 && height === 832);
  const scales = (standard ? [1, 1.5] : [1, 1.5, 2]).filter((scale) => {
    const size = enhanceSize(width, height, scale);
    return size.width * size.height <= MAX_AREA;
  });
  if (model.startsWith('nai-diffusion-5-') && width * height < 2516582.4) scales.push('max');
  return scales;
}
export function upscalePrice(width, height) {
  const area = width * height;
  const tier = [1048576, 1747627, 2446678, MAX_AREA].findIndex(
    (limit) => area > 0 && area <= limit,
  );
  if (tier < 0) throw new Error('图片过大，无法放大');
  return tier + 1;
}
export function applyEnhancePromptAdd(prompt) {
  // Official client's applyEnhancePromptAdd / TEXT_REGEX (2026-10-25).
  if (prompt.includes('upscaled, blurry')) return prompt;
  const addition = ', -2::upscaled, blurry::,';
  const index = prompt.search(/(?:^|\s|[,.:[\]{}、。])text:(?!:)/i);
  return index < 0 ? prompt + addition : prompt.slice(0, index) + addition + prompt.slice(index);
}
export function estimateImageOperation(request, subscription, pending = 0, count = 1) {
  if (request.action === 'upscale') {
    const price = upscalePrice(request.parameters.width, request.parameters.height);
    return { anlas: price, perImage: price, free: false, count: 1 };
  }
  const priced = structuredClone(request);
  if (priced.parameters.upscaled_enhance)
    Object.assign(
      priced.parameters,
      maxEnhanceTargetSize(priced.parameters.width, priced.parameters.height),
    );
  return estimateGeneration(priced, subscription, count, pending);
}
export async function buildImageOperation(project, sourcePath, operation, library, options = {}) {
  if (operation.kind === 'inpaint')
    return buildInpaint(project, sourcePath, operation, library, options);
  const bytes = await fs.readFile(sourcePath);
  const { width, height } = await sharp(bytes).metadata();
  if (operation.kind === 'variations') {
    const draft = hydrateParameters(project);
    if (!MODEL_CAPS[draft.params.model]?.img2img) throw new Error('此模型不支持生成变体');
    const { precise } = draft.references;
    if (draft.params.effort === 'Medium' && precise.length)
      throw new Error('V5 Medium 搭配精确参考时无法生成变体');
    const missing = '此图所在版本的参考图已丢失，无法生成变体';
    if (precise.some((ref) => !ref.thumbnail)) throw new Error(missing);
    const size = fitGenerationSize(width, height);
    draft.metadata = { ...draft.metadata, ...size };
    draft.references = { ...draft.references, base: { path: bytes, ...VARIATION_SETTINGS } };
    try {
      return { ...(await buildProjectRequest(draft, library, options)), ...size };
    } catch (error) {
      if (error.code === 'ENOENT' || error.message === '参考图没有适用于此模型的编码或原图')
        throw new Error(missing);
      throw error;
    }
  }
  if (operation.kind === 'upscale') {
    const { record } = resolveRandomProject(
      project,
      options.pools || [],
      options.sample === false ? () => 0 : undefined,
    );
    upscalePrice(width, height);
    return {
      random: record,
      request: {
        action: 'upscale',
        model: 'nai-diffusion-5-curated',
        image: bytes.toString('base64'),
        parameters: { width, height, seed: Number(project.metadata.seed) || 0 },
      },
      pendingEncodes: 0,
      width: width * 2,
      height: height * 2,
    };
  }
  const { params } = project;
  const scales = enhanceScales(width, height, params.model);
  if (!scales.includes(operation.scale)) throw new Error('当前尺寸或模型不支持此增强档位');
  const values = ENHANCE_MAGNITUDES[operation.magnitude - 1];
  if (!values) throw new Error('增强幅度无效');
  const size =
    operation.scale === 'max' ? { width, height } : enhanceSize(width, height, operation.scale);
  const draft = structuredClone(project);
  const stepsFixed = MODEL_CAPS[params.model].effort && params.effort === 'Medium';
  if (!stepsFixed && operation.steps !== undefined) draft.params.steps = operation.steps;
  Object.assign(draft.metadata, size);
  draft.references = { ...draft.references, base: { path: sourcePath, ...values } };
  const prepared = await buildProjectRequest(draft, library, options);
  if (operation.scale === 'max') prepared.request.parameters.upscaled_enhance = true;
  else {
    const prompt = applyEnhancePromptAdd(prepared.request.input);
    prepared.request.input = prompt;
    prepared.request.parameters.prompt = prompt;
    prepared.request.parameters.v4_prompt.caption.base_caption = prompt;
  }
  return {
    ...prepared,
    ...(operation.scale === 'max' ? maxEnhanceResultSize(width, height) : size),
    scales,
    steps: prepared.request.parameters.steps,
    sourceSteps: stepsFixed ? MEDIUM_FIXED.steps : params.steps,
    stepsFixed,
  };
}
