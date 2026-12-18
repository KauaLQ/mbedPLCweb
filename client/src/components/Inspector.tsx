import { fmtDuty } from "../engine/format";
import { PWM_FREQ_MAX, PWM_FREQ_MIN, TAGS, needsPreset, pinsForOutput, tagLabel } from "../engine/tags";
import type { CmpOp, LogicNode, Output, OutputType, Program } from "../engine/types";
import {
  addNode, convertNode, deleteNode, deleteOutput, editNode, editOutput, findNode, moveOutput,
  type Selection,
} from "../editor/tree";

export type { Selection };

interface Props {
  program: Program;
  sel: Selection;
  // `key` agrupa edições seguidas (digitar um número) num único passo do desfazer
  onProgram: (p: Program, key?: string) => void;
  onSelect: (s: Selection) => void;
}

const OUTPUT_LABELS: [OutputType, string][] = [
  ["COIL", "COIL · Bobina"], ["SET", "SET · Liga e retém"], ["RESET", "RESET · Desliga"],
  ["TON", "TON · Timer com atraso p/ ligar"], ["TOF", "TOF · Timer com atraso p/ desligar"],
  ["CTU", "CTU · Contador crescente"], ["PWM", "PWM · Saída por largura de pulso"],
  ["RES_TIMER", "RES_TIMER · Zera timer"], ["RES_COUNTER", "RES_COUNTER · Zera contador"],
];
const CMP_OPS: CmpOp[] = [">", "<", ">=", "<=", "==", "!="];
const isConst = (s: string) => /^-?\d+$/.test(s);

function Select({ value, options, onChange }: { value: string; options: (string | [string, string])[]; onChange: (v: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => {
        const [v, label] = typeof o === "string" ? [o, o] : o;
        return <option key={v} value={v}>{label}</option>;
      })}
    </select>
  );
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="field"><span>{label}</span>{children}</label>
);

