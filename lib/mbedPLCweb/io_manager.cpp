#include <Arduino.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <atomic>
#include <Wire.h>
#include <Adafruit_ADS1X15.h>
#include "include/io_manager.h"
#include "include/plc_log.h"
#include "include/plc_runtime.h"

static std::atomic<bool> stateDumpRequested{false};
static std::atomic<bool> analogDumpRequested{false};
static std::atomic<bool> pwmDumpRequested{false};
void requestStateDump(){ stateDumpRequested = true; analogDumpRequested = true; pwmDumpRequested = true; }

// Entradas com INPUT_PULLUP: botão pressionado = nível LOW.
// true  -> contato NO fecha ao pressionar o botão (comportamento de um PLC real)
// false -> lógica direta (HIGH = ativo)
static const bool INPUT_ACTIVE_LOW = true;

// O índice do array é o número da tag: I0 -> inputPins[0], Q1 -> outputPins[1]...
static const uint8_t inputPins[NUM_INPUTS]   = {16, 17, 18, 19};
static const uint8_t outputPins[NUM_OUTPUTS] = {32, 33, 4, 13};

// ---------------- ENTRADAS ANALÓGICAS (ADS1115 via I2C) ----------------
// Ligação: SDA = GPIO 21, SCL = GPIO 22 (padrão do ESP32), ADDR -> GND (0x48).
// Single-ended A0..A3, ganho ±4,096 V: 1 LSB = 125 µV. O valor entregue ao PLC é em mV (0..4095).
// Com o ADS alimentado em 3,3 V, as entradas não podem passar de VDD + 0,3 V.
static const uint8_t ADS_ADDR = 0x48;
static const uint16_t adsMux[NUM_ANALOGS] = {
    ADS1X15_REG_CONFIG_MUX_SINGLE_0, ADS1X15_REG_CONFIG_MUX_SINGLE_1,
    ADS1X15_REG_CONFIG_MUX_SINGLE_2, ADS1X15_REG_CONFIG_MUX_SINGLE_3
};

// Calibração: mV = (bruto - OFFSET) * UV_POR_LSB / 1000
// Ajuste OFFSET com a entrada em 0 V e UV_POR_LSB comparando com um multímetro.
static const long ANALOG_OFFSET_COUNTS = 0;
static const long ANALOG_UV_POR_LSB    = 125;
static const long ANALOG_MAX           = 4095;

static Adafruit_ADS1115 ads;
static bool adsOk = false;
static uint8_t adsChannel = 0;      // canal com a conversão em andamento

// ---------------- SAÍDAS PWM (LEDC, core Arduino 2.x) ----------------
// P0 -> GPIO 25, P1 -> GPIO 26.
// No ESP32 o timer do LEDC é (canal / 2) % 4: os canais 0 e 1 dividem o MESMO timer, e então as duas
// frequências se sobrescreveriam. Por isso P0 usa o canal 0 e P1 o canal 2: cada um tem o seu timer.
static const uint8_t pwmPins[NUM_PWMS]     = {25, 26};
static const uint8_t pwmChannels[NUM_PWMS] = {0, 2};
static const uint32_t PWM_CLOCK_HZ = 80000000UL;    // clock APB que alimenta o LEDC
static const uint8_t PWM_MAX_BITS = 16;
static const uint8_t PWM_MIN_BITS = 10;

// ---------------- ESTADO DO PLC ----------------
// Imagem das entradas: lida uma vez no início do scan
static bool inputImage[NUM_INPUTS];
static long analogImage[NUM_ANALOGS];
// Imagem das saídas: a lógica escreve aqui, o GPIO só muda no fim do scan
static bool outputImage[NUM_OUTPUTS];
// Memórias internas da lógica ladder
static bool memoryState[NUM_MEMORIES];
static Timer timers[NUM_TIMERS];
static Counter counters[NUM_COUNTERS];
// Imagem das saídas PWM: a lógica escreve aqui, o LEDC só muda no fim do scan
static bool pwmEnable[NUM_PWMS];        // P0.EN
static unsigned long pwmFreq[NUM_PWMS]; // Hz pedidos pela instrução (0 = nenhuma instrução ativa)
static long pwmDuty[NUM_PWMS];          // P0.DUTY: duty efetivo em ‰ (0 se desabilitado)
// O que está de fato configurado no LEDC (evita reconfigurar o timer a cada scan)
static unsigned long pwmAppliedFreq[NUM_PWMS];
static uint8_t pwmBits[NUM_PWMS];
static uint32_t pwmAppliedCounts[NUM_PWMS];

// Última linha impressa por printStateIfChanged()
static char lastState[128] = "";

