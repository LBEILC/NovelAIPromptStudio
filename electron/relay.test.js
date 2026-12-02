import { describe, it, expect } from 'vitest';
import { normalizeRelayUrl, checkRelayRequest, relayModelCatalog } from './relay.js';
import { createNovelAIClient, buildGenerationRequest } from './generation.js';
import { startFakeNovelAI } from './fixtures/novelAIService.js';
import { resolveRelayEndpoints } from '../src/shared/relay.ts';
import yazl from 'yazl';
import { RELAY_PRESETS } from '../src/shared/relayPresets.ts';

const full = 'nai-diffusion-5-full';
const curated = 'nai-diffusion-5-curated';
const png = Buffer.from('89504e470d0a1a0a', 'hex');

it('matches only complete NovelAI IDs with recognized suffixes', () => {
  const ids = [
    'novelai/NAI-DIFFUSION-5-FULL【2K】(Euler Ancestral)',
    curated + '-k_dpmpp_2m_sde',
    full + '-medium【4K】',
    full + '-inpainting-DPM++ 2M',
  ];
  const other = [
    'gpt-4',
    'gpt/' + full,
    'claude-' + full,
    full + '-Flux',
    full + '-SDXL【2K】',
    full + 'er',
    full + '-inpainting-unknown',
  ];
  const models = [full, curated, full + '-medium', full + '-inpainting'];
  expect(relayModelCatalog([...ids, ...other])).toEqual({
    models,
    other,
    aliases: Object.fromEntries(models.map((model, i) => [model, ids[i]])),
  });
});

it.each([
  [[full + '-Euler', full, full + '-default'], full],
  [[full + '【2K】', full + '【4K】'], full + '【2K】'],
  [[full + '-k_euler', full + '-k_euler_ancestral', full + '【2K】'], full + '-k_euler_ancestral'],
  [[full + '-Euler', full + '(Euler)'], full + '(Euler)'],
])('chooses the same remote ID independently of list order', (ids, expected) => {
  for (const order of [ids, [...ids].reverse()]) {
    const result = relayModelCatalog(order);
    expect(result.models).toEqual([full]);
    expect(result.other).toEqual([]);
    expect(result.aliases[full] ?? full).toBe(expected);
  }
});

it('discovers a bare /models endpoint and sends the advertised IDs for each operation', async () => {
  const remote = [full, full + '-medium', full + '-inpainting', curated].map((m) => m + '【2K】');
  const sent = [];
  const client = createNovelAIClient({
    connection: 'relay',
    baseUrl: 'https://example.com/ai/generate-image',
    token: () => 'synthetic-key',
    fetchImpl: async (url, options) => {
      if (url.pathname === '/v1/models') return new Response(null, { status: 404 });
      if (url.pathname === '/models') return Response.json({ data: remote.map((id) => ({ id })) });
      sent.push(JSON.parse(options.body));
      return new Response(png);
    },
  });
  await client.models();
  const raw = { width: 64, height: 64, steps: 14, scale: 5, sampler: 'k_euler_ancestral' };
  const request = buildGenerationRequest(raw, full);
  await client.generate(request);
  await client.generate(buildGenerationRequest(raw, full + '-medium'));
  const infill = {
    image: 'source',
    mask: 'mask',
    image_format: 'png',
    add_original_image: false,
    img2img: { strength: 0.5, color_correct: true },
  };
  await client.generate({
    ...request,
    action: 'infill',
    model: full + '-inpainting',
    parameters: { ...request.parameters, ...infill },
  });
  await client.upscale({ image: 'source' });
  expect(sent.map(({ model }) => model)).toEqual(remote);
  expect(sent[2].parameters).toMatchObject(infill);
  expect(request.model).toBe(full);
});

