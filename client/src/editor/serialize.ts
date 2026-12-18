import { BASE_TAGS, MAX_SYMBOL_LEN, PWM_FREQ_MAX, PWM_FREQ_MIN, TAGS, needsPreset, pinsForOutput } from "../engine/tags";
import type { CmpOp, LogicNode, Mode, Output, OutputType, Program, Rung } from "../engine/types";
import { normalize, uid } from "./tree";

// Limites espelhados do firmware (main.cpp e ladder_parser.cpp)
export const MAX_PROGRAM_BYTES = 8192;
export const MAX_DEPTH = 8;
const MAX_RAW_CHARS = 1_000_000;     // proteção contra colar um arquivo gigante
const MAX_LONG = 2147483647;         // long de 32 bits do ESP32
const MAX_COMMENT = 200;

const CMP_OPS: CmpOp[] = [">", "<", ">=", "<=", "==", "!="];
const OUTPUT_TYPES: OutputType[] = ["COIL", "SET", "RESET", "TON", "TOF", "CTU", "PWM", "RES_TIMER", "RES_COUNTER"];

export type ExportResult = { ok: true; json: string; bytes: number } | { ok: false; error: string };
export type ImportResult = { ok: true; program: Program; bytes: number } | { ok: false; error: string };

const byteLength = (s: string) => new TextEncoder().encode(s).length;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------- Program -> JSON ----------------
// Mesma estrutura do firmware, sem o campo `id` (que existe apenas na interface).
// Com `withMeta`, acrescenta nomes simbólicos e comentários (arquivo de projeto: o firmware ignora, mas não precisa recebê-los).
function nodeOut(n: LogicNode): object {
  switch (n.type) {
    case "CONTACT": return { type: n.type, pin: n.pin, mode: n.mode };
    case "R_TRIG":
    case "F_TRIG":  return { type: n.type, pin: n.pin };
    case "COMPARE": return { type: n.type, left: n.left, op: n.op, right: n.right };
    case "OP":      return { type: n.type, op: n.op, nodes: n.nodes.map(nodeOut) };
  }
}

function outputOut(o: Output): object {
  const base = { type: o.type, pin: o.pin };
  if (o.type === "PWM") {
    return {
      ...base, freq: o.freq ?? 0, duty: o.duty ?? "0",
      ...(o.max !== undefined && o.max !== 1000 ? { max: o.max } : {}),
    };
  }
  return needsPreset(o.type) ? { ...base, preset: o.preset ?? 0 } : base;
}

function build(p: Program, withMeta: boolean) {
  const symbols = p.symbols && Object.keys(p.symbols).length > 0 ? p.symbols : null;
  return {
    lines: p.lines.map((r) => ({
      ...(withMeta && r.comment ? { comment: r.comment } : {}),
      logic: nodeOut(r.logic),
      outputs: r.outputs.map(outputOut),
    })),
    ...(withMeta && symbols ? { symbols } : {}),
  };
}

const toFirmware = (p: Program) => build(p, false);

// Chave da lógica: muda quando o programa executável muda (ids incluídos), não com comentários ou nomes.
// Evita zerar a simulação quando só se digita um comentário.
export const logicKey = (p: Program) =>
  JSON.stringify(p.lines, (k, v) => (k === "comment" ? undefined : v));

// Gera o JSON e confere com a MESMA validação do import: se passou aqui, o firmware aceita.
// `bytes` é sempre o tamanho do payload compacto do firmware (o que de fato vai ao ESP32).
export function exportProgram(program: Program, pretty = false, withMeta = false): ExportResult {
  const compact = JSON.stringify(toFirmware(program));
  const check = importProgram(compact);
  if (!check.ok) return check;
  const obj = build(program, withMeta);
  return { ok: true, json: withMeta || pretty ? JSON.stringify(obj, null, pretty ? 2 : undefined) : compact, bytes: check.bytes };
}

// ---------------- JSON -> Program (equivalente ao parseProgram do firmware) ----------------
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);

const tagError = (name: string) => new Error(`Tag inválida ou não permitida: "${name}"`);

function boolTag(v: unknown): string {
  const name = text(v);
  if (!TAGS.contact.includes(name)) throw tagError(name);
  return name;
}

// Aceita número direto no JSON (2500) ou string ("2500", "T0.ACC", "A0"); devolve sempre string
function valueTag(v: unknown): string {
  if (typeof v === "number") {
    if (!Number.isInteger(v) || Math.abs(v) > MAX_LONG) throw new Error(`COMPARE: número inválido (${v})`);
    return String(v);
  }
  const name = text(v);
  const isConst = /^-?\d+$/.test(name) && Math.abs(parseInt(name, 10)) <= MAX_LONG;
  if (!isConst && !TAGS.value.includes(name)) throw tagError(name);
  return name;
}

