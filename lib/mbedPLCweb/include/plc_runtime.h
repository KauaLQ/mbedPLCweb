#ifndef PLC_RUNTIME_H
#define PLC_RUNTIME_H

#include "ladder_types.h"

// Modos de operação:
//   STOP  : lógica parada, saídas desligadas (entradas continuam sendo lidas para monitoramento)
//   RUN   : executa o scan normalmente
//   ERROR : falha detectada (ex.: scan estourou o limite); comporta-se como STOP até receber STOP/RESET
enum PlcMode : uint8_t { MODE_STOP, MODE_RUN, MODE_ERROR };

// Entrega um programa já validado ao PLC (pode ser chamada de qualquer task).
// O PLC passa a usá-lo no início do próximo scan; `run` decide se entra em RUN ou fica em STOP.
// A função assume a posse do ponteiro.
void submitProgram(Program *program, bool run);

// Pede uma troca de modo (qualquer task). A troca acontece no início do próximo scan.
// MODE_STOP também limpa um ERRO; MODE_RUN em ERRO é ignorado (precisa de STOP/RESET antes).
void requestMode(PlcMode mode);

PlcMode currentMode();
char modeLetter();          // 'R', 'S' ou 'E' (usado na linha de estado)

// Um ciclo de scan completo. Chamar somente a partir do plcTask.
void executePLC();

#endif