// Maior resolução (10 a 16 bits) que a frequência comporta: o divisor do timer precisa ser >= 1,
// ou seja, freq * 2^bits <= 80 MHz. Frequências baixas ganham mais resolução (50 Hz -> 16 bits).
static uint8_t pwmResolution(unsigned long freq){
    uint8_t bits = PWM_MAX_BITS;
    while(bits > PWM_MIN_BITS && (PWM_CLOCK_HZ >> bits) < freq) bits--;
    return bits;
}

// Leva a imagem do canal para o LEDC. Só mexe no hardware quando algo mudou.
static void writePWM(uint8_t i){
    uint32_t counts = 0;

    if(pwmEnable[i] && pwmFreq[i] > 0){
        if(pwmFreq[i] != pwmAppliedFreq[i]){
            // frequência nova: reconfigura o timer (a resolução também muda, então o duty é reaplicado)
            pwmBits[i] = pwmResolution(pwmFreq[i]);
            if(ledcSetup(pwmChannels[i], pwmFreq[i], pwmBits[i]) == 0){
                plcLog.printf("PWM P%u: falha ao configurar %lu Hz\n", (unsigned)i, pwmFreq[i]);
            }
            pwmAppliedFreq[i] = pwmFreq[i];
            pwmAppliedCounts[i] = UINT32_MAX;       // força o ledcWrite abaixo
        }
        // ‰ -> contagens do timer: 1000 ‰ = 2^bits = sempre alto
        counts = (uint32_t)(((uint64_t)pwmDuty[i] << pwmBits[i]) / 1000);
    }

    if(counts != pwmAppliedCounts[i]){
        ledcWrite(pwmChannels[i], counts);
        pwmAppliedCounts[i] = counts;
    }
}

void initIO(){
    for(uint8_t i = 0; i < NUM_INPUTS; i++){
        pinMode(inputPins[i], INPUT_PULLUP);
    }
    for(uint8_t i = 0; i < NUM_OUTPUTS; i++){
        pinMode(outputPins[i], OUTPUT);
        digitalWrite(outputPins[i], LOW);
    }

    // PWM: ordem exigida pelo core 2.x (setup -> attach -> write). Começa em nível baixo.
    // Fica ANTES do ADS1115 porque o bloco abaixo pode dar return.
    for(uint8_t i = 0; i < NUM_PWMS; i++){
        pwmBits[i] = pwmResolution(1000);
        ledcSetup(pwmChannels[i], 1000, pwmBits[i]);
        ledcAttachPin(pwmPins[i], pwmChannels[i]);
        ledcWrite(pwmChannels[i], 0);
    }

    adsOk = ads.begin(ADS_ADDR, &Wire);          // faz o Wire.begin() padrão
    if(!adsOk){
        plcLog.println("ADS1115 nao encontrado: A0..A3 ficam em 0");
        return;
    }
    Wire.setClock(400000);
    ads.setGain(GAIN_ONE);                       // ±4,096 V
    ads.setDataRate(RATE_ADS1115_860SPS);        // ~1,2 ms por conversão
    ads.startADCReading(adsMux[adsChannel], false);
}

// ---------------- TAGS ----------------
static bool parseField(const char *s, TagField &field){
    if(strcmp(s, "EN") == 0)  field = FLD_EN;
    else if(strcmp(s, "TT") == 0)   field = FLD_TT;
    else if(strcmp(s, "DN") == 0)   field = FLD_DN;
    else if(strcmp(s, "ACC") == 0)  field = FLD_ACC;
    else if(strcmp(s, "PRE") == 0)  field = FLD_PRE;
    else if(strcmp(s, "DUTY") == 0) field = FLD_DUTY;
    else return false;
    return true;
}

