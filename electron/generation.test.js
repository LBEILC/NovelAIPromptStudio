import { describe, expect, it } from 'vitest';
import {
  buildGenerationRequest,
  estimateGeneration,
  generationModel,
  generationUnavailable,
  createNovelAIClient,
  generationError,
} from './generation.js';
import { createGenerationQueue } from './generationQueue.js';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readNovelAIMetadata } from './metadata.js';
const raw = {
  prompt: 'rain, 1.3::cloud::',
  uc: 'lowres',
  width: 832,
  height: 1216,
  steps: 28,
  scale: 5,
  sampler: 'k_euler_ancestral',
  cfg_rescale: 0.3,
  tag_hint_qt: 1,
  tag_hint_uc_preset: 2,
  v4_prompt: {
    caption: {
      base_caption: 'rain, 1.3::cloud::',
      char_captions: [{ char_caption: 'robot', centers: [{ x: 0.3, y: 0.7 }] }],
    },
    use_coords: true,
    use_order: true,
  },
  v4_negative_prompt: {
    caption: {
      base_caption: 'lowres',
      char_captions: [{ char_caption: 'blurry', centers: [{ x: 0.3, y: 0.7 }] }],
    },
    legacy_uc: false,
  },
  model_hash: 'synthetic',
  internal_unknown: 12,
};
const model = 'nai-diffusion-5-full';
const subscription = { active: true, tier: 3, usage: { isNegative: false } };
describe('generation request contract', () => {
  it.each(['generate', 'img2img'])('omits only top-level null options for %s', (action) => {
    const source = {
      ...structuredClone(raw),
      tag_hint_transparent_background: null,
      straight_alpha: null,
      skip_cfg_above_sigma: null,
      cfg_rescale: null,
    };
    source.v4_prompt.caption.optional = null;
    const before = structuredClone(source);
    const request = buildGenerationRequest(source, model, { action, noise: 0 });
    for (const key of [
      'tag_hint_transparent_background',
      'straight_alpha',
      'skip_cfg_above_sigma',
      'cfg_rescale',
    ])
      expect(request.parameters).not.toHaveProperty(key);
    expect(Object.values(request.parameters)).not.toContain(null);
    expect(request.parameters.v4_prompt.caption.optional).toBeNull();
    expect(source).toEqual(before);
    const valid = buildGenerationRequest(
      { ...source, tag_hint_transparent_background: false, straight_alpha: true, cfg_rescale: 0 },
      model,
      { action, noise: 0 },
    );
    expect(valid.parameters).toMatchObject({
      tag_hint_transparent_background: false,
      straight_alpha: true,
      cfg_rescale: 0,
    });
    expect(
      buildGenerationRequest({ ...source, skip_cfg_above_sigma: 19 }, 'nai-diffusion-4-5-full')
        .parameters.skip_cfg_above_sigma,
    ).toBe(19);
  });
  it('preserves every supported repository demo image request field without edits', async () => {
    const root = new URL('../demo/images/final/', import.meta.url);
    let count = 0;
    for (const name of await readdir(root)) {
      if (!name.endsWith('.png')) continue;
      const metadata = await readNovelAIMetadata(fileURLToPath(new URL(name, root))),
        raw = JSON.parse(metadata.extra_json).parsed;
      const model =
        generationModel(raw.model_name) ||
        generationModel(raw.model) ||
        generationModel(metadata.model);
      if (!model || generationUnavailable(raw, model)) continue;
      const request = buildGenerationRequest(raw, model);
      count++;
      for (const key of [
        'prompt',
        'steps',
        'scale',
        'sampler',
        'v4_prompt',
        'v4_negative_prompt',
        'reference_image_multiple',
        'reference_strength_multiple',
        'reference_information_extracted_multiple',
      ])
        if (raw[key] !== undefined) {
          if (typeof raw[key] === 'object' && !Array.isArray(raw[key]))
            expect(request.parameters[key]).toMatchObject(raw[key]);
          else expect(request.parameters[key]).toEqual(raw[key]);
        }
      expect(request.parameters.negative_prompt).toBe(
        raw.uc ?? raw.negative_prompt ?? raw.v4_negative_prompt?.caption?.base_caption ?? '',
      );
    }
    expect(count).toBeGreaterThan(0);
  });
  it('expands V5 presets in both captions and request text while retaining coordinates and hints', () => {
    const r = buildGenerationRequest(raw, model);
    for (const k of [
      'width',
      'height',
      'steps',
      'scale',
      'sampler',
      'cfg_rescale',
      'tag_hint_qt',
      'tag_hint_uc_preset',
    ])
      expect(r.parameters[k]).toEqual(raw[k]);
    expect(r.input).toBe(`${raw.prompt}, very aesthetic, masterpiece, no text`);
    expect(r.parameters.prompt).toBe(r.input);
    expect(r.parameters.negative_prompt).toBe(
      'nsfw, lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, lowres',
    );
    expect(r.parameters.v4_prompt).toEqual({
      ...raw.v4_prompt,
      caption: { ...raw.v4_prompt.caption, base_caption: r.input },
    });
    expect(r.parameters.v4_negative_prompt).toEqual({
      ...raw.v4_negative_prompt,
      caption: { ...raw.v4_negative_prompt.caption, base_caption: r.parameters.negative_prompt },
    });
    expect(r.parameters).not.toHaveProperty('model_hash');
    expect(r.parameters).not.toHaveProperty('internal_unknown');
    expect(r.parameters.n_samples).toBe(1);
    expect(raw.v4_prompt.caption.base_caption).toBe(raw.prompt);
  });
  it('does not duplicate already expanded V5 presets on successive generations', () => {
    const first = buildGenerationRequest(raw, model, { seed: 123 });
    const again = buildGenerationRequest(
      { ...first.parameters, uc: first.parameters.negative_prompt },
      model,
      { seed: 123 },
    );
    expect(again).toEqual(first);
  });
  it('keeps None, Curated and explicit nsfw conditioning distinct', () => {
    const none = buildGenerationRequest({ ...raw, tag_hint_qt: 0, tag_hint_uc_preset: 0 }, model);
    expect(none.input).toBe(raw.prompt);
    expect(none.parameters.negative_prompt).toBe(raw.uc);
    for (const [variant, prompt] of [
      ['nai-diffusion-5-curated', 'synthetic landscape'],
      [model, 'nsfw, synthetic subject'],
    ]) {
      const result = buildGenerationRequest({ ...raw, prompt, tag_hint_qt: 3 }, variant);
      expect(result.input).toBe(`${prompt}, very aesthetic, amazing quality, no text`);
      expect(result.parameters.negative_prompt.startsWith('nsfw, ')).toBe(false);
    }
  });
  it('inserts quality before V5 Text content and leaves edited character captions intact', () => {
    const edited = {
      caption: {
        base_caption: 'stale base',
        char_captions: [{ char_caption: 'synthetic character', centers: [{ x: 0.6, y: 0.2 }] }],
      },
      use_coords: true,
    };
    const result = buildGenerationRequest(raw, model, {
      prompt: 'synthetic sign, Text: line one\n\nline two',
      v4_prompt: edited,
    });
    expect(result.input).toBe(
      'synthetic sign, very aesthetic, masterpiece, no text, Text: line one\n\nline two',
    );
    expect(result.parameters.v4_prompt.caption.char_captions).toEqual(edited.caption.char_captions);
    expect(result.parameters.v4_prompt.caption.base_caption).toBe(result.input);
    expect(edited.caption.base_caption).toBe('stale base');
  });
  it('preserves V4.5 Vibe encodings and their settings byte for byte', () => {
    const vibe = {
      ...raw,
      reference_image_multiple: ['c3ludGhldGlj'],
      reference_strength_multiple: [0.2],
      reference_information_extracted_multiple: [0.7],
    };
    const r = buildGenerationRequest(vibe, 'nai-diffusion-4-5-full');
    for (const k of [
      'reference_image_multiple',
      'reference_strength_multiple',
      'reference_information_extracted_multiple',
    ])
      expect(r.parameters[k]).toEqual(vibe[k]);
    expect(r.parameters.tag_hint_qt).toBe(vibe.tag_hint_qt);
    expect(
      generationUnavailable({ ...vibe, reference_image_multiple: [] }, 'nai-diffusion-4-5-full'),
    ).toContain('未保存 Vibe 编码');
  });
  it('allows reference metadata without images and rejects unknown models', () => {
    expect(generationUnavailable({ ...raw, director_reference_strengths: [1] }, model)).toBe('');
    expect(generationModel('unrecognized')).toBeNull();
    expect(generationModel('NovelAI Diffusion V4.5 Full')).toBe('nai-diffusion-4-5-full');
  });
  it('matches the observed V5 price and free-area, step and subscription boundaries', () => {
    const r = buildGenerationRequest(raw, model);
    expect(estimateGeneration(r, { active: false, tier: 0 }).anlas).toBe(30);
    expect(estimateGeneration(r, subscription, 9).anlas).toBe(0);
    for (const [w, h, steps, free] of [
      [1024, 1024, 28, true],
      [1024, 1088, 28, false],
      [832, 1216, 29, false],
    ]) {
      expect(
        estimateGeneration(
          buildGenerationRequest({ ...raw, width: w, height: h, steps }, model),
          subscription,
        ).free,
      ).toBe(free);
    }
    expect(estimateGeneration(r, { ...subscription, tier: 2 }).free).toBe(false);
    expect(estimateGeneration(r, { ...subscription, usage: { isNegative: true } }).free).toBe(
      false,
    );
  });
  it.each([
    // width, height, steps, references, queued images, base per image, total Anlas
    [832, 1216, 28, 1, 1, 0, 5],
    [832, 1216, 28, 3, 1, 0, 15],
    [832, 1216, 28, 1, 2, 0, 10],
    [1024, 1024, 28, 1, 1, 0, 5],
    [1024, 1536, 28, 1, 1, 45, 50],
    [832, 1216, 29, 1, 1, 30, 35],
  ])(
    'prices V5 %ix%i at %i steps with %i references for %i images',
    (width, height, steps, refs, count, base, anlas) => {
      const request = {
        model,
        parameters: { width, height, steps, director_reference_images: Array(refs).fill('image') },
      };
      expect(estimateGeneration(request, subscription, count)).toEqual({
        anlas,
        perImage: anlas / count,
        free: false,
        count,
        parts: { base: base * count, precise: 5 * refs * count, encode: 0, vibeExtra: 0 },
      });
    },
  );
  it.each([null, { active: true, tier: 2 }, { ...subscription, usage: { isNegative: true } }])(
    'charges both the V5 base and reference when Opus cannot cover the base (%j)',
    (account) => {
      const request = { model, parameters: { ...raw, director_reference_images: ['image'] } };
      expect(estimateGeneration(request, account)).toMatchObject({
        anlas: 35,
        parts: { base: 30, precise: 5 },
      });
    },
  );
  it('adds independent surcharge components per image and pending encodes once', () => {
    // The request builder rejects mixed references. Exercise only the arithmetic here.
    const request = {
      model: 'nai-diffusion-4-5-full',
      parameters: {
        ...raw,
        reference_image_multiple: Array(5).fill('vibe'),
        director_reference_images: ['image'],
      },
    };
    expect(estimateGeneration(request, subscription, 2, 1)).toEqual({
      anlas: 16,
      perImage: 7,
      count: 2,
      free: false,
      parts: { base: 0, vibeExtra: 4, precise: 10, encode: 2 },
    });
  });
  it('does not leak an HTTP error body or automatically retry', async () => {
    let calls = 0;
    const client = createNovelAIClient({
      token: () => 'synthetic-secret',
      fetchImpl: async () => {
        calls++;
        return new Response('synthetic-secret', { status: 500 });
      },
    });
    await expect(client.generate(buildGenerationRequest(raw, model))).rejects.toThrow(
      'NovelAI 服务器出错（HTTP 500）',
    );
    expect(calls).toBe(1);
  });
});
const until = async (predicate) => {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  throw new Error('queue did not settle');
};
describe('application-wide generation worker', () => {
  it('checks the cap before each image and awaits persistence on shutdown', async () => {
    let calls = 0,
      release;
    const q = createGenerationQueue({
      generate: async () => {
        calls++;
        return Buffer.alloc(0);
      },
      accept: async () => `image-${calls}`,
      balance: async () => 100,
      beforeEach: (job) => job.confirmed || calls < 1,
    });
    const j = q.start({ count: 3, request: buildGenerationRequest(raw, model) });
    await until(() => q.status(j.id).state === 'failed');
    expect(calls).toBe(1);
    calls = -10;
    q.retry(j.id);
    await until(() => q.status(j.id).state === 'completed');
    expect(calls).toBe(-8);
    const r = createGenerationQueue({
      generate: async () => Buffer.alloc(0),
      accept: async () => {
        await new Promise((resolve) => {
          release = resolve;
        });
        return 'saved';
      },
      balance: async () => 100,
    });
    const k = r.start({ count: 2, request: buildGenerationRequest(raw, model) });
    await until(() => release);
    let closed = false;
    const stopping = r.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    release();
    await stopping;
    expect(r.status(k.id).images).toEqual(['saved']);
    expect(r.status(k.id).state).toBe('queued');
  });
  it('reports streamed steps and preserves the final PNG without another request', async () => {
    const png = Buffer.from('89504e470d0a1a0a010203', 'hex');
    let calls = 0;
    const progress = [];
    const client = createNovelAIClient({
      token: () => 'synthetic',
      fetchImpl: async () => {
        calls++;
        return new Response(
          `event: intermediate\ndata: {"step_ix":14}\n\nevent: final\ndata: {"image":"${png.toString('base64')}"}\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    expect(
      await client.generate(buildGenerationRequest(raw, model), (p) => progress.push(p)),
    ).toEqual(png);
    expect(progress).toEqual([0.5, 1]);
    expect(calls).toBe(1);
  });
  it('serializes jobs and leaves pending agent work unsent', async () => {
    let active = 0,
      max = 0,
      calls = 0;
    const q = createGenerationQueue({
      generate: async () => {
        calls++;
        active++;
        max = Math.max(max, active);
        await new Promise((r) => setTimeout(r, 1));
        active--;
        return Buffer.alloc(0);
      },
      accept: async () => `image-${calls}`,
      balance: async () => 100,
    });
    const pending = q.start({
      count: 2,
      pending: true,
      request: buildGenerationRequest(raw, model),
    });
    const a = q.start({ count: 3, request: buildGenerationRequest(raw, model) });
    const b = q.start({ count: 2, request: buildGenerationRequest(raw, model) });
    await until(() => q.status(b.id).state === 'completed');
    expect(max).toBe(1);
    expect(calls).toBe(5);
    expect(q.status(a.id).images).toHaveLength(3);
    expect(q.status(pending.id).state).toBe('pending');
    q.close();
    expect(q.status(pending.id).state).toBe('pending');
  });
  it('stop finishes only the current image; a failure waits for an explicit retry', async () => {
    let release,
      calls = 0;
    const q = createGenerationQueue({
      generate: async () => {
        calls++;
        await new Promise((r) => {
          release = r;
        });
        return Buffer.alloc(0);
      },
      accept: async () => `image-${calls}`,
      balance: async () => 100,
    });
    const a = q.start({ count: 10, request: buildGenerationRequest(raw, model) });
    await until(() => release);
    q.stop(a.id);
    release();
    await until(() => q.status(a.id).state === 'canceled');
    expect(calls).toBe(1);
    expect(q.status(a.id).images).toHaveLength(1);
    let fail = true,
      n = 0;
    const r = createGenerationQueue({
      generate: async () => {
        n++;
        if (fail) throw new Error('NovelAI 服务器出错（HTTP 500）');
        return Buffer.alloc(0);
      },
      accept: async () => 'result',
      balance: async () => 100,
    });
    const b = r.start({ count: 20, request: buildGenerationRequest(raw, model) });
    await until(() => r.status(b.id).state === 'failed');
    expect(n).toBe(1);
    fail = false;
    r.retry(b.id);
    await until(() => r.status(b.id).state === 'completed');
    expect(n).toBe(21);
    expect(r.status(b.id).images).toHaveLength(20);
  });
});

describe('model request compatibility and HTTP failures', () => {
  it.each([
    'nai-diffusion-4-5-full',
    'nai-diffusion-4-5-curated',
    'nai-diffusion-4-full',
    'nai-diffusion-4-curated-preview',
  ])('normalizes PNG-only options for %s without changing captions', async (model) => {
    const { startFakeNovelAI } = await import('./fixtures/novelAIService.js');
    const server = await startFakeNovelAI();
    try {
      const request = buildGenerationRequest(
        {
          ...raw,
          sm: true,
          sm_dyn: true,
          dynamic_thresholding: true,
          deliberate_euler_ancestral_bug: true,
          prefer_brownian: false,
          noise_schedule: 'karras',
        },
        model,
        { seed: 42 },
      );
      expect(request.parameters).not.toHaveProperty('sm');
      expect(request.parameters).not.toHaveProperty('sm_dyn');
      expect(request.parameters).toMatchObject({
        dynamic_thresholding: false,
        deliberate_euler_ancestral_bug: false,
        prefer_brownian: true,
        seed: 42,
      });
      expect(request.input).toBe(raw.prompt);
      expect(request.parameters.v4_prompt).toEqual(raw.v4_prompt);
      const client = createNovelAIClient({ token: () => 'acceptance-token', baseUrl: server.url });
      const image = await client.generate(request);
      expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(server.state.requests).toHaveLength(1);
      expect(server.state.requests[0].model).toBe(model);
    } finally {
      await server.close();
    }
  });
  it.each([
    [401, '持久令牌无效，请在「设置 → NovelAI 账号」中重新填写'],
    [402, 'Anlas 不足'],
    [400, 'NovelAI 拒绝了此次请求：Invalid sampler'],
    [422, 'NovelAI 拒绝了此次请求：Invalid sampler'],
    [429, '请求过于频繁，请稍后重试'],
    [500, 'NovelAI 服务器出错（HTTP 500）：Invalid sampler'],
    [502, 'NovelAI 暂时无法访问（HTTP 502）：Invalid sampler'],
    [503, 'NovelAI 服务繁忙（HTTP 503）：Invalid sampler'],
    [504, 'NovelAI 暂时无法访问（HTTP 504）：Invalid sampler'],
    [507, 'NovelAI 服务器出错（HTTP 507）：Invalid sampler'],
  ])('reports status %s without retrying', async (status, message) => {
    let calls = 0;
    const client = createNovelAIClient({
      token: () => 'private-token',
      fetchImpl: async () => {
        calls++;
        return new Response(JSON.stringify({ message: 'Invalid sampler' }), { status });
      },
    });
    await expect(client.generate(buildGenerationRequest(raw, model))).rejects.toThrow(message);
    expect(calls).toBe(1);
  });
  it.each([
    [500, 'NovelAI 服务器出错（HTTP 500）'],
    [502, 'NovelAI 暂时无法访问（HTTP 502）'],
    [503, 'NovelAI 服务繁忙（HTTP 503），请稍后重试'],
    [504, 'NovelAI 暂时无法访问（HTTP 504）'],
    [507, 'NovelAI 服务器出错（HTTP 507）'],
  ])('reports status %s without a server reason', async (status, message) => {
    const client = createNovelAIClient({
      token: () => 'synthetic',
      fetchImpl: async () => new Response('{}', { status }),
    });
    await expect(client.subscription()).rejects.toMatchObject({
      message,
      code: 'request_failed',
      details: { status, machineCode: 'server' },
    });
  });
  it('reports a connection failure without exposing the transport error', async () => {
    const client = createNovelAIClient({
      token: () => 'synthetic',
      fetchImpl: async () => {
        throw Error('connection failed: synthetic-secret');
      },
    });
    await expect(client.subscription()).rejects.toMatchObject({
      message: '无法连接到 NovelAI，请检查网络',
      code: 'network',
      details: { status: 0, machineCode: 'network' },
    });
  });
  it('redacts the token from structured HTTP and SSE reasons', async () => {
    for (const stream of [false, true]) {
      const body = {
        status: 422,
        message: 'Invalid private-token Bearer abc https://example.invalid/secret',
      };
      const client = createNovelAIClient({
        token: () => 'private-token',
        fetchImpl: async () =>
          new Response(
            stream ? `event: error\ndata: ${JSON.stringify(body)}\n\n` : JSON.stringify(body),
            {
              status: stream ? 200 : 422,
              headers: { 'Content-Type': stream ? 'text/event-stream' : 'application/json' },
            },
          ),
      });
      const error = await client.generate(buildGenerationRequest(raw, model)).catch((e) => e);
      expect(error.message).toContain('NovelAI 拒绝了此次请求');
      for (const value of ['private-token', 'Bearer abc', 'https://'])
        expect(error.message).not.toContain(value);
    }
    expect(generationError(0)).toBe('无法连接到 NovelAI，请检查网络');
    expect(generationError(403)).toBe('NovelAI 拒绝了此次请求');
  });
  it('exposes bounded status classifications without interpreting a network outage as bad credentials', async () => {
    for (const [status, code, machineCode] of [
      [401, 'invalid_token', 'auth'],
      [403, 'forbidden', 'auth'],
      [429, 'usage_limit', 'rate_limit'],
      [503, 'request_failed', 'server'],
    ]) {
      const client = createNovelAIClient({
        token: () => 'synthetic',
        fetchImpl: async () => new Response('{}', { status }),
      });
      await expect(client.subscription()).rejects.toMatchObject({
        code,
        details: { status, machineCode },
      });
    }
    const client = createNovelAIClient({
      token: () => 'synthetic',
      fetchImpl: async () => {
        throw Error('net::ERR_PROXY_CONNECTION_FAILED https://user:secret@proxy.invalid');
      },
    });
    const error = await client.subscription().catch((error) => error);
    expect(error).toMatchObject({ code: 'network', details: { status: 0, machineCode: 'proxy' } });
    expect(error.message).toBe('无法通过代理连接到 NovelAI，请检查「设置 → 网络」中的配置');
    expect(error.message).not.toContain('secret');
  });
});
it.each([
  [undefined, undefined, [0.6, 0.6], [1, 1]],
  [[0], [], [0, 0.6], [1, 1]],
  [[], [0], [0.6, 0.6], [0, 1]],
  [
    [0.2, null],
    [null, 0.7],
    [0.2, 0.6],
    [1, 0.7],
  ],
])(
  'fills missing Vibe values by image index without mutating metadata (%j, %j)',
  (strength, information, expectedStrength, expectedInformation) => {
    const p = {
      ...raw,
      reference_image_multiple: ['synthetic-a', 'synthetic-b'],
      reference_strength_multiple: strength,
      reference_information_extracted_multiple: information,
    };
    const original = structuredClone(p);
    const request = buildGenerationRequest(p, 'nai-diffusion-4-5-full');
    expect(request.parameters.reference_strength_multiple).toEqual(expectedStrength);
    expect(request.parameters.reference_information_extracted_multiple).toEqual(
      expectedInformation,
    );
    expect(p).toEqual(original);
  },
);
it.each([
  { reference_strength_multiple: [0.6] },
  { reference_information_extracted_multiple: [1] },
  { reference_image_multiple: ['a'], reference_strength_multiple: [0.6, 0.6] },
  { reference_image_multiple: ['a'], reference_information_extracted_multiple: [1, 1] },
  { reference_image_multiple: ['a', ''] },
  { reference_image_multiple: [null] },
])('rejects Vibe metadata with no matching encoding (%j)', (refs) => {
  expect(() => buildGenerationRequest({ ...raw, ...refs }, 'nai-diffusion-4-5-full')).toThrow(
    'Vibe',
  );
});

it('normalizes persisted requests at the network boundary and never sends missing encodings', async () => {
  const sent = [];
  const png = Buffer.from('89504e470d0a1a0a010203', 'hex');
  const client = createNovelAIClient({
    token: () => 'synthetic',
    fetchImpl: async (_, options) => {
      sent.push(JSON.parse(options.body));
      return new Response(
        `event: final\ndata: ${JSON.stringify({ image: png.toString('base64') })}\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const request = {
    model: 'nai-diffusion-4-5-full',
    parameters: {
      steps: 28,
      scale: 5,
      reference_image_multiple: ['synthetic'],
      reference_strength_multiple: [],
    },
  };
  expect(await client.generate(request)).toEqual(png);
  expect(sent[0].parameters).toMatchObject({
    reference_strength_multiple: [0.6],
    reference_information_extracted_multiple: [1],
  });
  expect(request.parameters.reference_strength_multiple).toEqual([]);
  await expect(
    client.generate({ ...request, parameters: { reference_strength_multiple: [0.6] } }),
  ).rejects.toThrow('Vibe');
  expect(sent).toHaveLength(1);
});