it('sends only generation wire fields accepted by a strict relay', async () => {
  const keys = new Set([
    'width',
    'height',
    'steps',
    'scale',
    'sampler',
    'noise_schedule',
    'v4_prompt',
    'v4_negative_prompt',
    'seed',
    'n_samples',
    'params_version',
    'negative_prompt',
    'prefer_brownian',
    'deliberate_euler_ancestral_bug',
    'dynamic_thresholding',
  ]);
  let sent;
  const client = createNovelAIClient({
    connection: 'relay',
    baseUrl: 'https://example.com/ai/generate-image',
    token: () => 'synthetic-key',
    fetchImpl: async (_url, options) => {
      sent = JSON.parse(options.body);
      return Object.keys(sent.parameters).some((key) => !keys.has(key)) ||
        Object.keys(sent).some((key) => !['action', 'model', 'input', 'parameters'].includes(key))
        ? Response.json({ error: 'unexpected field' }, { status: 422 })
        : new Response(png);
    },
  });
  const request = buildGenerationRequest(
    {
      prompt: 'synthetic landscape',
      width: 64,
      height: 64,
      steps: 23,
      scale: 5,
      sampler: 'k_euler_ancestral',
    },
    full,
    { seed: 0 },
  );
  request.pendingEncodes = 0;
  Object.assign(request.parameters, {
    model_hash: 'internal',
    image: 'unused',
    mask: 'unused',
    stream: 'sse',
    director_reference_images: [],
    straight_alpha: null,
    legacy_v3_extend: undefined,
  });
  await expect(client.generate(request)).resolves.toEqual(png);
  expect(sent.input).toBe(request.input);
  expect(sent.parameters).toMatchObject({
    seed: 0,
    dynamic_thresholding: false,
    v4_prompt: request.parameters.v4_prompt,
  });
  expect(sent.parameters).not.toHaveProperty('prompt');
});

it.each(['nai-diffusion-4-full', 'nai-diffusion-4-5-full', full])(
  'retains active advanced parameters for %s',
  async (model) => {
    const request = buildGenerationRequest(
      {
        width: 64,
        height: 64,
        steps: 23,
        scale: 5,
        sampler: 'k_euler',
        v4_prompt: {
          caption: {
            base_caption: 'scene',
            char_captions: [{ char_caption: 'character', centers: [{ x: 0, y: 1 }] }],
          },
          use_coords: true,
        },
        tag_hint_qt: 0,
        tag_hint_uc_preset: 0,
      },
      model,
    );
    if (model === full) {
      request.action = 'img2img';
      Object.assign(request.parameters, {
        image: 'source',
        strength: 0.5,
        noise: 0,
        extra_noise_seed: 0,
        color_correct: false,
        straight_alpha: true,
        tag_hint_transparent_background: true,
        director_reference_images: ['reference'],
        director_reference_descriptions: [request.parameters.v4_prompt],
        director_reference_strength_values: [1],
        director_reference_secondary_strength_values: [0],
        director_reference_information_extracted: [1],
      });
    } else
      Object.assign(request.parameters, {
        reference_image_multiple: ['encoded'],
        reference_strength_multiple: [0],
        reference_information_extracted_multiple: [1],
      });
    for (const connection of ['relay', 'official']) {
      let sent;
      const client = createNovelAIClient({
        connection,
        baseUrl: connection === 'relay' ? 'https://example.com' : 'https://image.novelai.net',
        relayAliases: { [model]: model + '-Euler' },
        token: () => 'synthetic-key',
        fetchImpl: async (_url, options) => {
          sent = JSON.parse(options.body);
          return new Response(png);
        },
      });
      await client.generate(request);
      const expected = { ...request.parameters, stream: 'sse' };
      if (connection === 'relay') delete expected.prompt;
      expect(sent).toEqual({
        ...request,
        model: connection === 'relay' ? model + '-Euler' : model,
        parameters: expected,
      });
    }
  },
);

it('keeps TaleAPI ordinary generation and official request objects unchanged', async () => {
  const request = buildGenerationRequest(
    { width: 832, height: 1216, steps: 28, scale: 5, sampler: 'k_euler_ancestral' },
    'nai-diffusion-5-full',
  );
  const original = structuredClone(request);
  let sent;
  const client = createNovelAIClient({
    connection: 'relay',
    baseUrl: RELAY_PRESETS[0].address,
    token: () => 'synthetic-key',
    fetchImpl: async (_url, options) => {
      sent = JSON.parse(options.body);
      return new Response(Buffer.from('89504e470d0a1a0a', 'hex'));
    },
  });
  await client.generate(request);
  expect(sent.model).toBe(request.model);
  expect(request).toEqual(original);
});

