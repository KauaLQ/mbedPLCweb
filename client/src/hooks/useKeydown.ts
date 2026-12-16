import { useEffect, useRef } from "react";

/**
 * Atalhos de teclado globais. Não dispara enquanto se digita num campo de texto;
 * em selects/botões/checkboxes só passam combinações com Ctrl/Alt, Delete e Esc
 * (letras soltas fazem "type-ahead" nesses controles).
 */
export function useKeydown(handler: (e: KeyboardEvent) => void, enabled: boolean) {
  const latest = useRef(handler);
  useEffect(() => { latest.current = handler; });      // sempre a versão do último render

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      const kind = tag === "INPUT" ? (el as HTMLInputElement).type : "";
      const textual = tag === "TEXTAREA" || !!el?.isContentEditable
        || (tag === "INPUT" && !["checkbox", "radio", "range", "button", "file"].includes(kind));
      if (textual) return;
      const control = tag === "SELECT" || tag === "BUTTON" || tag === "INPUT";
      if (control && !(e.ctrlKey || e.metaKey || e.altKey || e.key === "Delete" || e.key === "Escape")) return;
      latest.current(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}