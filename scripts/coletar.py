#!/usr/bin/env python3
"""Coleta do Fundamentus para a planilha de Ranking de Ações.

Gera em data/:
  fundamentus.csv  tabela geral (1 requisição, todo dia)
  setores.csv      papel -> setor (43 requisições, a cada 6 dias)
  proventos.csv    proventos dos papéis líquidos, últimos 6 anos (1 requisição por papel, a cada 6 dias)
  meta.json        data e contagem de cada coleta

Se uma etapa falhar, o arquivo anterior dela fica intacto. Variáveis de ambiente:
  FORCAR=1         refaz setores e proventos mesmo dentro da validade
  LIQ_MIN_PROV     liquidez média diária mínima para coletar proventos (padrão 50000)
"""
import csv, datetime as dt, html as htmlmod, json, os, pathlib, re, sys, time, unicodedata
import requests

BASE = "https://fundamentus.com.br/"   # sem www: o certificado cobre só o domínio raiz
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml", "Accept-Language": "pt-BR,pt;q=0.9"}
OUT = pathlib.Path(os.environ.get("SAIDA", "data"))
PAUSA = 2.5                 # o Fundamentus devolve página vazia em rajadas
VALIDADE_DIAS = 6
PROV_ANOS = 6
FORCAR = os.environ.get("FORCAR", "").lower() in ("1", "true", "sim")
LIQ_MIN_PROV = float(os.environ.get("LIQ_MIN_PROV", "50000"))

