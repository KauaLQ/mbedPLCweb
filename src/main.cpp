#include <Arduino.h>
#include "LittleFS.h"
#include <Preferences.h>
#include "plc_runtime.h"
#include "ladder_parser.h"
#include "io_manager.h"
#include "plc_log.h"
#include "ble_link.h"
#include "upload_receiver.h"
#include "testjson.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define PLC_DEBUG   // comente para desativar o log de estados / tempo de scan

const uint8_t LED_PIN = 2;
const unsigned long SCAN_MS = 10;               // período do scan
const size_t MAX_PROGRAM_SIZE = 8192;           // bytes (JSON)
const unsigned long RX_TIMEOUT_MS = 3000;       // upload parado por mais que isso é descartado
const char *PROGRAM_FILE = "/program.json";
const char *TEMP_FILE = "/program.tmp";

void blinkLED(int pin){
    digitalWrite(pin, HIGH);
    vTaskDelay(pdMS_TO_TICKS(100));
    digitalWrite(pin, LOW);
    vTaskDelay(pdMS_TO_TICKS(100));
    digitalWrite(pin, HIGH);
    vTaskDelay(pdMS_TO_TICKS(100));
    digitalWrite(pin, LOW);
    vTaskDelay(pdMS_TO_TICKS(100));
}

// Grava em arquivo temporário e só depois troca pelo definitivo.
// Se a energia cair no meio, o program.json antigo continua intacto.
bool saveProgramToFlash(const String &json){
    File file = LittleFS.open(TEMP_FILE, FILE_WRITE);
    if(!file){
        plcLog.println("Erro ao abrir arquivo para escrita");
        return false;
    }
    size_t written = file.print(json);
    file.close();

    if(written != json.length()){
        plcLog.println("Falha na gravação!");
        LittleFS.remove(TEMP_FILE);
        return false;
    }
    if(!LittleFS.rename(TEMP_FILE, PROGRAM_FILE)){
        plcLog.println("Falha ao renomear arquivo");
        return false;
    }
    plcLog.println("Dados gravados com sucesso!");
    return true;
}

// Um arquivo truncado/corrompido não passa no parseProgram e cai no programa default
bool loadProgramFromFlash(Program &program){
    if(!LittleFS.exists(PROGRAM_FILE)){
        plcLog.println("Nenhum programa salvo no LittleFS");
        return false;
    }

    File file = LittleFS.open(PROGRAM_FILE, FILE_READ);
    if(!file){
        plcLog.println("Erro ao abrir arquivo para leitura");
        return false;
    }

    String json = file.readString();
    file.close();
    plcLog.println("Programa carregado do LittleFS.");
    return parseProgram(json, program);
}

void plcTask(void *pvParameters){
    TickType_t lastWake = xTaskGetTickCount();
    unsigned long maxScanUs = 0;
    unsigned long lastReport = millis();

    while(true){
        unsigned long start = micros();
        executePLC();
        unsigned long scanUs = micros() - start;
        if(scanUs > maxScanUs) maxScanUs = scanUs;

#ifdef PLC_DEBUG
        printStateIfChanged();
        printAnalogIfChanged();
        printPwmIfChanged();
        if(millis() - lastReport >= 5000){
            plcLog.printf("Scan max: %lu us | Stack livre (plcTask): %u bytes\n",
                          maxScanUs, (unsigned)uxTaskGetStackHighWaterMark(NULL));
            maxScanUs = 0;
            lastReport = millis();
        }
#endif
        // período fixo de SCAN_MS (não SCAN_MS + tempo de execução)
        vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(SCAN_MS));
    }
}

// ---------------- configuração persistida (NVS) ----------------
// autorun = true : o programa entra em RUN sozinho depois de um upload e ao ligar a placa
// autorun = false: fica em STOP até receber o comando RUN (útil em sala de aula)
static Preferences prefs;
static bool autorun = true;

static void loadSettings(){
    prefs.begin("plc", false);
    autorun = prefs.getBool("autorun", true);
}

static void setAutorun(bool value){
    autorun = value;
    prefs.putBool("autorun", value);
}

static void printConfig(){
    plcLog.printf("CFG autorun=%d\n", autorun ? 1 : 0);
}

