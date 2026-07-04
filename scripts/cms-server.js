/**
 * RS NOTES · 本地 CMS 服务器
 * 用法: node scripts/cms-server.js
 * 访问: http://localhost:4322
 */

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, access, stat, readdir, unlink, rm } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { constants, createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PORT = 4323;
const ROOT = join(fileURLToPath(import.meta.url), '..', '..');

const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
};

/* ---------- YAML 值格式化 ---------- */
function formatYamlValue(value) {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return '[' + value.map(v => formatYamlValue(v)).join(', ') + ']';
  }
  if (typeof value === 'string') {
    if (/[:{}[\]&*?|<>!=%@`#"'\\]/.test(value) ||
        value.startsWith(' ') || value.endsWith(' ')) {
      return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    }
    return value;
  }
  return String(value);
}

/* ---------- 生成 YAML frontmatter ---------- */
function generateFrontmatter(type, data) {
  const lines = ['---'];
  switch (type) {
    case 'research':
      lines.push(`title: ${formatYamlValue(data.title)}`);
      lines.push(`description: ${formatYamlValue(data.description)}`);
      if (data.cover) lines.push(`cover: ${formatYamlValue(data.cover)}`);
      lines.push(`tags: ${formatYamlValue(data.tags)}`);
      lines.push(`status: ${data.status || 'planning'}`);
      lines.push(`date: ${formatYamlValue(data.date)}`);
      break;
    case 'notes':
      lines.push(`title: ${formatYamlValue(data.title)}`);
      lines.push(`summary: ${formatYamlValue(data.summary)}`);
      lines.push(`tags: ${formatYamlValue(data.tags)}`);
      lines.push(`date: ${formatYamlValue(data.date)}`);
      break;
    case 'share':
      lines.push(`title: ${formatYamlValue(data.title)}`);
      lines.push(`date: ${formatYamlValue(data.date)}`);
      if (data.images && data.images.length > 0) {
        lines.push('images:');
        for (const img of data.images) {
          lines.push(`  - ${formatYamlValue(img)}`);
        }
      } else {
        lines.push('images: []');
      }
      break;
  }
  lines.push('---');
  return lines.join('\n');
}

/* ---------- 读取请求体 ---------- */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

/* ---------- JSON 响应 ---------- */
function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

/* ---------- 清理孤儿图片 ---------- */
async function cleanupOrphanedImages(type, slug, content) {
  const dir = join(ROOT, 'public', type, slug);
  let existingFiles = [];
  try {
    existingFiles = await readdir(dir);
  } catch { return 0; /* 目录不存在 */ }

  // 从 content 中提取所有图片路径
  const refs = new Set();
  const re = /!\[.*?\]\((\/[^)]+)\)/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    refs.add(m[1].split('/').pop()); // 只取文件名
  }

  let deleted = 0;
  for (const f of existingFiles) {
    if (!refs.has(f)) {
      try {
        await unlink(join(dir, f));
        console.log(`🗑  已删除孤儿图片: ${type}/${slug}/${f}`);
        deleted++;
      } catch { /* 忽略删除失败 */ }
    }
  }
  return deleted;
}

/* ---------- 处理 API ---------- */
async function handleCreate(body, res) {
  const { type, title, slug, date, content, overwrite, description, summary, cover, status, tags, images } = body;

  if (!type || !title || !slug || !content) {
    return json(res, { error: '缺少必要字段: type, title, slug, content' }, 400);
  }
  if (!['research', 'notes', 'share'].includes(type)) {
    return json(res, { error: '无效的内容类型' }, 400);
  }

  const mdPath = join(ROOT, 'src', 'content', type, `${slug}.md`);

  // 检查文件是否已存在
  try {
    await access(mdPath, constants.F_OK);
    if (!overwrite) {
      return json(res, {
        exists: true,
        message: `文件 src/content/${type}/${slug}.md 已存在，是否覆盖？`
      }, 409);
    }
  } catch { /* 文件不存在，正常继续 */ }

  const data = { title, date: date || new Date().toISOString().slice(0, 10) };

  switch (type) {
    case 'research':
      data.description = description || '';
      data.cover = cover || '';
      data.tags = Array.isArray(tags) ? tags : [];
      data.status = status || 'planning';
      break;
    case 'notes':
      data.summary = summary || '';
      data.tags = Array.isArray(tags) ? tags : [];
      break;
    case 'share':
      data.images = Array.isArray(images) ? images : [];
      break;
  }

  const frontmatter = generateFrontmatter(type, data);
  const fileContent = frontmatter + '\n\n' + content;

  await mkdir(join(ROOT, 'src', 'content', type), { recursive: true });
  await writeFile(mdPath, fileContent, 'utf-8');

  // 清理孤儿图片
  const cleaned = await cleanupOrphanedImages(type, slug, content);

  const relPath = `src/content/${type}/${slug}.md`;
  console.log(`📝 内容已保存: ${relPath}` + (cleaned > 0 ? ` (清理了 ${cleaned} 个孤儿图片)` : ''));
  json(res, { success: true, path: relPath, cleanedImages: cleaned });
}

async function handleUpload(body, res) {
  const { type, slug, data: base64Data, filename } = body;

  if (!type || !slug || !base64Data) {
    return json(res, { error: '缺少必要字段: type, slug, data' }, 400);
  }
  if (!['research', 'notes', 'share'].includes(type)) {
    return json(res, { error: '无效的内容类型' }, 400);
  }

  // 解析 base64: data:image/png;base64,xxxxx
  let base64 = base64Data;
  let ext = 'png';
  if (base64.startsWith('data:')) {
    const match = base64.match(/^data:image\/(\w+);base64,/);
    if (match) {
      ext = match[1];
      base64 = base64.slice(match[0].length);
    }
  }

  const fname = filename || `${slug}-${Date.now()}.${ext}`;
  if (!fname.includes('.')) {
    ext = ext || 'png';
  }

  const dir = join(ROOT, 'public', type, slug);
  const filePath = join(dir, fname);

  await mkdir(dir, { recursive: true });
  await writeFile(filePath, Buffer.from(base64, 'base64'));

  const publicPath = `/${type}/${slug}/${fname}`;
  console.log(`📸 图片已保存: ${publicPath}`);
  json(res, { success: true, path: publicPath });
}

/* ---------- 解析 frontmatter ---------- */
function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, content: raw };
  const metaStr = match[1];
  const content = match[2];
  const meta = {};
  // 简单 YAML 解析（支持基本类型）
  const lines = metaStr.split(/\r?\n/);
  let currentKey = '';
  for (const line of lines) {
    const kv = line.match(/^\s*(\w+):\s*(.*)/);
    if (kv) {
      currentKey = kv[1];
      const val = kv[2].trim();
      if (val.startsWith('[') && val.endsWith(']')) {
        meta[currentKey] = val.slice(1, -1).split(',').map(s => s.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
      } else if (val === '') {
        meta[currentKey] = [];
      } else {
        meta[currentKey] = val.replace(/^"(.*)"$/, '$1');
      }
    } else if (currentKey) {
      // 缩进列表项:   - xxx
      const li = line.match(/^\s+-\s*(.*)/);
      if (li) {
        if (!Array.isArray(meta[currentKey])) meta[currentKey] = [];
        meta[currentKey].push(li[1].replace(/^"(.*)"$/, '$1'));
      }
    }
  }
  return { meta, content };
}

/* ---------- 列出文件 ---------- */
async function handleListFiles(body, res) {
  const { type } = body;
  if (!type || !['research', 'notes', 'share'].includes(type)) {
    return json(res, { error: '无效的内容类型' }, 400);
  }
  const dir = join(ROOT, 'src', 'content', type);
  let files = [];
  try {
    files = await readdir(dir);
  } catch { return json(res, { files: [] }); }

  const result = [];
  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const slug = f.replace(/\.md$/, '');
    try {
      const raw = await readFile(join(dir, f), 'utf-8');
      const { meta } = parseFrontmatter(raw);
      result.push({ slug, title: meta.title || slug, date: meta.date || '', tags: meta.tags || [], status: meta.status, summary: meta.summary, description: meta.description });
    } catch {
      result.push({ slug, title: slug, date: '', tags: [] });
    }
  }
  // 按日期倒序
  result.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  json(res, { files: result });
}

/* ---------- 读取文件 ---------- */
async function handleReadFile(body, res) {
  const { type, slug } = body;
  if (!type || !slug) return json(res, { error: '缺少 type 或 slug' }, 400);
  const filePath = join(ROOT, 'src', 'content', type, `${slug}.md`);
  try {
    const raw = await readFile(filePath, 'utf-8');
    const { meta, content } = parseFrontmatter(raw);
    json(res, { success: true, meta, content: content.trimStart() });
  } catch {
    json(res, { error: '文件不存在' }, 404);
  }
}

/* ---------- 删除文件 ---------- */
async function handleDeleteFile(body, res) {
  const { type, slug } = body;
  if (!type || !slug) return json(res, { error: '缺少 type 或 slug' }, 400);
  const mdPath = join(ROOT, 'src', 'content', type, `${slug}.md`);
  const imgDir = join(ROOT, 'public', type, slug);

  try { await unlink(mdPath); } catch { return json(res, { error: '文件不存在' }, 404); }

  // 删除关联图片目录
  try { await rm(imgDir, { recursive: true, force: true }); } catch { /* 忽略 */ }

  console.log(`🗑  已删除: ${type}/${slug}.md`);
  json(res, { success: true });
}

/* ---------- 服务器 ---------- */
const server = createServer(async (req, res) => {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, `http://localhost:${PORT}`);

  // API 路由
  if (req.method === 'POST' && url.pathname === '/api/create') {
    try {
      const body = JSON.parse(await readBody(req));
      return handleCreate(body, res);
    } catch (err) {
      console.error('创建失败:', err);
      return json(res, { error: err.message }, 500);
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/upload') {
    try {
      const body = JSON.parse(await readBody(req));
      return handleUpload(body, res);
    } catch (err) {
      console.error('上传失败:', err);
      return json(res, { error: err.message }, 500);
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/files') {
    try {
      const body = JSON.parse(await readBody(req));
      return handleListFiles(body, res);
    } catch (err) {
      return json(res, { error: err.message }, 500);
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/read-file') {
    try {
      const body = JSON.parse(await readBody(req));
      return handleReadFile(body, res);
    } catch (err) {
      return json(res, { error: err.message }, 500);
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/delete-file') {
    try {
      const body = JSON.parse(await readBody(req));
      return handleDeleteFile(body, res);
    } catch (err) {
      return json(res, { error: err.message }, 500);
    }
  }

  // 服务 CMS 页面
  if (url.pathname === '/' || url.pathname === '/cms') {
    try {
      const html = await readFile(join(ROOT, 'scripts', 'cms.html'), 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    } catch {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>RS NOTES CMS</title></head><body><h1>CMS 页面未找到</h1><p>请确保 scripts/cms.html 文件存在。</p></body></html>`);
    }
  }

  // 服务静态文件 (public/ 目录) —— 用于图片预览
  if (req.method === 'GET') {
    try {
      const safePath = url.pathname.replace(/^\/+/, '').replace(/\.\./g, '');
      const filePath = join(ROOT, 'public', safePath);
      const s = await stat(filePath);
      if (s.isFile()) {
        const ext = extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': s.size });
        createReadStream(filePath).pipe(res);
        return;
      }
    } catch { /* 文件不存在，继续 */ }
  }

  res.writeHead(404);
  res.end('Not Found');
});

server.listen(PORT, () => {
  console.log(`\n📝 RS NOTES CMS 已启动: http://localhost:${PORT}\n`);
  console.log('  按 Ctrl+C 停止\n');
});