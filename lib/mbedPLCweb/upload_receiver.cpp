#include "include/upload_receiver.h"
#include "include/plc_log.h"

UploadReceiver::UploadReceiver(size_t maxBytes_, unsigned long timeoutMs_, Handler handler_)
    : maxBytes(maxBytes_), timeoutMs(timeoutMs_), handler(handler_) {}

void UploadReceiver::begin(){
    buffer.reserve(maxBytes + 16);
}

void UploadReceiver::feed(char c){
    lastByteMs = millis();
    buffer += c;

    if(!receiving){
        // Fora de uma transferência só guarda os últimos caracteres, procurando <START>
        if(buffer.endsWith("<START>")){
            receiving = true;
            buffer = "";
        }
        else if(buffer.length() > 16){
            buffer.remove(0, buffer.length() - 16);
        }
    }
    else if(buffer.endsWith("<END>")){
        receiving = false;
        buffer.remove(buffer.length() - 5);
        handler(buffer);
        buffer = "";
    }
    else if(buffer.length() > maxBytes){
        plcLog.println("Programa excede o tamanho máximo - descartado");
        receiving = false;
        buffer = "";
    }
}

void UploadReceiver::tick(){
    if(receiving && millis() - lastByteMs > timeoutMs){
        plcLog.println("Timeout de recepção - descartado");
        receiving = false;
        buffer = "";
    }
}

void UploadReceiver::reset(){
    receiving = false;
    buffer = "";
}

void UploadReceiver::abort(const char *reason){
    if(receiving) plcLog.println(reason);
    reset();
}