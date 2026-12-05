/**
 * B3 stock ranking for Google Sheets: Bazin, Graham, Lynch (PEGY), Magic Formula and a consolidated score.
 *
 * Data comes from Fundamentus, collected by the GitHub Actions workflow in the b3-fundamentals-feed
 * repository (scripts/collect.py), because Fundamentus rejects requests from Google's servers (HTTP 403).
 * This script reads the CSV files published there. Live prices come from GOOGLEFINANCE.
 *
 * Code and comments are in English. Every text shown in the spreadsheet (sheet names, headers,
 * labels, messages) is in Portuguese and lives in the UI section below.
 *
 * Usage:
 *   1. Fill Config!B17 with "owner/repo" (and B18 with the branch, if not main).
 *   2. Private repository: menu Ranking > Definir token GitHub (token with read access to contents).
 *   3. Run `configure` once. It installs the `updateData` trigger (every 4 hours).
 */

// ---------------------------------------------------------------- constants

const MAX_ROWS = 1200;             // maximum rows in the Dados and Calc sheets
const DIVIDEND_WINDOWS = 5;        // 12-month windows used by Bazin
const TOP_ROW = 4;                 // first data row in the Ranking sheet
const SPARK_ROWS = 40;             // rows with a 30-day sparkline per block
const WATCHLIST_REF = 'Config!F2:F300';   // also tags our conditional-format rules

// ---------------------------------------------------------------- UI strings (Portuguese)

const SHEET = { config: 'Config', data: 'Dados', calc: 'Calc', ranking: 'Ranking', ceiling: 'Preço Teto Projetivo', readme: 'Leia-me' };
const OBSOLETE_SHEETS = ['Proventos', 'ProvStatus', 'Setores'];
const TICKER_HEADER = 'Ação';      // Ranking!B3; also detects whether the sheet was already built

const UI = {
  menu: 'Ranking',
  menuConfigure: 'Configurar (fórmulas e gatilho)',
  menuUpdate: 'Atualizar dados agora',
  menuToken: 'Definir token GitHub (repo privado)',
  menuFormat: 'Reaplicar formatação padrão',
  tokenTitle: 'Token GitHub',
  tokenPrompt: 'Cole um token fine-grained com permissão "Contents: Read-only" no repositório. Deixe vazio para remover.',
  tokenSaved: 'Token salvo nas propriedades do script (não fica na planilha).',
  tokenRemoved: 'Token removido.',
  needRepo: 'Preencha Config!B17 com usuario/repositorio e rode "Atualizar dados agora".',
  emptyRepo: 'Config!B17 vazio: informe usuario/repositorio.',
  tooFew: n => 'fundamentus.csv tem só ' + n + ' papéis com liquidez. Nada gravado.',
  tooMany: n => 'Mais de ' + n + ' papéis: aumente MAX_ROWS no script e rode configure.',
  missingColumns: cols => 'fundamentus.csv sem as colunas: ' + cols.join(', '),
  collectErrors: errs => 'Coleta no GitHub com erro: ' + errs.join(' | '),
  ok: n => 'OK: ' + n + ' papéis.',
  error: (fn, msg) => 'ERRO ' + fn + ': ' + msg,
  notFound: path => path + ': 404. Confira repositório e branch; se o repo for privado, defina o token.',
  syntaxArg: loc => 'Não consegui detectar o separador de argumentos do locale ' + loc,
  syntaxArray: loc => 'Não consegui detectar o separador de matrizes do locale ' + loc,
  sparkHeader: 'Tendência 30d',
  rowNumber: 'Nº',
  statusLine: '="Base: "&IF(Config!B10="","—",TEXT(Config!B10,"dd/mm/yyyy hh:mm"))&"   ·   Setores: "&IF(Config!B11="","—",TEXT(Config!B11,"dd/mm/yyyy"))&"   ·   Proventos: "&IF(Config!B12="","—",TEXT(Config!B12,"dd/mm/yyyy"))&" ("&Config!B13&" papéis)   ·   "&Config!B14',
};

// Config sheet, rows 1-14 (parameters and status) and the list headers in E1:G1.
const CONFIG_ROWS = [
  ['Parâmetro', 'Valor', 'Descrição'],
  ['DY mínimo (12m)', 0, 'Filtro de todos os rankings. DY ≥ este valor. 0% mantém quem não paga dividendos.'],
  ['Liquidez média diária mínima (R$)', 100000, 'Média de 2 meses do Fundamentus.'],
  ['Taxa Bazin', 0.06, 'Preço justo = DPA mediano de 5 anos ÷ taxa.'],
  ['Constante de Graham', 22.5, '15 (P/L máx.) × 1,5 (P/VP máx.).'],
  ['Teto de crescimento (Lynch)', 0.25, 'Limita o crescimento usado no PEGY.'],
  ['Anos mínimos com proventos (de 5)', 4, 'Bazin exige pagamento consistente.'],
  ['Métodos mínimos no Consolidado (de 4)', 3, 'A ação precisa aparecer em pelo menos N rankings para ter pontuação.'],
  ['Status', '', ''],
  ['Base atualizada em', '', ''], ['Setores atualizados em', '', ''],
  ['Proventos coletados em', '', ''], ['Proventos: papéis com histórico', '', ''],
  ['Última mensagem', '', ''],
];
const CONFIG_LISTS = ['Black list', 'Watch list', 'Setores excluídos (Magic)'];
const CONFIG_SOURCE = [
  ['Fonte de dados', '', ''],
  ['Repositório GitHub (usuario/repo)', '', 'Repositório com o workflow collect.yml. Token de repo privado: menu Ranking.'],
  ['Branch', 'main', ''],
];

