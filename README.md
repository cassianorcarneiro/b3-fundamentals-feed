# b3-fundamentals-feed

Daily pipeline that collects fundamentals, sector mapping and dividend history for B3-listed stocks
from [Fundamentus](https://fundamentus.com.br) and publishes them as CSV files in `data/`.

The files are meant to be read by a spreadsheet or any other client over
`https://raw.githubusercontent.com/<owner>/<repo>/main/data/<file>`.

## Why this exists

Fundamentus rejects requests coming from Google's servers (HTTP 403), so a Google Sheets script cannot
fetch it directly. GitHub Actions runners can. This repository does the collection and stores the results.
Clients then read plain CSV files from GitHub.

## Output

| File | Content | Refresh |
|---|---|---|
| `data/fundamentus.csv` | Market-wide table: price, P/E, P/B, dividend yield, ROIC, EV/EBIT, liquidity, 5-year revenue growth, etc. | Every business day |
| `data/setores.csv` | Ticker → sector, as classified by Fundamentus | Every 6 days |
| `data/proventos.csv` | Dividends and interest on equity per share, last 6 years, for tickers with average daily volume ≥ R$ 50,000 | Every 6 days |
| `data/meta.json` | Timestamp and count of each dataset, plus errors from the last run | Every run |

Conventions:

- Decimal point is `.`. Percentages are stored as fractions (`0.1126` means 11.26%).
- Dates are ISO 8601 (`YYYY-MM-DD`). Timestamps are UTC.
- `proventos.csv` values are per share, already divided by the "per how many shares" factor Fundamentus reports.

If a step fails, its previous file is kept unchanged and the error is recorded in `meta.json`.

## How it runs

`.github/workflows/coletar.yml` runs `scripts/coletar.py` on business days at 22:30 UTC (19:30 in Brasília),
after the market closes. The script only depends on `requests`.

Requests to Fundamentus are sequential, with a 2.5-second pause and exponential backoff on failure.
A full dividend refresh covers about 300 tickers and takes 15 to 20 minutes.

To run it manually: *Actions* > *Coletar Fundamentus* > *Run workflow*. Check **Refazer setores e proventos agora**
to force the sector and dividend steps outside their 6-day window.

### Environment variables

| Variable | Default | Effect |
|---|---|---|
| `FORCAR` | empty | `1` forces the sector and dividend steps |
| `LIQ_MIN_PROV` | `50000` | Minimum average daily volume (R$) for collecting dividends |
| `SAIDA` | `data` | Output directory |

## Setup in a fork

1. Fork or copy this repository. Keep `.github/workflows/coletar.yml` and `scripts/coletar.py` in these paths.
2. *Settings* > *Actions* > *General* > *Workflow permissions*: select **Read and write permissions**, so the workflow can commit `data/`.
3. Run the workflow manually once with the force option checked.

## Troubleshooting

- **`git push` fails with 403**: workflow permissions are read-only. See step 2 above.
- **Many dividend failures**: Fundamentus returns empty pages under bursts. Increase `PAUSA` in `scripts/coletar.py`.
- **Workflow disabled**: GitHub disables scheduled workflows in public repositories after 60 days without activity. Re-enable it in *Actions*.
- **Missing columns error**: Fundamentus changed its table headers. Update `FUND_COLS` in `scripts/coletar.py`.

## Data source and disclaimer

All data comes from Fundamentus, which has no official API. Their HTML may change without notice and break
the collector. Data is redistributed as collected, without validation or adjustment for splits.

This repository is not affiliated with Fundamentus or B3. Nothing here is investment advice.
