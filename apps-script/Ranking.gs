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
  tokenTitle: 'Token GitHub',
  tokenPrompt: 'Cole um token fine-grained com permissão "Contents: Read-only" no repositório. Deixe vazio para remover.',
  tokenSaved: 'Token salvo nas propriedades do script (não fica na planilha).',
  tokenRemoved: 'Token removido.',
  readmeNotice: 'ATENÇÃO: a coleta roda no GitHub Actions do seu repositório (o Fundamentus bloqueia o Google). Siga o README do repositório. Os passos abaixo sobre a coleta direta estão obsoletos.',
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
  ensureSheet_(ss, SHEET.data, DATA_COLS.map(c => c[1]));
  OBSOLETE_SHEETS.forEach(n => { const sh = ss.getSheetByName(n); if (sh) ss.deleteSheet(sh); });
  buildCalc_(ss);
  buildRanking_(ss);
  buildPriceCeiling_(ss);
  installTriggers_();
  const readme = ss.getSheetByName(SHEET.readme);
  if (readme && !/^ATENÇÃO/.test(String(readme.getRange('A3').getValue()))) {
    readme.getRange('A3').setValue(UI.readmeNotice).setFontWeight('bold').setFontColor('#b3261e');
  }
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
  sh.getRange('B2').setNumberFormat('0.00%');
  sh.getRange('B3').setNumberFormat('"R$" #,##0');
  sh.getRange('B4').setNumberFormat('0.00%');
  sh.getRange('B6').setNumberFormat('0%');
  sh.getRange('A1:G1').setFontWeight('bold');
  sh.getRange('A9').setFontWeight('bold');
  ensureConfigExtras_(sh);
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
function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  const created = !sh;
  if (created) sh = ss.insertSheet(name);
  ensureRows_(sh, MAX_ROWS + 5);
  if (sh.getMaxColumns() < headers.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length - sh.getMaxColumns());
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (created) { sh.getRange(1, 1, 1, headers.length).setFontWeight('bold'); sh.setFrozenRows(1); }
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
  const sh = ensureSheet_(ss, SHEET.calc, CALC.map(c => c[0]));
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
    title: 'BAZIN · preço justo = DPA mediano 5a ÷ taxa', col: 1,
    headers: ['Ação', 'Preço', 'Valor justo', 'Margem seg.', 'Upside', 'DPA mediana 5a', 'DY 12m', 'DPA 12m ÷ mediana', 'P/VP'],
    formats: ['@', 'R$', 'R$', '%', '%', 'R$4', '%', 'x', '0.00'],
    cols: ['A', 'C', 'P', 'Q', 'R', 'M', 'F', 'S', 'I'], filter: calcRange_('P') + '<>""', sort: '4,FALSE',
  },
  {
    title: 'GRAHAM · VJ = √(k × LPA × VPA)', col: 13,
    headers: ['Ação', 'Preço', 'Valor justo', 'Margem seg.', 'Upside', 'DY 12m', 'P/VP'],
    formats: ['@', 'R$', 'R$', '%', '%', '%', '0.00'],
    cols: ['A', 'C', 'J', 'K', 'L', 'F', 'I'], filter: calcRange_('J') + '<>""', sort: '4,FALSE',
  },
  {
    title: 'LYNCH · PEGY = P/L ÷ (g + DY)', col: 23,
    headers: ['Ação', 'Preço', 'P/L', 'Cresc. receita 5a', 'g usado', 'Yield (DPA mediano)', 'PEGY', 'P/VP'],
    formats: ['@', 'R$', '0.00', '%', '%', '%', '0.00', '0.00'],
    cols: ['A', 'C', 'H', 'T', 'U', 'AD', 'V', 'I'], filter: calcRange_('V') + '<>""', sort: '7,TRUE',
  },
  {
    title: 'MAGIC FORMULA · posto ROIC + posto EV/EBIT', col: 34,
    headers: ['Ação', 'Preço', 'ROIC', 'EV/EBIT', 'Pontos', 'DY 12m', 'P/VP', 'Setor'],
    formats: ['@', 'R$', '%', '0.00', '0', '%', '0.00', '@'],
    cols: ['A', 'C', 'W', 'X', 'AB', 'F', 'I', 'G'], filter: calcRange_('Y') + '=TRUE', sort: '5,TRUE,3,FALSE',
  },
  {
    title: 'CONSOLIDADO · média dos percentis nos métodos (mín. em Config)', col: 45, spark: false,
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
  sh.getRange('A1').setFormula(F_(UI.statusLine));

  const rules = [];
  BLOCKS.forEach((b, i) => {
    const format = newBlock[i];
    const spark = b.spark !== false;
    const c0 = b.col;                                        // column of the row number
    const width = b.headers.length + (spark ? 2 : 1);        // number + data (+ sparkline)
    sh.getRange(2, c0).setValue(b.title);
    sh.getRange(3, c0, 1, width).setValues([[UI.rowNumber].concat(b.headers, spark ? [UI.sparkHeader] : [])]);
    if (format) {
      sh.getRange(2, c0).setFontWeight('bold');
      sh.getRange(3, c0, 1, width).setFontWeight('bold').setBackground('#e8eaed').setWrap(true);
    }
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
    if (format) b.formats.forEach((f, j) => sh.getRange(TOP_ROW, c0 + 1 + j, MAX_ROWS, 1).setNumberFormat(NUMBER_FORMATS[f] || f));
    const area = sh.getRange(TOP_ROW, c0, MAX_ROWS, b.headers.length + 1);
    rules.push(SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied(F_('=AND($' + tickerCol + TOP_ROW + '<>"",COUNTIF(INDIRECT("' + WATCHLIST_REF + '"),$' + tickerCol + TOP_ROW + ')>0)'))
      .setBackground('#fff2a8').setRanges([area]).build());
  });
  // Keep the user's rules; replace only ours, recognized by the reference to the watch list.
  const userRules = sh.getConditionalFormatRules().filter(r => {
    const c = r.getBooleanCondition();
    return !(c && c.getCriteriaValues().some(v => String(v).indexOf(WATCHLIST_REF) >= 0));
  });
  sh.setConditionalFormatRules(userRules.concat(rules));
  if (firstBuild) sh.setFrozenRows(3);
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
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#e8eaed');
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
  if (created) {
    sh.getRange('B2:B101').setNumberFormat(NUMBER_FORMATS['R$']);
    sh.getRange('C2:C101').setNumberFormat('0.00%');
    sh.getRange('D2:F101').setNumberFormat(NUMBER_FORMATS['R$']);
    sh.getRange('G2:H101').setNumberFormat('0.00%');
    sh.getRange('I2:J101').setNumberFormat('#,##0');
    sh.getRange('K2:K101').setNumberFormat('0.00%');
    sh.getRange('L2:L101').setNumberFormat(NUMBER_FORMATS['R$']);
    sh.getRange('M2:N101').setNumberFormat('0.00%');
  }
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
