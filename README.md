# B3 Stock Screener

A daily data feed of B3 stock fundamentals, and a Google Sheets screener built on top of it.

![Python](https://img.shields.io/badge/python-3.12-3776AB?logo=python&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-2088FF?logo=githubactions&logoColor=white)
![Google Apps Script](https://img.shields.io/badge/Apps_Script-4285F4?logo=google&logoColor=white)
![Google Sheets](https://img.shields.io/badge/Google_Sheets-34A853?logo=googlesheets&logoColor=white)
![Data](https://img.shields.io/badge/data-Fundamentus-lightgrey)
![License](https://img.shields.io/badge/license-MIT-green)
![Status](https://img.shields.io/badge/status-beta-orange)

## Overview

A GitHub Actions workflow collects the market-wide fundamentals table, the sector of each ticker and the dividend history of liquid stocks from [Fundamentus](https://fundamentus.com.br). It publishes them as plain CSV files in `data/`, and any client can read them over `raw.githubusercontent.com`.

The repository also ships a Google Apps Script that builds a stock screener in Google Sheets. It ranks stocks by four classic valuation methods and combines them into a single score. Prices are live, through `GOOGLEFINANCE`.

## Features

- **Daily collection.** Runs on business days after the market closes. No server to maintain.
- **Plain CSV output.** Documented columns, fractions for percentages, ISO dates. Any tool can read it.
- **Gentle on the source.** Sequential requests with pauses and backoff. Sectors and dividends refresh weekly, not daily.
- **Failure isolation.** A failed step keeps its previous file and records the error in `meta.json`.
- **Four ranking methods.** Bazin, Graham, Lynch's PEGY and Greenblatt's Magic Formula, side by side.
- **Consolidated score.** Mean percentile across the methods where each stock qualifies.
- **Auditable math.** Every step of every method is a visible spreadsheet column, not hidden script logic.
- **Any locale.** The script detects the spreadsheet's formula syntax, `,` or `;`.

## How it works

```mermaid
flowchart LR
    F["Fundamentus"] -->|"HTML, sequential"| C["collect.py<br/>GitHub Actions"]
    C -->|"commit"| D[("data/<br/>CSV + meta.json")]
    D -->|"raw.githubusercontent.com"| U["updateData<br/>Apps Script, every 4 h"]
    U --> S["Dados"]
    S --> K["Calc"]
    G["GOOGLEFINANCE"] --> K
    K --> R["Ranking"]
```

1. **Collect.** On business days at 22:47 UTC, with a backup run the next morning at 10:17 UTC, the workflow runs `scripts/collect.py`. It downloads the market table every run, and the sector pages and per-ticker dividend pages once every 6 days.
2. **Publish.** The workflow commits `data/` to `main`. The CSV files are now public at stable URLs.
3. **Read.** In the spreadsheet, a time-driven trigger runs `updateData` every 4 hours. It reads the CSV files, aggregates dividends per ticker and writes the `Dados` sheet.
4. **Calculate.** The `Calc` sheet has one row per ticker and one column per calculation step. Prices come from `GOOGLEFINANCE`, so valuations move with the market during the day.
5. **Rank.** The `Ranking` sheet sorts each method with a single `SORT(FILTER(...))` formula per block, and builds the consolidated score.

## Data

| File | Content | Refresh |
|---|---|---|
| `data/fundamentus.csv` | Market-wide table: price, P/E, P/B, dividend yield, ROIC, EV/EBIT, liquidity, 5-year revenue growth, etc. | Every run |
| `data/sectors.csv` | Ticker → sector, as classified by Fundamentus (sector names in Portuguese) | Every 6 days |
| `data/dividends.csv` | Dividends and interest on equity per share, last 6 years, for tickers with average daily volume ≥ R$ 50,000 | Every 6 days |
| `data/meta.json` | Timestamp and count of each dataset, plus errors from the last run | Every run |

Conventions: decimal point is `.`, percentages are fractions (`0.1126` = 11.26%), dates are ISO 8601, timestamps are UTC.

<details>
<summary><code>fundamentus.csv</code> columns</summary>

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

</details>

<details>
<summary><code>dividends.csv</code> columns</summary>

| Column | Meaning |
|---|---|
| `ticker` | Ticker |
| `cum_date` | Last trading day with the right to the payment (*data com*) |
| `value` | Gross value per share in BRL, already divided by the "per how many shares" factor |
| `type` | Payment type as reported by Fundamentus, e.g. `DIVIDENDO`, `JRS CAP PROPRIO` |

</details>

## Ranking methods

| Method | Fair value or score | Sorted by | Requires |
|---|---|---|---|
| Bazin | Median dividend per share of five 12-month windows ÷ rate (6%) | Margin of safety | EPS > 0, payments in ≥ 4 of 5 windows |
| Graham | $\sqrt{22.5 \times \text{EPS} \times \text{BVPS}}$ | Margin of safety | EPS > 0, BVPS > 0 |
| Lynch | PEGY = P/E ÷ (growth + yield), growth capped at 25% | Lowest PEGY | P/E > 0, growth > 0 |
| Magic Formula | Rank by ROIC + rank by EV/EBIT | Lowest sum | ROIC > 0, EV/EBIT > 0, not financial or utility |
| Consolidated | Mean percentile across methods, × 100 | Highest score | Present in ≥ 3 of 4 methods |

Margin of safety is $1 - \text{price} / \text{fair value}$. All methods share a common filter: minimum liquidity, minimum dividend yield and a black list. Every threshold is a parameter in the `Config` sheet.

## Tech stack

| Component | Technology |
|---|---|
| Data source | [Fundamentus](https://fundamentus.com.br), HTML pages |
| Collector | Python 3.12 with [requests](https://requests.readthedocs.io), regex-based HTML parsing |
| Scheduling and hosting | [GitHub Actions](https://docs.github.com/actions), data committed to the repository |
| Spreadsheet automation | [Google Apps Script](https://developers.google.com/apps-script) |
| Calculation and UI | [Google Sheets](https://www.google.com/sheets/about/) formulas, `GOOGLEFINANCE` for live prices |

## Getting started

### Use the data

The CSV files are public. Read them from any tool:

```python
import pandas as pd

base = "https://raw.githubusercontent.com/cassianorcarneiro/b3-fundamentals-feed/main/data"
market = pd.read_csv(f"{base}/fundamentus.csv")
dividends = pd.read_csv(f"{base}/dividends.csv", parse_dates=["cum_date"])
```

### Build the spreadsheet

1. Create a blank Google Sheets spreadsheet.
2. Open *Extensions* > *Apps Script*. Replace the contents of `Code.gs` with [`apps-script/Ranking.gs`](apps-script/Ranking.gs) and save.
3. Select the `configure` function and click *Run*. Authorize the requested permissions.
4. Back in the spreadsheet, fill `Config!B17` with the data repository, as `owner/repo`, and `Config!B18` with the branch (default `main`).
5. Reload the spreadsheet. Click *Ranking* > *Atualizar dados agora*.

The first `configure` run creates every sheet, formula, format and trigger. It ends with a message in `Config!B14` asking for the repository, because `Config!B17` is still empty. You can delete the empty default sheet.

> [!TIP]
> Running `configure` again is safe. It rewrites formulas and keeps your parameters, lists and formatting.

### Run your own collector

1. Fork this repository. Keep `.github/workflows/collect.yml` and `scripts/collect.py` in these paths.
2. *Settings* > *Actions* > *General* > *Workflow permissions*: select **Read and write permissions**.
3. *Actions* > *Collect Fundamentus data* > *Run workflow*, with **Refresh sectors and dividends now** checked.
4. Point `Config!B17` of your spreadsheet to the fork.

The first full run takes 15 to 20 minutes, because dividends are fetched one ticker at a time. Later runs take under a minute, except on the weekly refresh.

## Configuration

### Collector

Environment variables of `scripts/collect.py`:

| Variable | Default | Description |
|---|---|---|
| `FORCE` | *(empty)* | `1` refreshes sectors and dividends even inside the 6-day window |
| `DIVIDENDS_MIN_VOLUME` | `50000` | Minimum average daily volume (BRL) for collecting dividends |
| `OUTPUT_DIR` | `data` | Output directory |

### Spreadsheet

Parameters in the `Config` sheet:

| Cell | Default | Description |
|---|---|---|
| `B2` | `0%` | Minimum 12-month dividend yield, for all methods. `0%` keeps non-payers |
| `B3` | `R$ 100,000` | Minimum average daily volume |
| `B4` | `6%` | Bazin rate |
| `B5` | `22.5` | Graham constant, 15 (max P/E) × 1.5 (max P/B) |
| `B6` | `25%` | Growth cap for Lynch |
| `B7` | `4` | Minimum 12-month windows with dividends, for Bazin |
| `B8` | `3` | Minimum methods for the consolidated score |
| `B17:B18` | | Data repository and branch |
| `E:G` | | Black list, watch list, sectors excluded from the Magic Formula |

### Menu

| Item | Action |
|---|---|
| *Configurar (fórmulas e gatilho)* | Same as running `configure` |
| *Atualizar dados agora* | Reads the CSV files now instead of waiting for the trigger |
| *Definir token GitHub* | Stores a read-only token for a private data repository |
| *Reaplicar formatação padrão* | Restores the default formatting of every sheet without touching contents or formulas |

## Design decisions

### Collection runs on GitHub Actions, not in Apps Script

Fundamentus rejects requests from Google's servers with HTTP 403. Apps Script cannot fetch it, whatever the headers. GitHub Actions runners can, so the collector runs there and the spreadsheet reads the result from GitHub, which Google can reach.

### CSV files in the repository, not a database or an API

The data is small (about 300 KB) and changes once a day. Files committed to the repository cost nothing to host, are served by a CDN, keep their full history in Git, and need no credentials to read. A database would add a service to run for no gain at this size.

### The collector is gentle and fails partially

Requests are sequential, with a 2.5-second pause and exponential backoff, because Fundamentus returns empty pages under bursts. Each step writes to a temporary file and renames it only on success, so a failed step never leaves a half-written file. If more than 30% of the dividend pages fail, the step aborts and keeps the previous file. Tickers that fail individually keep their previous history.

### Bazin uses the median dividend in reais

Bazin's fair price is the dividend per share divided by a target yield. A common shortcut multiplies the average historical yield by today's price. That cancels the price out: the margin of safety then depends only on the historical yield, and a 30% price drop changes nothing. This project uses the dividend per share in BRL instead. It takes the median of five rolling 12-month windows, so one extraordinary payout does not dominate. The `DPA 12m ÷ mediana` column flags such payouts.

### Magic Formula uses ROIC and excludes financials

Greenblatt defines the formula with return on capital (EBIT over net working capital plus net fixed assets) and earnings yield (EBIT over enterprise value). ROE is not a substitute, because leverage inflates it. Banks and insurers are excluded because EBIT and enterprise value have no economic meaning for them. Utilities are excluded too, following Greenblatt. The excluded sectors are an editable list.

### Lynch uses PEGY with a capped growth rate

Fundamentus publishes 5-year revenue growth, not earnings growth. A CAGR measured from a depressed base can reach hundreds of percent and makes the PEG meaningless, so growth is capped (25% by default). Lynch's dividend-adjusted form, P/E ÷ (growth + yield), rewards payers. The yield is the median dividend over price, not the 12-month yield, for the same reason as in Bazin.

### The consolidated score averages percentiles

Raw positions are not comparable across methods: 10th of 150 stocks is better than 10th of 40. Each position is converted to a percentile within its method, $1 - (\text{position} - 1)/(n - 1)$. Some stocks are absent from a method by rule, not by merit: non-payers in Bazin, banks in the Magic Formula. So the score averages only the methods where the stock appears, and requires a minimum number of them, so a stock cannot lead on a single method.

### The math lives in formulas, not in the script

The script only moves data and builds the sheets. Every calculation is a formula in `Calc`. Prices update live during the session, every number can be traced to its inputs, and a parameter change recalculates instantly without running anything.

### Formulas are converted to the spreadsheet's locale

`setFormula` parses formulas in the spreadsheet's locale. In `pt_BR`, arguments are separated by `;` and array columns by `\`. The script tests which syntax the spreadsheet accepts, then converts every formula, so the same code works in any locale.

## Limitations

- **No official API.** Fundamentus can change its HTML at any time. The collector then fails with an explicit error, and the previous data stays in place.
- **Scheduled runs are best effort.** GitHub can delay or drop scheduled workflows under load, especially on new repositories. Delays of several hours happen.
- **Revenue growth, not earnings growth.** Lynch's method is approximated with the only growth figure Fundamentus publishes in its market table.
- **Rounded inputs.** EPS and BVPS are derived as price ÷ P/E and price ÷ P/B. Fundamentus rounds the multiples to two decimals.
- **No split adjustment.** A split or reverse split inside the 5-year window distorts the dividend history.
- **`GOOGLEFINANCE` coverage.** A few B3 tickers are missing from Google Finance. The script falls back to the Fundamentus price.
- **Screening tool only.** Nothing here is investment advice.

## Project structure

```
b3-fundamentals-feed/
├── .github/
│   └── workflows/
│       └── collect.yml      # Scheduled workflow: run the collector, commit data/
├── scripts/
│   └── collect.py           # Fundamentus collector: market table, sectors, dividends
├── data/                    # Published by the workflow only
│   ├── fundamentus.csv
│   ├── sectors.csv
│   ├── dividends.csv
│   └── meta.json
├── apps-script/
│   └── Ranking.gs           # Google Apps Script that builds and updates the spreadsheet
├── LICENSE
└── README.md
```

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `git push` fails with 403 in the workflow | Workflow permissions are read-only. Select **Read and write permissions** in *Settings* > *Actions* > *General* |
| Many dividend failures | Fundamentus throttles bursts. Increase `PAUSE` in `scripts/collect.py` |
| `missing columns` error | Fundamentus changed its table headers. Update `COLUMNS` in `scripts/collect.py` |
| Workflow disabled | GitHub disables schedules in public repositories after 60 days without activity. Re-enable it in *Actions* |
| 404 in `Config!B14` | Wrong repository or branch in `Config!B17:B18`, a private repository without a token, or `data/` not published yet |
| `#ERROR!` in formulas | Formulas from an older script version. Run `configure` again |

## Roadmap

- [x] Daily collection of market table, sectors and dividends
- [x] Bazin, Graham, Lynch and Magic Formula rankings
- [x] Consolidated score across methods
- [x] Locale-aware formulas
- [ ] Split and reverse-split adjustment of the dividend history
- [ ] Earnings growth from CVM filings, for Lynch
- [ ] Data on a separate branch, to keep `main` history clean
- [ ] Parser tests against saved Fundamentus pages

## License

Released under the [MIT License](LICENSE). Data belongs to Fundamentus. This project is not affiliated with Fundamentus or B3.

## Author

**Cassiano Ribeiro Carneiro** · [@cassianorcarneiro](https://github.com/cassianorcarneiro)

## AI assistance

This project was designed and implemented with Claude (Anthropic). The author defined the requirements, made the architecture and technology decisions, and reviewed the result.
