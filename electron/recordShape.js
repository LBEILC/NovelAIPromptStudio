export const recordObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const tags = (value) => value === undefined || (Array.isArray(value) && value.every(recordObject));
export function validStructure(value) {
  return (
    recordObject(value) &&
    tags(value.base_undesired_tags) &&
    (value.characters === undefined ||
      (Array.isArray(value.characters) &&
        value.characters.every(
          (c) =>
            recordObject(c) &&
            tags(c.prompt_tags) &&
            tags(c.undesired_tags) &&
            [c.prompt_raw, c.undesired_raw].every((v) => v == null || typeof v === 'string'),
        ))) &&
    [value.base_prompt_raw, value.base_undesired_raw].every(
      (v) => v == null || typeof v === 'string',
    )
  );
}
export function parseStructure(raw) {
  const value = JSON.parse(raw || '{}');
  if (!validStructure(value)) throw new TypeError('图片提示词结构无效');
  return value;
}
