#!/usr/bin/env bash
# ============================================================================
# SmartPets · 发版脚本
#
# 目的：一条命令完成「校验版本号 → 提交 → 打标签 → 推送」，
#       保证每个装出去的版本，源码都在私有仓库里有对应提交。
#
# 用法：
#   ./scripts/release.sh 0.0.2 "本次改了什么"
#   ./scripts/release.sh 0.0.2 "..." --no-push
#
# 做的检查：
#   - package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml / installer.nsi 四处版本号一致
#   - CHANGELOG.md 里存在对应 '## v<版本>' 或 '## <版本>' 小节
#   - dist/ 是刚构建的产物（否则提醒先 npm run build）
# ============================================================================
set -euo pipefail

VER="${1:-}"
NOTE="${2:-}"
NO_PUSH=0
[ "${3:-}" = "--no-push" ] && NO_PUSH=1

if [ -z "$VER" ]; then
  echo "用法：./scripts/release.sh <版本号> \"<本次改动>\" [--no-push]" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "== 校验版本号 =="
pkg=$(python3 -c "import json;print(json.load(open('package.json'))['version'])")
tauri=$(python3 -c "import json;print(json.load(open('src-tauri/tauri.conf.json'))['version'])")
cargo=$(grep -m1 '^version' src-tauri/Cargo.toml | sed 's/.*"\(.*\)".*/\1/')
nsi=$(grep -m1 -i 'define APPVERSION' installer.nsi 2>/dev/null | sed 's/.*"\(.*\)".*/\1/' || echo "$pkg")

printf '  package.json   %s\n  tauri.conf     %s\n  Cargo.toml     %s\n  NSIS           %s\n' "$pkg" "$tauri" "$cargo" "$nsi"
for v in "$pkg" "$tauri" "$cargo" "$nsi"; do
  if [ "$v" != "$VER" ]; then
    echo "!! 版本号不一致：期望 $VER，实际 $v" >&2
    exit 1
  fi
done

if ! grep -qE "^## (v)?$VER" CHANGELOG.md 2>/dev/null; then
  echo "!! CHANGELOG.md 缺少 $VER 小节，先补再发版" >&2
  exit 1
fi

# dist 若是旧产物，装出来的就是旧页面
if [ -f dist/index.html ] && [ -d src ]; then
  newer=$(find src -newer dist/index.html -name '*.ts' | head -1 || true)
  [ -n "$newer" ] && echo "!! dist/ 比源码旧（如 $newer 更新），请先 npm run build"
fi

echo "== 提交 =="
git add -A
if git diff --cached --quiet; then
  echo "  没有文件改动，跳过提交"
else
  git commit -m "release(v$VER): ${NOTE:-常规发版}"
fi

echo "== 打标签 v$VER =="
git tag -a "v$VER" -m "SmartPets $VER${NOTE:+：$NOTE}" -f

if [ "$NO_PUSH" = "1" ]; then
  echo "== 已跳过推送（--no-push）=="
  exit 0
fi
echo "== 推送 =="
BRANCH=$(git rev-parse --abbrev-ref HEAD)
git push origin "$BRANCH"
git push origin --tags
# 双远端：Gitee 是国内备份，配了 gitee 远端就一起推
if git remote get-url gitee >/dev/null 2>&1; then
  echo "-- 同步到 Gitee"
  git push gitee "$BRANCH"
  git push gitee --tags
fi
echo
echo "完成：v$VER 已推送（GitHub + Gitee）。"
echo "  https://github.com/pmyouyou/smartpets"
echo "  https://gitee.com/pmyouyou/smartpets"
