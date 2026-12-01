import { LineBuffer } from "./lineBuffer";
import { TransportError, errorMessage, type CloseInfo, type Transport } from "./transport";

// Nordic UART Service: o mesmo que o firmware expõe (lib/mbedPLCweb/ble_link.cpp).
// Web Bluetooth exige UUIDs em minúsculas.
const NUS_SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
const NUS_RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";    // web -> ESP32 (write)
const NUS_TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";    // ESP32 -> web (notify)

const WRITE_CHUNK = 180;     // cabe no MTU negociado pelos navegadores atuais (o ESP32 aceita escrita longa se o MTU for menor)
const MIN_CHUNK = 20;        // recuo se uma escrita falhar: cabe até no MTU padrão de 23

// Tipos mínimos da Web Bluetooth API (evita depender de @types/web-bluetooth)
interface CharacteristicLike extends EventTarget {
  value?: DataView | null;
  startNotifications(): Promise<unknown>;
  stopNotifications(): Promise<unknown>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValue(value: BufferSource): Promise<void>;
}
interface ServiceLike { getCharacteristic(uuid: string): Promise<CharacteristicLike> }
interface GattServerLike {
  connected: boolean;
  connect(): Promise<GattServerLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<ServiceLike>;
}
interface DeviceLike extends EventTarget { name?: string; gatt?: GattServerLike }
interface BluetoothLike {
  requestDevice(options: { filters: { services: string[] }[] }): Promise<DeviceLike>;
}

const getBluetooth = () => (navigator as unknown as { bluetooth?: BluetoothLike }).bluetooth;
export const webBluetoothSupported = () => typeof navigator !== "undefined" && !!getBluetooth();
const errName = (e: unknown) => (e instanceof DOMException ? e.name : "");

export class WebBluetoothTransport implements Transport {
  readonly kind = "web-bluetooth";

  private device: DeviceLike | null = null;
  private rx: CharacteristicLike | null = null;
  private tx: CharacteristicLike | null = null;
  private decoder = new TextDecoder();
  private lines = new LineBuffer();
  private chunkSize = WRITE_CHUNK;
  private queue: Promise<void> = Promise.resolve();      // GATT não aceita duas operações ao mesmo tempo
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
    const bt = getBluetooth();
    if (!bt) {
      throw new TransportError("unsupported", "Este navegador não suporta Web Bluetooth. Use Chrome ou Edge (desktop ou Android), em HTTPS ou localhost. Safari/iOS e Firefox não suportam.");
    }
    if (this.device) throw new TransportError("busy", "Já existe uma conexão aberta.");

    // 1. escolha do dispositivo (exige clique do usuário)
    let device: DeviceLike;
    try {
      device = await bt.requestDevice({ filters: [{ services: [NUS_SERVICE] }] });
    } catch (e) {
      const n = errName(e);
      if (n === "NotFoundError") {
        if (errorMessage(e).toLowerCase().includes("adapter")) {
          throw new TransportError("io", "O Bluetooth do computador está desligado ou indisponível.");
        }
        throw new TransportError("no-port", "Nenhum dispositivo foi selecionado.");
      }
      if (n === "SecurityError" || n === "NotAllowedError") {
        throw new TransportError("denied", "O navegador bloqueou o Bluetooth (permissão negada ou página sem HTTPS/localhost).");
      }
      throw new TransportError("io", `Não foi possível procurar dispositivos: ${errorMessage(e)}`);
    }

    // 2. conexão GATT
    let server: GattServerLike;
    try {
      if (!device.gatt) throw new Error("GATT indisponível neste dispositivo");
      server = await device.gatt.connect();
    } catch (e) {
      throw new TransportError("io", `Falha ao conectar a ${device.name ?? "dispositivo"} (fora de alcance ou já em uso por outro cliente?): ${errorMessage(e)}`);
    }

    // 3. serviço e características
    let channels: { rx: CharacteristicLike; tx: CharacteristicLike };
    try {
      const service = await server.getPrimaryService(NUS_SERVICE);
      channels = { rx: await service.getCharacteristic(NUS_RX), tx: await service.getCharacteristic(NUS_TX) };
    } catch (e) {
      server.disconnect();
      const missing = errName(e) === "NotFoundError";
      throw new TransportError("io", missing
        ? "Este dispositivo não expõe o serviço do mbedPLC (firmware sem BLE?)."
        : `Falha ao ler os serviços BLE: ${errorMessage(e)}`);
    }

    // 4. notificações (telemetria e log)
    this.decoder = new TextDecoder();
    this.lines.clear();
    channels.tx.addEventListener("characteristicvaluechanged", this.onNotify);
    try {
      await channels.tx.startNotifications();
    } catch (e) {
      channels.tx.removeEventListener("characteristicvaluechanged", this.onNotify);
      server.disconnect();
      throw new TransportError("io", `Não foi possível ligar as notificações: ${errorMessage(e)}`);
    }

    this.device = device;
    this.rx = channels.rx;
    this.tx = channels.tx;
    this.chunkSize = WRITE_CHUNK;
    device.addEventListener("gattserverdisconnected", this.onGone);
  }

  async disconnect() {
    await this.finish(false, "Desconectado.");
  }

  write(text: string) {
    const run = this.queue.then(() => this.doWrite(text));
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ---------------- internos ----------------
  private onGone = () => {
    void this.finish(true, "Conexão BLE perdida (fora de alcance ou dispositivo desligado).");
  };

  // Cada notificação traz um pedaço qualquer do texto: remonta e só emite linhas completas
  private onNotify = (e: Event) => {
    const view = (e.target as CharacteristicLike).value;
    if (!view) return;
    const text = this.decoder.decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), { stream: true });
    for (const line of this.lines.push(text)) {
      for (const cb of this.lineCbs) cb(line);
    }
  };

  // Fatia o texto e envia em ordem, com resposta (confirmada pela camada ATT)
  private async doWrite(text: string) {
    const rx = this.rx;
    if (!rx || !this.device?.gatt?.connected) throw new TransportError("io", "Dispositivo BLE não conectado.");

    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length;) {
      if (!this.device?.gatt?.connected) throw new TransportError("io", "A conexão BLE caiu durante o envio.");
      const part = bytes.subarray(i, i + this.chunkSize);
      try {
        if (rx.writeValueWithResponse) await rx.writeValueWithResponse(part);
        else await rx.writeValue(part);
        i += part.length;
      } catch (e) {
        if (this.chunkSize > MIN_CHUNK) { this.chunkSize = MIN_CHUNK; continue; }   // MTU pequeno: repete o trecho em pedaços de 20 bytes
        throw new TransportError("io", `Falha ao enviar por BLE: ${errorMessage(e)}`);
      }
    }
  }

  // Caminho único de encerramento (manual ou queda); só roda uma vez por conexão
  private async finish(abrupt: boolean, reason: string) {
    const device = this.device;
    if (!device) return;
    const tx = this.tx;
    this.device = null;
    this.rx = null;
    this.tx = null;
    device.removeEventListener("gattserverdisconnected", this.onGone);
    tx?.removeEventListener("characteristicvaluechanged", this.onNotify);
    this.lines.clear();                                  // fragmento incompleto não vale na próxima conexão
    if (!abrupt) {
      try { await tx?.stopNotifications(); } catch { /* já desconectado */ }
    }
    try { device.gatt?.disconnect(); } catch { /* idem */ }
    for (const cb of this.closeCbs) cb({ abrupt, reason });
  }
}