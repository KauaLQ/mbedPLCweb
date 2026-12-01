#include "include/plc_log.h"

PlcLog plcLog;

size_t PlcLog::write(const uint8_t *buf, size_t size){
    Serial.write(buf, size);
    if(sink) sink(buf, size);
    return size;
}

size_t PlcLog::write(uint8_t c){
    return write(&c, 1);
}