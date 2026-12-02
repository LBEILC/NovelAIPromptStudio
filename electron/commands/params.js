import crypto from 'node:crypto';
import { storeBaseImage } from '../baseImage.js';
import path from 'node:path';
import { MODEL_CAPS, MAX_VIBES, MAX_PRECISE } from '../../src/shared/params.ts';
import { hydrateParameters, normalizeSettings } from '../params.js';
import { importVibeFiles } from '../vibeImport.js';
import { modelKey } from '../vibes.js';
import { describeVibe, referenceImage } from '../vibeLibrary.js';
import { promptDocumentProject } from '../../src/lib/promptDocument.ts';
import { CommandError } from './registry.js';

export function applyParameterPatch(p, patch, dropReferences, library) {
  const requested = { ...p.params, ...patch },
    caps = MODEL_CAPS[requested.model];
  if ((p.prompt_structure?.characters.length || 0) > caps.maxCharacters)
    throw new CommandError('invalid_input', '目标模型的角色数量上限不足');
  const incompatible =
    (!caps.references && p.references.vibes.length) ||
    (!caps.precise && p.references.precise.length);
  if (requested.model !== p.params.model && incompatible && !dropReferences)
    throw new CommandError('needs_confirm', '切换模型需要移除参考图');
  const next = normalizeSettings(requested),
    notes = [];
  // 只报目标模型没有的档位被换掉（doc/design.md 2.26）；Effort、噪声计划这类跟着模型走的不报。
  // 界面把它们接在"已换成 V4 Full："后面
  for (const [key, label, list] of [
    ['quality', '质量 Tag 已改为', caps.qualities],
    ['uc', '负面预设已改为', caps.ucPresets],
  ])
    if (requested[key] !== next[key] && !list.includes(requested[key]))
      notes.push(`${label} ${next[key]}（${caps.name} 不支持 ${requested[key]}）`);
  const references = structuredClone(p.references);
  if (dropReferences && !caps.references && references.vibes.length) {
    notes.push(`已移除 ${references.vibes.length} 个 Vibe`);
    references.vibes = [];
  }
  if (dropReferences && !caps.precise && references.precise.length) {
    notes.push(`已移除 ${references.precise.length} 个精确参考`);
    references.precise = [];
  }
  if (next.effort === 'Medium' && references.precise.some((r) => r.thumbnail))
    throw new CommandError('invalid_input', '使用精确参考时仅支持 High');
  if (next.model !== p.params.model && caps.precise?.strengthMax === 1) {
    const over = references.precise.filter((r) => r.strength > 1);
    for (const r of over) r.strength = 1;
    if (over.length) notes.push(`${over.length} 个精确参考的强度超过 1，已改为 1`);
  }
  if (next.model !== p.params.model)
    for (const v of references.vibes) {
      if (library.variant(v.libraryId && library.get(v.libraryId), next.model, v.information))
        v.encode = null;
      else if (v.thumbnail && v.information !== null) v.encode = 'changed';
      else throw new CommandError('invalid_input', '参考图缺少目标模型的编码，无法切换');
    }
  return {
    params: next,
    references,
    keptParameters:
      patch.uc !== undefined
        ? p.keptParameters.filter(([key]) => key !== 'tag_hint_uc_preset')
        : p.keptParameters,
    notes,
  };
}