// Converte "I0", "Q1", "T0.DN", "C2.ACC", "A0", "P1.DUTY" ou "2500" em TagRef.
// Retorna false para qualquer tag que não exista no hardware/memória.
bool resolveTag(const char *name, TagRef &ref){
    ref = TagRef();
    if(name == nullptr || name[0] == '\0') return false;

    // número literal (COMPARE, duty do PWM): 2500, -10
    if(isdigit((unsigned char)name[0]) || name[0] == '-'){
        char *end;
        ref.kind = TAG_CONST;
        ref.value = strtol(name, &end, 10);
        return end != name && *end == '\0';
    }

    // letra + número: I0, Q1, M3, T0, C2, A0, P1
    const char *p = name + 1;
    if(!isdigit((unsigned char)*p)) return false;

    int index = 0;
    while(isdigit((unsigned char)*p)){
        index = index * 10 + (*p - '0');
        if(index > 255) return false;
        p++;
    }

    uint8_t limit = 0;
    switch(name[0]){
        case 'I': ref.kind = TAG_INPUT;   limit = NUM_INPUTS;   break;
        case 'Q': ref.kind = TAG_OUTPUT;  limit = NUM_OUTPUTS;  break;
        case 'M': ref.kind = TAG_MEMORY;  limit = NUM_MEMORIES; break;
        case 'T': ref.kind = TAG_TIMER;   limit = NUM_TIMERS;   break;
        case 'C': ref.kind = TAG_COUNTER; limit = NUM_COUNTERS; break;
        case 'A': ref.kind = TAG_ANALOG;  limit = NUM_ANALOGS;  break;
        case 'P': ref.kind = TAG_PWM;     limit = NUM_PWMS;     break;
        default: return false;
    }
    if(index >= limit) return false;
    ref.index = index;

    // campo opcional: T0.DN, C1.ACC, P0.EN (só existe em timers, contadores e PWM)
    if(*p == '\0') return true;
    if(*p != '.') return false;
    if(ref.kind != TAG_TIMER && ref.kind != TAG_COUNTER && ref.kind != TAG_PWM) return false;
    if(!parseField(p + 1, ref.field)) return false;
    switch(ref.kind){
        case TAG_TIMER:   return ref.field != FLD_DUTY;
        case TAG_COUNTER: return ref.field != FLD_EN && ref.field != FLD_TT && ref.field != FLD_DUTY;
        default:          return ref.field == FLD_EN || ref.field == FLD_DUTY;     // TAG_PWM
    }
}

bool isBoolTag(const TagRef &ref){
    switch(ref.kind){
        case TAG_INPUT:
        case TAG_OUTPUT:
        case TAG_MEMORY:  return ref.field == FLD_NONE;
        case TAG_TIMER:   return ref.field == FLD_EN || ref.field == FLD_TT || ref.field == FLD_DN;
        case TAG_COUNTER: return ref.field == FLD_DN;
        case TAG_PWM:     return ref.field == FLD_EN;
        default:          return false;
    }
}

bool isValueTag(const TagRef &ref){
    switch(ref.kind){
        case TAG_CONST:
        case TAG_ANALOG:  return true;
        case TAG_TIMER:
        case TAG_COUNTER: return ref.field == FLD_ACC || ref.field == FLD_PRE;
        case TAG_PWM:     return ref.field == FLD_DUTY;
        default:          return false;
    }
}

bool isWritableTag(const TagRef &ref){
    return (ref.kind == TAG_OUTPUT || ref.kind == TAG_MEMORY) && ref.field == FLD_NONE;
}

// ---------------- CICLO DE SCAN ----------------
static long toMillivolts(int16_t raw){
    long mv = ((long)raw - ANALOG_OFFSET_COUNTS) * ANALOG_UV_POR_LSB / 1000;
    if(mv < 0) mv = 0;
    if(mv > ANALOG_MAX) mv = ANALOG_MAX;
    return mv;
}

// Não bloqueia: lê no máximo um canal por scan e já dispara a conversão do próximo.
// A cada 4 scans (~40 ms) todos os canais foram atualizados.
static void updateAnalogs(){
    if(!adsOk || !ads.conversionComplete()) return;
    analogImage[adsChannel] = toMillivolts(ads.getLastConversionResults());
    adsChannel = (adsChannel + 1) % NUM_ANALOGS;
    ads.startADCReading(adsMux[adsChannel], false);
}

void readInputs(){
    for(uint8_t i = 0; i < NUM_INPUTS; i++){
        bool level = digitalRead(inputPins[i]);
        inputImage[i] = INPUT_ACTIVE_LOW ? !level : level;
    }
    updateAnalogs();
}

void writeOutputs(){
    for(uint8_t i = 0; i < NUM_OUTPUTS; i++){
        digitalWrite(outputPins[i], outputImage[i]);
    }
    for(uint8_t i = 0; i < NUM_PWMS; i++){
        writePWM(i);
    }
}

bool readTag(const TagRef &ref){
    switch(ref.kind){
        case TAG_INPUT:  return inputImage[ref.index];
        case TAG_OUTPUT: return outputImage[ref.index];
        case TAG_MEMORY: return memoryState[ref.index];
        case TAG_TIMER: {
            Timer &t = timers[ref.index];
            if(ref.field == FLD_EN) return t.EN;
            if(ref.field == FLD_TT) return t.TT;
            if(ref.field == FLD_DN) return t.DN;
            return false;
        }
        case TAG_COUNTER:
            return ref.field == FLD_DN && counters[ref.index].DN;
        case TAG_PWM:
            return ref.field == FLD_EN && pwmEnable[ref.index];
        default:
            return false;
    }
}