it('checks TaleAPI infill against base models without broadening other relay rules', () => {
  const request = { action: 'infill', model: 'nai-diffusion-4-curated-inpainting' };
  for (const baseUrl of [
    RELAY_PRESETS[0].address,
    RELAY_PRESETS[1].address,
    'https://example.com',
  ]) {
    const settings = {
      connection: 'relay',
      relay: { baseUrl, models: ['nai-diffusion-4-curated-preview'] },
    };
    if (baseUrl === RELAY_PRESETS[0].address) {
      expect(() => checkRelayRequest(settings, request)).not.toThrow();
      expect(() => checkRelayRequest(settings, request, 1)).toThrow('新的 Vibe');
    } else expect(() => checkRelayRequest(settings, request)).toThrow('中转站不提供此模型');
    settings.relay.models = [];
    expect(() => checkRelayRequest(settings, request)).toThrow('中转站不提供此模型');
    settings.connection = 'official';
    expect(() => checkRelayRequest(settings, request)).not.toThrow();
  }
});

describe('relay boundary', () => {
  const request = () =>
    buildGenerationRequest(
      { width: 832, height: 1216, steps: 28, scale: 5, sampler: 'k_euler_ancestral' },
      'nai-diffusion-5-full',
    );
  it.each([
    ['', '', '', true],
    ['/v1/', '', '', true],
    ['/novelai', '/novelai', '/novelai', true],
    ['/v1/ai/generate-image', '/v1/ai/generate-image', '/v1', false],
    ['/v1/ai/generate-image-stream/', '/v1/ai/generate-image-stream', '/v1', true],
  ])('resolves complete endpoints for %s', (input, address, prefix, stream) => {
    const origin = 'https://example.com';
    expect(resolveRelayEndpoints(origin + input)).toEqual({
      address: origin + address,
      generate:
        origin + (address.includes('/ai/') ? address : address + '/ai/generate-image-stream'),
      stream,
      upscale: origin + prefix + '/ai/upscale',
      encodeVibe: origin + prefix + '/ai/encode-vibe',
      models: [
        ...new Set([
          ...(prefix === '/v1'
            ? [origin + '/v1/models', origin + '/v1/v1/models']
            : [origin + prefix + '/v1/models']),
          origin + prefix + '/models',
          origin + '/v1/models',
        ]),
      ],
    });
  });
  it.each([false, true])('sends complete generation endpoints (stream=%s)', async (stream) => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const zip = new yazl.ZipFile();
    zip.addBuffer(png, 'synthetic.png');
    zip.end();
    const chunks = [];
    for await (const chunk of zip.outputStream) chunks.push(chunk);
    const calls = [];
    const baseUrl = 'https://example.com/v1/ai/generate-image' + (stream ? '-stream' : '');
    const client = createNovelAIClient({
      connection: 'relay',
      baseUrl,
      token: () => 'synthetic-key',
      fetchImpl: async (url, options) => {
        calls.push({ url: url.href, ...options });
        return options.method === 'GET'
          ? Response.json({ data: [] })
          : new Response(Buffer.concat(chunks));
      },
    });
    const input = request();
    input.parameters.stream = 'sse';
    expect(await client.generate(input)).toEqual(png);
    expect(calls[0].url).toBe(baseUrl);
    expect(calls[0].method).toBe('POST');
    const parameters = JSON.parse(calls[0].body).parameters;
    if (stream) expect(parameters.stream).toBe('sse');
    else expect(parameters).not.toHaveProperty('stream');
    await client.models();
    expect(calls[1].url).toBe('https://example.com/v1/models');
    await client.upscale({ image: 'synthetic-image' });
    await client.encodeVibe({});
    expect(calls.slice(2).map((call) => call.url)).toEqual([
      'https://example.com/v1/ai/upscale',
      'https://example.com/v1/ai/encode-vibe',
    ]);
  });
  it.each([404, 403])('tries the next model endpoint after %s', async (status) => {
    const urls = [];
    let unavailable = false;
    const client = createNovelAIClient({
      connection: 'relay',
      baseUrl: 'https://example.com/v1/ai/generate-image',
      token: () => 'synthetic-key',
      fetchImpl: async (url) => {
        urls.push(url.href);
        return unavailable || urls.length === 1
          ? Response.json({ error: 'model does not exist' }, { status })
          : Response.json({ data: [{ id: 'nai-diffusion-5-full' }] });
      },
    });
    expect((await client.models()).models).toEqual(['nai-diffusion-5-full']);
    expect(urls).toEqual(['https://example.com/v1/models', 'https://example.com/v1/v1/models']);
    unavailable = true;
    expect(await client.models()).toBeNull();
    expect(urls.length).toBe(4);
  });
  it('removes the extra space from relay request errors', async () => {
    const client = createNovelAIClient({
      connection: 'relay',
      baseUrl: 'https://example.com',
      token: () => 'synthetic-key',
      fetchImpl: async () => Response.json({ error: 'Invalid URL' }, { status: 400 }),
    });
    await expect(client.generate(request())).rejects.toThrow('中转站拒绝了此次请求：Invalid URL');
  });
  it.each([
    ['/novelai', '/novelai'],
    ['/novelai/', '/novelai'],
    ['/novelai/v1/', '/novelai'],
    ['/v1', ''],
    ['/a/b', '/a/b'],
    ['/path', '/path'],
    ['/a///v1///', '/a'],
    ['/a/v1/v1/', '/a/v1'],
  ])('normalizes path %s', (path, expected) => {
    expect(normalizeRelayUrl(`https://example.com${path}`)).toBe(`https://example.com${expected}`);
  });
  it.each(['https://example.com', 'https://example.com/', 'https://example.com/v1/'])(
    'normalizes %s',
    (url) => expect(normalizeRelayUrl(url)).toBe('https://example.com'),
  );
  it.each([
    'http://example.com',
    'https://user:pass@example.com',
    'https://user@example.com',
    'invalid url',
    'https://example.com/?',
    'https://example.com/#',
    'https://example.com?q=1',
    'https://example.com/#x',
  ])('rejects %s', (url) =>
    expect(() => normalizeRelayUrl(url)).toThrow(
      '中转站地址无效：须以 https:// 开头，且不可包含 ? 或 #',
    ),
  );
  it.each([
    ['relay', 'https://example.com/novelai/v1/', 'https://example.com/novelai'],
    ['relay', 'https://example.com', 'https://example.com'],
    ['official', 'https://image.novelai.net', 'https://image.novelai.net'],
    ['official', 'http://127.0.0.1:123', 'http://127.0.0.1:123'],
  ])('preserves endpoint URLs for %s %s', async (connection, baseUrl, base) => {
    const urls = [];
    const client = createNovelAIClient({
      connection,
      baseUrl,
      token: () => 'synthetic-key',
      fetchImpl: async (url) => {
        urls.push(url.href);
        return new Response('{}');
      },
    });
    await client.models();
    await expect(client.generate(request())).rejects.toThrow();
    await expect(client.upscale({ image: 'synthetic-image' })).rejects.toThrow();
    await client.encodeVibe({});
    expect(urls).toEqual([
      ...resolveRelayEndpoints(baseUrl).models.filter(() => connection === 'relay'),
      ...(connection === 'official' ? [base + '/v1/models'] : []),
      ...['/ai/generate-image-stream', '/ai/upscale', '/ai/encode-vibe'].map(
        (endpoint) => base + endpoint,
      ),
    ]);
  });
  it.each(['generate', 'upscale'])(
    '%s explains non-image responses without changing error metadata',
    async (method) => {
      const secret = 'synthetic-relay-secret';
      const run = (connection, body) =>
        createNovelAIClient({
          connection,
          baseUrl:
            connection === 'relay' ? 'https://example.com/novelai' : 'https://image.novelai.net',
          token: () => secret,
          fetchImpl: async () =>
            new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        })[method](method === 'generate' ? request() : { image: 'synthetic-image' });
      await expect(run('relay', '{"error":"File not found"}')).rejects.toThrow(
        '中转站未返回图片：File not found，请检查中转站地址是否完整',
      );
      const error = await run('relay', JSON.stringify({ error: `wrong ${secret}` })).catch(
        (error) => error,
      );
      expect(error.constructor).toBe(Error);
      expect(error.message).toBe('中转站未返回图片：wrong [redacted]，请检查中转站地址是否完整');
      expect(Object.keys(error)).toEqual([]);
      await expect(run('relay', '<html>missing</html>')).rejects.toThrow(
        '中转站返回的内容无法识别（HTTP 200，application/json，开头 3c 68 74 6d 6c 3e 6d 69 73 73 69 6e 67 3c 2f 68）',
      );
      await expect(run('official', '{"error":"File not found"}')).rejects.toThrow(
        'NovelAI 未返回图片：File not found',
      );
      await expect(run('official', '{}')).rejects.toThrow('生成结果不是有效的 ZIP');
      await expect(run('relay', 'PKbroken')).rejects.toThrow(
        '中转站返回的内容无法识别（HTTP 200，application/json，开头 50 4b 62 72 6f 6b 65 6e）',
      );
    },
  );
  it.each(['localhost', '127.0.0.1', '[::1]'])('allows local HTTP %s', (host) =>
    expect(normalizeRelayUrl(`http://${host}:123/v1`)).toBe(`http://${host}:123`),
  );
  it('maps models from a local service and preserves unknown IDs', async () => {
    const server = await startFakeNovelAI();
    try {
      const client = createNovelAIClient({
        connection: 'relay',
        baseUrl: server.url,
        token: () => 'acceptance-token',
      });
      expect(await client.models()).toEqual({
        models: [
          'nai-diffusion-5-full',
          'nai-diffusion-4-5-full',
          'nai-diffusion-5-full-inpainting',
        ],
        other: [],
      });
    } finally {
      await server.close();
    }
  });
  it('blocks unavailable models and new Vibe encodes, allowing cached encodes', () => {
    const settings = { connection: 'relay', relay: { models: ['nai-diffusion-5-full'] } };
    expect(() => checkRelayRequest(settings, { model: 'nai-diffusion-4-full' })).toThrow(
      '中转站不提供此模型',
    );
    expect(() => checkRelayRequest(settings, { model: 'nai-diffusion-5-full' }, 1)).toThrow(
      '新的 Vibe',
    );
    expect(() =>
      checkRelayRequest(settings, { model: 'nai-diffusion-5-full-medium' }, 0),
    ).not.toThrow();
  });
  it('redacts keys and maps model errors; unavailable model listing is optional', async () => {
    const secret = 'synthetic-relay-secret';
    const client = (status, body) =>
      createNovelAIClient({
        connection: 'relay',
        baseUrl: 'https://example.com',
        token: () => secret,
        fetchImpl: async () => new Response(body, { status }),
      });
    await expect(
      client(
        403,
        JSON.stringify({ error: { message: `The requested model does not exist ${secret}` } }),
      ).generate(
        buildGenerationRequest(
          { width: 832, height: 1216, steps: 28, scale: 5, sampler: 'k_euler_ancestral' },
          'nai-diffusion-5-full',
        ),
      ),
    ).rejects.toThrow('中转站不提供此模型');
    for (const status of [401, 403]) {
      await expect(
        client(status, JSON.stringify({ error: { message: `wrong ${secret}` } })).models(),
      ).rejects.toThrow('wrong [redacted]');
    }
    expect(await client(404, '').models()).toBeNull();
    expect(await client(200, '<html>').models()).toBeNull();
  });
});

it('falls back from an unreadable model list to the origin', async () => {
  const urls = [];
  const client = createNovelAIClient({
    connection: 'relay',
    baseUrl: 'https://example.com/novelai',
    token: () => 'synthetic-key',
    fetchImpl: async (url) => {
      urls.push(url.href);
      return url.pathname !== '/v1/models'
        ? Response.json({ error: 'File not found' })
        : Response.json({ data: [{ id: 'nai-diffusion-5-full' }] });
    },
  });
  expect(await client.models()).toEqual({ models: ['nai-diffusion-5-full'], other: [] });
  expect(urls).toEqual([
    'https://example.com/novelai/v1/models',
    'https://example.com/novelai/models',
    'https://example.com/v1/models',
  ]);
});
