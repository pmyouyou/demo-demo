#!/usr/bin/env bash
# ============================================================================
# SmartPets · macOS 出包脚本（必须在 macOS 上跑）
#
# 为什么不能在 Linux 上交叉编译：Tauri 的 macOS 产物依赖系统 WebKit 与 Apple SDK，
# 且 .app / .dmg 的组装、签名走的都是 macOS 自带工具（codesign / hdiutil / iconutil）。
#
# 用法：
#   ./scripts/build-macos.sh              # 出 Universal? 不，默认当前架构 release
#   ./scripts/build-macos.sh --universal  # 同时含 Intel + Apple Silicon
#
# 产物：
#   src-tauri/target/release/bundle/macos/SmartPets.app
#   src-tauri/target/release/bundle/dmg/SmartPets_<版本>_<架构>.dmg
#
# 签名说明：默认 ad-hoc 签名（不花钱、不需要开发者账号），可以正常打开，
# 但首次运行会被 Gatekeeper 拦一次，右键「打开」或执行：
#   xattr -dr com.apple.quarantine /Applications/SmartPets.app
# ============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

[ "$(uname -s)" = "Darwin" ] || { echo "!! 本脚本只能在 macOS 上运行（当前 $(uname -s)）" >&2; exit 1; }
command -v cargo >/dev/null || { echo "!! 没装 Rust：curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh" >&2; exit 1; }
command -v npm   >/dev/null || { echo "!! 没装 Node/npm" >&2; exit 1; }

# 前端
echo "== 构建前端 =="
npm install --silent
npm run build

# Rust 侧：需要 tauri-cli 才能打包（cargo build 只出可执行文件，不出 .app/.dmg）
if ! command -v cargo-tauri >/dev/null 2>&1 && ! cargo tauri --version >/dev/null 2>&1; then
  echo "== 安装 tauri-cli（一次性）=="
  cargo install tauri-cli --version "^2" --locked
fi

ARGS=(build --target aarch64-apple-darwin)
if [ "${1:-}" = "--universal" ]; then
  echo "== Universal 构建：需要两个 target 都已安装 =="
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  ARGS=(build --target universal-apple-darwin)
fi

echo "== 打包 .app / .dmg =="
( cd src-tauri && cargo tauri "${ARGS[@]}" )

echo
echo "产物："
ls -lh src-tauri/target/*/release/bundle/dmg/*.dmg 2>/dev/null || ls -lh src-tauri/target/release/bundle/dmg/*.dmg 2>/dev/null || true
echo "下一步：./scripts/release.sh <版本号> \"说明\" 提交并推送源码"
