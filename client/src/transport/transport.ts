// Meio de comunicação com o PLC. O resto do app só conhece esta interface,
// então Web Serial pode ser trocado (ou acompanhado) por BLE sem mexer na UI.
//
// O transporte entrega e recebe TEXTO e cuida do enquadramento em linhas
// (linhas parciais ficam no buffer até chegar o "\n"). O protocolo
// (<START>json<END>, linha de estado) fica em plcLink.ts.

export interface CloseInfo {
  abrupt: boolean;     // true = queda (cabo removido, erro de leitura); false = desconexão pedida
  reason: string;
}

export interface Transport {
  readonly kind: string;
  connect(): Promise<void>;            // lança TransportError
  disconnect(): Promise<void>;
  write(text: string): Promise<void>;
  onLine(cb: (line: string) => void): () => void;       // devolve a função de cancelar
  onClose(cb: (info: CloseInfo) => void): () => void;
}

export type TransportErrorCode = "unsupported" | "no-port" | "busy" | "denied" | "io";

export class TransportError extends Error {
  code: TransportErrorCode;
  constructor(code: TransportErrorCode, message: string) {
    super(message);
    this.name = "TransportError";
    this.code = code;
  }
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));