// Columns of the Dados sheet: [key, Portuguese header]. Fixed order: the Calc formulas depend on it.
// Keys up to revenue_cagr_5y are the column names of data/fundamentus.csv.
const DATA_COLS = [
  ['ticker', 'Papel'], ['price', 'Cotação (Fundamentus)'], ['pe', 'P/L'], ['pb', 'P/VP'], ['ps', 'PSR'],
  ['dividend_yield', 'DY 12m'], ['p_assets', 'P/Ativo'], ['p_working_capital', 'P/Cap.Giro'], ['p_ebit', 'P/EBIT'],
  ['p_net_current_assets', 'P/Ativ.Circ.Liq'], ['ev_ebit', 'EV/EBIT'], ['ev_ebitda', 'EV/EBITDA'],
  ['ebit_margin', 'Mrg EBIT'], ['net_margin', 'Mrg Líq'], ['current_ratio', 'Liq. Corrente'], ['roic', 'ROIC'],
  ['roe', 'ROE'], ['avg_daily_volume_2m', 'Liq. média diária (2m)'], ['equity', 'Patrimônio Líq.'],
  ['gross_debt_to_equity', 'Dív./Patrim.'], ['revenue_cagr_5y', 'Cresc. Receita 5a'],
  ['eps', 'LPA (Cot÷P/L)'], ['bvps', 'VPA (Cot÷P/VP)'], ['sector', 'Setor'],
  ['dps_12m', 'DPA 12m (R$)'], ['dps_median_5y', 'DPA mediana 5a (R$)'], ['dps_mean_5y', 'DPA média 5a (R$)'],
  ['years_paid', 'Anos com proventos (de 5)'], ['dividends_at', 'Proventos atualizados em'],
];
const CSV_KEYS = DATA_COLS.slice(0, DATA_COLS.findIndex(c => c[0] === 'eps')).map(c => c[0]);
const PERCENT_KEYS = ['dividend_yield', 'ebit_margin', 'net_margin', 'roic', 'roe', 'revenue_cagr_5y'];

// Leia-me sheet: [text, kind]. kind: 'title' | 'heading' | 'alert' | '' (plain line).
// Bump README_VERSION when the text changes: configure rewrites the sheet once per version.
const README_VERSION = '2026-12-05';
const README = [
  ['Ranking de Ações: Bazin, Graham, Lynch, Magic Formula e Consolidado', 'title'],
  ['Dados do Fundamentus, coletados pelo GitHub Actions do repositório b3-fundamentals-feed. Preço ao vivo: GOOGLEFINANCE.', ''],
  ['', ''],
  ['Não edite as abas Dados e Calc: o script sobrescreve as duas a cada atualização.', 'alert'],
  ['', ''],
  ['COMO FUNCIONA', 'heading'],
  ['1. Em dias úteis, por volta das 19:30, o workflow do GitHub coleta o Fundamentus e publica CSVs no repositório. O GitHub pode atrasar esse horário.', ''],
  ['2. O acionador updateData lê esses CSVs a cada 4 horas e grava a aba Dados.', ''],
  ['3. A aba Calc calcula cada método. A aba Ranking ordena os resultados.', ''],
  ['4. O status da coleta aparece em Config!B10:B14 e na linha 1 do Ranking.', ''],
  ['', ''],
  ['INSTALAÇÃO (uma vez)', 'heading'],
  ['1. Extensões > Apps Script: cole o arquivo apps-script/Ranking.gs do repositório e salve.', ''],
  ['2. Preencha Config!B17 com usuario/repositorio e Config!B18 com a branch (padrão: main).', ''],
  ['3. Execute a função configure e autorize o acesso.', ''],
  ['4. Menu Ranking > Reaplicar formatação padrão restaura a formatação original de todas as abas.', ''],
  ['', ''],
  ['ABAS', 'heading'],
  ['Ranking: quatro métodos e o Consolidado. Tickers da Watch list ficam em amarelo.', ''],
  ['Config: parâmetros, Black list, Watch list, setores excluídos da Magic Formula, status e repositório.', ''],
  ['Calc: uma linha por papel, uma coluna por etapa do cálculo. Serve para auditar qualquer número do Ranking.', ''],
  ['Dados: dados brutos lidos do GitHub.', ''],
  ['Preço Teto Projetivo: projeção manual (Ticker, Payout, Qtd. papéis, Lucro projetivo, Yield mín.).', ''],
  ['', ''],
  ['METODOLOGIA', 'heading'],
  ['Filtro comum: liquidez média diária ≥ mínimo, DY 12m ≥ mínimo e fora da Black list.', ''],
  ['Bazin: valor justo = mediana do DPA (R$) de 5 janelas móveis de 12 meses ÷ taxa. Exige LPA > 0 e proventos em pelo menos 4 das 5 janelas. "DPA 12m ÷ mediana" acima de 2x sinaliza dividendo extraordinário.', ''],
  ['Graham: valor justo = √(22,5 × LPA × VPA). Exige LPA > 0 e VPA > 0.', ''],
  ['Lynch: PEGY = P/L ÷ (g + yield). g = crescimento de receita 5a, limitado ao teto. Yield = DPA mediano ÷ preço. Menor é melhor; abaixo de 1 é atrativo pelo critério de Lynch.', ''],
  ['Magic Formula: posto do ROIC (maior melhor) + posto do EV/EBIT (menor melhor). Exclui EV/EBIT ≤ 0, ROIC ≤ 0 e os setores listados em Config.', ''],
  ['Consolidado: média dos percentis da ação nos métodos em que ela aparece (100 = 1º lugar). Exige presença no mínimo de métodos definido em Config.', ''],
  ['Margem de segurança = 1 − preço ÷ valor justo. Upside = valor justo ÷ preço − 1. A ordenação usa a margem.', ''],
  ['', ''],
  ['LIMITAÇÕES', 'heading'],
  ['O Fundamentus não oferece API. Se o HTML do site mudar, a coleta falha e o status mostra o erro; os dados anteriores ficam preservados.', ''],
  ['LPA = Cotação ÷ P/L e VPA = Cotação ÷ P/VP. O P/L do Fundamentus tem 2 casas, então há um erro pequeno de arredondamento.', ''],
  ['Lynch usa crescimento de receita, não de lucro: o Fundamentus não publica o CAGR de lucros na tabela geral.', ''],
  ['Desdobramentos e grupamentos dentro da janela de 5 anos podem distorcer o DPA. Confira a coluna "DPA 12m ÷ mediana".', ''],
  ['Esta planilha é uma ferramenta de triagem, não recomendação de investimento.', 'alert'],
];

// ---------------------------------------------------------------- default formatting
// Colors, fonts and column widths (pixels) of each sheet.

