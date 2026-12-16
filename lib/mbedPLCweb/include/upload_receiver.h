#ifndef UPLOAD_RECEIVER_H
#define UPLOAD_RECEIVER_H

#include <Arduino.h>

// Remonta quadros de texto a partir de bytes soltos (Serial, BLE...):
//   <START>json<END>   programa ladder
//   <CMD>RUN<END>      comando curto (RUN, STOP, RESET, AUTORUN:0, AUTORUN:1, STATUS)
// Cada origem usa a SUA instância: dois canais enviando ao mesmo tempo não se misturam.
class UploadReceiver {
public:
    typedef void (*Handler)(const String &text);

    UploadReceiver(size_t maxBytes, unsigned long timeoutMs, Handler onProgram, Handler onCommand);

    void begin();                       // reserva o buffer (chamar já dentro da task)
    void feed(char c);                  // um byte recebido
    void tick();                        // chamar periodicamente: aplica o timeout
    void reset();                       // descarta a transferência em andamento (sem log)
    void abort(const char *reason);     // descarta e avisa no log

private:
    enum Kind : uint8_t { PROGRAM, COMMAND };

    String buffer;
    bool receiving = false;
    Kind kind = PROGRAM;
    unsigned long lastByteMs = 0;
    size_t maxBytes;
    unsigned long timeoutMs;
    Handler onProgram;
    Handler onCommand;
};

#endif