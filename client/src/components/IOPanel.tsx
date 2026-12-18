import { useState } from "react";
import { fmtDuty } from "../engine/format";
import type { Snapshot } from "../engine/plc";

interface Props {
  snap: Snapshot;
  symbols?: Record<string, string>;     // nomes simbólicos aparecem ao lado da tag
  online: boolean;      // true = entradas/saídas vêm do hardware (somente leitura)
  setInput: (i: number, v: boolean) => void;
  setAnalog: (i: number, v: number) => void;
}

export function IOPanel({ snap, symbols, online, setInput, setAnalog }: Props) {
  // false = botão (momentâneo) | true = chave (mantém a posição)
  const [latched, setLatched] = useState<boolean[]>(() => snap.inputs.map(() => false));

  const toggleMode = (i: number) => {
    setLatched((l) => l.map((v, k) => (k === i ? !v : v)));
    setInput(i, false);
  };
  const name = (tag: string) => symbols?.[tag]?.trim();

  return (
    <section className="panel">
      <h2>{online ? "Entradas · hardware" : "Entradas"}</h2>
      <div className="io-list">
        {snap.inputs.map((on, i) => (
          <div className="io-row" key={i}>
            <span className={on ? "lamp on" : "lamp"} />
            <button
              className={on ? "push active" : "push"}
              disabled={online}
              title={name(`I${i}`) ? `I${i} · ${name(`I${i}`)}` : `I${i}`}
              onPointerDown={(e) => {
                if (latched[i]) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                setInput(i, true);
              }}
              onPointerUp={() => { if (!latched[i]) setInput(i, false); }}
              onPointerCancel={() => { if (!latched[i]) setInput(i, false); }}
              onClick={() => { if (latched[i]) setInput(i, !on); }}
            >
              I{i}{name(`I${i}`) && <span className="symname"> · {name(`I${i}`)}</span>}
            </button>
            <button className="mini" disabled={online} onClick={() => toggleMode(i)} title="Alternar entre botão (momentâneo) e chave (retentiva)">
              {latched[i] ? "chave" : "botão"}
            </button>
          </div>
        ))}
      </div>

      <h2>Analógicas</h2>
      {snap.analog.map((v, i) => (
        <label className="analog" key={i}>
          <span className="mono">A{i}</span>
          <input type="range" min={0} max={4095} value={v} disabled={online} onChange={(e) => setAnalog(i, Number(e.target.value))} />
          <span className="mono value">{v}</span>
        </label>
      ))}
      <p className="hint">Valores em mV (0–4095)</p>

      <h2>{online ? "Saídas · hardware" : "Saídas"}</h2>
      <div className="io-list outs">
        {snap.outputs.map((on, i) => (
          <div className="io-row" key={i}>
            <span className={on ? "lamp out on" : "lamp out"} />
            <span className="mono">Q{i}{name(`Q${i}`) && <span className="symname"> · {name(`Q${i}`)}</span>}</span>
          </div>
        ))}
      </div>

      <h2>{online ? "PWM · hardware" : "PWM"}</h2>
      <div className="io-list">
        {snap.pwm.map((p, i) => (
          <div className="pwm-row" key={i} title={p.freq > 0 ? `P${i} · ${p.freq} Hz` : `P${i}`}>
            <span className={p.EN ? "lamp out on" : "lamp out"} />
            <span className="mono">P{i}{name(`P${i}`) && <span className="symname"> · {name(`P${i}`)}</span>}</span>
            <span className="duty-bar"><span style={{ width: `${p.duty / 10}%` }} /></span>
            <span className="mono value">{fmtDuty(p.duty)} %</span>
          </div>
        ))}
      </div>
    </section>
  );
}