export function Inspector({ program, sel, onProgram, onSelect }: Props) {
  const symbols = program.symbols;
  // Listas de tags com o nome simbólico ao lado ("I0 · Partida")
  const withNames = (tags: string[]): [string, string][] => tags.map((t) => [t, tagLabel(t, symbols)]);

  const rungIndex = sel ? program.lines.findIndex((r) => r.id === sel.rungId) : -1;
  const rung = rungIndex >= 0 ? program.lines[rungIndex] : null;

  const empty = (
    <section className="panel">
      <h2>Inspetor</h2>
      <p className="hint">
        Clique em um contato ou em uma instrução de saída para editar.
        Use <b>+ Série</b> e <b>+ Paralelo</b> para montar a lógica da linha. Pressione <b>?</b> para ver os atalhos.
      </p>
    </section>
  );
  if (!sel || !rung) return empty;

  // ---------------- saída selecionada ----------------
  if (sel.kind === "output") {
    const o = rung.outputs.find((x) => x.id === sel.id);
    if (!o) return empty;
    const oi = rung.outputs.indexOf(o);
    const patch = (p: Partial<Output>, key?: string) => onProgram(editOutput(program, rung.id, o.id, p), key);
    const duty = o.duty ?? "0";
    return (
      <section className="panel">
        <h2>Saída · Linha {rungIndex + 1}</h2>
        <Field label="Instrução"><Select value={o.type} options={OUTPUT_LABELS} onChange={(v) => patch({ type: v as OutputType })} /></Field>
        <Field label="Tag"><Select value={o.pin} options={withNames(pinsForOutput(o.type))} onChange={(v) => patch({ pin: v })} /></Field>
        {needsPreset(o.type) && (
          <Field label={o.type === "CTU" ? "Preset (contagens)" : "Preset (ms)"}>
            <input type="number" min={0} value={o.preset ?? 0}
              onChange={(e) => patch({ preset: Math.max(0, parseInt(e.target.value, 10) || 0) }, `preset:${o.id}`)} />
          </Field>
        )}
        {o.type === "PWM" && (
          <>
            <Field label={`Frequência (Hz, ${PWM_FREQ_MIN}–${PWM_FREQ_MAX})`}>
              <input type="number" min={PWM_FREQ_MIN} max={PWM_FREQ_MAX} value={o.freq ?? 1000}
                onChange={(e) => patch({ freq: Math.max(0, parseInt(e.target.value, 10) || 0) }, `freq:${o.id}`)} />
            </Field>
            <Field label="Duty">
              <Select
                value={isConst(duty) ? "__const" : duty}
                options={[["__const", "Constante"], ...withNames(TAGS.value)]}
                onChange={(v) => patch(v === "__const"
                  ? { duty: "500", max: undefined }
                  : { duty: v, max: isConst(duty) ? (v.startsWith("A") ? 3300 : 1000) : o.max })}
              />
            </Field>
            {isConst(duty) ? (
              <Field label="Valor (‰, 0–1000)">
                <input type="number" min={0} max={1000} value={duty}
                  onChange={(e) => patch({ duty: String(Math.min(1000, Math.max(0, parseInt(e.target.value, 10) || 0))) }, `duty:${o.id}`)} />
              </Field>
            ) : (
              <Field label="Fim de escala (= 100 %)">
                <input type="number" min={1} value={o.max ?? 1000}
                  onChange={(e) => patch({ max: Math.max(1, parseInt(e.target.value, 10) || 1) }, `max:${o.id}`)} />
              </Field>
            )}
            <p className="hint">
              {isConst(duty)
                ? `Duty fixo: ${fmtDuty(Number(duty))} % do período.`
                : "Duty = valor × 1000 ÷ fim de escala, limitado a 0–100 %. Ex.: A0 (mV) com fim de escala 3300."}
              {" "}Com a linha desligada a saída fica em nível baixo.
            </p>
          </>
        )}
        <div className="actions">
          <button onClick={() => onProgram(moveOutput(program, rung.id, o.id, -1))} disabled={oi === 0} title="Mover para cima (Alt+↑)">↑</button>
          <button onClick={() => onProgram(moveOutput(program, rung.id, o.id, 1))} disabled={oi === rung.outputs.length - 1} title="Mover para baixo (Alt+↓)">↓</button>
          <button className="danger" onClick={() => { onProgram(deleteOutput(program, rung.id, o.id)); onSelect(null); }}>Excluir</button>
        </div>
      </section>
    );
  }

  // ---------------- elemento de lógica selecionado ----------------
  const node = findNode(rung.logic, sel.id);
  if (!node || node.type === "OP") return empty;
  const edit = (fn: (n: LogicNode) => LogicNode, key?: string) => onProgram(editNode(program, rung.id, node.id, fn), key);
  const add = (op: "AND" | "OR") => {
    const [p, newId] = addNode(program, rung.id, node.id, op);
    onProgram(p);
    onSelect({ rungId: rung.id, kind: "node", id: newId });
  };

  return (
    <section className="panel">
      <h2>Elemento · Linha {rungIndex + 1}</h2>
      <Field label="Tipo">
        <Select
          value={node.type}
          options={[["CONTACT", "Contato"], ["R_TRIG", "Borda de subida (R_TRIG)"], ["F_TRIG", "Borda de descida (F_TRIG)"], ["COMPARE", "Comparação"]]}
          onChange={(v) => edit((n) => convertNode(n, v as "CONTACT" | "R_TRIG" | "F_TRIG" | "COMPARE"))}
        />
      </Field>

      {node.type === "CONTACT" && (
        <>
          <Field label="Tag"><Select value={node.pin} options={withNames(TAGS.contact)} onChange={(v) => edit((n) => ({ ...n, pin: v }) as LogicNode)} /></Field>
          <Field label="Modo">
            <Select value={node.mode} options={[["NO", "NO · Normalmente aberto"], ["NC", "NC · Normalmente fechado"]]}
              onChange={(v) => edit((n) => ({ ...n, mode: v }) as LogicNode)} />
          </Field>
        </>
      )}

      {(node.type === "R_TRIG" || node.type === "F_TRIG") && (
        <Field label="Tag"><Select value={node.pin} options={withNames(TAGS.contact)} onChange={(v) => edit((n) => ({ ...n, pin: v }) as LogicNode)} /></Field>
      )}

      {node.type === "COMPARE" && (
        <>
          <Field label="Esquerda"><Select value={node.left} options={withNames(TAGS.value)} onChange={(v) => edit((n) => ({ ...n, left: v }) as LogicNode)} /></Field>
          <Field label="Operador"><Select value={node.op} options={CMP_OPS} onChange={(v) => edit((n) => ({ ...n, op: v }) as LogicNode)} /></Field>
          <Field label="Direita">
            <Select
              value={isConst(node.right) ? "__const" : node.right}
              options={[["__const", "Constante"], ...withNames(TAGS.value)]}
              onChange={(v) => edit((n) => ({ ...n, right: v === "__const" ? "0" : v }) as LogicNode)}
            />
          </Field>
          {isConst(node.right) && (
            <Field label="Valor">
              <input type="number" value={node.right}
                onChange={(e) => edit((n) => ({ ...n, right: String(parseInt(e.target.value, 10) || 0) }) as LogicNode, `cmp:${node.id}`)} />
            </Field>
          )}
        </>
      )}

      <div className="actions">
        <button onClick={() => add("AND")} title="Atalho: S">+ Série</button>
        <button onClick={() => add("OR")} title="Atalho: P">+ Paralelo</button>
        <button className="danger" onClick={() => { onProgram(deleteNode(program, rung.id, node.id)); onSelect(null); }} title="Atalho: Delete">Excluir</button>
      </div>
    </section>
  );
}