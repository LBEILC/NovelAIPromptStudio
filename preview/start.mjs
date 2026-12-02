import http from 'node:http';
import fs from 'node:fs';
import { blurredMedia } from '../electron/blurMedia.js';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { bundledMiSans } from '../scripts/font-vite.mjs';
import { startServices } from './services.mjs';
import { maintenanceScenario } from './maintenance.mjs';
import { createSession } from './session.mjs';
import { resetPreviewUpdate } from './handlers.mjs';

const root = path.resolve(import.meta.dirname, '..');
const imageDir = path.join(root, 'demo/images/final');
const images = fs
  .readdirSync(imageDir)
  .filter((f) => f.endsWith('.png'))
  .sort()
  .map((f) => path.join(imageDir, f));
const clients = new Set(),
  pending = new Set();
const track = (promise) => {
  pending.add(promise);
  promise.finally(() => pending.delete(promise)).catch(() => {});
  return promise;
};
const emit = (event) => {
  if (resetting && !event.type.startsWith('preview-reset')) return;
  for (const response of clients) response.write(`data: ${JSON.stringify(event)}\n\n`);
};
let session,
  vite,
  backend,
  services,
  shuttingDown = false,
  resetting = false;
const json = (res, data, status = 200) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
};
const body = async (req) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 128 * 1024 * 1024) throw Error('文件超过128MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};
function validatePaths(value, key = '') {
  if (
    typeof value === 'string' &&
    (['path', 'filePath', 'image_path', 'thumbnail_path', 'previewPath'].includes(key) ||
      key === 'paths')
  ) {
    if (value) session.allowedPath(value);
  } else if (Array.isArray(value)) value.forEach((v) => validatePaths(v, key));
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) validatePaths(v, k);
}
// 外框上的"导入 · 压缩包"：临时打一个不压缩的 ZIP
function previewZip() {
  // 60 张：前 3 张原样（图片库里已有），其余末尾多几个字节（算新图）
  const entries = Array.from({ length: 60 }, (_, i) => {
    const file = images[i % images.length];
    let data = fs.readFileSync(file);
    if (i >= 3) data = Buffer.concat([data, Buffer.from(`preview-${Date.now()}-${i}`)]);
    return { name: `雨天合集/${String(i + 1).padStart(2, '0')}-${path.basename(file)}`, data };
  });
  const local = [],
    central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8'),
      crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    local.push(head, nameBuf, data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dirSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dirSize, 12);
  end.writeUInt32LE(offset, 16);
  const out = path.join(session.directory, `雨天合集-${Date.now()}.zip`);
  fs.writeFileSync(out, Buffer.concat([...local, ...central, end]));
  return out;
}
async function scenario({ action, value }) {
  if (action === 'library-health') {
    maintenanceScenario.value = String(value);
    return {};
  }
  if (action === 'library-notice') {
    // 启动时跳过了读不出来的记录、工作台只读或用量无法确认（#23）：真实来源见 src/lib/libraryHealth.ts
    emit({ type: 'library-health', ...value });
    return {};
  }
  if (action === 'onboarding') {
    session.resetOnboarding();
    return { reload: true };
  }
  if (action === 'zip') {
    const file = previewZip();
    session.allowedPath(file);
    return { path: file };
  }
  if (action === 'reset' || action === 'empty') {
    emit({ type: 'preview-reset-start' });
    resetting = true;
    try {
      await Promise.allSettled([...pending]);
      await session.close();
      Object.assign(services.novel.state, {
        tier: 3,
        balance: 10000,
        usage: 12,
        isNegative: false,
        failNext: 0,
        failAt: 0,
        delay: 1500,
      });
      Object.assign(services.state, {
        aiFail: false,
        disconnect: false,
        slowImport: false,
        outpaintFailSecond: false,
      });
      resetPreviewUpdate(false);
      session = await createSession(services, images, emit, action === 'empty');
    } finally {
      resetting = false;
    }
    emit({ type: 'preview-reset-complete', directory: session.directory });
    return { reload: true };
  }
  if (action === 'token') session.preferences.saveNovelAIToken(value ? 'acceptance-token' : '');
  else if (action === 'ai') session.setAI(Boolean(value));
  else if (action === 'keychain') session.setKeychain(String(value));
  else if (action === 'chatgpt') await session.setChatGPT(String(value));
  else if (action === 'generation-error') {
    if (value === 'offline') services.state.disconnect = true;
    else services.novel.state.failNext = Number(value);
  } else if (action === 'outpaint-failure') services.state.outpaintFailSecond = Boolean(value);
  else if (action === 'slow-generation') services.novel.state.delay = value ? 6000 : 1500;
  else if (action === 'account') {
    Object.assign(services.novel.state, {
      tier: value === 'unsubscribed' ? 0 : 3,
      usage: value === 'usage' ? 100 : 12,
      isNegative: value === 'usage',
      balance: value === 'balance' ? 0 : 10000,
    });
    await session.call('account.refresh');
  } else if (action === 'ai-error') services.state.aiFail = true;
  else if (action === 'slow-import') services.state.slowImport = Boolean(value);
  else if (action === 'update') {
    resetPreviewUpdate(Boolean(value));
    emit({ type: 'updates', data: await session.call('updates.status') });
  } else if (action === 'appearance')
    await session.call('settings.appearance.save', { settings: value });
  else if (action === 'many') {
    const cards = await session.database.loadLibraryCards();
    if (!cards.length) throw Error('请先重置数据');
    const templates = cards.filter((card) => !card.generated_work_id).slice(0, 14);
    if (!templates.length) templates.push(...cards.slice(0, 14));
    const copyDirectory = path.join(session.directory, 'assets', 'many');
    fs.mkdirSync(copyDirectory, { recursive: true });
    const copies = [];
    for (let i = cards.length; i < 2000; i++) {
      const p = structuredClone(session.database.loadProject(templates[i % templates.length].id));
      p.id = crypto.randomUUID();
      p.tags.forEach((t) => (t.id = crypto.randomUUID()));
      p.content_hash = crypto.randomUUID();
      p.name = `演示图片 ${i + 1}`;
      for (const key of ['image_path', 'thumbnail_path']) {
        const target = path.join(copyDirectory, `${p.id}-${key}${path.extname(p[key])}`);
        fs.linkSync(p[key], target);
        p[key] = target;
      }
      copies.push(p);
    }
    session.database.insertProjects(copies);
    emit({
      type: 'workbench',
      session: session.commands.store.get(),
      source: 'ui',
      libraryChanged: true,
    });
  } else if (action === 'branches') {
    // 一个几百版、近百条分支的作品，直接写版本库，不走生成队列（看分支总览在大作品里的样子）
    const db = session.database;
    const cards = await db.loadLibraryCards();
    const templates = cards.filter((card) => !card.generated_work_id).slice(0, 14);
    if (!templates.length) throw Error('请先重置数据');
    const { tab } = await session.call('workbench.new', {
      name: '多分支作品',
      width: 832,
      height: 1216,
    });
    const copyDirectory = path.join(session.directory, 'assets', 'branches');
    fs.mkdirSync(copyDirectory, { recursive: true });
    let n = 0;
    const copy = () => {
      const p = structuredClone(db.loadProject(templates[n++ % templates.length].id));
      p.id = crypto.randomUUID();
      p.tags.forEach((t) => (t.id = crypto.randomUUID()));
      p.content_hash = crypto.randomUUID();
      p.name = `分支演示 ${n}`;
      for (const key of ['image_path', 'thumbnail_path']) {
        const target = path.join(copyDirectory, `${p.id}-${key}${path.extname(p[key])}`);
        fs.linkSync(p[key], target);
        p[key] = target;
      }
      return p;
    };
    // 固定种子，每次造出来的树一样
    let s = 20261101;
    const rand = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = (list) => list[Math.floor(rand() * list.length)];
    const SLOTS = [
      ['blue hair', 'silver hair', 'red hair', 'black hair', 'green hair', 'pink hair'],
      ['standing', 'sitting', 'walking', 'looking back', 'arms up', 'kneeling'],
      ['forest', 'beach', 'city street', 'rooftop', 'library', 'snowfield'],
      ['soft lighting', 'backlighting', 'sunset', 'night', 'rim light', 'overcast'],
      ['film grain', 'watercolor', 'flat color', 'oil painting', 'sketch', 'cel shading'],
    ];
    const total = Number(value) || 300;
    const root = (await session.call('version.list', { tabId: tab.id })).versions[0];
    const made = [{ id: root.id, slots: SLOTS.map((o) => o[0]) }];
    let tip = made[0];
    for (let i = 0; i < total; i++) {
      // 七成接着当前这条往下走，三成从已有的某一版分出去
      const parent = i && rand() < 0.3 ? pick(made.slice(1)) : tip;
      const slots = [...parent.slots];
      for (let c = 0, k = rand() < 0.3 ? 2 : 1; c < k; c++) {
        const at = Math.floor(rand() * SLOTS.length);
        slots[at] = pick(SLOTS[at].filter((o) => o !== parent.slots[at]));
      }
      await session.call('prompt.set', {
        tabId: tab.id,
        scope: 'base:prompt',
        text: `1girl, ${slots[0]}, ${slots[1]}\n\n${slots[2]}, ${slots[3]}\n\n${slots[4]}`,
      });
      const project = session.commands.store.get().tabs.find((t) => t.id === tab.id).project;
      const images = Array.from({ length: 1 + Math.floor(rand() * rand() * 6) }, copy);
      db.insertProjects(images);
      let version;
      for (const image of images)
        version = db.versions.append({
          workId: tab.workId,
          parentId: parent.id,
          project,
          source: 'user',
          image,
          seed: Math.floor(rand() * 4294967295),
          versionId: version?.id,
        });
      tip = { id: version.id, slots };
      made.push(tip);
    }
    db.refreshGeneratedCards();
    await session.call('version.open', { tabId: tab.id, versionId: tip.id });
  } else if (action === 'agent-queue') {
    const tabId = session.commands.store.get().activeTabId;
    if (!tabId) throw Error('请先打开工作台标签页');
    await session.call('settings.generation.save', { agentQueueControl: true }, 'ui');
    await session.call('generate.pause', {}, 'agent');
    const job = await session.call('generate.start', { tabId, count: 1 }, 'ui');
    await session.call('generate.cancel', { ids: [job.id] }, 'agent');
    await session.call('generate.resume', {}, 'agent');
  } else if (action === 'agent-ops') {
    // Agent 排三个图片操作（局部重绘、扩图、增强），都进待确认，用来看待确认卡片
    const current = session.commands.store.get();
    const tab = current.tabs.find((t) => t.id === current.activeTabId);
    if (!tab?.project) throw Error('请先打开一张图片');
    await session.call('settings.generation.save', { agentMode: 'confirm' });
    const imageId = tab.versionImageId || tab.project.id;
    const w = Number(tab.project.metadata?.width) || 832,
      h = Number(tab.project.metadata?.height) || 1216;
    await session.call(
      'generate.inpaint',
      {
        tabId: tab.id,
        imageId,
        shapes: [
          {
            type: 'ellipse',
            cx: Math.round(w * 0.5),
            cy: Math.round(h * 0.3),
            rx: Math.round(w * 0.14),
            ry: Math.round(h * 0.08),
          },
        ],
      },
      'agent',
    );
    await session.call(
      'generate.outpaint',
      { tabId: tab.id, imageId, edges: { top: 0, right: 256, bottom: 0, left: 0 } },
      'agent',
    );
    await session.call(
      'generate.enhance',
      { tabId: tab.id, imageId, magnitude: 2, scale: 1.5 },
      'agent',
    );
  } else if (action === 'agent-edit' || action === 'agent-generate') {
    const current = session.commands.store.get();
    const tabId = current.activeTabId;
    if (!tabId) throw Error('请先打开工作台标签页');
    if (action === 'agent-edit')
      await session.call(
        'tag.set',
        { tabId, scope: 'base:prompt', block: 0, index: 0, text: 'preview traveler' },
        'agent',
      );
    else {
      await session.call('settings.generation.save', { agentMode: 'confirm' });
      for (let i = 0; i < 2; i++)
        await session.call('generate.start', { tabId, count: 1 }, 'agent');
    }
  } else if (!['token', 'ai', 'keychain'].includes(action)) throw Error('未知场景');
  return { reload: ['token', 'ai', 'keychain', 'chatgpt', 'many', 'branches'].includes(action) };
}
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of clients) c.end();
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  await Promise.allSettled([...pending]);
  await vite?.close();
  backend?.closeAllConnections();
  if (backend) await new Promise((resolve) => backend.close(resolve));
  const directory = session?.directory;
  await session?.close();
  await services?.close();
  console.log('预览已停止，临时目录已删除：', directory);
}
try {
  services = await startServices(images);
  session = await createSession(services, images, emit);
  backend = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const origin = req.headers.origin;
      if (origin && origin !== 'http://127.0.0.1:5180')
        return json(res, { error: 'Origin rejected' }, 403);
      if (resetting) return json(res, { error: '正在重置' }, 409);
      if (url.pathname === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(': ready\n\n');
        res.write(
          `data: ${JSON.stringify({ type: 'preview-session', directory: session.directory })}\n\n`,
        );
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (url.pathname === '/media') {
        let file = session.allowedPath(url.searchParams.get('path'));
        if (url.searchParams.get('blur') === '1')
          file = await blurredMedia(file, path.join(session.directory, 'assets', 'blurred'));
        res.setHeader(
          'Content-Type',
          { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' }[
            path.extname(file)
          ] || 'application/octet-stream',
        );
        fs.createReadStream(file).pipe(res);
        return;
      }
      if (url.pathname === '/status')
        return json(res, { directory: session.directory, blocked: services.blocked });
      if (req.method !== 'POST' || req.headers['x-ui-preview'] !== '1')
        return json(res, { error: 'Request rejected' }, 403);
      if (url.pathname === '/upload') {
        const bytes = await body(req);
        const ext = path.extname(url.searchParams.get('name') || 'image.png').toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.webp', '.zip'].includes(ext))
          throw Error('不支持的文件格式');
        const file = path.join(session.directory, crypto.randomUUID() + ext);
        fs.writeFileSync(file, bytes);
        return json(res, { path: file });
      }
      const input = JSON.parse((await body(req)).toString() || '{}');
      if (url.pathname === '/invoke') {
        validatePaths(input.input);
        return json(res, await track(session.dispatch(input.name, input.input || {})));
      }
      if (url.pathname === '/scenario') return json(res, await scenario(input));
      json(res, { error: 'Not found' }, 404);
    } catch (error) {
      json(res, { error: error.message }, 400);
    }
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
  const port = backend.address().port;
  services.allowPort(port);
  services.allowPort(5180);
  vite = await createServer({
    configFile: false,
    root,
    optimizeDeps: { entries: ['preview/index.html'] },
    plugins: [
      react(),
      bundledMiSans(),
      {
        name: 'preview-media-url',
        enforce: 'pre',
        transform(code, id) {
          if (id.replaceAll('\\', '/').endsWith('/src/lib/imageStage.js'))
            return code.replace('novelai-media://file?path=', '/__preview/media?path=');
        },
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url === '/') {
              res.writeHead(302, { Location: '/preview/' });
              res.end();
            } else next();
          });
        },
      },
    ],
    server: {
      host: '127.0.0.1',
      port: 5180,
      strictPort: true,
      proxy: {
        '/__preview': {
          target: `http://127.0.0.1:${port}`,
          rewrite: (p) => p.replace('/__preview', ''),
        },
      },
      headers: {
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:5180; object-src 'none'",
      },
    },
  });
  await vite.listen();
  console.log('界面整体预览：http://127.0.0.1:5180/preview/');
  console.log('临时目录：', session.directory);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', (chunk) => {
      if (chunk.includes(3)) shutdown().then(() => process.exit(0));
    });
  }
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      shutdown().then(
        () => process.exit(0),
        (error) => {
          console.error(error);
          process.exit(1);
        },
      );
    });
} catch (error) {
  console.error(error);
  await shutdown();
  process.exitCode = 1;
}