const FONT = 'Courier New';
const STYLE = {
  ranking: {
    size: 11, tab: '#a2c4c9', gridlines: false, statusColor: '#ff0000',
    rowHeights: { 1: 30, 2: 50, 3: 30 },
    widths: { 1: 51, 2: 56, 3: 67, 4: 104, 5: 104, 6: 66, 7: 130, 8: 60, 9: 156, 10: 51, 11: 121, 12: 21,
      13: 51, 14: 56, 15: 67, 16: 104, 17: 104, 18: 69, 19: 60, 20: 51, 21: 121, 22: 21,
      23: 51, 24: 56, 25: 67, 26: 49, 27: 156, 28: 69, 29: 173, 30: 84, 31: 51, 32: 121, 33: 21,
      34: 51, 35: 56, 36: 67, 37: 51, 38: 69, 39: 60, 40: 60, 41: 60, 42: 356, 43: 121, 44: 21,
      45: 51, 46: 56, 47: 60, 48: 60, 49: 60, 50: 60, 51: 86 },
  },
  readme: { size: 11, tab: '#ffd966', gridlines: false, titleSize: 11, alertColor: '#b3261e', widths: { 1: 966 } },
  config: { size: 10, tab: '#a4c2f4', freeze: 1, widths: { 1: 331, 2: 339, 3: 714, 4: 21, 5: 95, 6: 95, 7: 260 } },
  data: {
    size: 10, freeze: 1,
    widths: { 1: 60, 2: 191, 3: 77, 4: 60, 5: 77, 6: 69, 7: 69, 8: 95, 9: 69, 10: 139, 11: 69, 12: 86, 13: 95,
      14: 95, 15: 121, 16: 77, 17: 95, 18: 200, 19: 139, 20: 113, 21: 156, 22: 139, 23: 130, 24: 356, 25: 113,
      26: 173, 27: 156, 28: 226, 29: 217 },
  },
  calc: {
    size: 10, freeze: 1,
    widths: { 1: 60, 2: 77, 3: 60, 4: 139, 5: 130, 6: 69, 7: 356, 8: 104, 9: 121, 10: 104, 11: 130, 12: 130,
      13: 130, 14: 69, 15: 164, 16: 113, 17: 130, 18: 139, 19: 156, 20: 156, 21: 69, 22: 121, 23: 77, 24: 69,
      25: 130, 26: 95, 27: 121, 28: 113, 29: 130, 30: 173, 31: 95, 32: 104, 33: 95, 34: 95, 35: 69, 36: 104 },
  },
  ceiling: {
    size: 10, headerBg: '#e8eaed',
    widths: { 1: 60, 2: 77, 3: 60, 4: 86, 5: 121, 6: 121, 7: 113, 8: 60, 9: 121, 10: 139, 11: 95, 12: 95, 13: 104, 14: 69 },
  },
};

// Performance: every read (getMaxColumns, getValue...) forces Apps Script to send all pending writes.
// So these functions read sheet dimensions once, and group writes into RangeLists and column runs.

/** Calls setter once per distinct value, on a RangeList with every A1 range that shares that value. */
function batch_(sh, pairs, setter) {
  const byValue = {};
  pairs.forEach(([a1, v]) => (byValue[v] = byValue[v] || []).push(a1));
  for (const [v, list] of Object.entries(byValue)) setter(sh.getRangeList(list), v);
}

/** A1 notation of rows r1..r2 and columns c..c+width-1. */
function span_(c, width, r1, r2) {
  return columnLetter_(c) + r1 + ':' + columnLetter_(c + width - 1) + r2;
}

/** Font, size, tab color, gridlines, frozen rows and column widths of a sheet. */
function baseStyle_(sh, st) {
  const maxR = sh.getMaxRows(), maxC = sh.getMaxColumns();
  sh.getRange(1, 1, maxR, maxC).setFontFamily(FONT).setFontSize(st.size);
  if (st.tab) sh.setTabColor(st.tab);
  if (st.gridlines === false) sh.setHiddenGridlines(true);
  if (st.freeze) sh.setFrozenRows(st.freeze);
  // Consecutive columns with the same width become one setColumnWidths call.
  const cols = Object.keys(st.widths || {}).map(Number).filter(c => c <= maxC).sort((x, y) => x - y);
  for (let i = 0; i < cols.length;) {
    let j = i;
    while (j + 1 < cols.length && cols[j + 1] === cols[j] + 1 && st.widths[cols[j + 1]] === st.widths[cols[i]]) j++;
    sh.setColumnWidths(cols[i], j - i + 1, st.widths[cols[i]]);
    i = j + 1;
  }
  return { maxR, maxC };
}

/** Plain table sheets (Config, Dados, Calc, Preço Teto): left-aligned, bold header row. */
function styleTable_(sh, st, headerWidth) {
  const { maxR, maxC } = baseStyle_(sh, st);
  sh.getRange(1, 1, maxR, maxC).setHorizontalAlignment('left');
  sh.getRange(1, 1, 1, headerWidth || maxC).setFontWeight('bold');
}

function styleConfig_(sh) {
  styleTable_(sh, STYLE.config, 3);
  sh.getRangeList(['E1:G1', 'A9', 'A16']).setFontWeight('bold');
  batch_(sh, [['B2', '0.00%'], ['B3', '"R$" #,##0'], ['B4', '0.00%'], ['B6', '0%'],
    ['B10:B12', 'dd/mm/yyyy hh:mm'], ['B13', '0']], (rl, f) => rl.setNumberFormat(f));
}

function styleCeiling_(sh) {
  styleTable_(sh, STYLE.ceiling, 14);
  sh.getRange(1, 1, 1, 14).setBackground(STYLE.ceiling.headerBg);
  batch_(sh, [['B2:B101', NUMBER_FORMATS['R$']], ['C2:C101', '0.00%'], ['D2:F101', NUMBER_FORMATS['R$']],
    ['G2:H101', '0.00%'], ['I2:J101', '#,##0'], ['K2:K101', '0.00%'], ['L2:L101', NUMBER_FORMATS['R$']],
    ['M2:N101', '0.00%']], (rl, f) => rl.setNumberFormat(f));
}

/** Whole Ranking sheet: font, alignment, status line and row heights. Blocks are styled by styleBlocks_. */
function styleRankingSheet_(sh) {
  const st = STYLE.ranking;
  const { maxR, maxC } = baseStyle_(sh, st);
  sh.getRange(1, 1, maxR, maxC).setVerticalAlignment('middle').setHorizontalAlignment('center');
  sh.getRange(1, 1, 2, maxC).setHorizontalAlignment('left');
  sh.getRange('A1').setFontColor(st.statusColor);
  for (const [row, px] of Object.entries(st.rowHeights)) sh.setRowHeight(Number(row), px);
  sh.setFrozenRows(3);
}

