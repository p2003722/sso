import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const chunksDir = path.resolve('.next', 'static', 'chunks');
const backupDir = path.resolve('.next_chunks_bak');
const nextBin = path.resolve('node_modules', 'next', 'dist', 'bin', 'next');

function copyMissingRecursive(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyMissingRecursive(srcPath, dstPath);
    } else if (!fs.existsSync(dstPath)) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

// 仅保留上一代构建切片用于平滑滚动重启，构建前先清理历史备份避免磁盘无限堆积
fs.rmSync(backupDir, { recursive: true, force: true });
if (fs.existsSync(chunksDir)) {
  fs.cpSync(chunksDir, backupDir, { recursive: true });
}

const result = spawnSync(process.execPath, [nextBin, 'build'], {
  stdio: 'inherit',
  env: process.env,
});

if (result.status !== 0) {
  fs.rmSync(backupDir, { recursive: true, force: true });
  process.exit(result.status ?? 1);
}

try {
  if (fs.existsSync(backupDir)) {
    copyMissingRecursive(backupDir, chunksDir);
  }
} finally {
  fs.rmSync(backupDir, { recursive: true, force: true });
}
