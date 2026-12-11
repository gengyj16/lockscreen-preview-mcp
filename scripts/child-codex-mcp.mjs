#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function usage(code = 0) {
  const msg = `Usage:
  node scripts/child-codex-mcp.mjs [options] --prompt <prompt>
  node scripts/child-codex-mcp.mjs [options] --tool status --args '{}'

Options:
  --prompt <text>       Prompt passed to child Codex. If omitted with --tool, a direct-call prompt is generated.
  --tool <name>         MCP tool name to ask child Codex to call directly, e.g. status/list_hit_regions.
  --args <json>         JSON object arguments for --tool. Default {}.
  --out <file>          Last message output file. Default /tmp/child_codex_mcp_last.txt.
  --jsonl <file>        JSONL event output file. Default /tmp/child_codex_mcp_events.jsonl.
  --cd <dir>            Working directory. Default current working directory.
  --server <name>       Temporary MCP server alias. Default lockscreen_preview.
  --port <number>       LSVT_PORT. Default 9222.
  --codex <path>        Codex executable. Default codex.
  --mcp-index <file>    MCP server entrypoint. Default ../src/index.mjs from this script.
  --no-bypass           Do not pass --dangerously-bypass-approvals-and-sandbox (usually MCP calls will be cancelled).
  --keep-imagegen       Do not pass --disable image_generation.
  --print-command       Print command before running.
  -h, --help            Show this help.

Examples:
  npm run child:mcp -- --tool status
  npm run child:mcp -- --tool list_hit_regions --args '{"visibleOnly":true}'
`;
  (code ? console.error : console.log)(msg);
  process.exit(code);
}

const argv = process.argv.slice(2);
const opts = {
  out: '/tmp/child_codex_mcp_last.txt',
  jsonl: '/tmp/child_codex_mcp_events.jsonl',
  cd: process.cwd(),
  server: 'lockscreen_preview',
  port: '9222',
  codex: 'codex',
  bypass: true,
  disableImagegen: true,
  printCommand: false,
};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const val = () => {
    if (i + 1 >= argv.length) usage(2);
    return argv[++i];
  };
  if (a === '-h' || a === '--help') usage(0);
  else if (a === '--prompt') opts.prompt = val();
  else if (a === '--tool') opts.tool = val();
  else if (a === '--args') opts.args = val();
  else if (a === '--out') opts.out = val();
  else if (a === '--jsonl') opts.jsonl = val();
  else if (a === '--cd') opts.cd = val();
  else if (a === '--server') opts.server = val();
  else if (a === '--port') opts.port = val();
  else if (a === '--codex') opts.codex = val();
  else if (a === '--mcp-index') opts.mcpIndex = val();
  else if (a === '--no-bypass') opts.bypass = false;
  else if (a === '--keep-imagegen') opts.disableImagegen = false;
  else if (a === '--print-command') opts.printCommand = true;
  else if (a === '--') {
    opts.prompt = argv.slice(i + 1).join(' ');
    break;
  } else {
    // Convenience: trailing words become the prompt.
    opts.prompt = argv.slice(i).join(' ');
    break;
  }
}

const mcpIndex = resolve(opts.mcpIndex || new URL('../src/index.mjs', import.meta.url).pathname);
let toolArgs = opts.args || '{}';
try {
  const parsed = JSON.parse(toolArgs);
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('args must be a JSON object');
  toolArgs = JSON.stringify(parsed);
} catch (e) {
  console.error(`Invalid --args JSON object: ${e.message}`);
  process.exit(2);
}

const prompt = opts.prompt || (opts.tool
  ? `Do not use shell. Do not call list_mcp_resources. Directly call MCP tool ${opts.tool} on server ${opts.server} with arguments object ${toolArgs}. Final answer with a concise summary of the result.`
  : null);
if (!prompt) usage(2);

const args = ['exec', '--ephemeral', '--skip-git-repo-check'];
if (opts.bypass) args.push('--dangerously-bypass-approvals-and-sandbox');
if (opts.disableImagegen) args.push('--disable', 'image_generation');
args.push(
  '-C', opts.cd,
  '-c', `mcp_servers.${opts.server}.command="node"`,
  '-c', `mcp_servers.${opts.server}.args=[${JSON.stringify(mcpIndex)}]`,
  '-c', `mcp_servers.${opts.server}.env={LSVT_PORT=${JSON.stringify(String(opts.port))}}`,
  '-o', opts.out,
  '--json',
  prompt,
);

if (opts.printCommand) {
  console.error([opts.codex, ...args].map(s => /[\s'"{}\[\]]/.test(s) ? JSON.stringify(s) : s).join(' '));
}

const child = spawn(opts.codex, args, { stdio: ['ignore', 'pipe', 'inherit'], cwd: opts.cd, env: process.env });
const chunks = [];
child.stdout.on('data', d => chunks.push(d));
child.on('error', e => { console.error(e.message); process.exit(127); });
child.on('close', code => {
  writeFileSync(opts.jsonl, Buffer.concat(chunks));
  process.exit(code ?? 1);
});