/** Ranking blocks: title and header colors, data alignment and number formats, in a few batched calls. */
function styleBlocks_(sh, blocks) {
  if (!blocks.length) return;
  const last = TOP_ROW + MAX_ROWS - 1;
  const titles = [], headers = [], data = [], formats = [], left = [];
  blocks.forEach(b => {
    const width = b.headers.length + (b.spark !== false ? 2 : 1);
    titles.push([span_(b.col, width, 2, 2), b.titleBg]);
    headers.push([span_(b.col, width, 3, 3), b.headerBg]);
    data.push(span_(b.col, width, TOP_ROW, last));
    b.formats.forEach((f, j) => formats.push([span_(b.col + 1 + j, 1, TOP_ROW, last), NUMBER_FORMATS[f] || f]));
    (b.leftAligned || []).forEach(j => left.push(span_(b.col + 1 + j, 1, TOP_ROW, last)));
  });
  batch_(sh, titles, (rl, v) => rl.setBackground(v));
  sh.getRangeList(titles.map(t => t[0])).setHorizontalAlignment('left').setVerticalAlignment('middle');
  batch_(sh, headers, (rl, v) => rl.setBackground(v));
  sh.getRangeList(headers.map(t => t[0])).setHorizontalAlignment('center').setVerticalAlignment('middle').setWrap(true);
  sh.getRangeList(data).setHorizontalAlignment('center').setVerticalAlignment('middle');
  batch_(sh, formats, (rl, v) => rl.setNumberFormat(v));
  if (left.length) sh.getRangeList(left).setHorizontalAlignment('left');
}

/** Writes the Leia-me sheet when it is missing or older than README_VERSION, or when forced. */
function buildReadme_(ss, force) {
  const props = PropertiesService.getDocumentProperties();
  let sh = ss.getSheetByName(SHEET.readme);
  if (sh && !force && props.getProperty('readmeVersion') === README_VERSION) return;
  if (!sh) sh = ss.insertSheet(SHEET.readme, 1);
  sh.clear();
  sh.getRange(1, 1, README.length, 1).setValues(README.map(r => [r[0]]));
  styleReadme_(sh);
  props.setProperty('readmeVersion', README_VERSION);
}

function styleReadme_(sh) {
  const st = STYLE.readme;
  const { maxR } = baseStyle_(sh, st);
  sh.getRange(1, 1, maxR, 1).setWrap(true).setVerticalAlignment('top');
  const bold = [], alert = [];
  README.forEach(([, kind], i) => {
    if (kind) bold.push('A' + (i + 1));
    if (kind === 'alert') alert.push('A' + (i + 1));
  });
  if (bold.length) sh.getRangeList(bold).setFontWeight('bold');
  if (alert.length) sh.getRangeList(alert).setFontColor(st.alertColor);
}

/** Menu action: reapplies the default formatting of every sheet without touching contents or formulas. */
function applyDefaultFormatting() {
  const ss = SpreadsheetApp.getActive();
  const get = n => ss.getSheetByName(n);
  if (get(SHEET.config)) styleConfig_(get(SHEET.config));
  if (get(SHEET.data)) styleTable_(get(SHEET.data), STYLE.data, DATA_COLS.length);
  if (get(SHEET.calc)) styleTable_(get(SHEET.calc), STYLE.calc, CALC.length);
  if (get(SHEET.ceiling)) styleCeiling_(get(SHEET.ceiling));
  if (get(SHEET.readme)) styleReadme_(get(SHEET.readme));
  const rk = get(SHEET.ranking);
  if (rk) { styleRankingSheet_(rk); styleBlocks_(rk, BLOCKS); }
}

// ---------------------------------------------------------------- formula syntax per locale
// setFormula parses the formula in the spreadsheet locale. In pt_BR the argument separator is ";"
// and the column separator inside {} arrays is "\". Formulas here are written in en_US syntax
// and converted by F_ after detectSyntax_ tests what the spreadsheet accepts.

let SX = null;   // { arg: ',' | ';', col: ',' | '\\' }

function F_(f) { return SX ? convertFormula_(f, SX) : f; }

function detectSyntax_(ss) {
  const cell = ss.getSheetByName(SHEET.config).getRange('Z1');
  const works = f => { cell.setFormula(f); SpreadsheetApp.flush(); return cell.getValue() === 3; };
  const arg = works('=SUM(1,2)') ? ',' : (works('=SUM(1;2)') ? ';' : null);
  if (!arg) throw new Error(UI.syntaxArg(ss.getSpreadsheetLocale()));
  const col = works('=SUM({1,2})') ? ',' : (works('=SUM({1\\2})') ? '\\' : null);
  cell.clearContent();
  if (!col) throw new Error(UI.syntaxArray(ss.getSpreadsheetLocale()));
  return { arg, col };
}

/** Replaces commas outside string literals: inside {} with the column separator, elsewhere with the argument separator. */
function convertFormula_(f, sx) {
  if (sx.arg === ',' && sx.col === ',') return f;
  let out = '', inString = false, braces = 0;
  for (const ch of f) {
    if (ch === '"') inString = !inString;
    if (!inString) {
      if (ch === '{') braces++;
      else if (ch === '}') braces--;
      else if (ch === ',') { out += braces > 0 ? sx.col : sx.arg; continue; }
    }
    out += ch;
  }
  return out;
}

// ---------------------------------------------------------------- menu

function onOpen() {
  SpreadsheetApp.getUi().createMenu(UI.menu)
    .addItem(UI.menuConfigure, 'configure')
    .addItem(UI.menuUpdate, 'updateData')
    .addSeparator()
    .addItem(UI.menuToken, 'setGithubToken')
    .addItem(UI.menuFormat, 'applyDefaultFormatting')
    .addToUi();
}

function setGithubToken() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt(UI.tokenTitle, UI.tokenPrompt, ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const token = r.getResponseText().trim();
  const props = PropertiesService.getScriptProperties();
  if (token) props.setProperty('GH_TOKEN', token); else props.deleteProperty('GH_TOKEN');
  ui.alert(token ? UI.tokenSaved : UI.tokenRemoved);
}

// ---------------------------------------------------------------- setup

function configure() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone('America/Sao_Paulo');
  ensureConfig_(ss);
  SX = detectSyntax_(ss);
  createNamedRanges_(ss);
  ensureSheet_(ss, SHEET.data, DATA_COLS.map(c => c[1]), STYLE.data);
  OBSOLETE_SHEETS.forEach(n => { const sh = ss.getSheetByName(n); if (sh) ss.deleteSheet(sh); });
  buildCalc_(ss);
  buildRanking_(ss);
  buildPriceCeiling_(ss);
  installTriggers_();
  buildReadme_(ss, false);
  ss.getSheetByName(SHEET.ranking).activate();
  if (!repo_()) { setStatus_(UI.needRepo); return; }
  updateData();
}

