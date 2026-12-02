/** 模块私有设置：只存本机 localStorage，不进 config.json，避免污染全局 schema */

const keyOf = (id: string) => `smartpets.module.${id}.settings`;

export function getModuleSettings(id: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(keyOf(id));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function getModuleSetting<T>(id: string, key: string, fallback: T): T {
  const value = getModuleSettings(id)[key];
  return value === undefined ? fallback : (value as T);
}

export function setModuleSetting(id: string, key: string, value: unknown) {
  const all = getModuleSettings(id);
  all[key] = value;
  try {
    localStorage.setItem(keyOf(id), JSON.stringify(all));
  } catch {
    /* 隐私模式下不持久化 */
  }
}
