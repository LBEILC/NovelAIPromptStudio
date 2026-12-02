import { extractEmbeddedVibes, fingerprintVibe } from '../vibes.js';
import { describeVibe } from '../vibeLibrary.js';
import crypto from 'node:crypto';
import { CommandError } from './registry.js';
import { parsePrompt } from '../../src/lib/prompt.js';
import {
  createPromptDocument,
  parsePromptSection,
  serializePromptSection,
  promptDocumentProject,
  editPromptBlockText,
  createTagBlock,
} from '../../src/lib/promptDocument.ts';
import { reparseSection } from '../../src/workbench/model.ts';
import { addPromptCharacter, updatePromptCharacter } from '../../src/lib/promptStructure.js';
import { requestStructuredAI } from '../translation.js';

// Fail closed: edit distance alone would accept meaningful changes such as blue -> glue.
function spelling(a, b, known) {
  if (a === b) return true;
  const repairs = {
    'flim grain': 'film grain',
    umbrela: 'umbrella',
    'looking at veiwer': 'looking at viewer',
  };
  if (repairs[a] === b) return true;
  if (!known || known(a) || !known(b) || Math.abs(a.length - b.length) > 1) return false;
  // Only an unknown term becoming a known dictionary term can use a single
  // insertion, deletion, replacement or adjacent transposition.
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    a.slice(i + 1) === b.slice(i) ||
    a.slice(i) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  );
}
function closeSyntax(text) {
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ]) {
    let depth = 0;
    for (const c of text) {
      if (c === open) depth++;
      if (c === close) depth--;
    }
    if (depth > 0) text += close.repeat(depth);
    if (depth < 0) text = open.repeat(-depth) + text;
  }
  if ((text.match(/::/g)?.length || 0) % 2) text += '::';
  return text;
}
export function safeTidyChange(before, after, known) {
  if (typeof after !== 'string' || after.length > before.length * 2 + 100) return false;
  const numbers = (s) => s.match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*::/g) || [];
  if (JSON.stringify(numbers(before)) !== JSON.stringify(numbers(after))) return false;
  const terms = (s) =>
    parsePrompt(closeSyntax(s).replace(/\n+/g, ', ')).map((t) => ({
      text: t.tag.trim().toLowerCase(),
      weight: t.weight,
    }));
  const a = terms(before),
    b = terms(after);
  return (
    a.length === b.length &&
    a.every((t, i) => t.weight === b[i].weight && spelling(t.text, b[i].text, known))
  );
}

function joinNegative(parts) {
  return parts
    .map((part) =>
      part
        .trim()
        .replace(/^,+|,+$/g, '')
        .trim(),
    )
    .filter(Boolean)
    .join(', ');
}

function characterMaterial(document, character) {
  const blocks = (polarity) =>
    document.scopes.find(
      (s) => s.scope.characterId === character.id && s.scope.polarity === polarity,
    ).blocks;
  return { character, blocks: blocks('prompt'), negativeBlocks: blocks('undesired') };
}

function promptSet(document) {
  if (!document.scopes.some((s) => s.blocks.some((b) => b.content.trim())))
    throw new CommandError('invalid_input', '提示词为空');
  const structure = document.project.prompt_structure;
  const base = document.scopes.find((s) => s.scope.key === 'base:prompt');
  const negative = document.scopes.find((s) => s.scope.key === 'base:undesired');
  return {
    kind: 'set',
    blocks: base.blocks,
    negativeBlocks: negative.blocks,
    separators: base.separators,
    negativeSeparators: negative.separators,
    tags: base.scope.tags,
    negativeTags: negative.scope.tags,
    characters: structure.characters.map((c) => characterMaterial(document, c)),
    useCoords: structure.use_coords,
    useOrder: structure.use_order,
  };
}

function applyPromptSet(doc, set) {
  const raw = (blocks, separators) =>
    separators
      ? serializePromptSection({ blocks, separators })
      : blocks.map((b) => b.raw).join('\n\n');
  const positive = raw(set.blocks, set.separators);
  const negative = raw(set.negativeBlocks, set.negativeSeparators);
  const fresh = createPromptDocument({
    ...doc.project,
    tags: set.tags ?? parsePrompt(positive),
    prompt_structure: {
      ...doc.project.prompt_structure,
      block_annotations: {},
      base_prompt_raw: positive,
      base_undesired_raw: negative,
      base_undesired_tags: set.negativeTags ?? parsePrompt(negative),
      characters: set.characters.map((c) => c.character),
      use_coords: set.useCoords,
      use_order: set.useOrder,
    },
  });
  for (const section of fresh.scopes) {
    const saved =
      section.scope.kind === 'base' ? set : set.characters[section.scope.characterIndex];
    section.blocks = structuredClone(
      section.scope.polarity === 'prompt' ? saved.blocks : saved.negativeBlocks,
    );
  }
  return fresh;
}

