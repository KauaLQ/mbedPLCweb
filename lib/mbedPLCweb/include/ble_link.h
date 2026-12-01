#ifndef BLE_LINK_H
#define BLE_LINK_H

#include <Arduino.h>

// Serviço GATT no estilo Nordic UART (NUS), com NimBLE:
//   RX (web -> ESP32): write / write sem resposta   -> mesmo protocolo "<START>json<END>" da serial
//   TX (ESP32 -> web): notify                       -> mesmo log de texto da serial (linhas de estado etc.)
// O texto é fatiado em notificações de (MTU - 3) bytes; quem recebe remonta as linhas.

void bleBegin();                                // inicia o BLE e a propaganda (advertising)

size_t bleRead(uint8_t *buf, size_t maxLen);    // bytes recebidos do cliente (não bloqueia)
bool bleTakeReset();                            // true uma vez após conectar/desconectar: descartar upload em andamento
bool bleTakeOverflow();                         // true uma vez se o buffer de recepção estourou

void bleWrite(const uint8_t *data, size_t len); // enfileira texto para notificar (ignora se não há cliente inscrito)

#endif