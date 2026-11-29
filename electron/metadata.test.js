import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { createStealthImage } from './fixtures/stealthImage.js';
import { afterEach, describe, expect, it } from 'vitest';
import { readNovelAIMetadata } from './metadata.js';

const temporaryDirectories = [];

function chunk(type, content = Buffer.alloc(0)) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuffer, content])));
  return Buffer.concat([length, typeBuffer, content, crc]);
}

async function writeStealthPng(filePath, metadata, { compressed = true, text = {} } = {}) {
  const png = await createStealthImage(metadata, { compressed }).png().toBuffer();
  fs.writeFileSync(
    filePath,
    Buffer.concat([
      png.subarray(0, -12),
      ...Object.entries(text).map(([key, value]) => chunk('tEXt', Buffer.from(`${key}\0${value}`))),
      png.subarray(-12),
    ]),
  );
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

describe('NovelAI WebP metadata', () => {
  it.each([
    ['VP8 + ALPH', false, true],
    ['VP8L', true, false],
  ])('reads alpha stealth from %s', async (_label, lossless, compressed) => {
    const encoding = 'abcd'.repeat(256);
    const image = createStealthImage(
      {
        Source: 'NovelAI Diffusion V4.5',
        Comment: JSON.stringify({
          v4_prompt: {
            caption: {
              base_caption: 'paper diorama',
              char_captions: [{ char_caption: 'cardboard fox', centers: [{ x: 0.2, y: 0.6 }] }],
            },
          },
          v4_negative_prompt: {
            caption: {
              base_caption: 'creases',
              char_captions: [{ char_caption: 'glue stains' }],
            },
          },
          seed: 0,
          steps: 16,
          sampler: 'k_euler',
          scale: 4.5,
          reference_image_multiple: [encoding],
          reference_strength_multiple: [0.4],
          reference_information_extracted_multiple: [0.7],
        }),
      },
      { compressed },
    );
    const bytes = await image.webp({ lossless }).toBuffer();
    expect(bytes.toString('ascii', 12, 16)).toBe(lossless ? 'VP8L' : 'VP8X');
    if (!lossless) expect(bytes.includes(Buffer.from('ALPH'))).toBe(true);
    expect(await readNovelAIMetadata('', bytes)).toMatchObject({
      prompt_raw: 'paper diorama',
      negative_prompt: 'creases',
      model: 'NovelAI Diffusion V4.5',
      seed: '0',
      steps: 16,
      sampler: 'k_euler',
      guidance: 4.5,
      width: 160,
      height: 128,
      prompt_structure_raw: {
        characters: [
          { prompt_raw: 'cardboard fox', undesired_raw: 'glue stains', center: { x: 0.2, y: 0.6 } },
        ],
      },
      embedded_vibes: [{ encoding, strength: 0.4, information_extracted: 0.7 }],
    });
  });

  it.each([1, 0.5])('returns empty metadata for ordinary WebP with opacity %s', async (alpha) => {
    const bytes = await sharp({
      create: { width: 80, height: 60, channels: 4, background: { r: 20, g: 40, b: 60, alpha } },
    })
      .webp()
      .toBuffer();
    expect(await readNovelAIMetadata('', bytes)).toMatchObject({
      width: 80,
      height: 60,
      prompt_raw: '',
      negative_prompt: '',
      seed: '',
      embedded_vibes: [],
    });
  });

  it('returns empty metadata for a truncated WebP header', async () => {
    const bytes = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
    expect(await readNovelAIMetadata('', bytes)).toMatchObject({
      width: 0,
      height: 0,
      prompt_raw: '',
      negative_prompt: '',
      seed: '',
      embedded_vibes: [],
    });
  });
});

describe('NovelAI PNG metadata', () => {
  it('recovers generation fields from a Description JSON text chunk', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'sample.png');
    const description = JSON.stringify({
      prompt: '1girl, 1.3::silver hair ::',
      uc: 'lowres, blurry',
      seed: 42042,
      steps: 28,
      sampler: 'k_euler_ancestral',
      scale: 5.5,
      model: 'nai-diffusion-4-5-full',
      qualityToggle: true,
      ucPreset: 0,
    });
    const png = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk(
        'tEXt',
        Buffer.concat([Buffer.from('Description'), Buffer.from([0]), Buffer.from(description)]),
      ),
      chunk('IEND'),
    ]);
    fs.writeFileSync(filePath, png);

    expect(await readNovelAIMetadata(filePath)).toMatchObject({
      prompt_raw: '1girl, 1.3::silver hair ::',
      negative_prompt: 'lowres, blurry',
      seed: '42042',
      steps: 28,
      sampler: 'k_euler_ancestral',
      guidance: 5.5,
      model: 'nai-diffusion-4-5-full',
      prompt_structure_raw: {
        novelai_auto: {
          model: 'nai-diffusion-4-5-full',
          quality_toggle: true,
          quality_source: 'qualityToggle',
          uc_preset: 0,
          uc_preset_source: 'ucPreset',
        },
      },
    });
  });

  it('recovers V5 automatic prompt hints from official-style metadata', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'v5.png');
    const description = JSON.stringify({
      prompt: '1girl, very aesthetic, masterpiece, no text',
      uc: 'lowres',
      model_name: 'NovelAI Diffusion V5',
      tag_hint_qt: 1,
      tag_hint_uc_preset: 3,
      version: 1,
    });
    const png = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk(
        'tEXt',
        Buffer.concat([Buffer.from('Description'), Buffer.from([0]), Buffer.from(description)]),
      ),
      chunk(
        'tEXt',
        Buffer.concat([
          Buffer.from('Source'),
          Buffer.from([0]),
          Buffer.from('NovelAI Diffusion V5 0ADF9AB7'),
        ]),
      ),
      chunk('IEND'),
    ]);
    fs.writeFileSync(filePath, png);

    expect(await readNovelAIMetadata(filePath)).toMatchObject({
      model: 'NovelAI Diffusion V5 0ADF9AB7',
      prompt_structure_raw: {
        novelai_auto: {
          model: 'NovelAI Diffusion V5 0ADF9AB7',
          quality_toggle: true,
          quality_source: 'tag_hint_qt',
          uc_preset: 3,
          uc_preset_source: 'tag_hint_uc_preset',
          params_version: 1,
        },
      },
    });
  });

  it('reads the generated image dimensions from the PNG IHDR chunk', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'dimensions.png');
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1024, 0);
    ihdr.writeUInt32BE(1536, 4);
    const png = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', ihdr),
      chunk('IEND'),
    ]);
    fs.writeFileSync(filePath, png);

    expect(await readNovelAIMetadata(filePath)).toMatchObject({ width: 1024, height: 1536 });
  });

  it.each([
    ['compressed', true],
    ['uncompressed', false],
  ])(
    'recovers generation fields from %s alpha-channel stealth metadata',
    async (_label, compressed) => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
      temporaryDirectories.push(directory);
      const filePath = path.join(directory, 'stealth.png');
      await writeStealthPng(
        filePath,
        {
          Description: '2girls, outdoors',
          Software: 'NovelAI',
          Source: 'NovelAI Diffusion V4.5',
          Comment: JSON.stringify({
            prompt: '2girls, outdoors',
            uc: 'lowres, blurry',
            seed: 1127158183,
            steps: 28,
            sampler: 'k_euler_ancestral',
            scale: 6,
          }),
        },
        { compressed },
      );

      expect(await readNovelAIMetadata(filePath)).toMatchObject({
        prompt_raw: '2girls, outdoors',
        negative_prompt: 'lowres, blurry',
        seed: '1127158183',
        steps: 28,
        sampler: 'k_euler_ancestral',
        guidance: 6,
        model: 'NovelAI Diffusion V4.5',
        width: 160,
        height: 128,
      });
    },
  );

  it.each([
    ['object', '{"editor":"test editor"}'],
    ['array', '["test editor"]'],
    ['empty object', '{}'],
  ])('recovers stealth metadata alongside an unrelated JSON %s', async (_label, editorData) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'editor-metadata.png');
    await writeStealthPng(
      filePath,
      {
        Source: 'NovelAI Diffusion V4.5',
        Comment: JSON.stringify({ prompt: '1girl, outdoors', uc: 'lowres', seed: 123, steps: 28 }),
      },
      { text: { EditorData: editorData } },
    );

    const metadata = await readNovelAIMetadata(filePath);
    expect(metadata).toMatchObject({
      prompt_raw: '1girl, outdoors',
      negative_prompt: 'lowres',
      seed: '123',
      steps: 28,
      model: 'NovelAI Diffusion V4.5',
    });
    expect(JSON.parse(metadata.extra_json).pngText.EditorData).toBe(editorData);
  });

  it.each([
    ['empty legacy prompt', { prompt: '' }, ''],
    ['empty V4 prompt', { v4_prompt: { caption: { base_caption: '' } } }, ''],
    ['zero seed', { seed: 0 }, '0'],
  ])(
    'keeps a standard %s authoritative over stale stealth metadata',
    async (_label, standard, seed) => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
      temporaryDirectories.push(directory);
      const filePath = path.join(directory, 'standard-and-stealth.png');
      await writeStealthPng(
        filePath,
        { Comment: JSON.stringify({ prompt: 'old prompt', uc: 'old negative', seed: 123 }) },
        { text: { Parameters: JSON.stringify(standard) } },
      );

      expect(await readNovelAIMetadata(filePath)).toMatchObject({
        prompt_raw: '',
        negative_prompt: '',
        seed,
      });
    },
  );

  it('separates V4 base and character prompts with undesired content and positions', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'v4.png');
    const description = JSON.stringify({
      prompt: 'legacy prompt',
      uc: 'legacy undesired',
      v4_prompt: {
        use_coords: true,
        use_order: true,
        caption: {
          base_caption: '2girls, outdoors',
          char_captions: [
            { char_caption: 'girl, red hair', centers: [{ x: 0.3, y: 0.5 }] },
            { char_caption: 'girl, blue hair', centers: [{ x: 0.7, y: 0.5 }] },
          ],
        },
      },
      v4_negative_prompt: {
        caption: {
          base_caption: 'lowres, blurry',
          char_captions: [
            { char_caption: 'blue hair', centers: [{ x: 0.3, y: 0.5 }] },
            { char_caption: 'red hair', centers: [{ x: 0.7, y: 0.5 }] },
          ],
        },
      },
    });
    const png = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk(
        'tEXt',
        Buffer.concat([Buffer.from('Description'), Buffer.from([0]), Buffer.from(description)]),
      ),
      chunk('IEND'),
    ]);
    fs.writeFileSync(filePath, png);

    const metadata = await readNovelAIMetadata(filePath);
    expect(metadata.prompt_raw).toBe('2girls, outdoors');
    expect(metadata.negative_prompt).toBe('lowres, blurry');
    expect(metadata.prompt_structure_raw).toMatchObject({
      use_coords: true,
      use_order: true,
      characters: [
        { prompt_raw: 'girl, red hair', undesired_raw: 'blue hair', center: { x: 0.3, y: 0.5 } },
        { prompt_raw: 'girl, blue hair', undesired_raw: 'red hair', center: { x: 0.7, y: 0.5 } },
      ],
    });
  });

  it('extracts encoded Vibes from NovelAI PNG metadata', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'vibes.png');
    const description = JSON.stringify({
      reference_image_multiple: ['a'.repeat(1000)],
      reference_strength_multiple: [0.4],
      reference_information_extracted_multiple: [],
    });
    const png = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk(
        'tEXt',
        Buffer.concat([Buffer.from('Description'), Buffer.from([0]), Buffer.from(description)]),
      ),
      chunk(
        'tEXt',
        Buffer.concat([
          Buffer.from('Source'),
          Buffer.from([0]),
          Buffer.from('NovelAI Diffusion V4.5'),
        ]),
      ),
      chunk('IEND'),
    ]);
    fs.writeFileSync(filePath, png);

    const metadata = await readNovelAIMetadata(filePath);
    expect(metadata.embedded_vibes).toEqual([
      expect.objectContaining({
        strength: 0.4,
        information_extracted: null,
        model: 'nai-diffusion-4-5-full',
      }),
    ]);
  });

  it('recognizes NativeInfillingRequest images without discarding their generation fields', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-metadata-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'inpainting.png');
    const description = JSON.stringify({
      prompt: '1girl, white background',
      uc: 'lowres',
      seed: 1658537204,
      steps: 23,
      request_type: 'NativeInfillingRequest',
      img2img: null,
    });
    const png = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk(
        'tEXt',
        Buffer.concat([Buffer.from('Description'), Buffer.from([0]), Buffer.from(description)]),
      ),
      chunk('IEND'),
    ]);
    fs.writeFileSync(filePath, png);

    expect(await readNovelAIMetadata(filePath)).toMatchObject({
      generation_mode: 'inpainting',
      prompt_raw: '1girl, white background',
      seed: '1658537204',
      steps: 23,
    });
  });
});
