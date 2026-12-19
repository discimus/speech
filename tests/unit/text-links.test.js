import test from "node:test"
import assert from "node:assert/strict"
import { stripLinksForSpeech } from "../../src/js/app.links.js"

test("removes standalone URLs and keeps sentence punctuation", () => {
    assert.equal(stripLinksForSpeech("Acesse https://example.com agora."), "Acesse agora.")
    assert.equal(stripLinksForSpeech("Veja www.exemplo.com."), "Veja.")
    assert.equal(stripLinksForSpeech("Site: exemplo.com.br/pagina?x=1&y=2."), "Site:.")
    assert.equal(stripLinksForSpeech("Página (https://example.com)."), "Página.")
    assert.equal(stripLinksForSpeech("Baixe ftp://files.example.com/arquivo.zip!"), "Baixe!")
})

test("keeps visible markdown link text and removes only the destination", () => {
    assert.equal(
        stripLinksForSpeech("Leia [Documentação](https://exemplo.com/docs)."),
        "Leia Documentação."
    )
    assert.equal(
        stripLinksForSpeech("Veja [a página](https://exemplo.com/a_(b))."),
        "Veja a página."
    )
    assert.equal(
        stripLinksForSpeech("[https://exemplo.com](https://exemplo.com)"),
        ""
    )
    assert.equal(
        stripLinksForSpeech("![Diagrama do sistema](https://exemplo.com/img.png)"),
        "Diagrama do sistema"
    )
})

test("keeps html and markdown reference link text while removing destinations", () => {
    assert.equal(
        stripLinksForSpeech('Acesse <a href="https://exemplo.com" target="_blank">Documentação</a>.'),
        "Acesse Documentação."
    )
    assert.equal(
        stripLinksForSpeech("Veja [Referência][ref].\n\n[ref]: https://exemplo.com"),
        "Veja Referência."
    )
    assert.equal(stripLinksForSpeech("Aviso <https://exemplo.com>."), "Aviso.")
    assert.equal(stripLinksForSpeech("Contato <mailto:teste@example.com>."), "Contato.")
})

test("preserves emails, decimals, abbreviations and normal text", () => {
    assert.equal(
        stripLinksForSpeech("Envie para teste@example.com em 3.14 dias, Dr. Silva."),
        "Envie para teste@example.com em 3.14 dias, Dr. Silva."
    )
    assert.equal(
        stripLinksForSpeech("Valor R$ 12,50 na versão 2.0.1."),
        "Valor R$ 12,50 na versão 2.0.1."
    )
})

test("preserves line breaks and removes only link-only lines", () => {
    const input = [
        "Introdução",
        "Acesse https://example.com",
        "",
        "https://outro.com",
        "Fim."
    ].join("\n")
    assert.equal(
        stripLinksForSpeech(input),
        ["Introdução", "Acesse", "", "", "Fim."].join("\n")
    )
})

test("returns empty for text made only of links and whitespace", () => {
    assert.equal(stripLinksForSpeech("https://example.com/only"), "")
    assert.equal(stripLinksForSpeech("[Site](https://example.com)"), "Site")
    assert.equal(stripLinksForSpeech("[https://example.com](https://example.com)"), "")
    assert.equal(stripLinksForSpeech(""), "")
    assert.equal(stripLinksForSpeech(null), "")
})
