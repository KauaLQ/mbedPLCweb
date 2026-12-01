// Junta pedaços de texto (notificações BLE, por exemplo) e devolve só linhas completas.
// O resto fica guardado até chegar o "\n"; lixo sem quebra de linha não cresce sem limite.
export class LineBuffer {
  private buf = "";
  private readonly max: number;

  constructor(max = 2048) {
    this.max = max;
  }

  push(text: string): string[] {
    this.buf += text;
    const lines: string[] = [];
    for (let nl = this.buf.indexOf("\n"); nl >= 0; nl = this.buf.indexOf("\n")) {
      const line = this.buf.slice(0, nl).replace(/\r$/, "");
      this.buf = this.buf.slice(nl + 1);
      if (line) lines.push(line);
    }
    if (this.buf.length > this.max) this.buf = "";
    return lines;
  }

  clear() {
    this.buf = "";
  }
}