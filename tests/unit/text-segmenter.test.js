import test from "node:test"
import assert from "node:assert/strict"
import { segmentTextForSpeech } from "../../src/js/app.text-segmenter.js"

test("empty or whitespace-only text produces no segments", () => {
    assert.deepEqual(segmentTextForSpeech(""), [])
    assert.deepEqual(segmentTextForSpeech("   \n\n \t "), [])
    assert.deepEqual(segmentTextForSpeech(null), [])
})

test("keeps a single line unchanged", () => {
    assert.deepEqual(segmentTextForSpeech("  Uma frase com acentuação e pontuação!  "), [
        "Uma frase com acentuação e pontuação!"
    ])
})

test("joins visual line breaks inside a sentence with spaces", () => {
    const input = "Os sistemas distribuídos permitem\nque diferentes componentes trabalhem\nde maneira independente."
    assert.deepEqual(segmentTextForSpeech(input), [
        "Os sistemas distribuídos permitem que diferentes componentes trabalhem de maneira independente."
    ])
})

test("splits after sentence-ending punctuation followed by a line break", () => {
    assert.deepEqual(segmentTextForSpeech("Primeira frase.\nSegunda frase?"), [
        "Primeira frase.",
        "Segunda frase?"
    ])
    assert.deepEqual(segmentTextForSpeech("Atenção!\nOutra frase."), [
        "Atenção!",
        "Outra frase."
    ])
})

test("blank lines always separate segments, even without terminal punctuation", () => {
    assert.deepEqual(segmentTextForSpeech("Primeiro parágrafo\n\nSegundo parágrafo"), [
        "Primeiro parágrafo",
        "Segundo parágrafo"
    ])
    assert.deepEqual(segmentTextForSpeech("A\n\n\nB"), ["A", "B"])
})

test("joins lines ending with conjunctions, prepositions or commas", () => {
    assert.deepEqual(segmentTextForSpeech("O sistema processa dados de\nforma assíncrona."), [
        "O sistema processa dados de forma assíncrona."
    ])
    assert.deepEqual(segmentTextForSpeech("Primeiro, segundo,\ne terceiro."), [
        "Primeiro, segundo, e terceiro."
    ])
})

test("splits a segment whenever the next line starts with an uppercase letter", () => {
    assert.deepEqual(segmentTextForSpeech("Linha sem pontuação\nPróxima linha com maiúscula."), [
        "Linha sem pontuação",
        "Próxima linha com maiúscula."
    ])
    assert.deepEqual(segmentTextForSpeech("Introdução\nOs sistemas distribuídos permitem"), [
        "Introdução",
        "Os sistemas distribuídos permitem"
    ])
    assert.deepEqual(segmentTextForSpeech("TÍTULO QUALQUER\nParágrafo com início em maiúscula."), [
        "TÍTULO QUALQUER",
        "Parágrafo com início em maiúscula."
    ])
    assert.deepEqual(segmentTextForSpeech("1. Arquitetura de Software\nOs sistemas distribuídos permitem"), [
        "1. Arquitetura de Software",
        "Os sistemas distribuídos permitem"
    ])
    assert.deepEqual(segmentTextForSpeech("2.1 Princípios fundamentais\nA arquitetura deve ser simples."), [
        "2.1 Princípios fundamentais",
        "A arquitetura deve ser simples."
    ])
    assert.deepEqual(segmentTextForSpeech("Considerações finais\nEste trabalho apresentou resultados."), [
        "Considerações finais",
        "Este trabalho apresentou resultados."
    ])
})

test("uppercase split keeps safe continuation exceptions joined", () => {
    assert.deepEqual(segmentTextForSpeech("O sistema foi desenvolvido por\nJoão Silva."), [
        "O sistema foi desenvolvido por João Silva."
    ])
    assert.deepEqual(segmentTextForSpeech("Os itens são: maçã, pera,\nBanana."), [
        "Os itens são: maçã, pera, Banana."
    ])
    assert.deepEqual(segmentTextForSpeech("O projeto depende de\nOutra equipe."), [
        "O projeto depende de Outra equipe."
    ])
})

test("does not turn arbitrary short lines into headings", () => {
    assert.deepEqual(segmentTextForSpeech("Uma linha curta\nsem pontuação final."), [
        "Uma linha curta sem pontuação final."
    ])
})

test("splits list items into independent segments", () => {
    assert.deepEqual(segmentTextForSpeech("1. Primeiro item\n2. Segundo item\n3. Terceiro item"), [
        "1. Primeiro item",
        "2. Segundo item",
        "3. Terceiro item"
    ])
    assert.deepEqual(segmentTextForSpeech("a) item um\nb) item dois"), [
        "a) item um",
        "b) item dois"
    ])
    assert.deepEqual(segmentTextForSpeech("- item um\n- item dois\n• item três"), [
        "- item um",
        "- item dois",
        "• item três"
    ])
})

test("joins wrapped continuation lines of a list item", () => {
    assert.deepEqual(segmentTextForSpeech("- Um item com continuação\nna linha seguinte.\n- Outro item."), [
        "- Um item com continuação na linha seguinte.",
        "- Outro item."
    ])
})

test("respects abbreviations, decimals, initials and electronic addresses", () => {
    assert.deepEqual(segmentTextForSpeech("O Dr.\nSilva chegou ontem."), [
        "O Dr. Silva chegou ontem."
    ])
    assert.deepEqual(segmentTextForSpeech("O valor é 3.14\naproximadamente."), [
        "O valor é 3.14 aproximadamente."
    ])
    assert.deepEqual(segmentTextForSpeech("A sigla é U.S.\nA próxima frase continua."), [
        "A sigla é U.S. A próxima frase continua."
    ])
    assert.deepEqual(segmentTextForSpeech("Acesse https://example.com\npara detalhes."), [
        "Acesse https://example.com para detalhes."
    ])
    assert.deepEqual(segmentTextForSpeech("Contato: teste@example.com.\nDisponível no site."), [
        "Contato: teste@example.com. Disponível no site."
    ])
    assert.deepEqual(segmentTextForSpeech("Veja www.exemplo.com.\nOutro texto."), [
        "Veja www.exemplo.com. Outro texto."
    ])
})

test("reconstructs words hyphenated by line breaks", () => {
    assert.deepEqual(segmentTextForSpeech("Os sistemas distri-\nbuídos funcionam."), [
        "Os sistemas distribuídos funcionam."
    ])
    assert.deepEqual(segmentTextForSpeech("Uma palavra interrom-\npida no meio."), [
        "Uma palavra interrompida no meio."
    ])
})

test("preserves order, formatting and multiple paragraphs", () => {
    const input = [
        "1. Introdução",
        "Os sistemas distribuídos permitem",
        "que componentes trabalhem de forma",
        "independente.",
        "",
        "2. Conclusão",
        "Os resultados foram satisfatórios!",
        "Novas pesquisas são necessárias."
    ].join("\r\n")

    assert.deepEqual(segmentTextForSpeech(input), [
        "1. Introdução",
        "Os sistemas distribuídos permitem que componentes trabalhem de forma independente.",
        "2. Conclusão",
        "Os resultados foram satisfatórios!",
        "Novas pesquisas são necessárias."
    ])
})
