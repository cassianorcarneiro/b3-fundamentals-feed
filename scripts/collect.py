#!/usr/bin/env python3
"""Collects B3 stock data from Fundamentus and writes CSV files.

Output in data/:
  fundamentus.csv  market-wide table (1 request, every run)
  sectors.csv      ticker -> sector (43 requests, every 6 days)
  dividends.csv    per-share dividends of liquid tickers, last 6 years (1 request per ticker, every 6 days)
  meta.json        timestamp and count of each dataset, errors of the last run

If a step fails, its previous file is kept. Environment variables:
  FORCE=1              refresh sectors and dividends even inside the 6-day window
  DIVIDENDS_MIN_VOLUME minimum average daily volume (BRL) to collect dividends (default 50000)
  OUTPUT_DIR           output directory (default data)
"""
import csv, datetime as dt, html as htmlmod, json, os, pathlib, re, sys, time, unicodedata
import requests

BASE = "https://fundamentus.com.br/"   # no www: the TLS certificate covers the bare domain only
HEADERS = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36",
           "Accept": "text/html,application/xhtml+xml", "Accept-Language": "pt-BR,pt;q=0.9"}
OUT = pathlib.Path(os.environ.get("OUTPUT_DIR", "data"))
PAUSE = 2.5                 # Fundamentus returns empty pages under request bursts
MAX_AGE_DAYS = 6
DIVIDEND_YEARS = 6
FORCE = os.environ.get("FORCE", "").lower() in ("1", "true", "yes")
DIVIDENDS_MIN_VOLUME = float(os.environ.get("DIVIDENDS_MIN_VOLUME", "50000"))

# Output column -> regex on the normalized Fundamentus header (accents and punctuation removed).
COLUMNS = [
    ("ticker", r"^papel$"), ("price", r"^cotacao$"), ("pe", r"^p/l$"), ("pb", r"^p/vp$"), ("ps", r"^psr$"),
    ("dividend_yield", r"^divyield$"), ("p_assets", r"^p/ativo$"), ("p_working_capital", r"^p/capgiro$"),
    ("p_ebit", r"^p/ebit$"), ("p_net_current_assets", r"^p/ativcircliq$"), ("ev_ebit", r"^ev/ebit$"),
    ("ev_ebitda", r"^ev/ebitda$"), ("ebit_margin", r"^mrgebit$"), ("net_margin", r"^mrgliq$"),
    ("current_ratio", r"^liqcorr$"), ("roic", r"^roic$"), ("roe", r"^roe$"),
    ("avg_daily_volume_2m", r"^liq2meses$"), ("equity", r"^patrimliq$"), ("gross_debt_to_equity", r"^div.*/patrim$"),
    ("revenue_cagr_5y", r"^crescrec5a$"),
]
REQUIRED = ["ticker", "price", "pe", "pb", "dividend_yield", "ev_ebit", "roic", "avg_daily_volume_2m", "revenue_cagr_5y"]
SECTORS_FALLBACK = [
    (1, "Agropecuária"), (2, "Água e Saneamento"), (3, "Alimentos Processados"),
    (4, "Serv.Méd.Hospit. Análises e Diagnósticos"), (5, "Automóveis e Motocicletas"), (6, "Bebidas"),
    (7, "Comércio"), (8, "Comércio e Distribuição"), (9, "Computadores e Equipamentos"), (10, "Construção Civil"),
    (11, "Construção e Engenharia"), (12, "Diversos"), (13, "Embalagens"), (14, "Energia Elétrica"),
    (15, "Equipamentos"), (16, "Exploração de Imóveis"), (17, "Gás"), (18, "Holdings Diversificadas"),
    (19, "Hoteis e Restaurantes"), (20, "Intermediários Financeiros"), (21, "Madeira e Papel"),
    (22, "Máquinas e Equipamentos"), (23, "Materiais Diversos"), (24, "Material de Transporte"),
    (25, "Medicamentos e Outros Produtos"), (26, "Mídia"), (27, "Mineração"), (28, "Outros"),
    (29, "Outros Títulos"), (30, "Petróleo, Gás e Biocombustíveis"), (31, "Previdência e Seguros"),
    (32, "Produtos de Uso Pessoal e de Limpeza"), (33, "Programas e Serviços"), (34, "Químicos"),
    (35, "Securitizadoras de Recebíveis"), (36, "Serviços Diversos"), (37, "Serviços Financeiros Diversos"),
    (38, "Siderurgia e Metalurgia"), (39, "Tecidos, Vestuário e Calçados"), (40, "Telecomunicações"),
    (41, "Transporte"), (42, "Utilidades Domésticas"), (43, "Viagens e Lazer"),
]

# ------------------------------------------------------------------ HTTP and parsing

_session = requests.Session()
_session.headers.update(HEADERS)


