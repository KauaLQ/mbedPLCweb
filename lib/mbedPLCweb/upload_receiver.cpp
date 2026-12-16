#include "include/upload_receiver.h"
#include "include/plc_log.h"

static const size_t MAX_COMMAND_BYTES = 32;

UploadReceiver::UploadReceiver(size_t maxBytes_, unsigned long timeoutMs_, Handler onProgram_, Handler onCommand_)
    : maxBytes(maxBytes_), timeoutMs(timeoutMs_), onProgram(onProgram_), onCommand(onCommand_) {}

void UploadReceiver::begin(){
    buffer.reserve(maxBytes + 16);
}

void UploadReceiver::feed(char c){
    lastByteMs = millis();
    buffer += c;

    if(!receiving){
        // Fora de uma transferência só guarda os últimos caracteres, procurando <START> ou <CMD>
        if(buffer.endsWith("<START>")){
            receiving = true;
            kind = PROGRAM;
            buffer = "";
        }
        else if(buffer.endsWith("<CMD>")){
            receiving = true;
            kind = COMMAND;
            buffer = "";
        }
        else if(buffer.length() > 16){
            buffer.remove(0, buffer.length() - 16);
        }
    }
    else if(buffer.endsWith("<END>")){
        receiving = false;
        buffer.remove(buffer.length() - 5);
        if(kind == COMMAND) onCommand(buffer);
        else                onProgram(buffer);
        buffer = "";
    }
    else if(buffer.length() > (kind == COMMAND ? MAX_COMMAND_BYTES : maxBytes)){
        plcLog.println(kind == COMMAND ? "Comando inválido - descartado" : "Programa excede o tamanho máximo - descartado");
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