function parseNode(v: unknown, depth: number): LogicNode {
  if (depth > MAX_DEPTH) throw new Error(`aninhamento de OP excede o limite (${MAX_DEPTH})`);
  if (!isObj(v)) throw new Error("nó de lógica ausente ou inválido");
  const type = text(v.type);
  const id = uid();

  if (type === "CONTACT") {
    const m = text(v.mode, "NO");
    if (m !== "NO" && m !== "NC") throw new Error(`modo inválido: ${m}`);
    const mode: Mode = m === "NC" ? "NC" : "NO";
    return { id, type: "CONTACT", pin: boolTag(v.pin), mode };
  }

  if (type === "R_TRIG" || type === "F_TRIG") {
    return { id, type, pin: boolTag(v.pin) };
  }

  if (type === "COMPARE") {
    const op = text(v.op);
    if (!CMP_OPS.includes(op as CmpOp)) throw new Error(`operador de comparação inválido: ${op}`);
    return { id, type: "COMPARE", left: valueTag(v.left), op: op as CmpOp, right: valueTag(v.right) };
  }

  if (type === "OP") {
    const op = text(v.op);
    if (op !== "AND" && op !== "OR") throw new Error(`operador lógico inválido: ${op}`);
    const children = v.nodes;
    if (!Array.isArray(children) || children.length === 0) throw new Error("OP sem filhos");
    return {
      id, type: "OP", op: op === "AND" ? "AND" : "OR",
      nodes: (children as unknown[]).map((c) => parseNode(c, depth + 1)),
    };
  }

  throw new Error(`tipo de nó desconhecido: "${type}"`);
}

function parseOutput(v: unknown): Output {
  if (!isObj(v)) throw new Error("saída inválida");
  const type = text(v.type, "COIL");
  if (!OUTPUT_TYPES.includes(type as OutputType)) throw new Error(`tipo de saída desconhecido: ${type}`);
  const t = type as OutputType;

  const pin = text(v.pin);
  if (!pinsForOutput(t).includes(pin)) throw tagError(pin);   // COIL/SET/RESET: Q e M | TON/TOF: T | CTU: C | PWM: P

  const out: Output = { id: uid(), type: t, pin };
  if (needsPreset(t)) {
    const p = v.preset;
    if (typeof p !== "number" || !Number.isInteger(p) || p < 0 || p > MAX_LONG) {
      throw new Error(`preset ausente ou inválido em ${pin}`);
    }
    out.preset = p;
  }

  if (t === "PWM") {
    const f = v.freq;
    if (typeof f !== "number" || !Number.isInteger(f) || f < PWM_FREQ_MIN || f > PWM_FREQ_MAX) {
      throw new Error(`frequência PWM inválida em ${pin} (${PWM_FREQ_MIN} a ${PWM_FREQ_MAX} Hz)`);
    }
    out.freq = f;
    out.duty = valueTag(v.duty);                 // número ou tag de valor; ausente vira erro de tag
    if (v.max !== undefined) {
      const m = v.max;
      if (typeof m !== "number" || !Number.isInteger(m) || m < 1 || m > MAX_LONG) {
        throw new Error(`fim de escala PWM inválido em ${pin}`);
      }
      out.max = m;
    }
  }
  return out;
}

function parseRung(v: unknown): Rung {
  if (!isObj(v)) throw new Error("linha inválida");
  const logic = normalize(parseNode(v.logic, 0));
  const raw = v.outputs;                                  // outputs é opcional
  if (raw !== undefined && !Array.isArray(raw)) throw new Error("'outputs' deve ser uma lista");
  const outputs = ((raw as unknown[] | undefined) ?? []).map(parseOutput);
  const rung: Rung = { id: uid(), logic, outputs };
  if (typeof v.comment === "string" && v.comment) rung.comment = v.comment.slice(0, MAX_COMMENT);   // só do arquivo de projeto
  return rung;
}

function parseSymbols(v: unknown): Record<string, string> | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new Error("'symbols' deve ser um objeto");
  const symbols: Record<string, string> = {};
  for (const [tag, name] of Object.entries(v)) {
    if (!BASE_TAGS.includes(tag)) throw new Error(`símbolo para tag inexistente: "${tag}"`);
    if (typeof name !== "string") throw new Error(`nome inválido para ${tag}`);
    if (name.trim()) symbols[tag] = name.trim().slice(0, MAX_SYMBOL_LEN);
  }
  return symbols;
}

export function importProgram(source: string): ImportResult {
  if (source.length > MAX_RAW_CHARS) return { ok: false, error: "Arquivo grande demais." };

  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (e) {
    return { ok: false, error: `JSON inválido: ${errText(e)}` };
  }

  try {
    const lines = isObj(raw) ? raw.lines : undefined;
    if (!Array.isArray(lines)) throw new Error("campo 'lines' ausente ou inválido");
    const program: Program = {
      lines: (lines as unknown[]).map((l, i) => {
        try { return parseRung(l); } catch (e) { throw new Error(`Linha ${i + 1}: ${errText(e)}`); }
      }),
    };
    const symbols = parseSymbols((raw as Obj).symbols);
    if (symbols) program.symbols = symbols;

    const bytes = byteLength(JSON.stringify(toFirmware(program)));
    if (bytes > MAX_PROGRAM_BYTES) {
      throw new Error(`programa com ${bytes} bytes excede o máximo de ${MAX_PROGRAM_BYTES} bytes`);
    }
    return { ok: true, program, bytes };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}