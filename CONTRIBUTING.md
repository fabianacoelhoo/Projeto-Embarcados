# Como contribuir com o EchoMap

Guia rápido para o grupo: como organizar a mudança, testar e abrir o pull request.

## 1. Branch

Saia do `main` atualizado e dê um nome curto que diga o que muda:

```bash
git switch main
git pull
git switch -c feat/nome-curto      # ex.: feat/bateria-gpio34, fix/mapa-sem-gps
```

O CI roda em todo push para `main` e para branches `feat/**`, e em todo pull request para eles.

## 2. Commits

Mensagens em português, no formato `tipo(parte): o que muda`, com o "porquê" no corpo quando não for óbvio:

| Tipo | Quando usar |
|---|---|
| `feat` | algo novo para quem usa (painel, colete, servidor) |
| `fix` | correção de um comportamento errado |
| `docs` | só documentação (README, `docs/`) |
| `style` | só aparência (CSS, espaçamento, cores), sem mudar comportamento |
| `refactor` | reorganização do código sem mudar o que ele faz |
| `chore` | configuração, dependências, arquivos do repositório |
| `ci` | GitHub Actions |

Partes mais usadas: `firmware`, `painel`, `servidor`, `mapa`, `login`, `alertas`, `nuvem`, `dados`.

Exemplos que já estão no histórico:

```
feat(firmware): watchdog nas tarefas de sensores e da IMU
fix(dados): apaga leituras antigas já na subida do servidor
docs(nuvem): runbook da AWS com evidências do deploy dual-stack e README
```

## 3. Antes de abrir o pull request

```bash
cd applications/dashboard
npm run check:all
```

Ele roda a higiene do repositório, a sintaxe dos `.js`, o `npm test`, os testes C++ do firmware (se houver `g++`) e o build do PlatformIO (se houver `pio`). O que não estiver instalado é pulado com aviso.

Mudou mensagem, comando ou ocorrência entre a placa e o servidor? Atualize também o [`docs/protocol.md`](docs/protocol.md): o `test-protocol.mjs` confere o contrato.

## 4. Nunca vai para o repositório

- `.env` (use o [`.env.example`](applications/dashboard/.env.example) como modelo);
- `esp32-esp8266/no-principal/include/secrets.h` (modelo: `secrets.example.h`);
- bancos locais (`*.db`) e `applications/dashboard/data/`;
- chaves e credenciais da AWS.

O `check:all` e o CI (`scripts/check-repo.mjs`) barram esses arquivos se escaparem.

## 5. Pull request

Abra para o `main` e preencha o [modelo](.github/PULL_REQUEST_TEMPLATE.md): o que muda, como testou e o que foi atualizado na documentação. Bugs e ideias entram como issue, com os modelos em [`.github/ISSUE_TEMPLATE/`](.github/ISSUE_TEMPLATE/).