// Comandos curtos: <CMD>RUN<END>. Só pedem a ação; quem executa é o plcTask (ou a configuração).
void handleCommand(const String &raw){
    String cmd = raw;
    cmd.trim();
    cmd.toUpperCase();

    if(cmd == "RUN")                            requestMode(MODE_RUN);
    else if(cmd == "STOP" || cmd == "RESET")    requestMode(MODE_STOP);     // STOP também limpa o ERRO
    else if(cmd == "AUTORUN:0" || cmd == "AUTORUN:1"){
        setAutorun(cmd.endsWith("1"));
        printConfig();
    }
    else if(cmd == "STATUS"){
        printConfig();
        requestStateDump();                     // reimprime a linha de estado (inclui o modo)
    }
    else plcLog.printf("Comando desconhecido: %s\n", cmd.c_str());
}

// Chamado pelo serialTask para qualquer canal (USB ou BLE): um upload por vez
void handleUpload(const String &json){
    plcLog.printf("Programa recebido (%u bytes)\n", (unsigned)json.length());

    // O parse é feito num Program separado: o PLC continua rodando o programa antigo
    Program *program = new Program();
    if(!parseProgram(json, *program)){
        delete program;
        plcLog.println("Programa inválido - ignorado");
        return;
    }

    submitProgram(program, autorun);    // o plcTask troca no início do próximo scan (RUN ou STOP, conforme autorun)
    if(!saveProgramToFlash(json)){
        plcLog.println("Aviso: programa ativo, mas NÃO foi salvo na flash");
    }
    if(!autorun) plcLog.println("Programa carregado em STOP (autorun desligado): envie RUN para iniciar");
    blinkLED(LED_PIN);          // Feedback para o usuário de upload bem-sucedido

#ifdef PLC_DEBUG
    plcLog.printf("Stack livre (serialTask): %u bytes\n", (unsigned)uxTaskGetStackHighWaterMark(NULL));
#endif
}

// Uma task atende os dois canais; cada um tem o seu receptor, então não se misturam
void serialTask(void *pvParameters){
    UploadReceiver serialRx(MAX_PROGRAM_SIZE, RX_TIMEOUT_MS, handleUpload, handleCommand);
    UploadReceiver bleRx(MAX_PROGRAM_SIZE, RX_TIMEOUT_MS, handleUpload, handleCommand);
    serialRx.begin();
    bleRx.begin();
    uint8_t chunk[128];

    while(true){
        // --- USB ---
        while(Serial.available()){
            serialRx.feed((char)Serial.read());
        }

        // --- BLE ---
        if(bleTakeReset()){                         // conectou/desconectou: nada do cliente anterior vale
            while(bleRead(chunk, sizeof(chunk)) > 0) {}
            bleRx.reset();
        }
        if(bleTakeOverflow()){
            bleRx.abort("Buffer BLE estourou - upload descartado");
        }
        size_t n;
        while((n = bleRead(chunk, sizeof(chunk))) > 0){
            for(size_t i = 0; i < n; i++) bleRx.feed((char)chunk[i]);
        }

        serialRx.tick();
        bleRx.tick();
        vTaskDelay(pdMS_TO_TICKS(5));
    }
}

void setup(){
    Serial.setRxBufferSize(2048);   // antes do begin
    Serial.begin(115200);
    initIO();                       // pinMode de entradas/saídas (pinos definidos no io_manager)
    pinMode(LED_PIN, OUTPUT);
    loadSettings();                 // autorun

    if(!LittleFS.begin(true)){
        plcLog.println("Erro ao montar LittleFS");
    }

    Program *program = new Program();
    if(!loadProgramFromFlash(*program)){
        plcLog.println("Carregando programa default...");
        parseProgram(testJSON10, *program);
    }
    submitProgram(program, autorun);    // autorun desligado: a placa liga em STOP

    bleBegin();                     // cria buffers e liga o log também por BLE (antes das tasks que os usam)

    xTaskCreatePinnedToCore(plcTask, "PLC Task", 4096, NULL, 1, NULL, 1);
    xTaskCreatePinnedToCore(serialTask, "Serial Task", 8192, NULL, 2, NULL, 0);
}

void loop(){/* Nada aqui, tudo roda via FreeRTOS */}