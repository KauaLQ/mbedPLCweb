import { useEffect } from "react";

const ROWS: [string, string][] = [
  ["Ctrl+Z", "Desfazer"],
  ["Ctrl+Shift+Z · Ctrl+Y", "Refazer"],
  ["Ctrl+C · Ctrl+X · Ctrl+V", "Copiar, recortar e colar o elemento/saída selecionado"],
  ["Ctrl+D", "Duplicar o elemento/saída selecionado"],
  ["Delete · Backspace", "Excluir o selecionado"],
  ["S", "+ Série depois do contato selecionado"],
  ["P", "+ Paralelo com o contato selecionado"],
  ["O", "+ Saída na linha selecionada"],
  ["N", "Nova linha"],
  ["Alt+↑ · Alt+↓", "Mover a saída (ou a linha, se um contato estiver selecionado)"],
  ["Ctrl+Enter", "Enviar ao ESP32 (online)"],
  ["Ctrl+J", "Ver / copiar / importar JSON"],
  ["Esc", "Limpar a seleção"],
  ["?", "Esta lista"],
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="Atalhos de teclado" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <b>Atalhos de teclado</b>
          <span className="spacer" />
          <button onClick={onClose}>Fechar</button>
        </div>
        <table className="keys">
          <tbody>
            {ROWS.map(([k, d]) => (
              <tr key={k}><td><kbd>{k}</kbd></td><td>{d}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="hint">No Mac, use ⌘ no lugar de Ctrl. Os atalhos de letra não funcionam enquanto se digita num campo.</p>
      </div>
    </div>
  );
}