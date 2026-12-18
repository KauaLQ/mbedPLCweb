#include <Arduino.h>
#include <atomic>
#include "include/plc_runtime.h"
#include "include/ladder_executor.h"
#include "include/io_manager.h"
#include "include/plc_log.h"

// Um scan de 10 ms que passa disto (ex.: lógica enorme ou travada) vira ERRO.
// Folgado de propósito: gravar na flash pode atrasar o scan por dezenas de ms.
static const unsigned long SCAN_FAULT_US = 250000;

// Programa em execução: só o plcTask mexe nele
static Program *activeProgram = nullptr;
// Programa novo (já validado) esperando o próximo scan, e o modo que ele deve assumir
static std::atomic<Program*> pendingProgram{nullptr};
static std::atomic<bool> pendingRun{true};
// Pedido de troca de modo vindo de outra task (-1 = nenhum)
static std::atomic<int> requested{-1};
static std::atomic<uint8_t> mode{MODE_STOP};

void submitProgram(Program *program, bool run){
    pendingRun = run;
    // se havia um programa pendente que ninguém consumiu, descarta
    delete pendingProgram.exchange(program);
}

void requestMode(PlcMode m){ requested = (int)m; }
PlcMode currentMode(){ return (PlcMode)mode.load(); }

char modeLetter(){
    switch(currentMode()){
        case MODE_RUN:   return 'R';
        case MODE_ERROR: return 'E';
        default:         return 'S';
    }
}

// Zera o estado de borda dos nós: o primeiro scan depois de entrar em RUN só memoriza,
// senão um R_TRIG poderia disparar sozinho ao sair do STOP.
static void resetEdges(Node &n){
    n.prev = false;
    n.primed = false;
    for(auto &child : n.nodes) resetEdges(child);
}

static void enterMode(PlcMode m){
    resetPLCState();        // saídas, memórias, timers e contadores zerados (e força a impressão do estado)
    if(activeProgram){
        for(auto &line : *activeProgram) resetEdges(line.logic);
    }
    mode = m;
    plcLog.printf("Modo: %s\n", m == MODE_RUN ? "RUN" : m == MODE_ERROR ? "ERRO" : "STOP");
}

static void raiseError(const char *message){
    plcLog.printf("ERRO: %s\n", message);
    enterMode(MODE_ERROR);
}

static void executeLine(Line &line){
    bool result = evaluateNode(line.logic);

    for(auto &out : line.outputs){
        switch(out.type){
            case OUT_COIL:
                writeTag(out.target, result);
                break;
            case OUT_SET:
                if(result) writeTag(out.target, true);
                break;
            case OUT_RESET:
                if(result) writeTag(out.target, false);
                break;
            case OUT_TON:
                executeTON(out.target.index, result, out.preset);
                break;
            case OUT_TOF:
                executeTOF(out.target.index, result, out.preset);
                break;
            case OUT_CTU:
                executeCTU(out.target.index, result, (int)out.preset);
                break;
            case OUT_PWM:
                executePWM(out.target.index, result, out.freq, readTagValue(out.duty), out.dutyMax);
                break;
            case OUT_RES_TIMER:
                if(result) resetTimer(out.target.index);
                break;
            case OUT_RES_COUNTER:
                if(result) resetCounter(out.target.index);
                break;
        }
    }
}

void executePLC(){
    // Troca de programa sempre entre scans: nunca no meio de um
    Program *next = pendingProgram.exchange(nullptr);
    if(next){
        delete activeProgram;
        activeProgram = next;
        enterMode(pendingRun.load() ? MODE_RUN : MODE_STOP);
    }

    // Troca de modo pedida por outra task
    int req = requested.exchange(-1);
    if(req == MODE_RUN){
        if(currentMode() == MODE_ERROR)    plcLog.println("Em ERRO: envie STOP/RESET antes de RUN");
        else if(!activeProgram)            raiseError("RUN sem programa carregado");
        else if(currentMode() != MODE_RUN) enterMode(MODE_RUN);
    }
    else if(req == MODE_STOP){
        if(currentMode() != MODE_STOP) enterMode(MODE_STOP);
    }

    /*
    scan cycle:
    1 snapshot das entradas (sempre, para o monitoramento funcionar em STOP)
    2 executar linhas (só em RUN; só mexe nas imagens/memórias)
    3 escrever as saídas físicas (em STOP/ERRO as imagens estão zeradas: saídas desligadas)
    */
    readInputs();
    if(currentMode() == MODE_RUN && activeProgram){
        unsigned long start = micros();
        for(auto &line : *activeProgram){
            executeLine(line);
        }
        if(micros() - start > SCAN_FAULT_US) raiseError("scan excedeu o tempo limite");
    }
    writeOutputs();
}