import { resolveRelayEndpoints } from '../src/shared/relay.ts';
import { relayPresetFor } from '../src/shared/relayPresets.ts';
import { INPAINT_MODELS } from '../src/shared/inpaint.ts';
import { MODEL_ORDER, SAMPLERS } from '../src/shared/params.ts';

const modelIds = [
  ...new Set([...Object.keys(INPAINT_MODELS), ...Object.values(INPAINT_MODELS)]),
].sort((a, b) => b.length - a.length);
const compact = (text) => text.toLowerCase().replace(/[\s_()[\]【】.-]/gu, '');
const samplerRanks = new Map([['eulera', 1]]);
for (const [i, { id, name }] of SAMPLERS.entries()) {
  samplerRanks.set(compact(id), i + 1);
  samplerRanks.set(compact(name), i + 1);
}

function matchRelayModel(id) {
  if (modelIds.includes(id)) return { model: id, rank: 0 };
  const name = id
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/^novelai\//, '');
  const model = modelIds.find((base) => name.startsWith(base));
  if (!model) return null;
  const suffix = compact(name.slice(model.length));
  // A variant can have one resolution and one known sampler, in either order.
  const size = /^(1k|2k|4k)|(1k|2k|4k)$/.exec(suffix);
  const sampler = size ? suffix.replace(size[0], '') : suffix;
  const rank = sampler === '' || sampler === 'default' ? 0 : samplerRanks.get(sampler);
  if (rank === undefined) return null;
  return { model, rank: 1 + (size ? parseInt(size[0], 10) * 10 : 0) + rank };
}

export function relayModelCatalog(ids) {
  const choices = new Map();
  const other = [];
  for (const id of ids) {
    const match = matchRelayModel(id);
    if (!match) {
      other.push(id);
      continue;
    }
    const previous = choices.get(match.model);
    if (
      !previous ||
      match.rank < previous.rank ||
      (match.rank === previous.rank && id < previous.id)
    )
      choices.set(match.model, { rank: match.rank, id });
  }
  const aliases = Object.fromEntries(
    [...choices]
      .filter(([model, choice]) => model !== choice.id)
      .map(([model, choice]) => [model, choice.id]),
  );
  return { models: [...choices.keys()], other, aliases };
}

export function relayRequestModel(connection, baseUrl, request) {
  if (
    connection !== 'relay' ||
    request.action !== 'infill' ||
    !relayPresetFor(baseUrl ?? '')?.inpaintBaseModel
  )
    return request.model;
  const base = request.model.replace(/-inpainting$/, '');
  return MODEL_ORDER.includes(base)
    ? base
    : (Object.keys(INPAINT_MODELS).find((key) => INPAINT_MODELS[key] === request.model) ??
        request.model);
}

export function normalizeRelayUrl(value) {
  return resolveRelayEndpoints(value).address;
}

export function checkRelayRequest(
  settings,
  request,
  pendingEncodes = 0,
  modelError = '中转站不提供此模型',
) {
  if (settings.connection !== 'relay') return;
  const model = relayRequestModel(settings.connection, settings.relay.baseUrl, request);
  const offered = settings.relay.models;
  if (
    offered !== null &&
    !offered.includes(model) &&
    !(model.endsWith('-medium') && offered.includes(model.replace(/-medium$/, '')))
  )
    throw new Error(modelError);
  if (pendingEncodes)
    throw new Error('中转站不支持编码新的 Vibe，请切换为官方连接，或移除新增的 Vibe');
}
