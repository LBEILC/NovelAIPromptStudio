import http from 'node:http';
import { estimateImageOperation, maxEnhanceResultSize } from '../imageOperations.js';
import { estimateGeneration } from '../generation.js';
import { estimateDirector } from '../director.js';
import sharp from 'sharp';
import yazl from 'yazl';
import { fixtureServerClose } from './httpLifecycle.js';
import { RELAY_PRESETS } from '../../src/shared/relayPresets.ts';

export function relayFixtureUrl(input, origin) {
  const url = new URL(input);
  if (
    url.hostname !== 'second.relay.test' &&
    !RELAY_PRESETS.some((preset) => new URL(preset.address).origin === url.origin)
  )
    return input;
  const route = url.pathname.startsWith('/api/')
    ? url.pathname
    : url.pathname.endsWith('/models')
      ? '/v1/models'
      : `/ai/${url.pathname.split('/').at(-1)}`;
  return `${origin}${route}`;
}
function pngText(value) {
  const content = Buffer.from('Comment\0' + JSON.stringify(value)),
    bytes = Buffer.concat([Buffer.from('tEXt'), content]);
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4),
    checksum = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, bytes, checksum]);
}

// Local-only acceptance service. No production URL or credential is used here.
export async function startFakeNovelAI() {
  const heldWaiters = new Set();
  const state = {
    requests: [],
    requestKeys: [],
    logs: [],
    logKeys: [],
    encodes: [],
    active: 0,
    maxActive: 0,
    failNext: 0,
    failAt: 0,
    delay: 20,
    balance: 10000,
    tier: 3,
    usage: 12,
    isNegative: false,
    images: [],
    holdAt: 0,
    resume: null,
  };
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#8899aa' } })
    .png()
    .toBuffer();
  const server = http.createServer(async (req, res) => {
    if (req.url === '/api/status') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: { quota_per_unit: 500000 } }));
      return;
    }
    if (
      !['Bearer acceptance-token', 'Bearer acceptance-token-second'].includes(
        req.headers.authorization,
      )
    ) {
      res.writeHead(401).end('{}');
      return;
    }
    if (req.url === '/api/usage/token/' || req.url === '/api/log/token') {
      const logs = state.logs.filter(
        (_, index) => state.logKeys[index] === req.headers.authorization,
      );
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data:
            req.url === '/api/log/token'
              ? logs
              : {
                  total_used: logs.reduce((n, r) => n + r.quota, 0),
                  total_available: 50000000,
                  unlimited_quota: false,
                },
        }),
      );
      return;
    }
    if (req.url === '/v1/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: [
            { id: 'nai-diffusion-5-full' },
            { id: 'nai-diffusion-4-5-full' },
            { id: 'nai-diffusion-5-full-inpainting' },
          ],
        }),
      );
      return;
    }
    if (req.url === '/user/subscription') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          active: state.tier > 0,
          tier: state.tier,
          trainingStepsLeft: { fixedTrainingStepsLeft: state.balance, purchasedTrainingSteps: 0 },
          usage: { percent: state.usage, isNegative: state.isNegative, timeUntilNextPercent: 60 },
        }),
      );
      return;
    }
    if (req.url === '/ai/encode-vibe') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      state.encodes.push(body);
      state.balance -= 2;
      res.writeHead(201, { 'Content-Type': 'application/binary' });
      res.end(Buffer.from(JSON.stringify(body)));
      return;
    }
    if (
      ![
        '/ai/generate-image',
        '/ai/generate-image-stream',
        '/ai/upscale',
        '/ai/augment-image',
      ].includes(req.url)
    ) {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    state.requests.push(body);
    state.requestKeys.push(req.headers.authorization);
    // 和真实服务一样校验 Vibe 的三个数组一样长（用户 10-21 实测被拒）
    const vibeLengths = [
      'reference_image_multiple',
      'reference_strength_multiple',
      'reference_information_extracted_multiple',
    ].map((key) => body.parameters?.[key]?.length || 0);
    if (vibeLengths.some((n) => n !== vibeLengths[0])) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          statusCode: 400,
          message:
            'Validation error: error validating request: reference_information_extracted_multiple and reference_image_multiple must be the same length',
        }),
      );
      return;
    }
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    await new Promise((r) => setTimeout(r, state.delay));
    state.active--;
    if (state.failNext || state.requests.length === state.failAt) {
      const code = state.failNext || 500;
      state.failNext = 0;
      res.writeHead(code).end('{}');
      return;
    }
    const requestId = `fixture-${state.requests.length}`;
    res.setHeader('X-Oneapi-Request-Id', requestId);
    state.logs.push({
      request_id: requestId,
      quota: 400000,
      model_name: body.model,
      created_at: Math.floor(Date.now() / 1000),
    });
    state.logKeys.push(req.headers.authorization);
    if (req.url === '/ai/augment-image') {
      const zip = new yazl.ZipFile();
      const count = body.req_type === 'bg-removal' ? 3 : 1;
      for (let index = 0; index < (state.directorImages ?? count); index++) {
        const pixels = await sharp({
          create: {
            width: body.width,
            height: body.height,
            channels: 4,
            background: {
              r: 80 + index * 40,
              g: 100,
              b: state.requests.length % 255,
              alpha: count === 3 ? 0.5 : 1,
            },
          },
        })
          .png()
          .toBuffer();
        const text = pngText({
          req_type: body.req_type,
          ...(body.prompt !== undefined ? { prompt: body.prompt, defry: body.defry } : {}),
        });
        zip.addBuffer(
          Buffer.concat([pixels.subarray(0, -12), text, pixels.subarray(-12)]),
          `image_${index}.png`,
        );
      }
      state.balance -= estimateDirector(body, { active: state.tier > 0, tier: state.tier }).anlas;
      zip.end();
      res.setHeader('Content-Type', 'binary/octet-stream');
      zip.outputStream.pipe(res);
      return;
    }
    if (req.url === '/ai/upscale') {
      const source = Buffer.from(body.image, 'base64');
      const { width, height } = await sharp(source).metadata();
      const pixels = await sharp(source)
        .resize(width * 2, height * 2)
        .png()
        .toBuffer();
      const texts = [];
      for (let offset = 8; offset + 12 <= source.length; ) {
        const length = source.readUInt32BE(offset),
          type = source.toString('ascii', offset + 4, offset + 8);
        if (['tEXt', 'iTXt', 'zTXt'].includes(type))
          texts.push(source.subarray(offset, offset + length + 12));
        offset += length + 12;
      }
      const image = Buffer.concat([pixels.subarray(0, -12), ...texts, pixels.subarray(-12)]);
      state.balance -= 1;
      const zip = new yazl.ZipFile();
      zip.addBuffer(image, 'image_0.png');
      zip.end();
      res.setHeader('Content-Type', 'application/zip');
      zip.outputStream.pipe(res);
      return;
    }
    const size = body.parameters.upscaled_enhance
      ? maxEnhanceResultSize(body.parameters.width, body.parameters.height)
      : body.parameters;
    // Different seeds yield distinct bytes, preserving importer duplicate behavior.
    const pixels = await sharp(
      body.action === 'infill'
        ? { create: { width: size.width, height: size.height, channels: 4, background: '#ee5533' } }
        : state.images[(state.requests.length - 1) % state.images.length] || png,
    )
      .resize(size.width, size.height)
      .png()
      .toBuffer();
    const text = pngText({
      ...Object.fromEntries(
        Object.entries(body.parameters).filter(([key]) => !['image', 'mask'].includes(key)),
      ),
      request_type: body.action === 'img2img' ? 'Img2ImgRequest' : 'PromptGenerateRequest',
      model: body.model,
      uc: body.parameters.negative_prompt,
    });
    const image = Buffer.concat([
      pixels.subarray(0, pixels.length - 12),
      text,
      pixels.subarray(pixels.length - 12),
    ]);
    const subscription = {
      active: state.tier > 0,
      tier: state.tier,
      usage: { isNegative: state.isNegative },
    };
    const estimate = body.parameters.upscaled_enhance ? estimateImageOperation : estimateGeneration;
    state.balance -= estimate(body, subscription).anlas;
    if (req.url.endsWith('-stream')) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.write(`event: intermediate\ndata: ${JSON.stringify({ step_ix: 14, samp_ix: 0 })}\n\n`);
      if (state.requests.length === state.holdAt) {
        await new Promise((resolve) => {
          state.resume = resolve;
          for (const notify of heldWaiters) notify();
          heldWaiters.clear();
        });
        state.resume = null;
      }
      res.end(
        `event: final\ndata: ${JSON.stringify({ image: image.toString('base64'), samp_ix: 0 })}\n\n`,
      );
      return;
    }
    const zip = new yazl.ZipFile();
    zip.addBuffer(image, 'image_0.png');
    zip.end();
    res.setHeader('Content-Type', 'application/zip');
    zip.outputStream.pipe(res);
  });
  const closeServer = fixtureServerClose(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    // Tests wait for the exact suspended-request boundary instead of polling
    // against a short assertion timeout on busy Windows CI runners.
    waitForHold: () =>
      state.resume ? Promise.resolve() : new Promise((resolve) => heldWaiters.add(resolve)),
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      state.resume?.();
      return closeServer();
    },
  };
}
