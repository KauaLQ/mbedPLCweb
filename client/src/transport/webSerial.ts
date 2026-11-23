import { TransportError, errorMessage, type CloseInfo, type Transport } from "./transport";

const BAUD = 115200;        // mesmo valor do monitor_speed do firmware
const MAX_LINE = 2048;      // lixo sem quebra de linha não pode crescer sem limite

// Tipos mínimos da Web Serial API (evita depender de @types/w3c-web-serial)
interface SerialPortLike extends EventTarget {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}
interface SerialLike { requestPort(): Promise<SerialPortLike> }

const getSerial = () => (navigator as unknown as { serial?: SerialLike }).serial;
export const webSerialSupported = () => typeof navigator !== "undefined" && !!getSerial();
const errName = (e: unknown) => (e instanceof DOMException ? e.name : "");

export class WebSerialTransport implements Transport {
  readonly kind = "web-serial";

  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private loop: Promise<void> = Promise.resolve();
  private lineCbs = new Set<(line: string) => void>();
  private closeCbs = new Set<(info: CloseInfo) => void>();

  onLine(cb: (line: string) => void) {
    this.lineCbs.add(cb);
    return () => { this.lineCbs.delete(cb); };
  }

  onClose(cb: (info: CloseInfo) => void) {
    this.closeCbs.add(cb);
    return () => { this.closeCbs.delete(cb); };
  }

  async connect() {
    const serial = getSerial();
    if (!serial) {
      throw new TransportError("unsupported", "Este navegador não suporta Web Serial. Use Chrome ou Edge no desktop, em HTTPS ou localhost.");
    }
    if (this.port) throw new TransportError("busy", "Já existe uma conexão aberta.");

    let port: SerialPortLike;
    try {
      port = await serial.requestPort();      // abre o seletor de porta (exige clique do usuário)
    } catch (e) {
      const n = errName(e);
      if (n === "NotFoundError") throw new TransportError("no-port", "Nenhuma porta foi selecionada.");
      if (n === "SecurityError" || n === "NotAllowedError") {
        throw new TransportError("denied", "O navegador bloqueou o acesso à porta serial (permissão negada ou página sem HTTPS/localhost).");
      }
      throw new TransportError("io", `Não foi possível listar as portas: ${errorMessage(e)}`);
    }

    try {
      await port.open({ baudRate: BAUD });
    } catch (e) {
      const n = errName(e);
      if (n === "NetworkError" || n === "InvalidStateError") {
        throw new TransportError("busy", "Não foi possível abrir a porta: ela está em uso. Feche o monitor serial (PlatformIO/Arduino) ou outra aba e tente de novo.");
      }
      throw new TransportError("io", `Falha ao abrir a porta: ${errorMessage(e)}`);
    }

    if (!port.readable || !port.writable) {
      await port.close().catch(() => undefined);
      throw new TransportError("io", "A porta abriu sem canais de leitura/escrita.");
    }

    this.port = port;
    this.reader = port.readable.getReader();
    this.writer = port.writable.getWriter();
    port.addEventListener("disconnect", this.onPortGone);
    this.loop = this.readLoop(this.reader);
  }

  async disconnect() {
    await this.finish(false, "Desconectado.");
  }

  async write(text: string) {
    if (!this.writer) throw new TransportError("io", "Porta não conectada.");
    try {
      await this.writer.write(new TextEncoder().encode(text));
    } catch (e) {
      throw new TransportError("io", `Falha ao enviar: ${errorMessage(e)}`);
    }
  }

  // ---------------- internos ----------------
  private onPortGone = () => {
    void this.finish(true, "Dispositivo desconectado (cabo removido?).");
  };

  // Lê bytes, junta em texto e só emite linhas completas; o resto fica no buffer
  private async readLoop(reader: ReadableStreamDefaultReader<Uint8Array>) {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (line) this.emitLine(line);
        }
        if (buf.length > MAX_LINE) buf = "";
      }
    } catch {
      /* erro de leitura (cabo removido, overflow): tratado como queda logo abaixo */
    } finally {
      reader.releaseLock();
    }
    // Se ainda há porta registrada, ninguém pediu para fechar: foi uma queda
    if (this.port) void this.finish(true, "A conexão serial foi interrompida.");
  }

  private emitLine(line: string) {
    for (const cb of this.lineCbs) cb(line);
  }

  // Caminho único de encerramento (manual ou queda); só roda uma vez por conexão
  private async finish(abrupt: boolean, reason: string) {
    const port = this.port;
    if (!port) return;
    this.port = null;
    port.removeEventListener("disconnect", this.onPortGone);
    await this.teardown(port);
    for (const cb of this.closeCbs) cb({ abrupt, reason });
  }

  private async teardown(port: SerialPortLike) {
    try { await this.reader?.cancel(); } catch { /* já encerrado */ }
    await this.loop;                                   // o loop solta o lock do reader
    try { await this.writer?.close(); } catch { /* porta já sumiu */ }
    try { this.writer?.releaseLock(); } catch { /* idem */ }
    try { await port.close(); } catch { /* idem */ }
    this.reader = null;
    this.writer = null;
  }
}