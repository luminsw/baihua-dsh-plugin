#!/usr/bin/env node
/**
 * 把经方题库（baihua `data/tcm-quiz/jingfang-package.json`）里的方剂条目
 * 转成「中医师承」知识库里的可检索笔记（notes/方剂/<方名>.md）。
 *
 * 为什么要有这一步：题库只活在应用里，DSH 的中医 preset 检索不到；
 * 转成笔记后，问诊时 `baihua_vault_search` 才能真按「症状 / 方名 / 病机」命中，
 * 并在回答里留下可核对的笔记路径。
 *
 * 只做「新增」：同名文件已存在就跳过（除非 --force）。
 *
 * 用法：
 *   node scripts/import-jingfang-notes.mjs                 # 默认源与默认目标
 *   node scripts/import-jingfang-notes.mjs --dry-run       # 只打印将要写什么
 *   node scripts/import-jingfang-notes.mjs --force         # 覆盖同名笔记
 *   node scripts/import-jingfang-notes.mjs --source <path> --out <dir>
 */
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};

const sourcePath = resolve(opt('source', resolve(repoRoot, '..', 'baihua', 'data', 'tcm-quiz', 'jingfang-package.json')));
const outDir = resolve(opt('out', join(homedir(), '.baihua', 'vaults', 'local', '中医', '中医师承', 'notes', '方剂')));
const dryRun = flag('dry-run');
const force = flag('force');

const pkg = JSON.parse(await readFile(sourcePath, 'utf8'));
const items = (pkg.items ?? []).filter((it) => it.itemType === 'formula' && it.content);
const questions = pkg.questions ?? [];

const byItem = new Map();
for (const q of questions) {
  if (!q?.itemCode) continue;
  const list = byItem.get(q.itemCode) ?? [];
  list.push(q);
  byItem.set(q.itemCode, list);
}