long readTagValue(const TagRef &ref){
    switch(ref.kind){
        case TAG_CONST:  return ref.value;
        case TAG_ANALOG: return analogImage[ref.index];
        case TAG_TIMER: {
            Timer &t = timers[ref.index];
            if(ref.field == FLD_ACC) return t.accum;
            if(ref.field == FLD_PRE) return t.preset;
            return 0;
        }
        case TAG_COUNTER: {
            Counter &c = counters[ref.index];
            if(ref.field == FLD_ACC) return c.ACC;
            if(ref.field == FLD_PRE) return c.PRE;
            return 0;
        }
        case TAG_PWM:
            return ref.field == FLD_DUTY ? pwmDuty[ref.index] : 0;
        default:
            return 0;
    }
}

// Só escreve na imagem; o GPIO é atualizado por writeOutputs()
void writeTag(const TagRef &ref, bool value){
    if(ref.kind == TAG_OUTPUT)      outputImage[ref.index] = value;
    else if(ref.kind == TAG_MEMORY) memoryState[ref.index] = value;
}

// ---------------- TIMERS ----------------
void executeTON(uint8_t idx, bool rungCondition, unsigned long preset){
    Timer &t = timers[idx];
    t.preset = preset;
    unsigned long now = millis();

    if(rungCondition){
        if(!t.EN){
            t.EN = true;
            t.startTime = now;
        }
        t.accum = now - t.startTime;

        if(t.accum >= t.preset){
            t.DN = true;
            t.TT = false;
        }
        else{
            t.TT = true;
            t.DN = false;
        }
    }else{
        t.EN = false;
        t.TT = false;
        t.DN = false;
        t.accum = 0;
    }
}

void executeTOF(uint8_t idx, bool rungCondition, unsigned long preset){
    Timer &t = timers[idx];
    t.preset = preset;
    unsigned long now = millis();

    if(rungCondition){
        // entrada ativa → saída ativa imediatamente
        t.EN = true;
        t.DN = true;
        t.TT = false;
        // reseta temporização
        t.accum = 0;
    }
    else{
        // entrada desligou → começa temporizar
        if(t.EN){
            if(!t.TT){
                t.startTime = now;
                t.TT = true;
            }
            t.accum = now - t.startTime;

            if(t.accum >= t.preset){
                t.DN = false;
                t.TT = false;
                t.EN = false;
            }
        }
    }
}

void resetTimer(uint8_t idx){
    timers[idx] = Timer();
}

// ---------------- CONTADORES ----------------
void executeCTU(uint8_t idx, bool rungCondition, int preset){
    Counter &c = counters[idx];
    c.PRE = preset;
    // detectar borda de subida
    if(rungCondition && !c.prevCU){
        c.ACC++;
        if(c.ACC >= c.PRE){
            c.DN = true;
        }
    }
    c.prevCU = rungCondition;
}

void resetCounter(uint8_t idx){
    Counter &c = counters[idx];
    c.ACC = 0;
    c.DN = false;
}

// ---------------- PWM ----------------
// Linha verdadeira: saída habilitada com o duty normalizado (valor * 1000 / dutyMax, limitado a 0..1000 ‰).
// Linha falsa: saída desabilitada, duty efetivo 0 e pino em nível baixo.
void executePWM(uint8_t idx, bool rungCondition, unsigned long freq, long duty, long dutyMax){
    long permille = (long)((long long)duty * 1000 / dutyMax);   // dutyMax >= 1 garantido pelo parser
    if(permille < 0) permille = 0;
    if(permille > 1000) permille = 1000;

    pwmFreq[idx] = freq;
    pwmEnable[idx] = rungCondition;
    pwmDuty[idx] = rungCondition ? permille : 0;
}

// ---------------- RESET / DEBUG ----------------
void resetPLCState(){
    for(uint8_t i = 0; i < NUM_OUTPUTS; i++)  outputImage[i] = false;
    for(uint8_t i = 0; i < NUM_MEMORIES; i++) memoryState[i] = false;
    for(uint8_t i = 0; i < NUM_TIMERS; i++)   timers[i] = Timer();
    for(uint8_t i = 0; i < NUM_COUNTERS; i++) counters[i] = Counter();
    for(uint8_t i = 0; i < NUM_PWMS; i++){    // o LEDC é desligado por writeOutputs() no fim do scan
        pwmEnable[i] = false;
        pwmFreq[i] = 0;
        pwmDuty[i] = 0;
    }

    lastState[0] = '\0';    // força a impressão do estado inicial
    plcLog.println("PLC state resetado!");
}

