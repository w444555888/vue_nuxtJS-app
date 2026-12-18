import * as echarts from "echarts";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { isIsoDate, queryFinMindChartDataset } from "./mcpData.js";
import { financialNumber } from "./financialData.js";
import { uploadImageBuffer } from "../../../utils/cloudinary.js";

dayjs.extend(utc);
dayjs.extend(timezone);

const MAX_CHART_DAYS = 366;
const CHART_WIDTH = 1200;
const CHART_HEIGHT = 760;
const CHART_COLORS = {
  background: "#0b1220",
  panel: "#111b2e",
  grid: "#26344b",
  text: "#d8e1ef",
  muted: "#8fa0b8",
  up: "#f05252",
  down: "#20b486",
  ma5: "#fbbf24",
  ma20: "#60a5fa",
};

/** Agent 提供明確日期；後端只驗證，不重新解析自然語言或補預設日期。 */
export const validateStockChartRange = ({ startDate, endDate }, now = new Date()) => {
  if (!isIsoDate(startDate) || !isIsoDate(endDate) || startDate > endDate) {
    throw new Error("日線圖日期區間無效，請提供有效的 YYYY-MM-DD 起訖日。");
  }
  if (endDate > dayjs(now).tz("Asia/Taipei").format("YYYY-MM-DD")) {
    throw new Error("日線圖的結束日期不能晚於今天。");
  }
  const dayCount = dayjs.utc(endDate).diff(dayjs.utc(startDate), "day") + 1;
  if (dayCount > MAX_CHART_DAYS) {
    throw new Error("目前日線圖最多支援一年資料，請縮短查詢區間。");
  }
  return { startDate, endDate };
};

/** 將共用 MCP 資料列轉為排序後的 OHLCV；無效價格不補零。 */
export const normalizeFinMindPriceRows = (records) => {
  if (!Array.isArray(records)) throw new Error("FinMind 日價資料必須是 JSON 陣列。");
  const rows = [];
  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    const row = {
      date: record.date,
      open: financialNumber(record.open),
      high: financialNumber(record.max),
      low: financialNumber(record.min),
      close: financialNumber(record.close),
      volume: financialNumber(record.Trading_Volume),
    };

    if (
      isIsoDate(row.date) &&
      [row.open, row.high, row.low, row.close].every((value) => Number.isFinite(value) && value > 0) &&
      row.high >= Math.max(row.open, row.close) && row.low <= Math.min(row.open, row.close) &&
      Number.isFinite(row.volume) && row.volume >= 0
    ) {
      rows.push(row);
    }
  }

  rows.sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) {
    throw new Error("FinMind 沒有回傳可繪製的 K 線資料。");
  }
  return rows;
};

/** 成交量獨立驗證，不因 OHLC 缺值丟棄有效量能；零成交保留，缺值不補零。 */
export const normalizeFinMindVolumeRows = (records) => {
  if (!Array.isArray(records)) throw new Error("FinMind 成交量資料必須是 JSON 陣列。");
  const rows = records.flatMap((record) => {
    const volume = financialNumber(record?.Trading_Volume);
    return isIsoDate(record?.date) && Number.isFinite(volume) && volume >= 0
      ? [{ date: record.date, volume }] : [];
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) throw new Error("FinMind 沒有回傳可繪製的成交量資料。");
  return rows;
};

/** 依收盤價計算指定交易日週期的簡單移動平均。 */
const movingAverage = (rows, period) => rows.map((row, index) => {
  if (index + 1 < period) return null;
  const windowRows = rows.slice(index + 1 - period, index + 1);
  return windowRows.reduce((total, item) => total + item.close, 0) / period;
});

/** 使用 ECharts SSR產生包含日K、移動平均與成交量的 SVG圖表。 */
export const renderCandlestickSvg = ({ symbol, rows, startDate, endDate }) => {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("沒有 K 線資料可繪製。");
  }

  const dates = rows.map((row) => row.date);
  const ma5 = movingAverage(rows, 5);
  const ma20 = movingAverage(rows, 20);
  const volumeData = rows.map((row) => ({
    value: row.volume,
    itemStyle: {
      color: row.close >= row.open ? CHART_COLORS.up : CHART_COLORS.down,
    },
  }));
  const chart = echarts.init(null, null, {
    renderer: "svg",
    ssr: true,
    width: CHART_WIDTH,
    height: CHART_HEIGHT,
  });

  try {
    chart.setOption({
      animation: false,
      backgroundColor: CHART_COLORS.background,
      textStyle: {
        color: CHART_COLORS.text,
        fontFamily: "Arial, sans-serif",
      },
      title: {
        text: `${symbol} 日 K 線`,
        subtext: `${startDate} ～ ${endDate}  |  ${rows.length} 個交易日  |  FinMind`,
        left: 28,
        top: 14,
        textStyle: { color: CHART_COLORS.text, fontSize: 22, fontWeight: 700 },
        subtextStyle: { color: CHART_COLORS.muted, fontSize: 13 },
      },
      legend: {
        data: ["MA5", "MA20", "成交量"],
        top: 62,
        right: 34,
        textStyle: { color: CHART_COLORS.text },
        itemWidth: 18,
        itemHeight: 10,
      },
      grid: [
        { left: 76, right: 34, top: 112, height: "54%", containLabel: false },
        { left: 76, right: 34, top: "75%", height: "14%", containLabel: false },
      ],
      xAxis: [
        {
          type: "category",
          data: dates,
          boundaryGap: true,
          axisLine: { lineStyle: { color: CHART_COLORS.grid } },
          axisTick: { show: false },
          axisLabel: {
            color: CHART_COLORS.muted,
            hideOverlap: true,
            formatter: (value) => value.slice(5),
          },
          splitLine: { show: false },
        },
        {
          type: "category",
          gridIndex: 1,
          data: dates,
          boundaryGap: true,
          axisLine: { lineStyle: { color: CHART_COLORS.grid } },
          axisTick: { show: false },
          axisLabel: {
            color: CHART_COLORS.muted,
            hideOverlap: true,
            formatter: (value) => value.slice(5),
          },
          splitLine: { show: false },
        },
      ],
      yAxis: [
        {
          scale: true,
          splitNumber: 6,
          axisLabel: { color: CHART_COLORS.muted },
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { lineStyle: { color: CHART_COLORS.grid } },
        },
        {
          gridIndex: 1,
          scale: true,
          splitNumber: 2,
          axisLabel: { show: false },
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: "K線",
          type: "candlestick",
          data: rows.map((row) => [row.open, row.close, row.low, row.high]),
          itemStyle: {
            color: CHART_COLORS.up,
            color0: CHART_COLORS.down,
            borderColor: CHART_COLORS.up,
            borderColor0: CHART_COLORS.down,
          },
        },
        {
          name: "MA5",
          type: "line",
          data: ma5,
          showSymbol: false,
          connectNulls: false,
          lineStyle: { color: CHART_COLORS.ma5, width: 2 },
          z: 3,
        },
        {
          name: "MA20",
          type: "line",
          data: ma20,
          showSymbol: false,
          connectNulls: false,
          lineStyle: { color: CHART_COLORS.ma20, width: 2 },
          z: 3,
        },
        {
          name: "成交量",
          type: "bar",
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: volumeData,
          barMaxWidth: 12,
        },
      ],
    });
    return chart.renderToSVGString({ useViewBox: true });
  } finally {
    chart.dispose();
  }
};

