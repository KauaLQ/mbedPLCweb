#ifndef PLC_LOG_H
#define PLC_LOG_H

#include <Arduino.h>

// Destino extra para o log (ex.: BLE). Chamado de qualquer task, não pode bloquear.
typedef void (*LogSink)(const uint8_t *data, size_t len);

// Substitui o uso direto de Serial nos logs: tudo que sai aqui vai para a serial
// e, se houver, para o destino extra. Aceita print/println/printf como o Serial.
class PlcLog : public Print {
public:
    size_t write(uint8_t c) override;
    size_t write(const uint8_t *buf, size_t size) override;
    void setSink(LogSink s) { sink = s; }

private:
    LogSink sink = nullptr;
};

extern PlcLog plcLog;

#endif