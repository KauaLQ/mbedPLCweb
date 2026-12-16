import type { PlcMode } from "../engine/types";

interface Props {
  running: boolean;               // simulador local
  online: boolean;
  hwMode: PlcMode | null;         // modo informado pelo firmware (online)
  theme: "light" | "dark";
  canUndo: boolean;
  canRedo: boolean;
  onRun: () => void;
  onStop: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onExample: () => void;
  onClear: () => void;
  onShowJson: () => void;
  onHelp: () => void;
  onToggleTheme: () => void;
}

const MODE_TEXT: Record<PlcMode, string> = { RUN: "RUN", STOP: "STOP", ERROR: "ERRO" };

export function Header(p: Props) {
  const chip = p.online
    ? [p.hwMode === "ERROR" ? "status error" : "status online", `ONLINE · ${p.hwMode ? MODE_TEXT[p.hwMode] : "…"}`]
    : p.running ? ["status run", "RUN"] : ["status stop", "STOP"];

  // Online os botões comandam a placa (RUN/STOP/limpar erro); offline comandam o simulador
  const canRun = p.online ? p.hwMode === "STOP" : !p.running;
  const canStop = p.online ? p.hwMode === "RUN" || p.hwMode === "ERROR" : p.running;
  const stopLabel = p.online && p.hwMode === "ERROR" ? "↺ Limpar erro" : "■ Parar";

  return (
    <header className="topbar">
      <div className="brand">
        <img className="logo logo-light" src="/logo-mark.png" alt="mbedPLC" />
        <img className="logo logo-dark" src="/logo-mark-dark.png" alt="mbedPLC" />
        <span className="brand-sub">Simulador Ladder</span>
      </div>

      <div className="topbar-actions">
        <span className={chip[0]}>{chip[1]}</span>
        <button className="primary" onClick={p.onRun} disabled={!canRun}>▶ Executar</button>
        <button onClick={p.onStop} disabled={!canStop}>{stopLabel}</button>
        <span className="sep" />
        <button onClick={p.onUndo} disabled={!p.canUndo} title="Desfazer (Ctrl+Z)">↶</button>
        <button onClick={p.onRedo} disabled={!p.canRedo} title="Refazer (Ctrl+Shift+Z)">↷</button>
        <span className="sep" />
        <button onClick={p.onExample}>Exemplo</button>
        <button onClick={p.onClear}>Limpar</button>
        <button onClick={p.onShowJson} title="Ver, copiar ou importar o JSON do programa (Ctrl+J)">{"{ }"} JSON</button>
        <button onClick={p.onHelp} title="Atalhos de teclado (?)">?</button>
        <button onClick={p.onToggleTheme} title="Alternar tema claro/escuro">{p.theme === "dark" ? "☀ Claro" : "☾ Escuro"}</button>
      </div>
    </header>
  );
}