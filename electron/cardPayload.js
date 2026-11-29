import { recordObject } from './recordShape.js';
const strings = (value) => Array.isArray(value) && value.every((v) => typeof v === 'string');
export function parseCardTag(raw) {
  const tag = JSON.parse(raw);
  if (
    !Array.isArray(tag) ||
    !tag.length ||
    tag.length > 7 ||
    (tag[0] != null && typeof tag[0] !== 'string') ||
    tag.slice(1, 4).some((v) => v != null && typeof v !== 'string') ||
    (tag[4] != null && !['string', 'number'].includes(typeof tag[4])) ||
    (tag[5] != null && typeof tag[5] !== 'boolean') ||
    (tag[6] != null && !Number.isFinite(tag[6]))
  )
    throw TypeError('无效卡片标签');
  return tag;
}
export function parseCardMetadata(raw) {
  const m = JSON.parse(raw);
  if (
    !recordObject(m) ||
    typeof m.model !== 'string' ||
    !Number.isFinite(m.width) ||
    !Number.isFinite(m.height)
  )
    throw TypeError('无效卡片元数据');
  return m;
}
export function parseCardStrings(raw) {
  const values = JSON.parse(raw);
  if (!strings(values)) throw TypeError('无效卡片文本');
  return values;
}
export function parseUndesired(raw) {
  const recipe = JSON.parse(raw);
  if (!recordObject(recipe) || typeof recipe.raw !== 'string' || !strings(recipe.tags))
    throw TypeError('无效卡片字段');
  return recipe;
}
export function parseCardPayload(row) {
  const value = JSON.parse(row.payload);
  const card = value?.card;
  if (
    !recordObject(card) ||
    typeof card.id !== 'string' ||
    (row.project_id && card.id !== row.project_id) ||
    ['name', 'image_path', 'thumbnail_path', 'created_at', 'deleted_at'].some(
      (k) => typeof card[k] !== 'string',
    ) ||
    !strings(value.inputs) ||
    !Number.isSafeInteger(value.promptCount) ||
    value.promptCount < 0 ||
    value.promptCount > value.inputs.length ||
    typeof value.coverKey !== 'string' ||
    !strings(JSON.parse(value.nsfwInput))
  )
    throw TypeError('无效卡片缓存');
  return value;
}

export function validateStoredCard(row) {
  const value = parseCardPayload(row);
  parseCardMetadata(value.card.metadata);
  parseCardStrings(value.card.search_prompts);
  const recipe = parseUndesired(value.undesired);
  for (const tag of [...value.inputs, ...recipe.tags]) parseCardTag(tag);
}
