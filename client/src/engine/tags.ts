import type { OutputType } from "./types";

export const NUM = { I: 4, Q: 4, M: 4, T: 4, C: 4, A: 4, P: 2 } as const;

// Faixa de frequência do PWM (Hz), espelhada do firmware (io_manager.h)
export const PWM_FREQ_MIN = 2;
export const PWM_FREQ_MAX = 40000;

const range = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i}`);
const fields = (p: string, n: number, f: string[]) =>
  range(p, n).flatMap((t) => f.map((x) => `${t}.${x}`));

// Listas usadas pelos <select> do inspetor: só existem tags válidas
export const TAGS = {
  contact: [
    ...range("I", NUM.I), ...range("Q", NUM.Q), ...range("M", NUM.M),
    ...fields("T", NUM.T, ["EN", "TT", "DN"]), ...fields("C", NUM.C, ["DN"]),
    ...fields("P", NUM.P, ["EN"]),
  ],
  value: [
    ...range("A", NUM.A),
    ...fields("T", NUM.T, ["ACC", "PRE"]), ...fields("C", NUM.C, ["ACC", "PRE"]),
    ...fields("P", NUM.P, ["DUTY"]),
  ],
  writable: [...range("Q", NUM.Q), ...range("M", NUM.M)],
  timer: range("T", NUM.T),
  counter: range("C", NUM.C),
  pwm: range("P", NUM.P),
};

// Tags que podem ganhar nome simbólico (uma por elemento físico/interno)
export const BASE_TAGS = [
  ...range("I", NUM.I), ...range("Q", NUM.Q), ...range("M", NUM.M),
  ...range("T", NUM.T), ...range("C", NUM.C), ...range("A", NUM.A), ...range("P", NUM.P),
];
export const MAX_SYMBOL_LEN = 12;

export const tagBase = (tag: string) => tag.split(".")[0];

// "T0.DN" com T0 = "Bomba" -> "Bomba.DN"; sem nome -> null
export function symbolOf(tag: string, symbols?: Record<string, string>): string | null {
  const base = tagBase(tag);
  const name = symbols?.[base]?.trim();
  return name ? name + tag.slice(base.length) : null;
}

// Texto dos <select>: "I0 · Partida"
export const tagLabel = (tag: string, symbols?: Record<string, string>) => {
  const s = symbolOf(tag, symbols);
  return s ? `${tag} · ${s}` : tag;
};

export function pinsForOutput(type: OutputType): string[] {
  if (type === "TON" || type === "TOF" || type === "RES_TIMER") return TAGS.timer;
  if (type === "CTU" || type === "RES_COUNTER") return TAGS.counter;
  if (type === "PWM") return TAGS.pwm;
  return TAGS.writable;
}

export const needsPreset = (t: OutputType) => t === "TON" || t === "TOF" || t === "CTU";

export type TagKind = "const" | "I" | "Q" | "M" | "T" | "C" | "A" | "P";
export interface TagRef { kind: TagKind; index: number; field: string; value: number }

const cache = new Map<string, TagRef | null>();

// Mesma regra do firmware: "I0", "T0.DN", "C1.ACC", "A0", "P1.DUTY" ou número literal
export function resolveTag(name: string): TagRef | null {
  if (cache.has(name)) return cache.get(name)!;
  let ref: TagRef | null = null;

  if (/^-?\d+$/.test(name)) {
    ref = { kind: "const", index: 0, field: "", value: parseInt(name, 10) };
  } else {
    const m = /^([IQMTCAP])(\d+)(?:\.(EN|TT|DN|ACC|PRE|DUTY))?$/.exec(name);
    if (m) {
      const kind = m[1] as Exclude<TagKind, "const">;
      const index = parseInt(m[2], 10);
      const field = m[3] ?? "";
      const okField = field === ""
        || (kind === "T" && field !== "DUTY")
        || (kind === "C" && (field === "DN" || field === "ACC" || field === "PRE"))
        || (kind === "P" && (field === "EN" || field === "DUTY"));
      if (index < NUM[kind] && okField) ref = { kind, index, field, value: 0 };
    }
  }
  cache.set(name, ref);
  return ref;
}