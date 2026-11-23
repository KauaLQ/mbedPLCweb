interface Props {
  running: boolean;
  online: boolean;
  theme: "light" | "dark";
  onRun: () => void;
  onStop: () => void;
  onExample: () => void;
  onClear: () => void;
  onShowJson: () => void;
  onToggleTheme: () => void;
}

export function Header(p: Props) {
  const status = p.online ? ["status online", "ONLINE"] : p.running ? ["status run", "RUN"] : ["status stop", "STOP"];
  return (
    <header className="topbar">
      <div className="brand">
        <img className="logo logo-light" src="/logo-mark.png" alt="mbedPLC" />
        <img className="logo logo-dark" src="/logo-mark-dark.png" alt="mbedPLC" />
        <span className="brand-sub">Simulador Ladder</span>
      </div>

      <div className="topbar-actions">
        <span className={status[0]}>{status[1]}</span>
        <button className="primary" onClick={p.onRun} disabled={p.running || p.online}>▶ Executar</button>
        <button onClick={p.onStop} disabled={!p.running || p.online}>■ Parar</button>
        <span className="sep" />
        <button onClick={p.onExample}>Exemplo</button>
        <button onClick={p.onClear}>Limpar</button>
        <button onClick={p.onShowJson} title="Ver, copiar ou importar o JSON do programa">{"{ }"} JSON</button>
        <button onClick={p.onToggleTheme} title="Alternar tema claro/escuro">{p.theme === "dark" ? "☀ Claro" : "☾ Escuro"}</button>
      </div>
    </header>
  );
}