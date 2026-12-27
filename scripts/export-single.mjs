// 把整个 skill 合成一份 Markdown，给读不到 skill 目录的 agent 用。
// 用法：node export-single.mjs <输出文件.md> [--check | --force]
// --check 只检查输出文件有没有被改过，不写入。
// 如果输出文件在上次导出后被改过，会停下来，避免冲掉别人写进去的内容；合并后再加 --force。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--'));
if (!out) { console.error('缺少输出文件路径'); process.exit(1); }

const MARK = /\n<!-- export-hash:(\w+) -->\s*$/;
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

if (fs.existsSync(out) && !args.includes('--force')) {
  const old = fs.readFileSync(out, 'utf8');
  const mark = old.match(MARK);
  const untouched = mark ? hash(old.replace(MARK, '')) === mark[1] : old.replace(/[#\s]/g, '').length <= 10;
  if (!untouched) {
    console.error(`${out} 被改过，里面有导出之外的内容。先把新内容合并进 skill，再加 --force 导出。`);
    process.exit(2);
  }
}
if (args.includes('--check')) {
  console.log(fs.existsSync(out) ? '没有被改过，可以直接开始。' : '文件不存在，写回后导出即可。');
  process.exit(0);
}

const list = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
  .sort((a, b) => a.name.localeCompare(b.name))
  .flatMap((e) => (e.isDirectory() ? list(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = list('.').filter((f) => !path.basename(f).startsWith('.'));
const isScript = (f) => /\.(m?js|cjs)$/.test(f);
const self = path.join('scripts', 'export-single.mjs');
const template = path.join('projects', '_template.md');
const first = ['SKILL.md', 'checklist.md', 'lessons.md'];
const docs = [...first, ...files.filter((f) => f.endsWith('.md') && !first.includes(f) && f !== template)];
const scripts = files.filter((f) => isScript(f) && f !== self);

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').trim();
// 去掉 frontmatter；相对链接在单文件里打不开，改成文件名
const body = (f) => read(f)
  .replace(/^---\n[\s\S]*?\n---\n+/, '')
  .replace(/\[([^\]]+)\]\((?!https?:)([^)]+)\)/g, '`$2`');

const content = `# web端测试用例

这是一份给 AI 用的测试说明，适用于各类 web 项目的浏览器实测。Cursor、Trae 和其他 AI 编程工具都能用。

## 使用方法（给人看）

1. 用 Cursor 或 Trae 打开要测的项目。
2. 把这份文档拖进对话框发出去。不写别的也行，AI 会自己认项目、挑用例、开始测。
3. 想指定范围，就加一句话：

| 你说 | AI 会做 |
|---|---|
| （只发文档） | 认出项目，测待复测的、上次有问题的和没测过的 |
| 测一下 https://… 这个页面 | 只测这个页面 |
| 冒烟测试 | 快速检查每个主要页面能不能正常打开 |
| 复测 | 只测改过的和上次有问题的 |
| 只列用例，不要操作浏览器 | 写用例 |
| 这个不算问题，记下来 | 记进档案，以后不再报 |
| 优化一下这个文档 | 整理、去重、补充，不测试 |

测试前请先在浏览器里登录好测试环境。测完 AI 会给出结果，并把新发现写回这份文档，所以大家都用桌面上的 \`web端测试用例.md\` 这一份，**不要另存副本**，否则积累会分散。

## 使用方法（给 AI 看）

你收到这份文档，就是要你**按它执行测试**，不是要你总结或点评它。

1. 先读“文件：SKILL.md”一节，从“拿到本文后先做什么”开始执行。
2. 本文由 skill 目录 \`${root}\` 合并而成，每一节的标题就是原文件名。文中提到某个文件，就看对应的那一节。
3. **测完必须更新，两种方式选一种：**
   - 能读写上面的目录：改目录里的文件，再运行 \`node ${path.join(root, self)} <本文路径>\` 更新本文。
   - 不能读写：**直接改本文**对应的小节，不要动最后一行的 \`export-hash\` 标记，下次合并要靠它识别改动。你只拿到内容、改不了原文件时，把要改的小节完整写出来，请用户替换。
4. “附录”里的脚本：能读到目录就直接用，读不到就按原文件名存成临时文件再用。
5. 文中的浏览器工具名是 Cursor 里的。没有这些工具，就用你自己的浏览器工具，规则和用例不变。完全没有浏览器工具，就告诉用户无法实测，只做读代码和列用例，不要编造结果。

目录：${[...docs, template, ...scripts].map((f) => `\`${f}\``).join('、')}

${docs.map((f) => `---\n\n# 文件：${f}\n\n${body(f)}`).join('\n\n')}

---

# 文件：${template}

\`\`\`\`markdown
${read(template)}
\`\`\`\`

---

# 附录：脚本

${scripts.map((f) => `## 文件：${f}\n\n\`\`\`\`js\n${read(f)}\n\`\`\`\``).join('\n\n')}
`;

fs.writeFileSync(out, `${content}\n<!-- export-hash:${hash(content)} -->\n`);
console.log(`已导出 ${docs.length + 1} 份文档、${scripts.length} 个脚本，共 ${content.split('\n').length} 行：${out}`);
