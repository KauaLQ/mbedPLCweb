// Modelo do programa: mesmas chaves do JSON do firmware (lines / logic / outputs).
// O campo `id` existe só na interface; o firmware simplesmente o ignora.

export type Mode = "NO" | "NC";
export type CmpOp = ">" | "<" | ">=" | "<=" | "==" | "!=";

export interface ContactNode { id: string; type: "CONTACT"; pin: string; mode: Mode }
export interface TrigNode    { id: string; type: "R_TRIG" | "F_TRIG"; pin: string }
export interface CompareNode { id: string; type: "COMPARE"; left: string; op: CmpOp; right: string }
export interface OpNode      { id: string; type: "OP"; op: "AND" | "OR"; nodes: LogicNode[] }
export type LogicNode = ContactNode | TrigNode | CompareNode | OpNode;

export type OutputType =
  | "COIL" | "SET" | "RESET"
  | "TON" | "TOF" | "CTU"
  | "RES_TIMER" | "RES_COUNTER";

export interface Output { id: string; type: OutputType; pin: string; preset?: number }
export interface Rung   { id: string; logic: LogicNode; outputs: Output[] }
export interface Program { lines: Rung[] }

// ---------------- estado real do hardware (modo online) ----------------
// Vem da linha de log do firmware: I=0100 Q=10 M=0001 T=110,000,000,000 C=2,0,0,0
export interface HwTimer { EN: boolean; TT: boolean; DN: boolean }
export interface HwState {
  inputs: boolean[];
  outputs: boolean[];
  memory: boolean[];
  timers: HwTimer[];
  counters: number[];     // ACC de cada contador
}