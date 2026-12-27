// 快速摸清一个 web 项目：依赖、路由、环境地址、用到的业务组件库。只读，不输出密钥。
// 用法：node inspect-project.mjs <项目目录> [--brief]
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const brief = args.includes('--brief');
const root = path.resolve(args.find((a) => !a.startsWith('--')) || '.');
const file = (p) => path.join(root, p);
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

if (!fs.existsSync(file('package.json'))) {
  console.error(`没有找到 package.json：${root}`);
  process.exit(1);
}

const pkg = JSON.parse(read(file('package.json')));
const deps = { ...pkg.devDependencies, ...pkg.dependencies };

const sources = [];
const bundles = []; // 放在 src 里的业务组件库预构建产物（文件名含 business / component / ui）
const isBundle = (name) => /(business|components?|ui)[\w-]*\.(es|mjs|js)$/i.test(name);
(function walk(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!['node_modules', 'dist', '.git'].includes(e.name)) walk(p);
    } else if (isBundle(e.name)) {
      bundles.push(p);
    } else if (/\.(vue|[jt]sx?|mjs)$/.test(e.name) && fs.statSync(p).size < 1024 * 1024) {
      sources.push(p); // 超过 1MB 的多半是预构建产物，跳过
    }
  }
})(file('src'));

// 地址只保留域名和路径，去掉账号和查询参数；非地址的变量只列名字
const cleanUrl = (v) => {
  const m = v.match(/^(https?:|wss?:)?\/\/[^\s"'?#]+/);
  return m ? m[0].replace(/\/\/[^/@]*@/, '//') : null;
};
const envs = {};
for (const name of fs.readdirSync(root).filter((f) => /^\.env(\.|$)/.test(f))) {
  const urls = {};
  const others = [];
  for (const line of read(file(name)).split('\n')) {
    const m = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*['"]?([^'"#]*)/i);
    if (!m) continue;
    const value = m[2].trim();
    const url = cleanUrl(value);
    if (url) urls[m[1]] = url;
    else if (/^\/[\w\-/]*$/.test(value) && !/key|token|secret|pass/i.test(m[1])) urls[m[1]] = value;
    else others.push(m[1]);
  }
  envs[name] = { 地址: urls, 其他变量名: others };
}

const routes = new Set();
const symbols = new Set();
let history = '';
for (const p of sources) {
  const text = read(p);
  if (/[\\/](router|routes)([\\/]|\.)/.test(p)) {
    history ||= (text.match(/create(Web|WebHash|Memory)History/) || [''])[0];
    for (const m of text.matchAll(/\bpath\s*:\s*['"`]([^'"`]+)['"`]/g)) routes.add(m[1]);
  }
  for (const m of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]*(?:business|components?)[^'"]*)['"]/g)) {
    m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean).forEach((s) => symbols.add(s));
  }
}

const config = ['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vue.config.js'].find((f) => fs.existsSync(file(f)));
const configText = config ? read(file(config)).replace(/^\s*\/\/.*$/gm, '') : '';
// 只有配置里真的指向了 src 里的产物，才算在用本地产物
const localBundle = bundles
  .filter((p) => configText.includes(path.basename(p)))
  .map((p) => `${path.relative(root, p)}（${fs.statSync(p).mtime.toLocaleString('zh-CN')}）`);
const scaling = ['vant', 'amfe-flexible', 'postcss-px-to-viewport', 'postcss-pxtorem'].filter((d) => deps[d]);

const info = {
  目录: root,
  包名: pkg.name,
  依赖: Object.fromEntries(
    [...new Set(['vue', 'element-plus', 'vant', 'ant-design-vue', 'naive-ui', 'vue-router', 'pinia', 'echarts', 'axios',
      ...Object.keys(deps).filter((d) => /(^|[-_/])(ui|business|components?|design)([-_/]|$)/i.test(d))])]
      .filter((d) => deps[d]).map((d) => [d, deps[d]]),
  ),
  '移动端或按屏幕缩放的依赖': scaling,
  '业务组件库本地产物': localBundle.length ? localBundle : '没有，用 npm 包',
  路由模式: history || '没识别到',
  路由数量: routes.size,
  启动命令: Object.keys(pkg.scripts || {}),
  项目说明: ['AGENTS.md', 'README.md', '.cursor/rules', 'docs'].filter((f) => fs.existsSync(file(f))),
};

if (brief) {
  console.log(JSON.stringify({ 包名: info.包名, 依赖: info.依赖, 缩放依赖: scaling, 本地产物: localBundle, 路由模式: info.路由模式, 路由数量: routes.size, 组件数: symbols.size, 环境: Object.keys(envs) }));
} else {
  console.log(JSON.stringify({ ...info, '用到的业务组件': [...symbols].sort(), 环境变量: envs, 路由: [...routes] }, null, 2));
}
