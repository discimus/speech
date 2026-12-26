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

Ações explícitas abaixo do texto: **Ler agora** inicia/interrompe a leitura imediatamente (limpando
a fila atual); **Adicionar à fila** acrescenta o conteúdo ao final sem interromper o que está
tocando (se a fila estiver vazia, começa imediatamente). Não há mais modo pré-selecionado.

- **Ignorar links e URLs:** ativo por padrão e configurável em Configurações (persistido em
  `localStorage`). Antes de falar, remove URLs soltas (`http`, `https`, `www`, domínios), autolinks e
  destinos de links Markdown/HTML, mantendo o texto visível do link (e a descrição de imagens); e-mails
  comuns, decimais e abreviações são preservados. A limpeza acontece antes da divisão em trechos e
  vale para Ler agora, Adicionar à fila e auto-focar; o texto original da caixa permanece intacto.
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
- **Pausar/retomar e Parar:** barra de transporte própria, visível durante qualquer leitura ativa
  (inclusive imediata) ou enquanto houver itens na fila. Pausar/Retomar é a ação principal; Parar
  aparece como ação tonal de erro ("Parar tudo" quando há mais de um item).
  Pausar cancela imediatamente a fala atual e congela a fila; ao retomar, o **trecho atual é repetido
  desde o início** (até ~200 caracteres) após revalidar a saída de áudio, e os próximos seguem na
  ordem. Funciona inclusive com um único item e durante espera de dispositivo. Itens adicionados
  enquanto a fila está pausada aguardam. Parar, fala imediata e reset limpam a pausa.
- **Dividir texto em trechos:** opção em Configurações, ativa por padrão e persistida em `localStorage`. Quando ativo, o texto
  enviado manualmente e o clipboard lido pelo auto-focar passam por segmentação inteligente: quebras
  visuais de PDF são unidas; uma linha seguida por outra iniciada em maiúscula gera um novo trecho
  (exceto após vírgula, conectivos/preposições, abreviações, endereços ou hifenização), e títulos não
  têm tratamento especial — viram segmentos separados pela regra normal de caixa alta/quebra. Itens de
  lista também viram trechos independentes; abreviações/decimais/URLs são respeitados e palavras
  hifenizadas são reconstruídas. Com
  "Adicionar à fila" os trechos entram no fim; com "Ler agora" a fila é substituída e os trechos
  tocam em sequência; duplicados são ignorados por trecho. Permanece no estado salvo até ser
  alternado manualmente.
- **Sinal de novo parágrafo:** ativo por padrão e configurável em Configurações (persistido em
  `localStorage`), com botão para ouvir o sinal. Um som curto e suave é sintetizado pelo próprio app e
  tocado uma única vez antes de cada item que sucede outro item concluído, depois que a saída de áudio
  está pronta. O primeiro item de cada execução, pausas/retomadas, repetições, retentativas e trocas de
  trecho não recebem sinal. Para evitar rajadas em listas curtas, o sinal só toca se o item anterior
  tiver sido efetivamente falado por pelo menos 2 segundos (pausas e esperas não contam). Se o navegador
  bloquear o áudio, o sinal é omitido e a leitura continua normalmente.
- **Sinal de fim da leitura:** opção independente em Configurações (persistida em `localStorage`), ligada
  por padrão e com botão para ouvir. É um motivo curto de duas notas descendentes, distinto do sinal de
  parágrafo, tocado uma única vez quando a leitura termina normalmente — inclusive para um item único ou
  um "Ler agora" avulso. Não toca entre itens, em pausa, parada, cancelamento ou falha, e é interrompido
  se uma nova leitura começar. Para quem já tinha desligado o sinal de parágrafo, a nova opção começa
  desligada até ser ativada manualmente.
- **Parar:** interrompe a reprodução e limpa a fila ("Parar tudo" quando há mais de um item).
- **Ler agora** substitui a fila atual; **Adicionar à fila** preserva os itens existentes.
- **Auto-falar ao focar:** lê a área de transferência e empilha o conteúdo na fila (independentemente
  da ação escolhida), sem interromper a fala atual. O mesmo conteúdo repetido é ignorado, inclusive
  depois de já ter sido concluído, até que a área de transferência mude; esse conteúdo ignorado não
  sobrescreve o texto digitado. Ao ser desativado automaticamente após 5 min sem interação, a fila é
  limpa e leituras de clipboard ainda pendentes são descartadas. Desativar manualmente (F2/botão)
  preserva a fila e o texto atual. "Ler agora" continua substituindo a fila.
- A fila e o texto em edição vivem apenas em memória: nenhum conteúdo enviado para
  leitura é persistido e nada sobrevive a recarregar a página.
- **Atalhos:** Ctrl+Enter lê agora ou pausa/retoma; Ctrl+Shift+Enter adiciona à fila; Espaço pausa/retoma; Shift+Esc para a leitura e limpa a fila; `?` abre/fecha a janela de atalhos; F2 ativa/desativa ler ao focar; Esc fecha painéis e janelas.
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
