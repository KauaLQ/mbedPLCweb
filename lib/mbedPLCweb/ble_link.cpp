#include <Arduino.h>
#include <NimBLEDevice.h>
#include <atomic>
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/stream_buffer.h"
#include "include/ble_link.h"
#include "include/io_manager.h"
#include "include/plc_log.h"

// UUIDs do Nordic UART Service (permite testar com o app nRF Connect)
static const char *NUS_SERVICE = "6E400001-B5A3-F393-E0A9-E50E24DCCA9E";
static const char *NUS_RX      = "6E400002-B5A3-F393-E0A9-E50E24DCCA9E";
static const char *NUS_TX      = "6E400003-B5A3-F393-E0A9-E50E24DCCA9E";

static const size_t   RX_BUF_BYTES  = 4096;     // absorve o upload enquanto o serialTask grava na flash
static const size_t   TX_BUF_BYTES  = 2048;
static const uint16_t PREFERRED_MTU = 247;      // o cliente pode negociar menos; o fatiamento segue o MTU real
static const uint16_t DEFAULT_MTU   = 23;       // MTU do ATT antes da negociação
static const uint16_t MAX_CHUNK     = 512;

// Chamadas vindas do host NimBLE só mexem nestes objetos; o trabalho pesado fica nas tasks do projeto
static StreamBufferHandle_t rxBuf = nullptr;    // escritor: host NimBLE | leitor: serialTask
static StreamBufferHandle_t txBuf = nullptr;    // escritores: várias tasks (com txMutex) | leitor: bleTxTask
static SemaphoreHandle_t txMutex = nullptr;
static NimBLECharacteristic *txChar = nullptr;

static std::atomic<int>  activeConn{-1};        // handle do cliente atual (só um por vez)
static std::atomic<bool> subscribed{false};     // cliente ligou as notificações do TX
static std::atomic<uint16_t> mtu{DEFAULT_MTU};
static std::atomic<bool> resetFlag{false};
static std::atomic<bool> overflowFlag{false};

static bool clientReady(){
    return activeConn.load() >= 0 && subscribed.load();
}

// ---------------- callbacks do NimBLE (rodam no host: nada de trabalho pesado aqui) ----------------
class ServerCb : public NimBLEServerCallbacks {
    void onConnect(NimBLEServer *server, NimBLEConnInfo &info) override {
        if(activeConn.load() >= 0){                 // já existe um cliente: recusa o segundo
            server->disconnect(info.getConnHandle());
            return;
        }
        activeConn = info.getConnHandle();
        subscribed = false;
        mtu = DEFAULT_MTU;
        resetFlag = true;
        plcLog.println("BLE: cliente conectado");
    }

    void onDisconnect(NimBLEServer *server, NimBLEConnInfo &info, int reason) override {
        if((int)info.getConnHandle() != activeConn.load()) return;   // era o cliente recusado
        activeConn = -1;
        subscribed = false;
        mtu = DEFAULT_MTU;
        resetFlag = true;                           // upload cortado no meio é descartado
        plcLog.printf("BLE: cliente desconectado (motivo %d)\n", reason);
        // a propaganda volta sozinha: advertiseOnDisconnect(true) em bleBegin()
    }

    void onMTUChange(uint16_t newMtu, NimBLEConnInfo &info) override {
        if((int)info.getConnHandle() == activeConn.load()) mtu = newMtu;
    }
};

class RxCb : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic *c, NimBLEConnInfo &info) override {
        if((int)info.getConnHandle() != activeConn.load()) return;
        const NimBLEAttValue v = c->getValue();
        if(v.length() == 0) return;
        if(xStreamBufferSpacesAvailable(rxBuf) < v.length()){
            overflowFlag = true;                    // não grava pela metade: o upload é abortado
            return;
        }
        xStreamBufferSend(rxBuf, v.data(), v.length(), 0);
    }
};

class TxCb : public NimBLECharacteristicCallbacks {
    void onSubscribe(NimBLECharacteristic *c, NimBLEConnInfo &info, uint16_t subValue) override {
        if((int)info.getConnHandle() != activeConn.load()) return;
        subscribed = (subValue != 0);
        if(subscribed) requestStateDump();          // o cliente novo precisa do estado atual, mesmo sem mudança
    }
};