/** Creates the Config sheet on first run; afterwards only adds missing rows, keeping the user's values. */
function ensureConfig_(ss) {
  let sh = ss.getSheetByName(SHEET.config);
  if (sh && sh.getRange('B2').getValue() !== '') { ensureConfigExtras_(sh); return; }
  sh = sh || ss.insertSheet(SHEET.config);
  sh.clear();
  sh.getRange(1, 1, CONFIG_ROWS.length, 3).setValues(CONFIG_ROWS);
  sh.getRange('E1:G1').setValues([CONFIG_LISTS]);
  ensureConfigExtras_(sh);
  styleConfig_(sh);
}

/** Rows added after the first version of the sheet: consolidated minimum (row 8) and data source (rows 16-18). */
function ensureConfigExtras_(sh) {
  if (sh.getRange('A8').getValue() === '') sh.getRange('A8:C8').setValues([CONFIG_ROWS[7]]);
  sh.getRange('A12:A13').setValues([[CONFIG_ROWS[11][0]], [CONFIG_ROWS[12][0]]]);
  if (sh.getRange('A17').getValue() === '') {
    sh.getRange('B12').setNumberFormat('dd/mm/yyyy hh:mm');
    sh.getRange('B13').setNumberFormat('0');
    sh.getRange('A16:C18').setValues(CONFIG_SOURCE);
    sh.getRange('A16').setFontWeight('bold');
  }
  sh.getRange('C17').setValue(CONFIG_SOURCE[1][2]);   // older versions mentioned coletar.yml
}

function createNamedRanges_(ss) {
  const sh = ss.getSheetByName(SHEET.config);
  const names = {
    DY_MIN: 'B2', LIQ_MIN: 'B3', TAXA_BAZIN: 'B4', K_GRAHAM: 'B5', CAP_G: 'B6', ANOS_MIN: 'B7', MIN_METODOS: 'B8',
    BLACKLIST: 'E2:E300', WATCHLIST: 'F2:F300', SETORES_EXCL: 'G2:G300',
  };
  for (const [name, a1] of Object.entries(names)) ss.setNamedRange(name, sh.getRange(a1));
}

function ensureRows_(sh, n) {
  if (sh.getMaxRows() < n) sh.insertRowsAfter(sh.getMaxRows(), n - sh.getMaxRows());
}

/** Writes the header row. Formatting is applied only when the sheet is created. */
function ensureSheet_(ss, name, headers, style) {
  let sh = ss.getSheetByName(name);
  const created = !sh;
  if (created) sh = ss.insertSheet(name);
  ensureRows_(sh, MAX_ROWS + 5);
  if (sh.getMaxColumns() < headers.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length - sh.getMaxColumns());
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (created) styleTable_(sh, style, headers.length);
  return sh;
}

// ---------------------------------------------------------------- Calc sheet
// One row per row of Dados. Each column is one step of a calculation, so every number can be audited.

const absCol_ = (c) => '$' + c + '$2:$' + c + '$' + (MAX_ROWS + 1);

const CALC = [
  ['Papel', '=Dados!A{r}'],
  ['Elegível', '=AND(Dados!A{r}<>"",N(Dados!R{r})>=LIQ_MIN,N(Dados!F{r})>=DY_MIN,COUNTIF(BLACKLIST,Dados!A{r})=0)'],
  ['Preço', '=IF(Dados!A{r}="","",IF(B{r},IFERROR(GOOGLEFINANCE("BVMF:"&A{r},"price"),Dados!B{r}),Dados!B{r}))'],
  ['LPA', '=Dados!V{r}'],
  ['VPA', '=Dados!W{r}'],
  ['DY 12m', '=Dados!F{r}'],
  ['Setor', '=Dados!X{r}'],
  ['P/L atual', '=IF(AND(B{r},N(D{r})>0),C{r}/D{r},"")'],
  ['P/VP atual', '=IF(AND(B{r},N(E{r})>0),C{r}/E{r},"")'],
  // Graham: intrinsic value = sqrt(k × EPS × BVPS).
  ['Graham VJ', '=IF(AND(B{r},N(D{r})>0,N(E{r})>0),SQRT(K_GRAHAM*D{r}*E{r}),"")'],
  ['Graham margem', '=IF(J{r}="","",1-C{r}/J{r})'],
  ['Graham upside', '=IF(J{r}="","",J{r}/C{r}-1)'],
  // Bazin: fair price = median DPS of five 12-month windows ÷ rate. Requires EPS > 0 and consistent payments.
  ['DPA mediana 5a', '=Dados!Z{r}'],
  ['DPA 12m', '=Dados!Y{r}'],
  ['Anos com proventos', '=Dados!AB{r}'],
  ['Bazin VJ', '=IF(AND(B{r},N(D{r})>0,N(M{r})>0,N(O{r})>=ANOS_MIN),M{r}/TAXA_BAZIN,"")'],
  ['Bazin margem', '=IF(P{r}="","",1-C{r}/P{r})'],
  ['Bazin upside', '=IF(P{r}="","",P{r}/C{r}-1)'],
  ['DPA 12m ÷ mediana', '=IF(N(M{r})>0,N(N{r})/M{r},"")'],
  // Lynch: PEGY = P/E ÷ (growth + yield), in percentage points. Growth = 5-year revenue CAGR, capped.
  ['Cresc. receita 5a', '=Dados!U{r}'],
  ['g usado', '=IF(N(T{r})>0,MIN(T{r},CAP_G),"")'],
  ['PEGY', '=IF(AND(H{r}<>"",U{r}<>""),H{r}/((U{r}+AD{r})*100),"")'],
  // Magic Formula: rank by ROIC (higher is better) + rank by EV/EBIT (lower is better).
  ['ROIC', '=Dados!P{r}'],
  ['EV/EBIT', '=Dados!K{r}'],
  ['Magic elegível', '=AND(B{r},N(X{r})>0,N(W{r})>0,COUNTIF(SETORES_EXCL,G{r})=0)'],
  ['Posto ROIC', '=IF(Y{r},COUNTIFS(' + absCol_('Y') + ',TRUE,' + absCol_('W') + ',">"&W{r})+1,"")'],
  ['Posto EV/EBIT', '=IF(Y{r},COUNTIFS(' + absCol_('Y') + ',TRUE,' + absCol_('X') + ',"<"&X{r})+1,"")'],
  ['Pontos Magic', '=IF(Y{r},Z{r}+AA{r},"")'],
  ['Earnings yield', '=IF(Y{r},1/X{r},"")'],
  // Yield used by Lynch: median DPS ÷ price, so a one-off dividend does not inflate it. Falls back to DY 12m.
  ['Yield usado (Lynch)', '=IF(C{r}="","",IF(N(M{r})>0,M{r}/C{r},N(F{r})))'],
  // Position in each method, matching the order of the Ranking blocks. RANK ignores text cells ("").
  ['Pos. Bazin', '=IF(ISNUMBER(Q{r}),RANK(Q{r},' + absCol_('Q') + ',0),"")'],
  ['Pos. Graham', '=IF(ISNUMBER(K{r}),RANK(K{r},' + absCol_('K') + ',0),"")'],
  ['Pos. Lynch', '=IF(ISNUMBER(V{r}),RANK(V{r},' + absCol_('V') + ',1),"")'],
  ['Pos. Magic', '=IF(Y{r},RANK(AB{r},' + absCol_('AB') + ',1)+COUNTIFS(' + absCol_('AB') + ',AB{r},' + absCol_('W') + ',">"&W{r}),"")'],
  ['Métodos', '=COUNT(AE{r}:AH{r})'],
  // Percentile in each method: 1 for the first, 0 for the last. Score = mean of the percentiles × 100,
  // over the methods where the stock appears, if it appears in at least MIN_METODOS of them.
  ['Pontuação', '=IF(AI{r}<MAX(MIN_METODOS,1),"",100*(' + [['AE', 'Q'], ['AF', 'K'], ['AG', 'V'], ['AH', 'AB']]
    .map(([pos, val]) => 'IF(ISNUMBER(' + pos + '{r}),1-(' + pos + '{r}-1)/MAX(COUNT(' + absCol_(val) + ')-1,1),0)').join('+') + ')/AI{r})'],
];

