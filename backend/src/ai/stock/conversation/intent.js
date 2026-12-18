const STOCK_INTENT_KEYWORDS = [
  "股票", "股價", "台股", "上市", "上櫃", "興櫃", "大盤", "指數", "加權", "櫃買",
  "漲跌", "收盤", "開盤", "成交", "量價", "k線", "技術線圖", "均線", "多少", "幾塊",
  "價格", "報價", "最新", "目前", "現價", "昨收", "今開", "最高", "最低", "漲",
  "跌", "漲幅", "跌幅", "走勢", "趨勢", "狀態", "行情", "盤勢", "量能", "成交量",
  "成交值", "委買", "委賣", "內盤", "外盤", "量縮", "量增", "爆量",
  "籌碼", "法人", "主力", "外資", "投信", "自營商", "買賣超", "買超", "賣超", "三大法人",
  "融資", "融券", "借券", "券資比", "資券", "當沖", "零股", "八大行庫", "官股",
  "除權息", "除息", "除權", "配股", "配息", "股息", "殖利率", "股利", "本益比", "股價淨值比",
  "營收", "月增", "年增", "財報", "現金流", "自由現金流", "毛利率", "營益率", "營業利益", "淨利率", "資產", "負債", "權益",
  "技術面", "基本面", "消息面",
  "目標價", "合理價", "估值", "高估", "低估", "買點", "賣點", "進場", "出場", "停利",
  "停損", "支撐", "壓力", "突破", "回測", "回檔", "套牢", "解套", "填息", "區間",
  "風險", "建議", "分析", "評估", "可以買", "要不要買", "值不值得", "可不可以進場",
  "產業鏈", "供應鏈", "新聞", "公告", "題材",
];

const ENGLISH_STOCK_INTENT_REGEX = /\b(?:stock|quote|shares|taiex|pe|pb|yield|price|up|down|trend|volume|eps|mom|yoy)\b/i;


/**
 * 從文字中擷取所有不重複的四碼股票代號（已排除常見日期、年度區間與年度/季度干擾）。
 *
 * @param {string} content - 原始輸入文字
 * @returns {string[]} 去重後的四碼代號陣列；若無符合項目則回傳空陣列 []
 */
export const extractSymbols = (content) => {
  const text = String(content || "")
    .replace(/(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])(?=[-/\s]|$)(?:[-/]\d{1,2})?/g, " ")
    .replace(/20\d{2}\s*(?:至|到|~|～|-)\s*20\d{2}/g, " ")
    .replace(/\d{4}\s*(?:年|Q[1-4]|第?[一二三四1-4]季)/gi, " ");
  return [...new Set([...text.matchAll(/(?<!\d)(\d{4})(?!\d)/g)].map((match) => match[1]))];
};


/**
 * 判斷文字是否包含股票意圖（模糊匹配）。
 *
 * @param {string} text - 原始輸入文字
 * @returns {boolean} 若文字包含股票意圖則回傳 true，否則回傳 false
 */
export const containsFuzzyStockIntent = (text) => {
  const source = String(text || "").trim();
  const normalized = source.toLowerCase().replace(/\s+/g, "");
  return Boolean(normalized) && (
    STOCK_INTENT_KEYWORDS.some((keyword) => normalized.includes(keyword)) ||
    ENGLISH_STOCK_INTENT_REGEX.test(source)
  );
};


/**
 * 判斷文字是否包含股票代號（模糊匹配）。
 *
 * @param {string} content - 原始輸入文字
 * @returns {boolean} 若文字包含股票代號則回傳 true，否則回傳 false
 */
export const containsStockSymbol = (content) => extractSymbols(content).length > 0;
