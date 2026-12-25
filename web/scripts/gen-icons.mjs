import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcRoot = path.join(webRoot, 'src');
const outFile = path.join(srcRoot, 'lib', 'icons-bundle.ts');
const prefixes = ['lucide', 'simple-icons'];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && full !== outFile) {
      out.push(full);
    }
  }
  return out;
}

const tokenRe = /\b(lucide|simple-icons):([a-z0-9-]+)\b/g;
const used = Object.fromEntries(prefixes.map((p) => [p, new Set()]));

for (const file of walk(srcRoot)) {
  const content = fs.readFileSync(file, 'utf8');
  let match;
  while ((match = tokenRe.exec(content)) !== null) {
    used[match[1]].add(match[2]);
  }
}

const collections = [];
const missing = [];

for (const prefix of prefixes) {
  const names = Array.from(used[prefix]).sort();
  if (names.length === 0) continue;

  const jsonPath = path.join(webRoot, 'node_modules', '@iconify-json', prefix, 'icons.json');
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const icons = {};
  const aliases = {};
  const resolved = new Set();

  function resolveOne(name) {
    if (resolved.has(name)) return true;
    if (data.icons && data.icons[name]) {
      icons[name] = data.icons[name];
      resolved.add(name);
      return true;
    }
    if (data.aliases && data.aliases[name]) {
      const alias = data.aliases[name];
      if (!resolveOne(alias.parent)) return false;
      aliases[name] = alias;
      resolved.add(name);
      return true;
    }
    return false;
  }

  for (const name of names) {
    if (!resolveOne(name)) {
      missing.push(`${prefix}:${name}`);
    }
  }

  collections.push({
    prefix: data.prefix,
    ...(data.width ? { width: data.width } : {}),
    ...(data.height ? { height: data.height } : {}),
    icons,
    ...(Object.keys(aliases).length > 0 ? { aliases } : {}),
  });
}

if (missing.length > 0) {
  console.error('发现不存在的图标名称:', missing);
  process.exit(1);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
const source = [
  '// 自动生成的按需离线图标子集，避免浏览器运行时请求外网 api.iconify.design。',
  '// 新增或变更图标后请运行: node scripts/gen-icons.mjs',
  "import { addCollection, type IconifyJSON } from '@iconify/react';",
  '',
  `const OFFLINE_COLLECTIONS: IconifyJSON[] = ${JSON.stringify(collections)};`,
  '',
  'let registered = false;',
  '',
  'export function registerOfflineIcons(): void {',
  '  if (registered) return;',
  '  for (const col of OFFLINE_COLLECTIONS) {',
  '    addCollection(col);',
  '  }',
  '  registered = true;',
  '}',
  '',
].join('\n');

fs.writeFileSync(outFile, source, 'utf8');
const kb = (fs.statSync(outFile).size / 1024).toFixed(1);
const summary = collections
  .map((c) => `${c.prefix}: ${Object.keys(c.icons).length} 图标 / ${Object.keys(c.aliases || {}).length} 别名`)
  .join(', ');
console.log(`已生成离线图标子集 ${path.relative(webRoot, outFile)} (${kb} KB) -> ${summary}`);