export function materialCommands({
  services,
  tab,
  full,
  edit,
  locate,
  revision,
  renamePool,
  emit,
}) {
  const db = services.database.materials;
  const requests = new Map();
  const read = (id) => {
    const found = db.get(id);
    if (!found) throw new CommandError('not_found', '素材不存在');
    return found;
  };
  const ai = async (input, instruction, payload) => {
    if (requests.has(input.requestId)) throw new CommandError('conflict', '请求正在进行');
    const controller = new AbortController();
    requests.set(input.requestId, controller);
    try {
      const result = await requestStructuredAI(
        instruction,
        payload,
        services.preferences?.credentials() || {},
        controller.signal,
        services.fetcher,
      );
      if (controller.signal.aborted) throw new Error('已取消');
      return result;
    } finally {
      requests.delete(input.requestId);
    }
  };
  return {
    'ai.cancel': ({ requestId }) => {
      requests.get(requestId)?.abort();
      return {};
    },
    'prompt.tidy': async (input) => {
      const current = full(tab(input.tabId));
      revision(input.expectedRevision, current.revision);
      const blocks = current.document.scopes.flatMap((s) =>
        s.blocks.map((b, block) => ({
          scope: s.scope.key,
          block,
          text: b.content,
          type: b.type,
        })),
      );
      const result = await ai(
        input,
        'Organize image prompts. Return JSON {changes:[{scope,block,after,type,title,reason}]}. Each change replaces one whole block. Only repair obvious spelling or unmatched brackets/::, split blocks or classify tags/paragraph. Never add/remove meaningful tags or change numerical weights. Preserve order, labels and meaning. Give concise Chinese title and reason for each change. Return no change for correct blocks.',
        blocks,
      );
      revision(current.revision, tab(input.tabId).revision || 0);
      const seen = new Set();
      const changes = (Array.isArray(result.changes) ? result.changes : []).flatMap((c) => {
        const source = blocks.find((b) => b.scope === c.scope && b.block === c.block);
        const key = `${c.scope}:${c.block}`;
        if (
          !source ||
          seen.has(key) ||
          !['tags', 'paragraph'].includes(c.type) ||
          typeof c.reason !== 'string' ||
          !c.reason.trim() ||
          typeof c.title !== 'string' ||
          !safeTidyChange(
            source.text,
            c.after,
            (text) => services.database.lookupTagDictionary([text]).size > 0,
          ) ||
          (source.text === c.after && source.type === c.type)
        )
          return [];
        seen.add(key);
        return [
          {
            id: crypto.randomUUID(),
            scope: c.scope,
            block: c.block,
            before: source.text,
            after: c.after,
            type: c.type,
            title: c.title,
            reason: c.reason,
          },
        ];
      });
      return { changes, revision: current.revision };
    },
    'library.suggest-names': async (input) => {
      const groups = input.groups.map((ids) =>
        ids.map((id) => {
          const p = services.database.loadProject(id);
          if (!p || p.deleted_at) throw new CommandError('not_found', '图片不存在');
          return p;
        }),
      );
      const result = await ai(
        input,
        'Return JSON {names:["简短中文名"]}, one concise Chinese name for each numbered image group, in the same order and based only on its supplied prompts. Each name must contain 2 to 8 Chinese characters, with no punctuation, spaces or numbering. All names in this batch must be distinct. Do not use a generic subject word such as 少女, 女孩, 男孩, 人物 or 风景 as the entire name. Choose concrete distinguishing scene, action, clothing or composition details. When groups have nearly identical prompts, identify their actual differences and reflect those differences in their names, for example 雪地远景 and 雪地特写. Do not invent details absent from the prompts. Return only the JSON object; no explanations.',
        groups.map((items, index) => ({
          index,
          prompts: items.map((p) =>
            createPromptDocument(p).scopes.map((s) => serializePromptSection(s)),
          ),
        })),
      );
      if (!Array.isArray(result.names) || result.names.length !== groups.length)
        throw new Error('AI 返回的名称数量不正确');
      return {
        changes: groups.flatMap((items, index) => {
          const name = result.names[index];
          if (typeof name !== 'string' || !name.trim() || name.length > 100)
            throw new Error('AI 返回的名称无效');
          return items.map((p, i) => ({
            id: p.id,
            name:
              items.length > 1 ? `${name.trim()}-${String(i + 1).padStart(2, '0')}` : name.trim(),
            original: p.name,
            thumbnail: p.thumbnail_path,
          }));
        }),
      };
    },
    'material.vibes': async () => {
      const byEncoding = new Map();
      const items = [];
      for (const doc of services.database.vibeLibrary.documents()) {
        const { id, name, thumbnail, models } = describeVibe(doc);
        const item = { id, name, thumbnail, models, library: true, sources: [] };
        items.push(item);
        for (const variants of Object.values(doc.encodings)) {
          for (const { encoding } of Object.values(variants)) {
            const key = fingerprintVibe(encoding);
            if (!byEncoding.has(key)) byEncoding.set(key, new Set());
            byEncoding.get(key).add(item);
          }
        }
      }
      let number = 0;
      for (const card of await services.database.loadLibraryCards()) {
        if (!card.vibe_fingerprint) continue;
        const p = services.database.loadProject(card.id);
        let raw;
        try {
          raw = JSON.parse(p.metadata.extra_json || '{}');
        } catch {
          continue;
        }
        for (const vibe of extractEmbeddedVibes(raw.parsed || raw, p.metadata.model)) {
          const id = fingerprintVibe(vibe.encoding);
          if (!byEncoding.has(id)) {
            if (services.database.vibeLibrary.isTrashed(id)) continue;
            const item = {
              id,
              name: `Vibe ${++number}`,
              library: false,
              thumbnail: null,
              models: [],
              sources: [],
            };
            items.push(item);
            byEncoding.set(id, [item]);
          }
          for (const item of byEncoding.get(id)) {
            if (item.sources.at(-1)?.id !== card.id)
              item.sources.push({ id: card.id, name: card.name, thumbnail: card.thumbnail_path });
          }
        }
      }
      return { items };
    },
    'material.meta': ({ id, labels, examples, cover }) => {
      const next = read(id);
      if (labels !== undefined) {
        next.labels = [...new Set(labels.map((label) => label.trim()).filter(Boolean))];
        if (next.labels.length > 12 || next.labels.some((label) => [...label].length > 20))
          throw new CommandError('invalid_input', '标签数量或长度超出限制');
      }
      if (examples !== undefined)
        next.examples = [...new Set(examples)].filter((imageId) =>
          services.database.hasProject(imageId),
        );
      if (cover !== undefined) next.cover = cover;
      if (!next.examples?.includes(next.cover)) delete next.cover;
      return { item: db.update(id, next) };
    },
    'material.list': () => ({ items: db.list() }),
    'material.save': (input) => {
      const current = full(tab(input.tabId));
      revision(input.expectedRevision, current.revision);
      const name = input.name.trim();
      const examples = current.tab.source.projectId ? [current.tab.source.projectId] : [];
      if (input.whole) {
        const value = promptSet(current.document);
        const names = new Set(
          db
            .list()
            .filter((m) => m.kind === 'set')
            .map((m) => m.name),
        );
        let unique = name;
        for (let n = 2; names.has(unique); n++) unique = `${name} ${n}`;
        return { item: db.save({ ...value, name: unique, examples }) };
      }
      const { section } = locate(current.document, { ...input, block: undefined });
      let value;
      if (input.block !== undefined && section.scope.polarity === 'undesired') {
        const content = joinNegative(section.blocks.map((block) => block.content));
        if (!content) throw new CommandError('invalid_input', '素材内容不可为空');
        value = { kind: 'block', negative: true, blocks: [createTagBlock(content)] };
      } else if (input.block !== undefined) {
        locate(current.document, input);
        value = { kind: 'block', blocks: [structuredClone(section.blocks[input.block])] };
      } else {
        const character = current.tab.project.prompt_structure.characters.find(
          (c) => c.id === section.scope.characterId,
        );
        if (!character) throw new CommandError('invalid_input', '请选择角色');
        value = { kind: 'character', ...characterMaterial(current.document, character) };
      }
      return { item: db.save({ ...value, name, examples }) };
    },
    'material.rename': ({ id, name }) =>
      read(id).kind === 'pool' && renamePool
        ? renamePool({ id, name })
        : { item: db.rename(read(id).id, name.trim()) },
    'material.update': ({ id, block, negative, text, asNew }) => {
      const material = read(id);
      if (material.kind === 'set') throw new CommandError('invalid_input', '整套提示词不支持编辑');
      if (material.kind === 'pool') throw new CommandError('invalid_input', '请使用随机池条目命令');
      if (typeof text !== 'string' || !text.trim())
        throw new CommandError('invalid_input', '素材内容不可为空');
      if (material.kind === 'block' && negative !== undefined)
        throw new CommandError('invalid_input', '此常用块不含负面提示词');
      if (negative && block !== undefined)
        throw new CommandError('invalid_input', '负面提示词和块位置不可同时指定');
      const next = structuredClone(material);
      if (negative) {
        const base = parsePromptSection('placeholder').blocks[0];
        next.negativeBlocks = editPromptBlockText(
          { blocks: [base], separators: ['', ''] },
          0,
          text,
        ).blocks;
      } else {
        const index = material.kind === 'block' && block === undefined ? 0 : block;
        if (!Number.isInteger(index) || index < 0 || index >= material.blocks.length)
          throw new CommandError('invalid_input', '素材块位置不存在');
        next.blocks[index] = material.negative
          ? createTagBlock(text)
          : editPromptBlockText({ blocks: [material.blocks[index]], separators: ['', ''] }, 0, text)
              .blocks[0];
        if (next.blocks[index].type === 'paragraph') delete next.blocks[index].translation;
      }
      if (asNew) delete next.cover;
      return { item: db.update(id, next, asNew) };
    },
    'material.trash.list': () => ({
      items: [...db.trashList(), ...services.database.vibeLibrary.trashList()].sort((a, b) =>
        b.deletedAt.localeCompare(a.deletedAt),
      ),
    }),
    'material.restore': ({ ids }) => {
      const items = services.database.restoreMaterials(ids);
      if (!items.length) throw new CommandError('not_found', '回收站中找不到素材');
      if (items.some((item) => item.kind === 'pool')) emit?.({ poolsChanged: true });
      return { items };
    },
    'material.trash.delete-permanently': ({ ids }) => ({
      deleted: services.database.purgeMaterials(ids),
    }),
    'material.delete': ({ id }, { source }) => {
      const item = read(id);
      db.trash(id, source === 'agent' ? 'agent' : 'ui');
      if (item.kind === 'pool') emit?.({ poolsChanged: true });
      return {};
    },
    'material.insert': async (input) => {
      const material = read(input.id);
      if (material.kind === 'pool')
        throw new CommandError('invalid_input', '请使用 block.random.insert');
      if (material.kind === 'set' && (input.scope !== undefined || input.before !== undefined))
        throw new CommandError('invalid_input', '套用整套提示词时不可指定插入位置');
      const result = await edit(input, (doc) => {
        if (material.kind === 'set') return applyPromptSet(doc, material);
        if (material.kind === 'character') {
          const before = promptDocumentProject(doc);
          const next = addPromptCharacter(before);
          if (next === before) throw new CommandError('invalid_input', '角色数量已达上限');
          const character = next.prompt_structure.characters.at(-1);
          const names = new Set(before.prompt_structure.characters.map((c) => c.label));
          let name = material.name,
            n = 2;
          while (names.has(name)) name = `${material.name} ${n++}`;
          const project = updatePromptCharacter(next, character.id, {
            ...material.character,
            id: character.id,
            label: name,
          });
          const fresh = createPromptDocument(project);
          for (const section of fresh.scopes.filter((s) => s.scope.characterId === character.id)) {
            const saved =
              section.scope.polarity === 'prompt' ? material.blocks : material.negativeBlocks || [];
            section.blocks = structuredClone(saved);
            section.separators = [
              '',
              ...saved.map((_, i) => (i === saved.length - 1 ? '' : '\n\n')),
            ];
          }
          return fresh;
        }
        const { si, section } = locate(doc, { ...input, block: undefined });
        const negative = section.scope.polarity === 'undesired';
        if (!!material.negative !== negative)
          throw new CommandError(
            'invalid_input',
            material.negative ? '负面常用块仅可插入负面提示词' : '此常用块仅可插入正面提示词',
          );
        if (negative) {
          const last = section.blocks.at(-1);
          const text = material.blocks[0].content;
          const updated = last
            ? editPromptBlockText(
                section,
                section.blocks.length - 1,
                joinNegative([last.content, text]),
              )
            : { blocks: structuredClone(material.blocks), separators: ['', ''] };
          doc.scopes[si] = { ...section, ...updated };
          return doc;
        }
        const at = input.before ?? section.blocks.length;
        if (at > section.blocks.length) throw new CommandError('invalid_input', '插入位置不存在');
        const texts = section.blocks.map((b) => b.raw);
        texts.splice(at, 0, material.blocks[0].raw);
        const parsed = reparseSection(section, texts.join('\n\n'));
        const inserted = parsed.blocks[at];
        if (inserted)
          parsed.blocks[at] = {
            ...inserted,
            type: material.blocks[0].type,
            userType: true,
            translation: material.blocks[0].translation,
            displayLabel: material.blocks[0].displayLabel,
            tags: material.blocks[0].type === 'tags' ? parsePrompt(inserted.content) : [],
          };
        doc.scopes[si] = { ...section, ...parsed };
        return doc;
      });
      db.used(material.id);
      return result;
    },
  };
}