// ---------------- TX: log -> notificações ----------------
void bleWrite(const uint8_t *data, size_t len){
    if(!txBuf || len == 0 || !clientReady()) return;
    xSemaphoreTake(txMutex, portMAX_DELAY);
    // tudo ou nada: se não cabe, descarta o trecho inteiro (o PLC nunca espera pelo BLE)
    if(xStreamBufferSpacesAvailable(txBuf) >= len) xStreamBufferSend(txBuf, data, len, 0);
    xSemaphoreGive(txMutex);
}

static void bleTxTask(void *pvParameters){
    static uint8_t chunk[MAX_CHUNK];

    while(true){
        // acorda quando chega o primeiro byte
        size_t n = xStreamBufferReceive(txBuf, chunk, 1, pdMS_TO_TICKS(50));
        if(n == 0) continue;

        // println escreve o texto e o "\r\n" em chamadas separadas: espera um instante para juntar a linha
        vTaskDelay(pdMS_TO_TICKS(5));

        // fatiamento automático: cabe no máximo (MTU - 3) bytes por notificação
        size_t payload = mtu.load() > 3 ? mtu.load() - 3 : 20;
        if(payload < 20) payload = 20;
        if(payload > MAX_CHUNK) payload = MAX_CHUNK;
        if(n < payload) n += xStreamBufferReceive(txBuf, chunk + n, payload - n, 0);

        if(!clientReady()) continue;                // sem cliente: descarta

        // a pilha pode estar sem buffers por um instante: tenta algumas vezes
        for(int tries = 0; tries < 20; tries++){
            if(txChar->notify(chunk, n)) break;
            if(!clientReady()) break;
            vTaskDelay(pdMS_TO_TICKS(10));
        }
        vTaskDelay(pdMS_TO_TICKS(2));               // deixa a pilha respirar entre notificações
    }
}

// ---------------- API ----------------
size_t bleRead(uint8_t *buf, size_t maxLen){
    return rxBuf ? xStreamBufferReceive(rxBuf, buf, maxLen, 0) : 0;
}

bool bleTakeReset(){ return resetFlag.exchange(false); }
bool bleTakeOverflow(){ return overflowFlag.exchange(false); }

void bleBegin(){
    rxBuf = xStreamBufferCreate(RX_BUF_BYTES, 1);
    txBuf = xStreamBufferCreate(TX_BUF_BYTES, 1);
    txMutex = xSemaphoreCreateMutex();

    // Nome com parte do MAC para distinguir várias placas na mesma sala: mbedPLC-A3F2
    char name[20];
    uint64_t mac = ESP.getEfuseMac();
    snprintf(name, sizeof(name), "mbedPLC-%02X%02X", (unsigned)((mac >> 32) & 0xFF), (unsigned)((mac >> 40) & 0xFF));

    NimBLEDevice::init(name);
    NimBLEDevice::setMTU(PREFERRED_MTU);

    NimBLEServer *server = NimBLEDevice::createServer();
    server->setCallbacks(new ServerCb());
    server->advertiseOnDisconnect(true);

    NimBLEService *service = server->createService(NUS_SERVICE);
    NimBLECharacteristic *rx = service->createCharacteristic(NUS_RX, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR);
    txChar = service->createCharacteristic(NUS_TX, NIMBLE_PROPERTY::NOTIFY);
    rx->setCallbacks(new RxCb());
    txChar->setCallbacks(new TxCb());

    NimBLEAdvertising *adv = NimBLEDevice::getAdvertising();
    adv->addServiceUUID(NUS_SERVICE);       // o navegador filtra pelo serviço
    adv->enableScanResponse(true);          // o nome vai na resposta de scan (o UUID de 128 bits ocupa o pacote principal)
    adv->setName(name);
    adv->start();

    plcLog.setSink(bleWrite);               // a partir daqui o log também sai por BLE
    xTaskCreatePinnedToCore(bleTxTask, "BLE TX", 4096, NULL, 1, NULL, 0);

    plcLog.printf("BLE ativo: %s\n", name);
}