export function parameterCommands({ services, tab, edit, revision, unlocked }) {
  const library = services.database.vibeLibrary;
  const fail = (message) => {
    throw new CommandError('invalid_input', message);
  };
  const draft = (input) => {
    const t = tab(input.tabId);
    revision(input.expectedRevision, t.revision || 0);
    unlocked(input);
    return library.refresh(hydrateParameters(t.project));
  };
  const update = (input, fn) =>
    edit(input, (doc) => fn(hydrateParameters(promptDocumentProject(doc))));
  async function readImage(input, caller) {
    if (input.path && input.imageId) fail('仅可指定一个参考来源');
    let source = input.path,
      name;
    if (input.imageId) {
      const image = services.database.loadProject(input.imageId);
      if (!image) throw new CommandError('not_found', '图片不存在');
      source = image.image_path;
      name = image.name;
    }
    if (!source && caller.source === 'ui') source = (await services.selectSource?.(caller))?.path;
    if (!source) fail('请指定参考图片路径或图片 ID');
    const thumbnail = `data:image/png;base64,${(await referenceImage(source)).toString('base64')}`;
    name ||= path.basename(source);
    return { thumbnail, name };
  }
  function validateType(type, caps) {
    if (
      ['costume', 'character_mainoutfit', 'character&style_anyoutfit'].includes(type) &&
      !caps?.outfit
    )
      fail('此模型不支持服装参考');
  }
  function withImageEffort(project) {
    return project.params.effort === 'Medium'
      ? { ...project, params: { ...project.params, effort: 'High' } }
      : project;
  }
  async function add(input, caller, kind) {
    const p = draft(input),
      other = kind === 'vibes' ? 'precise' : 'vibes';
    const caps = MODEL_CAPS[p.params.model];
    if (!(kind === 'vibes' ? caps.references : caps.precise)) fail('此模型不支持添加参考图');
    if (kind === 'precise') validateType(input.type, caps.precise);
    if (p.references[other].length) fail('Vibe 与精确参考不可同时使用');
    if (p.references[kind].length >= (kind === 'vibes' ? MAX_VIBES : MAX_PRECISE))
      fail('参考图已达到上限');
    if ([input.path, input.imageId, input.libraryId].filter(Boolean).length > 1)
      fail('仅可指定一个参考来源');
    const libraryId = input.libraryId;
    let name, thumbnail, item;
    if (libraryId) {
      item = library.get(libraryId);
      if (!item) throw new CommandError('not_found', 'Vibe 不存在');
      thumbnail = item.thumbnail || null;
      // Keep the full source in the draft so removing the library item cannot change a later encode.
      if (item.image && thumbnail?.split(',')[1] !== item.image) {
        const image = await referenceImage(`data:;base64,${item.image}`);
        thumbnail = `data:image/png;base64,${image.toString('base64')}`;
      }
      name = item.name;
    } else {
      ({ thumbnail, name } = await readImage(input, caller));
    }
    const ref =
      kind === 'vibes'
        ? {
            id: crypto.randomUUID(),
            name,
            thumbnail,
            file: null,
            strength: 0.6,
            information: p.params.model === 'nai-diffusion-4-5-full' ? 0.7 : 1,
            encode: 'new',
            ...(libraryId ? { libraryId } : {}),
          }
        : {
            id: crypto.randomUUID(),
            name,
            thumbnail,
            type: input.type ?? 'character&style',
            strength: 1,
            fidelity: 1,
          };
    if (item) {
      const first = Object.values(item.encodings[modelKey(p.params.model)] || {})[0];
      ref.information =
        item.importInfo?.information_extracted ??
        first?.params?.information_extracted ??
        (item.type === 'encoding' ? null : ref.information);
      const cached = library.variant(item, p.params.model, ref.information);
      if (cached) {
        ref.encoding = cached.encoding;
        ref.model = p.params.model;
        ref.encode = null;
        ref.file = `${item.id}.naiv4vibe`;
      } else if (!item.image) fail('此 Vibe 没有适用于当前模型的编码');
    }
    const result = await update(input, (next) => ({
      ...(kind === 'precise' ? withImageEffort(next) : next),
      references: { ...next.references, [kind]: [...next.references[kind], ref] },
    }));
    return kind === 'precise'
      ? {
          ...result,
          notes: p.params.effort === 'Medium' ? ['精确参考须使用 High，Effort 已改为 High'] : [],
        }
      : result;
  }
  return {
    'params.set': async (input) => {
      const { notes, ...changes } = applyParameterPatch(
        draft(input),
        input.patch,
        input.dropReferences,
        library,
      );
      const result = await update(input, (current) => ({ ...current, ...changes }));
      return { ...result, notes };
    },
    'reference.set-base': async (input, caller) => {
      const p = draft(input);
      for (const [key, min] of [
        ['strength', 0.01],
        ['noise', 0],
      ]) {
        const value = input[key];
        if (value !== undefined && (!Number.isFinite(value) || value < min || value > 0.99))
          fail('底图参数无效');
      }
      if (input.path && input.imageId) fail('仅可指定一个参考来源');
      let base = p.references.base;
      let source = input.path,
        name;
      if (input.imageId) {
        const image =
          services.database.loadProject(input.imageId) ||
          services.database.versions
            .list(tab(input.tabId).workId)
            .find((v) => v.project.id === input.imageId)?.project;
        if (!image || image.deleted_at) throw new CommandError('not_found', '图片不存在');
        source = image.image_path;
        name = image.name;
      }
      const parametersOnly = !source && (input.strength !== undefined || input.noise !== undefined);
      if (!source && !parametersOnly && caller.source === 'ui')
        source = (await services.selectSource?.(caller))?.path;
      if (source)
        base = {
          ...(await storeBaseImage(
            source,
            services.assetsDirectory?.() ||
              services.preferences?.librarySettings().assetsDirectory ||
              services.directory,
            name,
          )),
          strength: base?.strength ?? 0.7,
          noise: base?.noise ?? 0,
          ...(input.imageId ? { projectId: input.imageId } : {}),
        };
      else if (!parametersOnly || !base) fail('请指定参考图片路径或图片 ID');
      base = {
        ...base,
        ...(input.strength !== undefined ? { strength: input.strength } : {}),
        ...(input.noise !== undefined ? { noise: input.noise } : {}),
      };
      return update(input, (next) => ({ ...next, references: { ...next.references, base } }));
    },
    'reference.add-vibe': (i, c) => add(i, c, 'vibes'),
    'reference.add-precise': (i, c) => add(i, c, 'precise'),
    'reference.set-image': async (input, caller) => {
      const p = draft(input);
      if (!p.references.precise.some((r) => r.id === input.id))
        throw new CommandError('not_found', '参考图不存在');
      const { thumbnail } = await readImage(input, caller);
      return update(input, (next) => {
        if (!next.references.precise.some((r) => r.id === input.id))
          throw new CommandError('not_found', '参考图不存在');
        return {
          ...withImageEffort(next),
          references: {
            ...next.references,
            precise: next.references.precise.map((r) =>
              r.id === input.id ? { ...r, thumbnail } : r,
            ),
          },
        };
      });
    },
    'reference.set': (input) =>
      update(input, (p) => {
        const references = structuredClone(p.references),
          vibe = references.vibes.find((v) => v.id === input.id),
          precise = references.precise.find((v) => v.id === input.id),
          ref = vibe || precise;
        if (!ref) throw new CommandError('not_found', '参考图不存在');
        const caps = MODEL_CAPS[p.params.model].precise;
        if (precise) validateType(input.type, caps);
        if (
          input.strength !== undefined &&
          (input.strength < 0 || input.strength > (vibe ? 1 : (caps?.strengthMax ?? 1)))
        )
          fail('参考强度超出范围');
        const allowed = vibe ? ['strength', 'information'] : ['strength', 'type', 'fidelity'];
        for (const key of ['strength', 'information', 'type', 'fidelity'])
          if (input[key] !== undefined) {
            if (!allowed.includes(key)) fail('此参考不支持该参数');
            if (key === 'information' && (!vibe.thumbnail || vibe.information === null))
              fail('缺少原图或信息提取记录，无法重新提取');
            ref[key] = input[key];
          }
        if (vibe && input.information !== undefined)
          vibe.encode = library.variant(
            vibe.libraryId && library.get(vibe.libraryId),
            p.params.model,
            vibe.information,
          )
            ? null
            : 'changed';
        return { ...p, references };
      }),
    'reference.remove': (input) =>
      update(input, (p) => ({
        ...p,
        references: {
          ...p.references,
          ...(input.id === 'base' ? { base: null } : {}),
          vibes: p.references.vibes.filter((v) => v.id !== input.id),
          precise: p.references.precise.filter((v) => v.id !== input.id),
        },
      })),
    'vibe.import': async ({ paths }, caller) => {
      const files = paths ?? (await services.selectVibeFiles(caller));
      if (!files) return { items: [], skipped: [], canceled: true };
      return importVibeFiles(library, files);
    },
    'vibe.rename': ({ id, name }) => {
      const doc = library.get(id);
      if (!doc) throw new CommandError('not_found', 'Vibe 库中找不到此 Vibe');
      const next = { ...doc, name: name.trim() };
      if (!next.name) fail('名称不可为空');
      library.save(next);
      return { item: describeVibe(next) };
    },
    'vibe.delete': ({ id }, { source }) => {
      if (!library.trash(id, source === 'agent' ? 'agent' : 'ui'))
        throw new CommandError('not_found', 'Vibe 不存在');
      return {};
    },
    'vibe.library': () => ({ items: library.list() }),
  };
}