function buildCalc_(ss) {
  const sh = ensureSheet_(ss, SHEET.calc, CALC.map(c => c[0]), STYLE.calc);
  const rows = [];
  for (let i = 0; i < MAX_ROWS; i++) {
    const r = i + 2;
    rows.push(CALC.map(c => F_(c[1].replace(/\{r\}/g, r))));
  }
  sh.getRange(2, 1, MAX_ROWS, CALC.length).setFormulas(rows);
}

// ---------------------------------------------------------------- Ranking sheet
// Blocks side by side. Each block is one SORT(FILTER(...)) over Calc.

const calcRange_ = (col) => 'Calc!' + col + '2:' + col + (MAX_ROWS + 1);

const BLOCKS = [
  {
    title: 'BAZIN\npreço justo = DPA mediano 5a ÷ taxa', col: 1, titleBg: '#a2c4c9', headerBg: '#d0e0e3',
    headers: ['Ação', 'Preço', 'Valor justo', 'Margem seg.', 'Upside', 'DPA mediana 5a', 'DY 12m', 'DPA 12m ÷ mediana', 'P/VP'],
    formats: ['@', 'R$', 'R$', '%', '%', 'R$4', '%', 'x', '0.00'],
    cols: ['A', 'C', 'P', 'Q', 'R', 'M', 'F', 'S', 'I'], filter: calcRange_('P') + '<>""', sort: '4,FALSE',
  },
  {
    title: 'GRAHAM\nVJ = √(k × LPA × VPA)', col: 13, titleBg: '#a2c4c9', headerBg: '#d0e0e3',
    headers: ['Ação', 'Preço', 'Valor justo', 'Margem seg.', 'Upside', 'DY 12m', 'P/VP'],
    formats: ['@', 'R$', 'R$', '%', '%', '%', '0.00'],
    cols: ['A', 'C', 'J', 'K', 'L', 'F', 'I'], filter: calcRange_('J') + '<>""', sort: '4,FALSE',
  },
  {
    title: 'LYNCH\nPEGY = P/L ÷ (g + DY)', col: 23, titleBg: '#a2c4c9', headerBg: '#d0e0e3',
    headers: ['Ação', 'Preço', 'P/L', 'Cresc. receita 5a', 'g usado', 'Yield (DPA mediano)', 'PEGY', 'P/VP'],
    formats: ['@', 'R$', '0.00', '%', '%', '%', '0.00', '0.00'],
    cols: ['A', 'C', 'H', 'T', 'U', 'AD', 'V', 'I'], filter: calcRange_('V') + '<>""', sort: '7,TRUE',
  },
  {
    title: 'MAGIC FORMULA\nposto ROIC + posto EV/EBIT', col: 34, titleBg: '#a2c4c9', headerBg: '#d0e0e3', leftAligned: [7],
    headers: ['Ação', 'Preço', 'ROIC', 'EV/EBIT', 'Pontos', 'DY 12m', 'P/VP', 'Setor'],
    formats: ['@', 'R$', '%', '0.00', '0', '%', '0.00', '@'],
    cols: ['A', 'C', 'W', 'X', 'AB', 'F', 'I', 'G'], filter: calcRange_('Y') + '=TRUE', sort: '5,TRUE,3,FALSE',
  },
  {
    title: 'CONSOLIDADO\nmédia dos percentis nos métodos (mín. em Config)', col: 45, spark: false, titleBg: '#a4c2f4', headerBg: '#c9daf8',
    headers: ['Ação', 'Bazin', 'Graham', 'Lynch', 'Magic', 'Pontuação'],
    formats: ['@', '0', '0', '0', '0', '0.0'],
    cols: ['A', 'AE', 'AF', 'AG', 'AH', 'AJ'], filter: calcRange_('AJ') + '<>""', sort: '6,FALSE',
  },
];
const NUMBER_FORMATS = { 'R$': '"R$" #,##0.00', 'R$4': '"R$" #,##0.0000', '%': '0.00%', 'x': '0.00"x"' };

