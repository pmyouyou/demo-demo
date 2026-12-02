import type { PetModule } from "./types";

/**
 * 模块注册表。
 * 只登记模块，不登记界面——界面由宿主按 manifest 统一渲染，
 * 这样插件市场（M5）才能只发数据、不发任意前端代码。
 */
const modules = new Map<string, PetModule>();

export function register(mod: PetModule) {
  if (modules.has(mod.manifest.id)) {
    throw new Error(`模块 id 重复：${mod.manifest.id}`);
  }
  modules.set(mod.manifest.id, mod);
}

export function list(): PetModule[] {
  return [...modules.values()];
}

export function enabled(ids: string[]): PetModule[] {
  return list().filter((m) => ids.includes(m.manifest.id));
}

/** 卸载时清空，便于热重载与测试 */
export function clear() {
  modules.clear();
}