// Formato: I=0100 Q=1000 M=0001 T=110,000,000,000 C=2,0,0,0 S=R
//   I/Q/M = um bit por tag (I0 primeiro) | T = EN,TT,DN de cada timer | C = ACC de cada contador
// Só imprime quando algo muda (o ACC do timer fica de fora para não imprimir a cada scan).
void printStateIfChanged(){
    if(stateDumpRequested.exchange(false)) lastState[0] = '\0';

    char buf[128];
    size_t n = 0;

    n += snprintf(buf + n, sizeof(buf) - n, "I=");
    for(uint8_t i = 0; i < NUM_INPUTS; i++)   n += snprintf(buf + n, sizeof(buf) - n, "%d", inputImage[i]);
    n += snprintf(buf + n, sizeof(buf) - n, " Q=");
    for(uint8_t i = 0; i < NUM_OUTPUTS; i++)  n += snprintf(buf + n, sizeof(buf) - n, "%d", outputImage[i]);
    n += snprintf(buf + n, sizeof(buf) - n, " M=");
    for(uint8_t i = 0; i < NUM_MEMORIES; i++) n += snprintf(buf + n, sizeof(buf) - n, "%d", memoryState[i]);
    n += snprintf(buf + n, sizeof(buf) - n, " T=");
    for(uint8_t i = 0; i < NUM_TIMERS; i++){
        n += snprintf(buf + n, sizeof(buf) - n, "%s%d%d%d", i ? "," : "", timers[i].EN, timers[i].TT, timers[i].DN);
    }
    n += snprintf(buf + n, sizeof(buf) - n, " C=");
    for(uint8_t i = 0; i < NUM_COUNTERS; i++){
        n += snprintf(buf + n, sizeof(buf) - n, "%s%d", i ? "," : "", counters[i].ACC);
    }
    n += snprintf(buf + n, sizeof(buf) - n, " S=%c", modeLetter());

    if(strcmp(buf, lastState) != 0){
        plcLog.println(buf);
        strcpy(lastState, buf);
    }
}

// Formato: A=1200,0,0,3300  (mV de A0..A3)
// Linha separada da de estado: o valor analógico oscila e não pode forçar a reimpressão do estado.
// No máximo 10 linhas/s e só quando algum canal muda mais que a banda morta (em relação ao último enviado).
static const unsigned long ANALOG_REPORT_MS = 100;
static const long ANALOG_DEADBAND = 10;     // mV

void printAnalogIfChanged(){
    static long lastSent[NUM_ANALOGS];
    static bool sentOnce = false;
    static unsigned long lastMs = 0;

    bool dump = analogDumpRequested.exchange(false);
    unsigned long now = millis();
    if(!dump && now - lastMs < ANALOG_REPORT_MS) return;

    bool changed = dump || !sentOnce;
    for(uint8_t i = 0; i < NUM_ANALOGS; i++){
        if(labs(analogImage[i] - lastSent[i]) >= ANALOG_DEADBAND) changed = true;
    }
    if(!changed) return;

    char buf[48];
    size_t n = snprintf(buf, sizeof(buf), "A=");
    for(uint8_t i = 0; i < NUM_ANALOGS; i++){
        n += snprintf(buf + n, sizeof(buf) - n, "%s%ld", i ? "," : "", analogImage[i]);
        lastSent[i] = analogImage[i];
    }
    plcLog.println(buf);
    sentOnce = true;
    lastMs = now;
}

// Formato: P=1:500,0:0  (por canal P0..P1: EN:duty efetivo em ‰)
// Linha separada, como a analógica: o duty pode seguir uma entrada analógica e não deve forçar a linha de estado.
// No máximo 10 linhas/s e só quando algo mudou desde a última enviada.
static const unsigned long PWM_REPORT_MS = 100;

void printPwmIfChanged(){
    static char last[32] = "";
    static unsigned long lastMs = 0;

    bool dump = pwmDumpRequested.exchange(false);
    unsigned long now = millis();
    if(!dump && now - lastMs < PWM_REPORT_MS) return;

    char buf[32];
    size_t n = snprintf(buf, sizeof(buf), "P=");
    for(uint8_t i = 0; i < NUM_PWMS; i++){
        n += snprintf(buf + n, sizeof(buf) - n, "%s%d:%ld", i ? "," : "", pwmEnable[i] ? 1 : 0, pwmDuty[i]);
    }
    if(!dump && strcmp(buf, last) == 0) return;

    plcLog.println(buf);
    strcpy(last, buf);
    lastMs = now;
}