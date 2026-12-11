// 跨平台的「启动 / 加载主题 / 退出」适配层。
// 只有这一层是 OS 相关的; CDP 之上的一切都是三端通用的。
//
// 可用环境变量覆盖默认路径:
//   LSVT_BIN   预览工具可执行文件绝对路径(直启用, 需要带调试端口)
//   LSVT_APP   macOS 上 `open -a` 用的应用名(默认「锁屏预览工具」)

import { spawn, execFileSync } from 'node:child_process';
import { platform } from 'node:os';
import { existsSync } from 'node:fs';

const OS = platform(); // 'darwin' | 'win32' | 'linux'
const APP_NAME = process.env.LSVT_APP || '锁屏预览工具';

function defaultBin() {
  if (process.env.LSVT_BIN) return process.env.LSVT_BIN;
  if (OS === 'darwin') return `/Applications/${APP_NAME}.app/Contents/MacOS/${APP_NAME}`;
  if (OS === 'win32') {
    const guesses = [
      `${process.env.LOCALAPPDATA}\\Programs\\lockscreen-view-tool\\锁屏预览工具.exe`,
      `${process.env.ProgramFiles}\\锁屏预览工具\\锁屏预览工具.exe`,
    ];
    return guesses.find(p => p && existsSync(p)) || guesses[0];
  }
  return `lockscreen-view-tool`; // linux: 靠 PATH 或 LSVT_BIN
}

// 带远程调试端口后台启动(open -a 传不进 flag, 所以必须直启二进制)
export function launch(port = 9222) {
  const bin = defaultBin();
  if (OS !== 'linux' && !existsSync(bin) && !process.env.LSVT_BIN)
    throw new Error(`找不到预览工具可执行文件: ${bin}\n用环境变量 LSVT_BIN 指定绝对路径。`);
  const child = spawn(bin, [`--remote-debugging-port=${port}`], { detached: true, stdio: 'ignore' });
  child.unref();
  return { bin, pid: child.pid };
}

// 加载主题文件(manifest.xml 或 hwt/hnt/theme/itz 包)
export function loadTheme(file, platformKey) {
  if (OS === 'darwin') {
    // mac 走 open-file 事件; 平台参数 -p 在 mac 无效(见文档), 忽略 platformKey
    execFileSync('open', ['-a', APP_NAME, file]);
    return { method: 'open-file', platformApplied: false };
  }
  // Windows/Linux: 直启二进制并把路径作为 argv; Windows 上可附带 "-p <平台>"
  const bin = defaultBin();
  const arg = platformKey ? `${file} -p ${platformKey}` : file;
  const child = spawn(bin, [arg], { detached: true, stdio: 'ignore' });
  child.unref();
  return { method: 'argv', platformApplied: !!platformKey && OS === 'win32' };
}

// 退出(尽力而为)
export function quit() {
  try {
    if (OS === 'darwin') execFileSync('osascript', ['-e', `tell application "${APP_NAME}" to quit`]);
    else if (OS === 'win32') execFileSync('taskkill', ['/IM', '锁屏预览工具.exe', '/F']);
    else execFileSync('pkill', ['-f', 'lockscreen-view-tool']);
  } catch { /* 已退出或无权限, 忽略 */ }
}

export { OS };
