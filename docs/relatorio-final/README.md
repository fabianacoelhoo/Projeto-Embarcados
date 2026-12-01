# Relatório final (modelo SBC)

Fonte LaTeX do relatório final no modelo da SBC, pronta para o Overleaf.

- `Projeto_Embarcados_Grupo19.pdf`: PDF compilado (versão de 01/12/2026)
- `main.tex`: texto do artigo
- `referencias.bib`: referências (estilo `sbc.bst`)
- `sbc-template.sty`, `sbc.bst`: modelo oficial da SBC
- `figuras/`: imagens usadas no artigo
- `codigo/`: trechos do firmware do Apêndice A (cópia da versão 2.0.0)

## Como abrir no Overleaf

1. Compacte esta pasta em `.zip` (ou use o `relatorio-final-overleaf.zip` entregue junto).
2. No Overleaf: **New Project → Upload Project** e escolha o `.zip`.
3. Em **Menu**, confira **Compiler: pdfLaTeX** e **Main document: main.tex**, e clique em **Recompile**.

## Para compilar no computador

```bash
pdflatex main && bibtex main && pdflatex main && pdflatex main
```

O pacote `hyperref` foi deixado de fora de propósito: com algumas versões do `babel` ele quebra o modelo da SBC.
