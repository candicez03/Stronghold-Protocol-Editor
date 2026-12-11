// 处理器表 → 源代码。解释器的内核和处理器表会原样放入生成的沙箱脚本（sim/index.js、meta/index.js），
// 因此处理器只能使用自己的参数和函数内部的内容，不能引用模块中的其他名字。
//
// 处理器表是普通对象，值为数据或方法（`buff(a, ctx, k) { … }` 的简写形式）。方法的 toString() 以方法名开头，
// 可以直接放进对象字面量；其他写法的函数（箭头函数、function）前面加上键名。

/**
 * 普通对象（可以嵌套）→ 等价的对象字面量源代码。
 * @param {any} value
 * @returns {string}
 */
export function objectSource(value) {
  if (typeof value === 'function') throw new Error('函数只能作为对象的值');
  if (Array.isArray(value)) return `[${value.map(objectSource).join(', ')}]`;
  if (value && typeof value === 'object') {
    const parts = Object.entries(value).map(([key, x]) => {
      if (typeof x !== 'function') return `${JSON.stringify(key)}: ${objectSource(x)}`;
      const src = x.toString();
      return isMethod(src, key) ? src : `${JSON.stringify(key)}: ${src}`;
    });
    return parts.length ? `{\n${parts.join(',\n')}\n}` : '{}';
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** 方法简写的源代码以方法名开头。 */
const isMethod = (src, key) => /^[A-Za-z_$][\w$]*$/.test(key) && new RegExp(`^${key}\\s*\\(`).test(src);

/**
 * 只保留用到的键。
 * @template T
 * @param {Record<string, T>} table @param {Iterable<string>} keys
 * @returns {Record<string, T>}
 */
export function pickKeys(table, keys) {
  const want = new Set(keys);
  return Object.fromEntries(Object.entries(table).filter(([k]) => want.has(k)));
}
