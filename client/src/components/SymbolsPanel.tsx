import { BASE_TAGS, MAX_SYMBOL_LEN } from "../engine/tags";
import type { Program } from "../engine/types";
import { setSymbol } from "../editor/tree";

interface Props {
  program: Program;
  onProgram: (p: Program, key?: string) => void;
}

// Nomes simbólicos: só existem no editor (não vão para o ESP32); aparecem no desenho, nos selects e no painel de I/O
export function SymbolsPanel({ program, onProgram }: Props) {
  const symbols = program.symbols ?? {};
  const named = Object.keys(symbols).length;

  return (
    <section className="panel">
      <details>
        <summary className="panel-sum">Nomes das tags{named > 0 ? ` (${named})` : ""}</summary>
        <div className="symgrid">
          {BASE_TAGS.map((t) => (
            <label key={t} className="symrow">
              <span className="mono">{t}</span>
              <input
                type="text"
                maxLength={MAX_SYMBOL_LEN}
                value={symbols[t] ?? ""}
                placeholder="—"
                spellCheck={false}
                onChange={(e) => onProgram(setSymbol(program, t, e.target.value), `sym:${t}`)}
                onBlur={(e) => {                       // corta espaços das pontas ao sair do campo
                  const v = e.target.value.trim();
                  if (v !== e.target.value) onProgram(setSymbol(program, t, v), `sym:${t}`);
                }}
              />
            </label>
          ))}
        </div>
        <p className="hint">Até {MAX_SYMBOL_LEN} caracteres. Valem também para os campos (T0.DN → Bomba.DN).</p>
      </details>
    </section>
  );
}