/** First build formats everything. Later builds rewrite contents and formulas only, keeping the user's formatting. */
function buildRanking_(ss) {
  const sh = ss.getSheetByName(SHEET.ranking) || ss.insertSheet(SHEET.ranking, 0);
  const firstBuild = sh.getRange(3, 2).getValue() !== TICKER_HEADER;
  const lastCol = Math.max.apply(null, BLOCKS.map(b => b.col + b.headers.length + 1));
  if (sh.getMaxColumns() < lastCol) sh.insertColumnsAfter(sh.getMaxColumns(), lastCol - sh.getMaxColumns());
  const newBlock = BLOCKS.map(b => firstBuild || sh.getRange(3, b.col + 1).getValue() !== TICKER_HEADER);  // read before clearing
  if (firstBuild) { sh.clear(); sh.clearConditionalFormatRules(); } else { sh.clearContents(); }
  ensureRows_(sh, TOP_ROW + MAX_ROWS);
  if (firstBuild) styleRankingSheet_(sh);
  sh.getRange('A1').setFormula(F_(UI.statusLine));

  const rules = [];
  BLOCKS.forEach((b, i) => {
    const spark = b.spark !== false;
    const c0 = b.col;                                        // column of the row number
    const width = b.headers.length + (spark ? 2 : 1);        // number + data (+ sparkline)
    sh.getRange(2, c0).setValue(b.title);
    sh.getRange(3, c0, 1, width).setValues([[UI.rowNumber].concat(b.headers, spark ? [UI.sparkHeader] : [])]);
    const array = '{' + b.cols.map(calcRange_).join(',') + '}';
    sh.getRange(TOP_ROW, c0 + 1).setFormula(F_('=IFERROR(SORT(FILTER(' + array + ',' + b.filter + '),' + b.sort + '),"")'));
    const tickerCol = columnLetter_(c0 + 1);
    const tickers = tickerCol + TOP_ROW + ':' + tickerCol;
    sh.getRange(TOP_ROW, c0).setFormula(F_('=ARRAYFORMULA(IF(' + tickers + '="","",ROW(' + tickers + ')-' + (TOP_ROW - 1) + '))'));
    if (spark) {
      const formulas = [];
      for (let k = 0; k < SPARK_ROWS; k++) {
        const a = tickerCol + (TOP_ROW + k);
        formulas.push([F_('=IF(' + a + '="","",IFERROR(SPARKLINE(GOOGLEFINANCE("BVMF:"&' + a + ',"close",TODAY()-30,TODAY())),""))')]);
      }
      sh.getRange(TOP_ROW, c0 + b.headers.length + 1, SPARK_ROWS, 1).setFormulas(formulas);
    }
    const area = sh.getRange(TOP_ROW, c0, MAX_ROWS, b.headers.length + 1);
    rules.push(SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied(F_('=AND($' + tickerCol + TOP_ROW + '<>"",COUNTIF(INDIRECT("' + WATCHLIST_REF + '"),$' + tickerCol + TOP_ROW + ')>0)'))
      .setBackground('#fff2a8').setRanges([area]).build());
  });
  styleBlocks_(sh, BLOCKS.filter((b, i) => newBlock[i]));
  // Keep the user's rules; replace only ours, recognized by the reference to the watch list.
  const userRules = sh.getConditionalFormatRules().filter(r => {
    const c = r.getBooleanCondition();
    return !(c && c.getCriteriaValues().some(v => String(v).indexOf(WATCHLIST_REF) >= 0));
  });
  sh.setConditionalFormatRules(userRules.concat(rules));
}

// ---------------------------------------------------------------- Price ceiling sheet (manual projections)

function buildPriceCeiling_(ss) {
  let sh = ss.getSheetByName(SHEET.ceiling);
  const created = !sh;
  if (created) sh = ss.insertSheet(SHEET.ceiling);
  const headers = ['Ticker', 'Cotação', 'DY 12m', 'LPA atual', 'LPA projetivo', 'DPA projetivo', 'DY projetivo',
    'Payout', 'Qtd. papéis', 'Lucro projetivo', 'Yield mín.', 'Preço teto', 'Margem seg.', 'Upside'];
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (created) {
    // Example inputs: ticker, payout, share count, projected net income, minimum yield.
    sh.getRange(2, 1, 7, 1).setValues([['BBSE3'], ['BBSE3'], ['BBSE3'], ['BBSE3'], ['BBAS3'], ['BBAS3'], ['BBAS3']]);
    sh.getRange(2, 8, 7, 4).setValues([
      [0.9, 1971296100, 7014484685, 0.08], [0.9, 1971296100, 7365208919, 0.08],
      [0.9, 1971296100, 7715933154, 0.08], [0.9, 1935750828, 5779777324, 0.08],
      [0.45, 5730840000, 35562000000, 0.08], [0.45, 5730840000, 37200000000, 0.08],
      [0.45, 5730840000, 40000000000, 0.08]]);
  }
  const lookups = [], results = [];
  for (let r = 2; r <= 101; r++) {
    lookups.push([
      '=IF(A' + r + '="","",IFERROR(GOOGLEFINANCE("BVMF:"&A' + r + ',"price"),IFERROR(VLOOKUP(A' + r + ',Dados!A:B,2,FALSE),"")))',
      '=IF(A' + r + '="","",IFERROR(VLOOKUP(A' + r + ',Dados!A:F,6,FALSE),""))',
      '=IF(A' + r + '="","",IFERROR(VLOOKUP(A' + r + ',Dados!A:V,22,FALSE),""))',
      '=IFERROR(J' + r + '/I' + r + ',"")',          // projected EPS = projected income ÷ shares
      '=IFERROR(E' + r + '*H' + r + ',"")',          // projected DPS = projected EPS × payout
      '=IFERROR(F' + r + '/B' + r + ',"")',          // projected yield = projected DPS ÷ price
    ].map(F_));
    results.push([
      '=IFERROR(F' + r + '/K' + r + ',"")',          // ceiling price = projected DPS ÷ minimum yield
      '=IFERROR(1-B' + r + '/L' + r + ',"")',        // margin of safety
      '=IFERROR(L' + r + '/B' + r + '-1,"")',        // upside
    ].map(F_));
  }
  sh.getRange(2, 2, 100, 6).setFormulas(lookups);
  sh.getRange(2, 12, 100, 3).setFormulas(results);
  if (created) styleCeiling_(sh);
}

