#ifndef UPLOAD_RECEIVER_H
#define UPLOAD_RECEIVER_H

#include <Arduino.h>

// Remonta "<START>json<END>" a partir de bytes soltos (Serial, BLE...).
// Cada origem usa a SUA instância: dois canais enviando ao mesmo tempo não se misturam.
class UploadReceiver {
public:
    typedef void (*Handler)(const String &json);

    UploadReceiver(size_t maxBytes, unsigned long timeoutMs, Handler handler);

    void begin();                       // reserva o buffer (chamar já dentro da task)
    void feed(char c);                  // um byte recebido
    void tick();                        // chamar periodicamente: aplica o timeout
    void reset();                       // descarta a transferência em andamento (sem log)
    void abort(const char *reason);     // descarta e avisa no log

private:
    String buffer;
    bool receiving = false;
    unsigned long lastByteMs = 0;
    size_t maxBytes;
    unsigned long timeoutMs;
    Handler handler;
};

#endif