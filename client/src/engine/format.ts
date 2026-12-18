// ms -> segundos com 1 casa (muda a cada 100 ms: evita a tela "saltitar")
export const fmtSec = (ms: number) => (ms / 1000).toFixed(1);

// duty em ‰ -> porcentagem com 1 casa (500 -> "50.0")
export const fmtDuty = (permille: number) => (permille / 10).toFixed(1);