def fetch(path, attempts=5):
    """GET with exponential backoff. With 10 s connect timeouts, 5 attempts span ~2 min; 8 attempts, ~7 min."""
    last = ""
    for attempt in range(attempts):
        try:
            r = _session.get(BASE + path, timeout=(10, 60))
            if r.status_code == 200:
                text = decode(r)
                if len(text) > 500 and re.search(r"</html>", text, re.I):
                    return text
                last = "empty or truncated page"
            else:
                last = f"HTTP {r.status_code}"
        except requests.RequestException as e:
            last = type(e).__name__
        if attempt < attempts - 1:
            time.sleep(PAUSE * 2 ** attempt)
    raise RuntimeError(f"{path}: {last} after {attempts} attempts")


def decode(r):
    m = re.search(r"charset=([\w-]+)", r.headers.get("Content-Type", ""), re.I)
    if m:
        charset = m.group(1)
    else:
        m = re.search(rb"charset=[\"']?([\w-]+)", r.content[:3000], re.I)
        charset = m.group(1).decode() if m else "latin-1"
    return r.content.decode(charset, errors="replace")


def cell_text(s):
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", htmlmod.unescape(s)).strip()


def read_table(html, header_regex):
    """First <table> whose first <tr> has a cell matching header_regex, as rows of cell texts."""
    for table in re.findall(r"<table[\s\S]*?</table>", html, re.I):
        rows = []
        for tr in re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", table, re.I):
            cells = [cell_text(c) for c in re.findall(r"<t[hd][^>]*>([\s\S]*?)</t[hd]>", tr, re.I)]
            if cells:
                rows.append(cells)
        if rows and any(re.search(header_regex, c, re.I) for c in rows[0]):
            return rows
    return None


def normalize(s):
    s = unicodedata.normalize("NFD", str(s))
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn").lower()
    return re.sub(r"[^a-z0-9/]", "", s)


def parse_number(s):
    """Brazilian format: '1.234,56' -> 1234.56 ; '11,26%' -> 0.1126 ; '' or '-' -> None"""
    s = (s or "").strip()
    if s in ("", "-"):
        return None
    pct = s.endswith("%")
    try:
        n = float(s.replace("%", "").replace(".", "").replace(",", "."))
    except ValueError:
        return None
    return n / 100 if pct else n


def parse_date(s):
    m = re.search(r"(\d{2})/(\d{2})/(\d{4})", s or "")
    return dt.date(int(m.group(3)), int(m.group(2)), int(m.group(1))) if m else None

# ------------------------------------------------------------------ steps


def map_market_table(rows):
    header = [normalize(h) for h in rows[0]]
    idx = {k: next((i for i, h in enumerate(header) if re.search(rx, h)), -1) for k, rx in COLUMNS}
    missing = [k for k in REQUIRED if idx[k] < 0]
    if missing:
        raise RuntimeError(f"missing columns: {missing}. Header: {rows[0]}")
    out = []
    for row in rows[1:]:
        if len(row) < len(header) - 1:
            continue
        rec = {}
        for k, _ in COLUMNS:
            i = idx[k]
            rec[k] = None if i < 0 else (row[i].strip().upper() if k == "ticker" else parse_number(row[i]))
        if re.fullmatch(r"[A-Z0-9]{4}\d{1,2}B?", rec["ticker"] or ""):
            out.append(rec)
    return out


def collect_market_table():
    # The market table is one request and the main dataset, so it gets a longer retry window:
    # short Fundamentus outages (connection timeouts) usually clear within a few minutes.
    rows = read_table(fetch("resultado.php", attempts=8), r"papel")
    if not rows:
        raise RuntimeError("market table not found")
    records = map_market_table(rows)
    if len(records) < 300:
        raise RuntimeError(f"only {len(records)} tickers")
    return records


def parse_sector_select(html):
    m = re.search(r"<select[^>]*name=[\"']?setor[\"']?[^>]*>([\s\S]*?)</select>", html, re.I)
    if not m:
        return []
    return [(int(v), cell_text(n)) for v, n in
            re.findall(r"<option[^>]*value=[\"']?(\d+)[\"']?[^>]*>([\s\S]*?)</option>", m.group(1), re.I)]


def collect_sectors():
    sectors = SECTORS_FALLBACK
    try:
        found = parse_sector_select(fetch("buscaavancada.php"))
        if len(found) >= 30:
            sectors = found
        time.sleep(PAUSE)
    except RuntimeError as e:
        print(f"warning: using built-in sector list ({e})")
    rows, failures = [], 0
    for sector_id, name in sectors:
        try:
            table = read_table(fetch(f"resultado.php?setor={sector_id}"), r"papel")
            for r in (table or [])[1:]:
                if r and r[0]:
                    rows.append((r[0].strip().upper(), name))
        except RuntimeError as e:
            failures += 1
            print(f"warning: sector {sector_id} ({name}): {e}")
        time.sleep(PAUSE)
    if len(rows) < 300:
        raise RuntimeError(f"only {len(rows)} tickers in sectors ({failures} failures)")
    return rows, failures


