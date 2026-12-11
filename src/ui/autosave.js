// 设置类表单的自动保存：与编辑页相同，修改后即保存，无需寻找“保存”键。
// 输入框在修改完成（离开输入框或按回车，即 change 事件）时保存；选项、按钮立即保存。出错时在原位说明，改正后再保存。
import { h } from 'preact';
import { useState, useRef } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

/**
 * @param {(value: any) => Promise<any>} save
 * @returns {{ commit: (value: any) => Promise<boolean>, status: 'idle'|'saving'|'saved'|'error', error: string | null }}
 */
export function useAutoSave(save) {
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState(null);
  // 连续修改多处：只采用最后一次保存的结果
  const seq = useRef(0);
  const commit = async (value) => {
    const n = ++seq.current;
    setStatus('saving');
    try {
      await save(value);
      if (n === seq.current) {
        setStatus('saved');
        setError(null);
      }
      return true;
    } catch (err) {
      if (n === seq.current) {
        setStatus('error');
        setError(err instanceof Error ? err.message : String(err));
      }
      return false;
    }
  };
  return { commit, status, error };
}

/** 保存状态：正在保存 / 已自动保存 / 出错的原因。 */
export function SaveNote({ s, idle = '修改后自动保存' }) {
  if (s.status === 'error') return html`<div class="error small save-note">没有保存：${s.error}</div>`;
  return html`<span class="muted small save-note">${s.status === 'saving' ? '正在保存…' : s.status === 'saved' ? '已自动保存 ✓' : idle}</span>`;
}
