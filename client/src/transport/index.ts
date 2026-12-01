import type { Transport } from "./transport";
import { WebBluetoothTransport, webBluetoothSupported } from "./webBluetooth";
import { WebSerialTransport, webSerialSupported } from "./webSerial";

// Meios de comunicação disponíveis. Para acrescentar outro: implementar Transport e listar aqui.
export type TransportKind = "serial" | "ble";
export const TRANSPORT_KINDS: [TransportKind, string][] = [
  ["serial", "USB · Web Serial"],
  ["ble", "Bluetooth · BLE"],
];

const KEY = "mbedplc.transport";

export const createTransports = (): Record<TransportKind, Transport> => ({
  serial: new WebSerialTransport(),
  ble: new WebBluetoothTransport(),
});

export const transportSupported = (k: TransportKind) => (k === "serial" ? webSerialSupported() : webBluetoothSupported());

export function initialTransportKind(): TransportKind {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "serial" || v === "ble") return v;
  } catch { /* ignora */ }
  return "serial";
}

export function saveTransportKind(k: TransportKind) {
  try { localStorage.setItem(KEY, k); } catch { /* ignora */ }
}