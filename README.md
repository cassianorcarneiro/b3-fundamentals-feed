# Coleta Fundamentus para a planilha de Ranking de Ações

O Fundamentus recusa requisições dos servidores do Google (HTTP 403). Por isso a coleta roda aqui,
no GitHub Actions, e a planilha lê os CSVs gerados em `data/`.

## O que roda

`.github/workflows/coletar.yml` executa `scripts/coletar.py` em dias úteis às 19:30 (Brasília):

| Arquivo | Conteúdo | Frequência |
|---|---|---|
| `data/fundamentus.csv` | tabela geral (P/L, P/VP, DY, ROIC, EV/EBIT, liquidez...) | todo dia útil |
| `data/setores.csv` | papel → setor | a cada 6 dias |
| `data/proventos.csv` | proventos por ação dos últimos 6 anos, papéis com liquidez ≥ R$ 50 mil | a cada 6 dias |
| `data/meta.json` | data e contagem de cada coleta, erros da última execução | todo dia útil |

Uma etapa que falha não apaga o arquivo anterior dela.

## Instalação

1. Crie um repositório no GitHub. Pode ser privado.
2. Envie para ele estes arquivos, mantendo as pastas: `.github/workflows/coletar.yml`, `scripts/coletar.py`, `README.md`.
   Pela web: *Add file > Upload files* e arraste `scripts/` e `README.md`. A pasta `.github` fica oculta no
   Windows e no macOS, então crie o workflow por *Add file > Create new file*, com o nome
   `.github/workflows/coletar.yml`, e cole o conteúdo.
3. Aba *Actions* > *Coletar Fundamentus* > *Run workflow*, marque **Refazer setores e proventos agora** e rode.
   A primeira execução leva de 15 a 20 minutos, porque busca os proventos papel por papel com pausa de 2,5 s.
4. Confira se `data/` apareceu com os quatro arquivos.
5. Na planilha:
   - Extensões > Apps Script: substitua o código pelo `Ranking.gs` novo e salve.
   - `Config!B17`: `seu-usuario/nome-do-repo`. `Config!B18`: a branch (padrão `main`).
   - Repositório privado: recarregue a planilha e use o menu *Ranking > Definir token GitHub*. Crie o token em
     GitHub > Settings > Developer settings > Fine-grained tokens, com acesso só a este repositório e
     permissão *Contents: Read-only*.
   - Rode a função `configurar`.

## Problemas comuns

- **`git push` falha com 403 no workflow**: Settings > Actions > General > Workflow permissions > *Read and write permissions*.
- **Planilha mostra 404**: repositório ou branch errados em `Config!B17:B18`, ou repo privado sem token.
- **Workflow desativado**: em repositórios públicos o GitHub desativa agendamentos após 60 dias sem atividade.
  Reative em *Actions*.
- **Muitas falhas de proventos**: o Fundamentus devolve página vazia em rajadas. Aumente `PAUSA` em `scripts/coletar.py`.
