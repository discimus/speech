# speech
An app that uses native text-to-speech tools from browsers to help in study

![image](https://user-images.githubusercontent.com/46648240/226104387-c23a0dfa-caa9-4889-9818-94418c938d72.png)

In browsers with auto-paste tools you just need to copy and click at the "Paste and speech" button

![image](https://user-images.githubusercontent.com/46648240/222988562-7fe628cb-a195-4446-81ed-19ade74fd57e.png)

## Aguardar a saída de áudio (fone Bluetooth)

Ao pedir uma leitura, o app só começa a falar quando a saída de áudio está pronta. Se o fone ainda está
conectando, ele espera e começa sozinho, em vez de perder o início da fala.

**Como funciona**

1. *Verificação de prontidão (sempre ativa, sem permissões):* antes de falar, o app executa uma fala
   silenciosa. Se o navegador responde `audio-hardware`/`audio-busy`, a saída não está pronta e o app espera
   (com retentativas espaçadas) em vez de falar no vazio. Respostas inconclusivas nunca bloqueiam a fala.
2. *Dispositivo específico (opcional):* em "Aguardar dispositivo de saída", escolha o fone. O app só fala
   quando ele for a **saída padrão do sistema**. Para listar os dispositivos com nome o navegador exige a
   permissão de microfone; o app a usa apenas para liberar os nomes e solta o microfone em seguida.
3. *Tempo limite e o que fazer ao esgotar:* configurável (5 s a "sem limite"). O padrão é **perguntar**: o
   app mostra um aviso com "Tocar na saída padrão" e "Cancelar". Nunca há fallback silencioso; se você
   escolher "Tocar na saída padrão" como política, o aviso continua visível dizendo onde tocou.
4. *Queda durante a leitura:* o texto é dividido em trechos (até ~200 caracteres). Se a saída cai, a leitura
   pausa e, ao voltar, retoma **do trecho interrompido**, sem repetir o que já foi ouvido.

**Limitações da plataforma (não contornáveis pelo app)**

- O `speechSynthesis` **não permite escolher o dispositivo** onde a voz toca. O app não consegue forçar o
  fone: apenas aguarda ele virar a saída padrão. Rotear a voz exigiria trocar o motor por um serviço de TTS
  que devolva áudio (usando `<audio>`/`AudioContext` com `setSinkId`).
- "Dispositivo pareado, mas desconectado" e "dispositivo realmente audível" não são observáveis na web. A
  disponibilidade é uma inferência (lista de dispositivos + fala silenciosa), e o `devicechange` sozinho não
  é confiável (pode vir antes de o dispositivo estar pronto ou nem vir), por isso há reavaliação ao focar a
  janela e uma verificação periódica **apenas enquanto se espera**.
- Sem permissão de microfone o app não identifica o dispositivo e usa só a verificação de prontidão.
- A seleção de dispositivo exige contexto seguro (HTTPS ou `localhost`).
- O "áudio" preservado durante a espera é o **texto**; o navegador não expõe o áudio sintetizado.

## Testes

Sem dependências: requer apenas Node 20+.

```
node --test "tests/**/*.test.js"
```

Os testes executam os scripts reais do navegador com `speechSynthesis` e `mediaDevices` simulados. O
comportamento com um fone Bluetooth físico não é automatizável; verifique manualmente:

1. Fone conectado e definido como padrão → a fala começa normalmente.
2. Fone desligado → o aviso "Aguardando dispositivo" aparece; ao ligar e definir como padrão, a fala começa.
3. Desligar o fone no meio da leitura → pausa; ao religar, retoma do trecho interrompido.
4. Esperar o tempo limite → aparece o aviso com as opções; nada toca sem ação do usuário.
