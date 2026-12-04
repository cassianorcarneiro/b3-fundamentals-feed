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
| `data/sectors.csv` | Ticker → sector, as classified by Fundamentus (sector names in Portuguese) | Every 6 days |
| `data/dividends.csv` | Dividends and interest on equity per share, last 6 years, for tickers with average daily volume ≥ R$ 50,000 | Every 6 days |
| `data/meta.json` | Timestamp and count of each dataset, plus errors from the last run | Every run |

### `fundamentus.csv` columns

| Column | Fundamentus field | Unit |
|---|---|---|
| `ticker` | Papel | |
| `price` | Cotação | BRL |
| `pe`, `pb`, `ps` | P/L, P/VP, PSR | ratio |
| `dividend_yield` | Div. Yield (last 12 months) | fraction |
| `p_assets`, `p_working_capital`, `p_ebit`, `p_net_current_assets` | P/Ativo, P/Cap. Giro, P/EBIT, P/Ativ. Circ. Líq. | ratio |
| `ev_ebit`, `ev_ebitda` | EV/EBIT, EV/EBITDA | ratio |
| `ebit_margin`, `net_margin` | Mrg. EBIT, Mrg. Líq. | fraction |
| `current_ratio` | Liq. Corrente | ratio |
| `roic`, `roe` | ROIC, ROE | fraction |
| `avg_daily_volume_2m` | Liq. 2 meses (average daily traded value) | BRL |
| `equity` | Patrim. Líq. | BRL |
| `gross_debt_to_equity` | Dív. Brut./Patrim. | ratio |
| `revenue_cagr_5y` | Cresc. Rec. 5a | fraction |

### `dividends.csv` columns

| Column | Meaning |
|---|---|
| `ticker` | Ticker |
| `cum_date` | Last trading day with the right to the payment (*data com*) |
| `value` | Gross value per share in BRL, already divided by the "per how many shares" factor |
| `type` | Payment type as reported by Fundamentus (e.g. `DIVIDENDO`, `JRS CAP PROPRIO`) |

Conventions: decimal point is `.`, percentages are fractions (`0.1126` = 11.26%), dates are ISO 8601,
timestamps are UTC. If a step fails, its previous file is kept and the error is recorded in `meta.json`.

## How it runs

`.github/workflows/collect.yml` runs `scripts/collect.py` on business days at 22:30 UTC (19:30 Brasília time),
after the market closes. The script only depends on `requests`.

Requests to Fundamentus are sequential, with a 2.5-second pause and exponential backoff on failure.
A full dividend refresh covers about 300 tickers and takes 15 to 20 minutes. Other days take under a minute.

To run it manually: *Actions* > *Collect Fundamentus data* > *Run workflow*. Check **Refresh sectors and dividends now**
to force those steps outside their 6-day window.

### Environment variables

| Variable | Default | Effect |
|---|---|---|
| `FORCE` | empty | `1` forces the sector and dividend steps |
| `DIVIDENDS_MIN_VOLUME` | `50000` | Minimum average daily volume (BRL) for collecting dividends |
| `OUTPUT_DIR` | `data` | Output directory |

## Setup in a fork

1. Fork or copy this repository. Keep `.github/workflows/collect.yml` and `scripts/collect.py` in these paths.
2. *Settings* > *Actions* > *General* > *Workflow permissions*: select **Read and write permissions**.
3. Run the workflow manually once with the force option checked.

## Troubleshooting

- **`git push` fails with 403**: workflow permissions are read-only. See step 2 above.
- **Many dividend failures**: Fundamentus returns empty pages under bursts. Increase `PAUSE` in `scripts/collect.py`.
- **Workflow disabled**: GitHub disables scheduled workflows in public repositories after 60 days without activity. Re-enable it in *Actions*.
- **Missing columns error**: Fundamentus changed its table headers. Update `COLUMNS` in `scripts/collect.py`.

## Data source and disclaimer

All data comes from Fundamentus, which has no official API. Their HTML may change without notice and break
the collector. Data is redistributed as collected, without validation or adjustment for splits.

This repository is not affiliated with Fundamentus or B3. Nothing here is investment advice.