/** 去掉文件系统与 wikilink 里会捣乱的字符 */
const safeName = (name) =>
  name
    .replace(/[\\/:*?"<>|#^[\]]/g, '')
    .replace(/\s+/g, '')
    .trim();

const cell = (s) => String(s ?? '').replace(/\|/g, '／').replace(/\r?\n/g, ' ').trim();

function tagsOf(item) {
  const c = item.content;
  const roles = (c.composition ?? []).map((p) => p.name).filter(Boolean);
  const tags = ['方剂', '经方', safeName(item.name)];
  if (item.summary) tags.push(safeName(item.summary).slice(0, 16));
  if (c.pathogenesis) tags.push(safeName(c.pathogenesis).slice(0, 16));
  for (const r of roles.slice(0, 4)) tags.push(safeName(r));
  const extra = (c.indications ?? []).slice(0, 2).map((s) => safeName(s).slice(0, 16));
  return [...new Set([...tags, ...extra].filter(Boolean))];
}

/** 关联题目的区分点比 item 自带的「见关联题目」具体得多 */
function discriminations(item) {
  const merged = [
    ...(item.content.discriminations ?? []),
    ...(byItem.get(item.itemCode) ?? []).flatMap((q) => q.discrimination ?? []),
  ];
  const seen = new Set();
  const out = [];
  for (const d of merged) {
    if (!d?.versus || !d?.point) continue;
    if (/见关联题目/.test(d.point)) continue;
    const key = `${d.versus}::${d.point}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/** 取一道「症状 → 选方」典型题，作为症状检索钩子 */
function typicalQuestion(itemCode) {
  const list = byItem.get(itemCode) ?? [];
  return list.find((q) => q.questionType === 'single_choice') ?? list[0];
}

function render(item) {
  const c = item.content;
  const name = item.name;
  const qs = byItem.get(item.itemCode) ?? [];
  const disc = discriminations(item);
  const q = typicalQuestion(item.itemCode);
  const correct = (q?.options ?? []).find((o) => o.isCorrect);

  const lines = [];
  lines.push('---');
  lines.push('type: 方剂');
  lines.push(`tags: [${tagsOf(item).join(', ')}]`);
  lines.push(`item: ${item.itemCode}`);
  lines.push(`itemType: formula`);
  lines.push(`bank: ${pkg.bank?.name ?? '经方'} ${pkg.bank?.version ?? ''}`.trim());
  lines.push('source: 经方题库');
  lines.push(`方剂: ${name}`);
  if (c.pathogenesis) lines.push(`病机: ${c.pathogenesis}`);
  if (c.treatment) lines.push(`治法: ${c.treatment}`);
  lines.push('---');
  lines.push('');
  lines.push(`# ${name}`);
  lines.push('');
  if (item.summary) lines.push(`> ${item.summary}`);
  if (item.summary) lines.push('');

  lines.push('## 出处');
  lines.push('');
  if (c.source) lines.push(c.source);
  if (q?.sourceRef && q.sourceRef !== c.source) {
    lines.push('');
    lines.push(`原文：${q.sourceRef}`);
  }
  lines.push('');

  if (c.composition?.length) {
    lines.push('## 组成（古量／今量／君臣佐使）');
    lines.push('');
    lines.push('| 药 | 古量 | 今量 | 佐使 |');
    lines.push('| --- | --- | --- | --- |');
    for (const p of c.composition) {
      lines.push(`| ${cell(p.name)} | ${cell(p.ancientDose)} | ${cell(p.modernDose)} | ${cell(p.role)} |`);
    }
    lines.push('');
    lines.push('> 今量为题库给的参考折算，实际用量须由医师／药师按病情、体质、年龄核定；毒性药与峻烈药不得按此表照搬。');
    lines.push('');
  }

  if (c.decoction) {
    lines.push('## 煎服法');
    lines.push('');
    lines.push(c.decoction);
    lines.push('');
  }

  const meta = [];
  if (c.pathogenesis) meta.push(`- **病机**：${c.pathogenesis}`);
  if (c.treatment) meta.push(`- **治法**：${c.treatment}`);
  if (c.indications?.length) meta.push(`- **主治**：${c.indications.join('；')}`);
  if (meta.length) {
    lines.push('## 病机 · 治法 · 主治');
    lines.push('');
    lines.push(...meta);
    lines.push('');
  }

  if (c.contraindications?.length) {
    lines.push('## 禁忌与注意');
    lines.push('');
    for (const s of c.contraindications) lines.push(`- ${s}`);
    lines.push('');
  }

  if (disc.length) {
    lines.push('## 鉴别');
    lines.push('');
    for (const d of disc) lines.push(`- **vs ${d.versus}**：${d.point}`);
    lines.push('');
  }

  if (q) {
    lines.push('## 典型设问（症状 → 选方）');
    lines.push('');
    if (q.stem) lines.push(`**题干**：${q.stem}`);
    const signs = q.stemDetail?.signs ?? [];
    if (signs.length) {
      lines.push('');
      lines.push(`**四诊要点**：${signs.join('；')}`);
    }
    if (correct) {
      lines.push('');
      lines.push(`**答案**：${correct.content}`);
    }
    if (q.analysis) {
      lines.push('');
      lines.push('**解析要点**');
      lines.push('');
      const brief = q.analysis.length > 700 ? q.analysis.slice(0, 700) + '……（全文见题库）' : q.analysis;
      lines.push(brief);
    }
    lines.push('');
  }

  if (c.notes) {
    lines.push('## 题库附注');
    lines.push('');
    lines.push(c.notes);
    lines.push('');
  }

  lines.push('## 题库索引');
  lines.push('');
  lines.push(`- 关联题目：${qs.length} 题（item \`${item.itemCode}\`）`);
  if (qs.length) lines.push(`- 题号：${qs.map((x) => x.questionCode).join('、')}`);
  lines.push('');
  lines.push('> 教学与辨证参考用，不构成对真实患者的处方。');
  lines.push('');
  return lines.join('\n');
}

const exists = async (p) => {
  try {
    await access(p, constants.F_OK);
    return true;
  } catch {
    return false;
  }
};

if (!dryRun) await mkdir(outDir, { recursive: true });

let written = 0;
let skipped = 0;
const names = new Set();

for (const item of items) {
  const file = `${safeName(item.name)}.md`;
  if (names.has(file)) {
    console.warn(`[skip] 题库内重名：${file}`);
    skipped += 1;
    continue;
  }
  names.add(file);
  const target = join(outDir, file);
  if (!force && (await exists(target))) {
    skipped += 1;
    continue;
  }
  const md = render(item);
  if (dryRun) {
    console.log(`\n===== ${file} (${md.length} 字) =====`);
    console.log(md.split('\n').slice(0, 26).join('\n') + '\n…');
  } else {
    await writeFile(target, md, 'utf8');
  }
  written += 1;
}

console.log(`\n源：${sourcePath}`);
console.log(`目标：${outDir}`);
console.log(`${dryRun ? '[dry-run] 将写入' : '写入'} ${written} 篇，跳过 ${skipped} 篇（已存在或重名）。`);
if (skipped > 0 && !force) console.log('需要覆盖请加 --force。');
