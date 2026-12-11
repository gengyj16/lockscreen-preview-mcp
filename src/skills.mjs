// 内置 Agent Skills 暴露模块：
// 1. 标准 MCP Resources（skill://<skill-name>/<rel-path>），兼容所有 MCP 客户端
// 2. SEP-2640 Skills Extension（io.modelcontextprotocol/skills）：skills/list 与 skills/get
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

export const SKILLS_EXTENSION_ID = 'io.modelcontextprotocol/skills';
export const DEFAULT_SKILLS_DIR = fileURLToPath(new URL('../skills', import.meta.url));

const MIME_BY_EXT = {
  '.md': 'text/markdown',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
};

const SkillsListRequestSchema = z.object({
  method: z.literal('skills/list'),
  params: z.object({
    cursor: z.string().optional(),
    _meta: z.record(z.unknown()).optional(),
  }).passthrough().optional(),
});

const SkillsGetRequestSchema = z.object({
  method: z.literal('skills/get'),
  params: z.object({
    uri: z.string(),
    _meta: z.record(z.unknown()).optional(),
  }).passthrough(),
});

/**
 * 轻量解析 SKILL.md 顶部的 YAML frontmatter（支持标量键值及 >/|- 多行块），零第三方依赖。
 */
export function parseFrontmatter(markdown) {
  const m = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return {};
  const lines = m[1].split(/\r?\n/);
  const result = {};

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, rawVal] = kv;

    if (/^[>|][-+]?$/.test(rawVal)) {
      const folded = rawVal.startsWith('>');
      const blockLines = [];
      let baseIndent = null;
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (next.trim() === '') {
          blockLines.push('');
          i++;
          continue;
        }
        const indentMatch = next.match(/^(\s+)/);
        if (!indentMatch) break;
        if (baseIndent === null) baseIndent = indentMatch[1].length;
        if (indentMatch[1].length < baseIndent) break;
        blockLines.push(next.slice(baseIndent));
        i++;
      }
      const joined = folded
        ? blockLines.map((s) => s.trim()).join(' ').replace(/\s+/g, ' ').trim()
        : blockLines.join('\n').trimEnd();
      result[key] = joined;
    } else {
      result[key] = stripQuotes(rawVal.trim());
    }
  }
  return result;
}

function stripQuotes(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out.sort();
}

function guessMimeType(filePath) {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] || 'text/plain';
}

function sha256Digest(buf) {
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
}

/**
 * 扫描 skillsDir 下的所有子目录（含 SKILL.md），构建 SEP-2640 skill 清单。
 */
export function loadBundledSkills(skillsDir = DEFAULT_SKILLS_DIR) {
  if (!existsSync(skillsDir)) return [];
  const skills = [];

  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const skillRoot = join(skillsDir, entry.name);
    const skillMdPath = join(skillRoot, 'SKILL.md');
    if (!existsSync(skillMdPath) || !statSync(skillMdPath).isFile()) continue;

    const skillMdText = readFileSync(skillMdPath, 'utf8');
    const frontmatter = parseFrontmatter(skillMdText);
    const slug = frontmatter.name || entry.name;
    const entryUri = `skill://${slug}/SKILL.md`;

    const files = walkFiles(skillRoot).map((absPath) => {
      const relPosix = relative(skillRoot, absPath).split('\\').join(posix.sep);
      const buf = readFileSync(absPath);
      return {
        uri: `skill://${slug}/${relPosix}`,
        absPath,
        relPath: relPosix,
        mimeType: guessMimeType(absPath),
        size: buf.byteLength,
        digest: sha256Digest(buf),
      };
    });

    // 确保 SKILL.md 排在最前面
    files.sort((a, b) => {
      if (a.relPath === 'SKILL.md') return -1;
      if (b.relPath === 'SKILL.md') return 1;
      return a.relPath.localeCompare(b.relPath);
    });

    skills.push({
      slug,
      uri: entryUri,
      frontmatter,
      files,
      manifestEntry: {
        uri: entryUri,
        frontmatter,
        resources: files.map(({ uri, digest, size }) => ({ uri, digest, size })),
      },
    });
  }

  return skills;
}

/**
 * 将 skills/ 注册到 McpServer：
 * - 每个文件作为标准 MCP Resource（skill://...）暴露，支持 resources/list & resources/read
 * - 注册 SEP-2640 的 skills/list 与 skills/get 请求处理器
 */
export function registerSkills(mcpServer, {
  skillsDir = DEFAULT_SKILLS_DIR,
  ttlMs = 3600_000,
  cacheScope = 'server',
} = {}) {
  const skills = loadBundledSkills(skillsDir);
  const byUri = new Map();

  for (const skill of skills) {
    byUri.set(skill.uri, skill);

    for (const file of skill.files) {
      const isEntry = file.relPath === 'SKILL.md';
      mcpServer.registerResource(
        `${skill.slug}:${file.relPath}`,
        file.uri,
        {
          title: isEntry ? `${skill.slug} 技能指南` : `${skill.slug}/${file.relPath}`,
          description: isEntry
            ? (skill.frontmatter.description || `内置技能 ${skill.slug}`)
            : `技能 ${skill.slug} 随附文件（${file.relPath}）`,
          mimeType: file.mimeType,
        },
        async (uri) => ({
          contents: [{
            uri: uri.href,
            mimeType: file.mimeType,
            text: readFileSync(file.absPath, 'utf8'),
          }],
        }),
      );
    }
  }

  mcpServer.server.setRequestHandler(SkillsListRequestSchema, async () => ({
    skills: skills.map((s) => s.manifestEntry),
    ttlMs,
    cacheScope,
  }));

  mcpServer.server.setRequestHandler(SkillsGetRequestSchema, async (req) => {
    const target = byUri.get(req.params.uri);
    if (!target) {
      throw new McpError(ErrorCode.InvalidParams, `未找到对应的技能 URI: ${req.params.uri}`);
    }
    return {
      skill: target.manifestEntry,
      ttlMs,
      cacheScope,
    };
  });

  return skills;
}