def parse_dividends(html, today):
    rows = read_table(html, r"valor")
    if not rows:
        return []                                  # ticker without dividends
    header = [normalize(h) for h in rows[0]]
    find = lambda pred: next((i for i, h in enumerate(header) if pred(h)), -1)
    i_date, i_value = find(lambda h: h == "data"), find(lambda h: h == "valor")
    i_type, i_per = find(lambda h: h == "tipo"), find(lambda h: h.startswith("porquantas"))
    if i_date < 0 or i_value < 0:
        raise RuntimeError(f"unexpected dividends header: {rows[0]}")
    cutoff = today.replace(year=today.year - DIVIDEND_YEARS)
    out = []
    for r in rows[1:]:
        d, v = parse_date(r[i_date]), parse_number(r[i_value])
        per = (parse_number(r[i_per]) if i_per >= 0 else None) or 1
        if d is None or v is None or d > today or d < cutoff:
            continue
        out.append((d.isoformat(), round(v / per, 8), r[i_type] if i_type >= 0 else ""))
    return out


def collect_dividends(tickers, previous, today):
    fresh, failures = {}, []
    for n, t in enumerate(tickers, 1):
        try:
            fresh[t] = parse_dividends(fetch(f"proventos.php?papel={t}&tipo=2"), today)
        except RuntimeError as e:
            failures.append(t)
            print(f"warning: dividends {t}: {e}")
        if n % 50 == 0:
            print(f"dividends: {n}/{len(tickers)}")
        time.sleep(PAUSE)
    if len(failures) > 0.3 * max(len(tickers), 1):
        raise RuntimeError(f"{len(failures)} of {len(tickers)} tickers failed")
    for t in failures:                             # failed now: keep the previous history
        if t in previous:
            fresh[t] = previous[t]
    return fresh, failures

# ------------------------------------------------------------------ files


def write_csv(name, header, rows):
    tmp = OUT / (name + ".tmp")
    with open(tmp, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)
    tmp.replace(OUT / name)


def read_dividends_csv():
    p = OUT / "dividends.csv"
    out = {}
    if p.exists():
        with open(p, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                out.setdefault(r["ticker"], []).append((r["cum_date"], float(r["value"]), r["type"]))
    return out


def is_stale(meta, step, now):
    at = (meta.get(step) or {}).get("at")
    return FORCE or not at or (now - dt.datetime.fromisoformat(at)).days >= MAX_AGE_DAYS


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    meta_path = OUT / "meta.json"
    old = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    meta = {k: old[k] for k in ("market", "sectors", "dividends") if k in old}
    for legacy in ("setores.csv", "proventos.csv"):   # files from the Portuguese version
        (OUT / legacy).unlink(missing_ok=True)
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    today = (now - dt.timedelta(hours=3)).date()   # Brasília date
    errors = []

    records = None
    try:
        records = collect_market_table()
        write_csv("fundamentus.csv", [k for k, _ in COLUMNS],
                  [["" if r[k] is None else (round(r[k], 10) if isinstance(r[k], float) else r[k])
                    for k, _ in COLUMNS] for r in records])
        meta["market"] = {"at": now.isoformat(), "count": len(records)}
        print(f"market: {len(records)} tickers")
    except Exception as e:
        errors.append(f"market: {e}")

    if is_stale(meta, "sectors", now):
        try:
            rows, failures = collect_sectors()
            write_csv("sectors.csv", ["ticker", "sector"], rows)
            meta["sectors"] = {"at": now.isoformat(), "count": len(rows), "failures": failures}
            print(f"sectors: {len(rows)} tickers")
        except Exception as e:
            errors.append(f"sectors: {e}")

    if records and is_stale(meta, "dividends", now):
        try:
            tickers = sorted(r["ticker"] for r in records if (r["avg_daily_volume_2m"] or 0) >= DIVIDENDS_MIN_VOLUME)
            fresh, failures = collect_dividends(tickers, read_dividends_csv(), today)
            write_csv("dividends.csv", ["ticker", "cum_date", "value", "type"],
                      [(t, d, v, tp) for t in sorted(fresh) for d, v, tp in fresh[t]])
            meta["dividends"] = {"at": now.isoformat(), "tickers": sorted(fresh), "failures": failures,
                                 "min_volume": DIVIDENDS_MIN_VOLUME}
            print(f"dividends: {len(fresh)} tickers, {len(failures)} failures")
        except Exception as e:
            errors.append(f"dividends: {e}")

    meta["last_run"] = {"at": now.isoformat(), "errors": errors}
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=1))
    for e in errors:
        print(f"::error::{e}")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
