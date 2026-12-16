import type { LinkStatus } from "../hooks/useHardware";
import { TRANSPORT_KINDS, type TransportKind } from "../transport";

export type Sync = "unknown" | "synced" | "dirty";

interface Props {
  kind: TransportKind;
  supported: boolean;           // o navegador suporta o meio escolhido
  status: LinkStatus;
  hasState: boolean;            // já chegou alguma linha de estado do firmware
  sync: Sync;
  autorun: boolean | null;      // iniciar em RUN após upload/partida (null = firmware ainda não informou)
  uploading: boolean;
  programError: string | null;  // o programa atual não pode ser enviado
  error: string | null;
  notice: string | null;
  log: string[];
  onKind: (k: TransportKind) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onUpload: () => void;
  onAutorun: (v: boolean) => void;
  onClearLog: () => void;
}

const SYNC_TEXT: Record<Sync, string> = {
  unknown: "Programa do ESP32 desconhecido. Envie para sincronizar.",
  synced: "O editor é igual ao programa do ESP32.",
  dirty: "O editor mudou desde o último envio. Envie de novo.",
};

export function LinkPanel(p: Props) {
  const connecting = p.kind === "serial"
    ? "Conectando… a placa reinicia ao abrir a porta."
    : "Conectando ao dispositivo BLE…";
  const status =
    p.status === "offline" ? "Desconectado. Usando o simulador local." :
    p.status === "connecting" ? connecting :
    p.hasState ? "Online. A tela espelha o hardware." :
    "Online. Aguardando o estado do firmware (confira o #define PLC_DEBUG).";
  const unsupported = p.kind === "serial"
    ? "Web Serial não está disponível aqui. Use Chrome ou Edge no desktop, em HTTPS ou localhost."
    : "Web Bluetooth não está disponível aqui. Use Chrome ou Edge (desktop ou Android), em HTTPS ou localhost.";

  return (
    <section className="panel">
      <h2>ESP32</h2>

      <label className="field">
        <span>Conexão</span>
        <select value={p.kind} disabled={p.status !== "offline"} onChange={(e) => p.onKind(e.target.value as TransportKind)}>
          {TRANSPORT_KINDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>

      {!p.supported && <p className="msg warn">{unsupported}</p>}

      <div className="actions link-actions">
        {p.status === "offline"
          ? <button className="primary" onClick={p.onConnect} disabled={!p.supported}>Conectar</button>
          : <button onClick={p.onDisconnect}>Desconectar</button>}
        <button onClick={p.onUpload} disabled={p.status !== "online" || p.uploading || !!p.programError}>
          {p.uploading ? "Enviando…" : "Enviar ao ESP32"}
        </button>
      </div>

      <p className="hint">{status}</p>
      {p.status === "online" && <p className="hint">{SYNC_TEXT[p.sync]}</p>}

      {p.status === "online" && (
        <label className="check" title="Desligado: depois de um envio (e ao ligar a placa) o programa fica em STOP até você clicar em Executar">
          <input type="checkbox" checked={p.autorun ?? true} disabled={p.autorun === null}
            onChange={(e) => p.onAutorun(e.target.checked)} />
          Iniciar em RUN após enviar / ligar
        </label>
      )}

      {p.programError && <p className="msg error">Programa inválido: {p.programError}</p>}
      {p.error && <p className="msg error">{p.error}</p>}
      {p.notice && <p className="msg ok">{p.notice}</p>}

      {p.log.length > 0 && (
        <details>
          <summary className="hint">Log ({p.log.length})</summary>
          <div className="log">{[...p.log].reverse().map((l, i) => <div key={i}>{l}</div>)}</div>
          <div className="actions"><button className="mini" onClick={p.onClearLog}>Limpar log</button></div>
        </details>
      )}
    </section>
  );
}