/** 獨立每日成交量柱狀圖，明確以股為單位，不混用成交金額或張數。 */
export const renderVolumeSvg = ({ symbol, rows, startDate, endDate }) => {
  if (!Array.isArray(rows) || !rows.length) throw new Error("沒有成交量資料可繪製。");
  const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: CHART_WIDTH, height: 560 });
  try {
    chart.setOption({
      animation: false,
      backgroundColor: CHART_COLORS.background,
      textStyle: { color: CHART_COLORS.text, fontFamily: "Microsoft JhengHei, Noto Sans TC, sans-serif" },
      title: {
        text: `${symbol} 每日成交量`, left: 28, top: 18,
        subtext: `${startDate} ～ ${endDate}  |  ${rows.length} 個交易日  |  單位：股  |  FinMind`,
        textStyle: { color: CHART_COLORS.text, fontSize: 22 },
        subtextStyle: { color: CHART_COLORS.muted },
      },
      grid: { left: 105, right: 40, top: 110, bottom: 65 },
      xAxis: {
        type: "category", data: rows.map((row) => row.date),
        axisLabel: { color: CHART_COLORS.muted, hideOverlap: true, formatter: (value) => value.slice(5) },
        axisLine: { lineStyle: { color: CHART_COLORS.grid } },
      },
      yAxis: {
        type: "value", name: "成交量（股）", min: 0,
        axisLabel: { color: CHART_COLORS.muted },
        splitLine: { lineStyle: { color: CHART_COLORS.grid } },
      },
      series: [{ name: "成交量（股）", type: "bar", data: rows.map((row) => row.volume), barMaxWidth: 32, itemStyle: { color: CHART_COLORS.ma20 } }],
    });
    return chart.renderToSVGString({ useViewBox: true });
  } finally { chart.dispose(); }
};

/** 共用 MCP 日價查詢及上傳，依受控種類產生 K 線或獨立成交量圖。 */
export const createFinMindStockChart = async ({ symbol, kind = "kline", startDate, endDate, now = new Date(), signal, onQuery }) => {
  if (!["kline", "volume"].includes(kind)) throw new Error("不支援的日線圖種類。");
  validateStockChartRange({ startDate, endDate }, now);
  const records = await queryFinMindChartDataset({
    dataset: "TaiwanStockPrice",
    data_id: symbol,
    start_date: startDate,
    end_date: endDate,
  }, { signal, onQuery });
  const isVolume = kind === "volume";
  const rows = isVolume ? normalizeFinMindVolumeRows(records) : normalizeFinMindPriceRows(records);
  signal?.throwIfAborted();
  const svg = (isVolume ? renderVolumeSvg : renderCandlestickSvg)({ symbol, rows, startDate, endDate });
  const upload = await uploadImageBuffer(Buffer.from(svg, "utf8"), {
    folder: "stock-charts",
    public_id: `stock-${symbol}-${Date.now()}`,
    resource_type: "image",
    format: "svg",
  });

  if (!upload?.secure_url) {
    throw new Error("日線圖已產生，但圖片儲存服務未回傳可用網址。");
  }

  return {
    text: `${symbol} ${isVolume ? "每日成交量圖，單位：股" : "日 K 線圖"}（${rows[0].date} 至 ${rows[rows.length - 1].date}，共 ${rows.length} 個交易日）。資料來源：FinMind。以上資訊僅供參考，非投資建議。`,
    imageUrl: upload.secure_url,
    replyPath: isVolume ? "finmind-volume-chart" : "finmind-kline-chart",
    dataSource: "finmind-mcp",
    mcpToolReady: true,
  };
};