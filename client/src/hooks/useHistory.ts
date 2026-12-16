import { useCallback, useState } from "react";

const LIMIT = 100;          // passos guardados
const COALESCE_MS = 700;    // edições seguidas com a mesma chave (digitar num campo) viram um passo só

interface Hist<T> { past: T[]; present: T; future: T[]; key?: string; at: number }

/** Estado com desfazer/refazer. `set` aceita valor ou função, e uma chave opcional para agrupar edições. */
export function useHistory<T>(initial: () => T) {
  const [h, setH] = useState<Hist<T>>(() => ({ past: [], present: initial(), future: [], at: 0 }));

  const set = useCallback((next: T | ((p: T) => T), key?: string) => {
    setH((cur) => {
      const value = typeof next === "function" ? (next as (p: T) => T)(cur.present) : next;
      if (Object.is(value, cur.present)) return cur;
      const now = Date.now();
      const merge = key !== undefined && cur.key === key && now - cur.at < COALESCE_MS;
      return {
        past: merge ? cur.past : [...cur.past, cur.present].slice(-LIMIT),
        present: value, future: [], key, at: now,
      };
    });
  }, []);

  const undo = useCallback(() => setH((cur) => {
    if (cur.past.length === 0) return cur;
    return { past: cur.past.slice(0, -1), present: cur.past[cur.past.length - 1], future: [cur.present, ...cur.future], at: 0 };
  }), []);

  const redo = useCallback(() => setH((cur) => {
    if (cur.future.length === 0) return cur;
    return { past: [...cur.past, cur.present], present: cur.future[0], future: cur.future.slice(1), at: 0 };
  }), []);

  return { value: h.present, set, undo, redo, canUndo: h.past.length > 0, canRedo: h.future.length > 0 };
}