FUND_COLS = [  # chave, regex sobre o cabeçalho normalizado
    ("papel", r"^papel$"), ("cot", r"^cotacao$"), ("pl", r"^p/l$"), ("pvp", r"^p/vp$"), ("psr", r"^psr$"),
    ("dy", r"^divyield$"), ("pativo", r"^p/ativo$"), ("pcg", r"^p/capgiro$"), ("pebit", r"^p/ebit$"),
    ("pacl", r"^p/ativcircliq$"), ("evebit", r"^ev/ebit$"), ("evebitda", r"^ev/ebitda$"),
    ("mrgebit", r"^mrgebit$"), ("mrgliq", r"^mrgliq$"), ("liqc", r"^liqcorr$"), ("roic", r"^roic$"),
    ("roe", r"^roe$"), ("liq2m", r"^liq2meses$"), ("patrliq", r"^patrimliq$"), ("divpatr", r"^div.*/patrim$"),
    ("c5y", r"^crescrec5a$"),
]
FUND_OBRIG = ["papel", "cot", "pl", "pvp", "dy", "evebit", "roic", "liq2m", "c5y"]
SETORES_FALLBACK = [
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

# ------------------------------------------------------------------ HTTP e parsing

_sess = requests.Session()
_sess.headers.update(UA)


def baixar(caminho):
    ultimo = ""
    for i in range(5):
        try:
            r = _sess.get(BASE + caminho, timeout=(10, 60))
            if r.status_code == 200:
                txt = decodificar(r)
                if len(txt) > 500 and re.search(r"</html>", txt, re.I):
                    return txt
                ultimo = "página vazia ou truncada"
            else:
                ultimo = f"HTTP {r.status_code}"
        except requests.RequestException as e:
            ultimo = type(e).__name__
        time.sleep(PAUSA * 2 ** i)
    raise RuntimeError(f"{caminho}: {ultimo}")


def decodificar(r):
    cs = None
    m = re.search(r"charset=([\w-]+)", r.headers.get("Content-Type", ""), re.I)
    if m:
        cs = m.group(1)
    else:
        m = re.search(rb"charset=[\"']?([\w-]+)", r.content[:3000], re.I)
        cs = m.group(1).decode() if m else "latin-1"
    return r.content.decode(cs, errors="replace")


def texto(s):
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", htmlmod.unescape(s)).strip()


def ler_tabela(html, re_cab):
    """Primeira <table> cujo primeiro <tr> tem uma célula que casa com re_cab."""
    for t in re.findall(r"<table[\s\S]*?</table>", html, re.I):
        linhas = []
        for tr in re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", t, re.I):
            cel = [texto(c) for c in re.findall(r"<t[hd][^>]*>([\s\S]*?)</t[hd]>", tr, re.I)]
            if cel:
                linhas.append(cel)
        if linhas and any(re.search(re_cab, c, re.I) for c in linhas[0]):
            return linhas
    return None


def normalizar(s):
    s = unicodedata.normalize("NFD", str(s))
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn").lower()
    return re.sub(r"[^a-z0-9/]", "", s)


def numero_br(s):
    """'1.234,56' -> 1234.56 ; '11,26%' -> 0.1126 ; '' ou '-' -> None"""
    s = (s or "").strip()
    if s in ("", "-"):
        return None
    pct = s.endswith("%")
    try:
        n = float(s.replace("%", "").replace(".", "").replace(",", "."))
    except ValueError:
        return None
    return n / 100 if pct else n


def data_br(s):
    m = re.search(r"(\d{2})/(\d{2})/(\d{4})", s or "")
    return dt.date(int(m.group(3)), int(m.group(2)), int(m.group(1))) if m else None

# ------------------------------------------------------------------ etapas


def mapear_resultado(linhas):
    cab = [normalizar(h) for h in linhas[0]]
    idx = {k: next((i for i, h in enumerate(cab) if re.search(rx, h)), -1) for k, rx in FUND_COLS}
    faltando = [k for k in FUND_OBRIG if idx[k] < 0]
    if faltando:
        raise RuntimeError(f"colunas ausentes: {faltando}. Cabeçalho: {linhas[0]}")
    out = []
    for l in linhas[1:]:
        if len(l) < len(cab) - 1:
            continue
        d = {}
        for k, _ in FUND_COLS:
            i = idx[k]
            d[k] = None if i < 0 else (l[i].strip().upper() if k == "papel" else numero_br(l[i]))
        if re.fullmatch(r"[A-Z0-9]{4}\d{1,2}B?", d["papel"] or ""):
            out.append(d)
    return out


def coletar_resultado():
    linhas = ler_tabela(baixar("resultado.php"), r"papel")
    if not linhas:
        raise RuntimeError("tabela geral não encontrada")
    reg = mapear_resultado(linhas)
    if len(reg) < 300:
        raise RuntimeError(f"só {len(reg)} papéis")
    return reg


def ler_select_setores(html):
    m = re.search(r"<select[^>]*name=[\"']?setor[\"']?[^>]*>([\s\S]*?)</select>", html, re.I)
    if not m:
        return []
    return [(int(v), texto(n)) for v, n in re.findall(r"<option[^>]*value=[\"']?(\d+)[\"']?[^>]*>([\s\S]*?)</option>", m.group(1), re.I)]


def coletar_setores():
    lista = SETORES_FALLBACK
    try:
        lida = ler_select_setores(baixar("buscaavancada.php"))
        if len(lida) >= 30:
            lista = lida
        time.sleep(PAUSA)
    except RuntimeError as e:
        print(f"aviso: lista de setores fixa ({e})")
    linhas, falhas = [], 0
    for sid, nome in lista:
        try:
            t = ler_tabela(baixar(f"resultado.php?setor={sid}"), r"papel")
            for l in (t or [])[1:]:
                if l and l[0]:
                    linhas.append((l[0].strip().upper(), nome))
        except RuntimeError as e:
            falhas += 1
            print(f"aviso: setor {sid} ({nome}): {e}")
        time.sleep(PAUSA)
    if len(linhas) < 300:
        raise RuntimeError(f"só {len(linhas)} papéis em setores ({falhas} falhas)")
    return linhas, falhas


def ler_proventos(html, hoje):
    linhas = ler_tabela(html, r"valor")
    if not linhas:
        return []                                  # papel sem proventos
    cab = [normalizar(h) for h in linhas[0]]
    get = lambda pred: next((i for i, h in enumerate(cab) if pred(h)), -1)
    i_data, i_valor = get(lambda h: h == "data"), get(lambda h: h == "valor")
    i_tipo, i_qtd = get(lambda h: h == "tipo"), get(lambda h: h.startswith("porquantas"))
    if i_data < 0 or i_valor < 0:
        raise RuntimeError(f"cabeçalho de proventos inesperado: {linhas[0]}")
    corte = hoje.replace(year=hoje.year - PROV_ANOS)
    out = []
    for l in linhas[1:]:
        d, v = data_br(l[i_data]), numero_br(l[i_valor])
        q = (numero_br(l[i_qtd]) if i_qtd >= 0 else None) or 1
        if d is None or v is None or d > hoje or d < corte:
            continue
        out.append((d.isoformat(), round(v / q, 8), l[i_tipo] if i_tipo >= 0 else ""))
    return out


def coletar_proventos(papeis, antigos, hoje):
    novos, falhas = {}, []
    for i, t in enumerate(papeis, 1):
        try:
            novos[t] = ler_proventos(baixar(f"proventos.php?papel={t}&tipo=2"), hoje)
        except RuntimeError as e:
            falhas.append(t)
            print(f"aviso: proventos {t}: {e}")
        if i % 50 == 0:
            print(f"proventos: {i}/{len(papeis)}")
        time.sleep(PAUSA)
    if len(falhas) > 0.3 * max(len(papeis), 1):
        raise RuntimeError(f"{len(falhas)} de {len(papeis)} papéis falharam")
    for t in falhas:                               # falhou agora: mantém o histórico anterior
        if t in antigos:
            novos[t] = antigos[t]
    return novos, falhas

# ------------------------------------------------------------------ arquivos


def gravar_csv(nome, cab, linhas):
    tmp = OUT / (nome + ".tmp")
    with open(tmp, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(cab)
        w.writerows(linhas)
    tmp.replace(OUT / nome)


def ler_proventos_csv():
    p = OUT / "proventos.csv"
    out = {}
    if p.exists():
        with open(p, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                out.setdefault(r["papel"], []).append((r["data_com"], float(r["valor"]), r["tipo"]))
    return out


def vencido(meta, etapa, agora):
    at = (meta.get(etapa) or {}).get("at")
    return FORCAR or not at or (agora - dt.datetime.fromisoformat(at)).days >= VALIDADE_DIAS


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    pmeta = OUT / "meta.json"
    meta = json.loads(pmeta.read_text()) if pmeta.exists() else {}
    agora = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    hoje = (agora - dt.timedelta(hours=3)).date()  # data de Brasília
    erros = []

    reg = None
    try:
        reg = coletar_resultado()
        gravar_csv("fundamentus.csv", [k for k, _ in FUND_COLS],
                   [["" if d[k] is None else (round(d[k], 10) if isinstance(d[k], float) else d[k])
                     for k, _ in FUND_COLS] for d in reg])
        meta["fundamentus"] = {"at": agora.isoformat(), "count": len(reg)}
        print(f"fundamentus: {len(reg)} papéis")
    except Exception as e:
        erros.append(f"fundamentus: {e}")

    if vencido(meta, "setores", agora):
        try:
            linhas, falhas = coletar_setores()
            gravar_csv("setores.csv", ["papel", "setor"], linhas)
            meta["setores"] = {"at": agora.isoformat(), "count": len(linhas), "falhas": falhas}
            print(f"setores: {len(linhas)} papéis")
        except Exception as e:
            erros.append(f"setores: {e}")

    if reg and vencido(meta, "proventos", agora):
        try:
            papeis = sorted(d["papel"] for d in reg if (d["liq2m"] or 0) >= LIQ_MIN_PROV)
            novos, falhas = coletar_proventos(papeis, ler_proventos_csv(), hoje)
            gravar_csv("proventos.csv", ["papel", "data_com", "valor", "tipo"],
                       [(t, d, v, tp) for t in sorted(novos) for d, v, tp in novos[t]])
            meta["proventos"] = {"at": agora.isoformat(), "papeis": sorted(novos), "falhas": falhas,
                                 "liq_min": LIQ_MIN_PROV}
            print(f"proventos: {len(novos)} papéis, {len(falhas)} falhas")
        except Exception as e:
            erros.append(f"proventos: {e}")

    meta["ultima_execucao"] = {"at": agora.isoformat(), "erros": erros}
    pmeta.write_text(json.dumps(meta, ensure_ascii=False, indent=1))
    for e in erros:
        print(f"::error::{e}")
    sys.exit(1 if erros else 0)


if __name__ == "__main__":
    main()
