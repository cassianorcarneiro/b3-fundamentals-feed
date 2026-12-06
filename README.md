# b3-fundamentals-feed

Daily pipeline that collects fundamentals, sector mapping and dividend history for B3-listed stocks
from [Fundamentus](https://fundamentus.com.br) and publishes them as CSV files in `data/`.

The files are meant to be read by a spreadsheet or any other client over
`https://raw.githubusercontent.com/<owner>/<repo>/main/data/<file>`.
The repository also ships a Google Sheets script that builds a stock-screening spreadsheet on top of this data.

## Repository layout

| Path | Content |
|---|---|
| `.github/workflows/collect.yml` | Scheduled workflow that runs the collector and commits `data/` |
| `scripts/collect.py` | Collector: downloads and parses Fundamentus pages |
| `data/` | Published CSV files and `meta.json`. Written by the workflow only |
| `apps-script/Ranking.gs` | Google Apps Script that builds and updates the spreadsheet |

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

## Spreadsheet setup

`apps-script/Ranking.gs` builds a Google Sheets screener that ranks B3 stocks by four methods
(Bazin, Graham, Lynch's PEGY and Greenblatt's Magic Formula) plus a consolidated score.
The spreadsheet interface is in Portuguese. Live prices come from `GOOGLEFINANCE`.

### Build it

1. Create a blank Google Sheets spreadsheet.
2. Open *Extensions* > *Apps Script*. Replace the contents of `Code.gs` with `apps-script/Ranking.gs` and save.
3. In the editor toolbar, select the `configure` function and click *Run*. Authorize the requested permissions.
   This first run creates every sheet, formula, format and trigger. It ends with a message in `Config!B14`
   asking for the repository, because `Config!B17` is still empty. You can delete the empty default sheet.
4. Go back to the spreadsheet and fill in:
   - `Config!B17`: the repository that publishes `data/`, as `owner/repo`.
   - `Config!B18`: the branch. Default: `main`.
5. Reload the spreadsheet. A *Ranking* menu appears. Click *Ranking* > *Atualizar dados agora*.

The rankings fill in within a few seconds. `GOOGLEFINANCE` prices and the 30-day sparklines can take a minute longer.

### What `configure` creates

| Sheet | Content |
|---|---|
| `Ranking` | Five blocks side by side: Bazin, Graham, Lynch, Magic Formula and Consolidado. Watch-list tickers are highlighted |
| `Leia-me` | User guide and methodology, in Portuguese |
| `Config` | Parameters, black list, watch list, sectors excluded from the Magic Formula, data source and update status |
| `Calc` | One row per ticker and one column per calculation step, to audit any number in `Ranking` |
| `Dados` | Raw data read from this repository. Overwritten on every update |
| `Preço Teto Projetivo` | Manual dividend-based price ceiling from projected earnings and payout |

It also installs a time-driven trigger that runs `updateData` every 4 hours.
Running `configure` again is safe: it rewrites formulas and keeps your parameters, lists and formatting.

### Menu

| Item | Action |
|---|---|
| *Configurar (fórmulas e gatilho)* | Same as running `configure` |
| *Atualizar dados agora* | Reads the CSV files now instead of waiting for the trigger |
| *Definir token GitHub* | Stores a read-only token for a private data repository. Not needed for a public one |
| *Reaplicar formatação padrão* | Restores the default formatting of every sheet without touching contents or formulas |

### Notes

- **Locale**: the script detects the spreadsheet's formula syntax (`,` or `;` separators), so it works in any locale.
- **Private data repository**: create a fine-grained token with access to that repository only and
  *Contents: Read-only* permission, then use *Definir token GitHub*. The token is stored in the script properties,
  not in the spreadsheet.
- **Status**: `Config!B10:B14` and row 1 of `Ranking` show when each dataset was collected and the last error, if any.
- **Do not edit** `Dados` and `Calc` by hand. The script overwrites both.

## Setup in a fork

1. Fork or copy this repository. Keep `.github/workflows/collect.yml` and `scripts/collect.py` in these paths.
2. *Settings* > *Actions* > *General* > *Workflow permissions*: select **Read and write permissions**.
3. Run the workflow manually once with the force option checked.

## Troubleshooting

- **`git push` fails with 403**: workflow permissions are read-only. See step 2 above.
- **Many dividend failures**: Fundamentus returns empty pages under bursts. Increase `PAUSE` in `scripts/collect.py`.
- **Workflow disabled**: GitHub disables scheduled workflows in public repositories after 60 days without activity. Re-enable it in *Actions*.
- **Missing columns error**: Fundamentus changed its table headers. Update `COLUMNS` in `scripts/collect.py`.
- **Spreadsheet shows 404 in `Config!B14`**: wrong repository or branch in `Config!B17:B18`, a private repository
  without a token, or `data/` not published yet. Run the workflow once and try *Atualizar dados agora* again.

## Data source and disclaimer

All data comes from Fundamentus, which has no official API. Their HTML may change without notice and break
the collector. Data is redistributed as collected, without validation or adjustment for splits.

This repository is not affiliated with Fundamentus or B3. Nothing here is investment advice.

## AI assistance

This project was designed and implemented with Claude (Anthropic). The author defined the requirements, made the architecture and technology decisions, and reviewed the result.
