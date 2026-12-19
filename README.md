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

## Desenvolvimento

O projeto usa [Vite](https://vite.dev/) para desenvolvimento e build (requer Node `^20.19.0 || >=22.12.0`).
As dependências de runtime (Vue) e o CSS (Tailwind via PostCSS) são gerenciados pelo npm/bundler.

```
npm install
npm run dev      # servidor de desenvolvimento com HMR
npm run build    # gera a versão de produção em dist/
npm run preview  # serve o build de produção localmente
```

## Fila de conteúdo

O botão de modo (**Ler agora** / **Adicionar à fila**, persistido em `localStorage`).
Com ele ligado, "Falar Texto" e o botão de play adicionam o conteúdo ao final da fila em vez de
interromper a leitura atual. Se nada estiver tocando, o item começa imediatamente.

- **Duplicados:** textos com o mesmo conteúdo falado (ignorando diferenças de maiúsculas/minúsculas
  e espaços extras, mas preservando acentos e pontuação) são ignorados enquanto estão pendentes,
  tocando ou com falha. Um texto já concluído pode ser adicionado novamente. O motivo é informado
  ao usuário em vez de ignorado em silêncio.
- **Painel da fila:** em telas largas fica fixo na coluna esquerda; em telas menores abre como painel lateral pelo botão de fila no cabeçalho, com fechamento por Esc, clique fora e foco gerenciado. Mostra o item atual, os pendentes e os concluídos; permite remover pendentes,
  limpar pendentes e tentar novamente itens com falha. Uma falha pausa a fila em vez de pular o
  conteúdo silenciosamente. Itens concluídos ficam disponíveis durante a sessão e permitem voltar a
  execução a partir deles: o item escolhido e todos os seguintes voltam a pendente na ordem original,
  sem criar entradas novas, e são repetidos do começo. A fala atual é interrompida na hora, itens
  anteriores permanecem concluídos e falhas posteriores ao alvo são tentadas novamente. Se a fila
  estiver pausada, o rebobinar apenas prepara a ordem e aguarda a retomada.
- **Pausar/retomar a fila:** botão ao lado da ação principal, visível enquanto há itens na fila.
  Pausar cancela imediatamente a fala atual e congela a fila; ao retomar, o **trecho atual é repetido
  desde o início** (até ~200 caracteres) após revalidar a saída de áudio, e os próximos seguem na
  ordem. Funciona inclusive com um único item e durante espera de dispositivo. Itens adicionados
  enquanto a fila está pausada aguardam. Parar, fala imediata e reset limpam a pausa.
- **Dividir texto em trechos:** botão no cabeçalho (persistido em `localStorage`). Quando ativo, o texto
  enviado manualmente e o clipboard lido pelo auto-focar passam por segmentação inteligente: quebras
  visuais de PDF são unidas, parágrafos, títulos e itens de lista viram trechos independentes,
  abreviações/decimais/URLs são respeitados e palavras hifenizadas são reconstruídas. No modo fila os
  trechos entram no fim; no modo "Ler agora" a fila é substituída e os trechos tocam em sequência;
  duplicados são ignorados por trecho. Permanece no estado salvo até ser alternado manualmente.
- **Parar:** interrompe a reprodução e limpa a fila ("Parar tudo" quando há mais de um item).
- **Desligar o modo fila:** afeta apenas novas adições; itens já na fila continuam até terminar ou
  serem limpos. Falar em modo imediato substitui a fila atual.
- **Auto-falar ao focar:** lê a área de transferência e empilha o conteúdo na fila (independentemente do
  modo fila), sem interromper a fala atual. O mesmo conteúdo repetido é ignorado, inclusive depois de
  já ter sido concluído, até que a área de transferência mude; esse conteúdo ignorado não sobrescreve
  o texto digitado. Ao ser desativado automaticamente após 5 min sem interação, a fila é limpa e
  leituras de clipboard ainda pendentes são descartadas. Desativar manualmente (F2/botão) preserva a
  fila e o texto atual. Falar manualmente em modo imediato continua substituindo a fila.
- A fila e o texto em edição vivem apenas em memória: nenhum conteúdo enviado para
  leitura é persistido e nada sobrevive a recarregar a página.
- **Atalho:** Ctrl+Enter executa a ação principal (ler, adicionar à fila ou parar).
- **Progresso:** em textos longos, a barra e o status mostram o trecho que está sendo lido.

## Testes

```
npm test
```

Os testes compilam os módulos reais do navegador com esbuild e os executam em um contexto simulado
com `speechSynthesis` e `mediaDevices` falsos. O
comportamento com um fone Bluetooth físico não é automatizável; verifique manualmente:

1. Fone conectado e definido como padrão → a fala começa normalmente.
2. Fone desligado → o aviso "Aguardando dispositivo" aparece; ao ligar e definir como padrão, a fala começa.
3. Desligar o fone no meio da leitura → pausa; ao religar, retoma do trecho interrompido.
4. Esperar o tempo limite → aparece o aviso com as opções; nada toca sem ação do usuário.