/** Removes this script's triggers, including those of the Portuguese version, and installs the 4-hour update. */
function installTriggers_() {
  const ours = ['updateData', 'atualizarBase', 'atualizarSetores', 'processarProventos'];
  ScriptApp.getProjectTriggers().forEach(t => { if (ours.includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('updateData').timeBased().everyHours(4).create();
}

// ---------------------------------------------------------------- data update (GitHub)

function updateData() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30e3)) return;
  try {
    if (!repo_()) throw new Error(UI.emptyRepo);
    const meta = JSON.parse(readGithub_('data/meta.json'));
    const market = Utilities.parseCsv(readGithub_('data/fundamentus.csv'));
    let sectors = [], dividends = [];
    try { sectors = Utilities.parseCsv(readGithub_('data/sectors.csv')); } catch (e) { /* not collected yet */ }
    try { dividends = Utilities.parseCsv(readGithub_('data/dividends.csv')); } catch (e) { /* not collected yet */ }
    const rows = buildDataRows_(market, sectors, dividends, meta, new Date());
    if (rows.length < 50) throw new Error(UI.tooFew(rows.length));
    if (rows.length > MAX_ROWS) throw new Error(UI.tooMany(MAX_ROWS));
    writeData_(rows);
    const cfg = SpreadsheetApp.getActive().getSheetByName(SHEET.config);
    const at = k => (meta[k] && meta[k].at) ? new Date(meta[k].at) : '';
    cfg.getRange('B10:B13').setValues([[at('market')], [at('sectors')], [at('dividends')],
      [meta.dividends && meta.dividends.tickers ? meta.dividends.tickers.length : 0]]);
    const errors = (meta.last_run && meta.last_run.errors) || [];
    setStatus_(errors.length ? UI.collectErrors(errors) : UI.ok(rows.length));
  } catch (e) {
    setStatus_(UI.error('updateData', e.message));
    throw e;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Pure function: parsed CSVs -> rows of the Dados sheet, in DATA_COLS order.
 * Tickers without trading (avg_daily_volume_2m <= 0) are dropped.
 * Only tickers listed in meta.dividends.tickers get dividend aggregates; the others stay blank.
 */
function buildDataRows_(market, sectors, dividends, meta, ref) {
  const header = market[0];
  const idx = {};
  CSV_KEYS.forEach(k => { idx[k] = header.indexOf(k); });
  const missing = CSV_KEYS.filter(k => idx[k] < 0);
  if (missing.length) throw new Error(UI.missingColumns(missing));

  const sectorOf = {};
  sectors.slice(1).forEach(r => { if (r[0]) sectorOf[r[0]] = r[1]; });

  const dividendRows = dividends.slice(1).filter(r => r[0]).map(r => {
    const m = String(r[1]).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return [r[0], m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null, Number(r[2])];
  });
  const agg = aggregateDividends_(dividendRows, ref);
  const collected = new Set((meta.dividends && meta.dividends.tickers) || []);
  const collectedAt = meta.dividends && meta.dividends.at ? new Date(meta.dividends.at) : '';
  const blank = { dps_12m: '', dps_median_5y: '', dps_mean_5y: '', years_paid: '' };
  const none = { dps_12m: 0, dps_median_5y: 0, dps_mean_5y: 0, years_paid: 0 };

  const out = [];
  for (const r of market.slice(1)) {
    const d = {};
    CSV_KEYS.forEach(k => {
      const v = r[idx[k]];
      d[k] = k === 'ticker' ? String(v).trim() : (v === '' || v === undefined ? '' : Number(v));
    });
    if (!d.ticker || !(d.avg_daily_volume_2m > 0)) continue;
    d.eps = d.pe ? d.price / d.pe : '';       // EPS = price ÷ (P/E)
    d.bvps = d.pb ? d.price / d.pb : '';      // BVPS = price ÷ (P/B)
    d.sector = sectorOf[d.ticker] || '';
    Object.assign(d, collected.has(d.ticker) ? (agg[d.ticker] || none) : blank);
    d.dividends_at = collected.has(d.ticker) ? collectedAt : '';
    out.push(DATA_COLS.map(c => (d[c[0]] === null || d[c[0]] === undefined || Number.isNaN(d[c[0]])) ? '' : d[c[0]]));
  }
  return out;
}

function writeData_(rows) {
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.data);
  ensureRows_(sh, MAX_ROWS + 1);
  sh.getRange(2, 1, sh.getMaxRows() - 1, DATA_COLS.length).clearContent();
  sh.getRange(2, 1, rows.length, DATA_COLS.length).setValues(rows);
  DATA_COLS.forEach((c, j) => {
    if (PERCENT_KEYS.includes(c[0])) sh.getRange(2, j + 1, MAX_ROWS, 1).setNumberFormat('0.00%');
  });
}

/**
 * Aggregates dividends per ticker into DIVIDEND_WINDOWS rolling 12-month windows ending at `ref`.
 * dps_12m = most recent window. dps_median_5y = median of the windows. years_paid = windows with value > 0.
 * The median reduces the weight of a year with an extraordinary dividend.
 */
function aggregateDividends_(rows, ref) {
  const byTicker = {};
  for (const [ticker, cumDate, value] of rows) {
    if (!ticker || !(cumDate instanceof Date)) continue;
    const months = (ref.getFullYear() - cumDate.getFullYear()) * 12 + (ref.getMonth() - cumDate.getMonth())
      - (ref.getDate() < cumDate.getDate() ? 1 : 0);   // full months between the cum date and ref
    const w = Math.floor(months / 12);
    if (w < 0 || w >= DIVIDEND_WINDOWS) continue;
    (byTicker[ticker] = byTicker[ticker] || new Array(DIVIDEND_WINDOWS).fill(0))[w] += Number(value) || 0;
  }
  const out = {};
  for (const t of Object.keys(byTicker)) {
    const windows = byTicker[t];
    const sorted = windows.slice().sort((a, b) => a - b);
    out[t] = {
      dps_12m: windows[0],
      dps_median_5y: sorted[Math.floor(DIVIDEND_WINDOWS / 2)],
      dps_mean_5y: windows.reduce((a, b) => a + b, 0) / DIVIDEND_WINDOWS,
      years_paid: windows.filter(x => x > 0).length,
    };
  }
  return out;
}

function repo_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.config);
  const r = String(sh.getRange('B17').getValue()).trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
  return /^[\w.-]+\/[\w.-]+$/.test(r) ? r : '';
}

function readGithub_(path) {
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.config);
  const branch = String(sh.getRange('B18').getValue()).trim() || 'main';
  const url = 'https://raw.githubusercontent.com/' + repo_() + '/' + branch + '/' + path + '?t=' + Date.now();
  const token = PropertiesService.getScriptProperties().getProperty('GH_TOKEN');
  const options = { muteHttpExceptions: true, headers: token ? { Authorization: 'Bearer ' + token } : {} };
  const r = UrlFetchApp.fetch(url, options);
  const code = r.getResponseCode();
  if (code === 404) throw new Error(UI.notFound(path));
  if (code !== 200) throw new Error(path + ': HTTP ' + code);
  return r.getContentText('UTF-8');
}

// ---------------------------------------------------------------- utilities

function columnLetter_(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function setStatus_(msg) {
  const cfg = SpreadsheetApp.getActive().getSheetByName(SHEET.config);
  if (cfg) cfg.getRange('B14').setValue(Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'dd/MM HH:mm') + ' · ' + msg);
  console.log(msg);
}

// Exports pure functions for local tests (Node). Ignored by Apps Script.
if (typeof module !== 'undefined') {
  module.exports = { convertFormula_, buildDataRows_, aggregateDividends_, columnLetter_, CALC, BLOCKS, DATA_COLS, CSV_KEYS };
}