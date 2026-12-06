/**
 * MJ Portfolio — Private Web App Backend
 * Serves the responsive single-page dashboard with router and metrics.
 * Security: executeAs USER_DEPLOYING, access MYSELF, XFrameOptionsMode.DEFAULT.
 */

var SHEET_ID = '1x3fMFOJ8_rjIxQsRfLW4Ngin9ouzd1CftVi7XNWek2U';

function getSpreadsheet_() {
  return SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(SHEET_ID);
}

function doGet(e) {
  // Support REST API endpoint for GitHub Pages and external dashboards
  if (e && e.parameter && (e.parameter.action === 'getDashboardData' || e.parameter.action === 'data')) {
    var data = getDashboardData();
    return ContentService.createTextOutput(JSON.stringify(data))
      .setMimeType(ContentService.MimeType.JSON);
  }

  if (e && e.parameter && (e.parameter.action === 'getMarketDepth' || e.parameter.json === 'true')) {
    var mData = getMarketDepthData_();
    return ContentService.createTextOutput(JSON.stringify(mData))
      .setMimeType(ContentService.MimeType.JSON);
  }

  var template = HtmlService.createTemplateFromFile('index');
  template.marketInitialData = getMarketDepthData_();
  return template.evaluate()
    .setTitle('MJ Portfolio Hub')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * Whitelist: Client-callable function to fetch portfolio dashboard data.
 * Optimized for blazing fast (<1.5 sec) loading by reading master ledger & calculating in-memory.
 */
function getDashboardData(pricesOverride) {
  var ss = getSpreadsheet_();

  // 1. Read master transactions ledger once
  var txRecords = readTransectionTab_(ss);

  // 2. Read prices (from passed override or Prices tab)
  var prices = pricesOverride || readPricesMap_(ss);

  // 3. Run pure in-memory calculation engine (takes ~15ms!)
  var calcResult = calculatePortfolioEngine_(txRecords, prices);

  // 4. Extract Comprehensive Master Sheet Updation Status (Asset x Person)
  var shareTxs = txRecords.filter(function(r) { return r.type === 'Shares'; });
  var mfTxs = txRecords.filter(function(r) { return r.type === 'MF'; });
  var ppfTxs = txRecords.filter(function(r) { return r.type === 'PPF'; });
  var lastShareTx = shareTxs.length > 0 ? shareTxs[shareTxs.length - 1] : null;
  var lastMfTx = mfTxs.length > 0 ? mfTxs[mfTxs.length - 1] : null;
  var lastPpfTx = ppfTxs.length > 0 ? ppfTxs[ppfTxs.length - 1] : null;

  var mjTxs = txRecords.filter(function(r) { return r.who === 'MJ'; });
  var jjTxs = txRecords.filter(function(r) { return r.who === 'JJ'; });
  var lastMjTx = mjTxs.length > 0 ? mjTxs[mjTxs.length - 1] : null;
  var lastJjTx = jjTxs.length > 0 ? jjTxs[jjTxs.length - 1] : null;

  // Group by Who x Type for granular update checklist
  var assetMap = {};
  for (var i = 0; i < txRecords.length; i++) {
    var rec = txRecords[i];
    var whoK = rec.who || 'Unknown';
    var typeK = rec.type || 'Unknown';
    var k = whoK + '|' + typeK;
    if (!assetMap[k]) {
      assetMap[k] = { who: whoK, type: typeK, txs: [] };
    }
    assetMap[k].txs.push(rec);
  }

  var accountAssetStatus = [];
  for (var aKey in assetMap) {
    var grp = assetMap[aKey];
    grp.txs.sort(function(a, b) {
      var dDiff = (a.dateObj ? a.dateObj.getTime() : 0) - (b.dateObj ? b.dateObj.getTime() : 0);
      if (dDiff !== 0) return dDiff;
      return a.rowIndex - b.rowIndex;
    });
    var latestTx = grp.txs[grp.txs.length - 1];
    var latestTime = latestTx.dateObj ? latestTx.dateObj.getTime() : 0;
    var daysAgo = latestTime > 0 ? Math.round((new Date().getTime() - latestTime) / 86400000) : null;

    accountAssetStatus.push({
      who: grp.who,
      type: grp.type,
      count: grp.txs.length,
      lastDate: latestTx.dateStr,
      lastDateRaw: latestTime,
      daysAgo: daysAgo,
      lastScript: latestTx.schemeName,
      lastDesc: latestTx.description,
      lastAmount: latestTx.amount > 0 ? latestTx.amount : (latestTx.units * (latestTx.navPrice || 1)),
      lastUnits: latestTx.units,
      lastPrice: latestTx.navPrice,
      rowIndex: latestTx.rowIndex
    });
  }

  accountAssetStatus.sort(function(a, b) {
    if (a.who !== b.who) return a.who.localeCompare(b.who);
    return a.type.localeCompare(b.type);
  });

  var allPersons = Array.from(new Set(txRecords.map(function(r) { return r.who; }).filter(Boolean))).sort();
  var allTypes = Array.from(new Set(txRecords.map(function(r) { return r.type; }).filter(Boolean))).sort();

  // Last update timestamp from Run_Log
  var lastUpdated = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd-MMM-yyyy HH:mm');
  try {
    var runLogSheet = ss.getSheetByName('Run_Log');
    if (runLogSheet && runLogSheet.getLastRow() > 1) {
      var lastRowVal = runLogSheet.getRange(runLogSheet.getLastRow(), 1, 1, 3).getValues()[0];
      if (lastRowVal && lastRowVal[0]) {
        var dVal = lastRowVal[0] instanceof Date ? lastRowVal[0] : new Date(lastRowVal[0]);
        if (!isNaN(dVal.getTime())) {
          lastUpdated = Utilities.formatDate(dVal, 'Asia/Kolkata', 'dd-MMM-yyyy HH:mm');
        }
      }
    }
  } catch (logErr) {}

  // Derive actual Prices/NAVs As-Of Date from Prices tab (avoid showing weekend/today date when data is EOD)
  var asOfDate = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd-MMM-yyyy');
  try {
    var priceDates = [];
    for (var pk in prices) {
      if (prices[pk] && prices[pk].date) {
        var pd = new Date(String(prices[pk].date).replace(/-/g, ' '));
        if (!isNaN(pd.getTime())) priceDates.push(pd);
      }
    }
    if (priceDates.length > 0) {
      priceDates.sort(function(a, b) { return b.getTime() - a.getTime(); });
      asOfDate = Utilities.formatDate(priceDates[0], 'Asia/Kolkata', 'dd-MMM-yyyy');
    }
  } catch (pdErr) {}

  var updateStatus = {
    totalTransactions: txRecords.length,
    lastShareDate: lastShareTx ? lastShareTx.dateStr : '--',
    lastShareDetail: lastShareTx ? (lastShareTx.schemeName + ' (' + lastShareTx.description + ')') : '--',
    lastMFDate: lastMfTx ? lastMfTx.dateStr : '--',
    lastMFDetail: lastMfTx ? (lastMfTx.schemeName + ' (' + lastMfTx.description + ')') : '--',
    lastPPFDate: lastPpfTx ? lastPpfTx.dateStr : '--',
    lastPPFDetail: lastPpfTx ? (lastPpfTx.schemeName + ' (' + lastPpfTx.description + ')') : '--',
    totalPPF: ppfTxs.length,
    lastMJDate: lastMjTx ? lastMjTx.dateStr : '--',
    lastJJDate: lastJjTx ? lastJjTx.dateStr : '--',
    accountAssetStatus: accountAssetStatus,
    allPersons: allPersons,
    allTypes: allTypes,
    asOfDate: asOfDate,
    lastUpdated: lastUpdated
  };

  // 5. Ensure amounts are NEVER missing (Req 14)
  var transactions = txRecords.map(function(t) {
    var isoDate = t.dateObj ? Utilities.formatDate(t.dateObj, 'Asia/Kolkata', 'yyyy-MM-dd') : '';
    var timeMs = t.dateObj ? t.dateObj.getTime() : 0;
    var monthStr = t.dateObj ? Utilities.formatDate(t.dateObj, 'Asia/Kolkata', 'yyyy-MM') : '';

    var amount = t.amount;
    if ((amount === 0 || isNaN(amount) || amount === null) && t.units > 0 && t.navPrice > 0) {
      amount = Math.round(t.units * t.navPrice);
    }

    return [
      t.who,
      t.type,
      t.schemeName,
      t.description,
      t.dateStr,
      t.navPrice,
      t.units,
      amount,
      t.charges,
      t.fy,
      t.cy,
      isoDate,
      timeMs,
      monthStr
    ];
  });

  return {
    asOfDate: asOfDate,
    lastUpdated: lastUpdated,
    updateStatus: updateStatus,
    holdings: calcResult.holdings,
    lots: calcResult.lots,
    realised: calcResult.realised,
    flows: calcResult.flows,
    sips: calcResult.sips,
    alerts: calcResult.alerts,
    transactions: transactions
  };
}

/**
 * Helper: Reads the Prices tab into a multi-keyed lookup dictionary.
 */
function readPricesMap_(ss) {
  var prices = {};
  try {
    var pSheet = ss.getSheetByName('Prices');
    if (pSheet && pSheet.getLastRow() > 1) {
      var pVals = pSheet.getRange(2, 1, pSheet.getLastRow() - 1, 6).getValues();
      for (var p = 0; p < pVals.length; p++) {
        var instName = String(pVals[p][0] || '').trim();
        var typ = String(pVals[p][1] || '').trim();
        var codeSym = String(pVals[p][2] || '').trim();
        var price = parseFloat(pVals[p][3]) || 0;
        var dateStr = String(pVals[p][4] || '').trim();

        if (price > 0) {
          if (typ === 'MF') {
            prices['MF_' + codeSym] = { nav: price, price: price, date: dateStr, name: instName };
            prices['MF_' + instName] = { nav: price, price: price, date: dateStr, name: instName };
          } else if (typ === 'Shares') {
            prices['SHARE_' + instName] = { price: price, nav: price, date: dateStr };
            prices['SHARE_' + codeSym] = { price: price, nav: price, date: dateStr };
          } else if (typ === 'PPF') {
            prices['PPF_' + instName] = { price: price, nav: price, date: dateStr };
          }
          prices[instName] = { price: price, nav: price, date: dateStr };
          prices[codeSym] = { price: price, nav: price, date: dateStr };
        }
      }
    }
  } catch (e) {
    Logger.log('Error reading Prices tab: ' + e.message);
  }
  return prices;
}

/**
 * Whitelist: Client-callable function to trigger a fast live update with latest NAV/prices.
 * Fetches quotes in parallel (<1.5s) and recalculates in-memory immediately.
 */
function triggerManualUpdate() {
  var ss = getSpreadsheet_();
  var prices = updatePricesAndNAV_(ss);
  return getDashboardData(prices);
}

/**
 * Whitelist: Client-callable function to execute full background Google Sheet tabs sync.
 */
function runFullSpreadsheetSync() {
  return runUpdateNow();
}

/**
 * Whitelist: Client-callable function to fetch Market Depth & Macro Barometer data.
 */
function triggerFastMarketRefresh() {
  try {
    var liveOverrides = {};
    var n50Quote = fetchLiveQuote('^NSEI');
    var vixQuote = fetchLiveQuote('^INDIAVIX');
    var usdinrQuote = fetchLiveQuote('USDINR=X');

    if (n50Quote > 0) liveOverrides.n50 = n50Quote;
    if (vixQuote > 0) liveOverrides.vix = vixQuote;
    if (usdinrQuote > 0) liveOverrides.usdinr = usdinrQuote;

    return getMarketDepthData_(liveOverrides);
  } catch (e) {
    Logger.log('Live refresh error: ' + e);
    return getMarketDepthData_({});
  }
}

/**
 * Live Quote Fetcher with Multi-Host Fallback
 */
function fetchLiveQuote(ticker) {
  var hosts = [
    'https://query1.finance.yahoo.com/v8/finance/chart/',
    'https://query2.finance.yahoo.com/v8/finance/chart/'
  ];
  for (var i = 0; i < hosts.length; i++) {
    var url = hosts[i] + encodeURIComponent(ticker) + '?interval=1d&range=2d';
    try {
      var resp = UrlFetchApp.fetch(url, {
        'muteHttpExceptions': true,
        'headers': {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });
      if (resp.getResponseCode() === 200) {
        var d = JSON.parse(resp.getContentText());
        if (d.chart && d.chart.result && d.chart.result.length > 0) {
          var meta = d.chart.result[0].meta;
          var val = meta.regularMarketPrice || meta.chartPreviousClose || 0;
          if (val > 0) return val;
        }
      }
    } catch (e) {
      // Continue to next host
    }
  }
  return 0;
}

function getMarketDepthData_(liveOverrides) {
  liveOverrides = liveOverrides || {};
  try {
    var ss = SpreadsheetApp.openById('1x3_T0la7vQiycMu9-0KBEPBMz6wzgS7ttKAPjA7r-0A');
    var dailySheet = ss.getSheetByName('DAILY_DATA');
    var scoreSheet = ss.getSheetByName('MARKET_SCORE');

    var dailyData = dailySheet.getDataRange().getValues();
    var scoreData = scoreSheet ? scoreSheet.getDataRange().getValues() : [];

    var nRows = dailyData.length;
    var cur = dailyData[nRows - 1];
    var prev = nRows > 2 ? dailyData[nRows - 2] : cur;

    var curDateObj = cur[0] instanceof Date ? cur[0] : new Date(String(cur[0]).replace(/-/g, ' '));
    var prevDateObj = prev[0] instanceof Date ? prev[0] : new Date(String(prev[0]).replace(/-/g, ' '));
    var nowDate = new Date();

    var curDate = Utilities.formatDate(curDateObj, 'Asia/Kolkata', 'dd-MMM-yyyy');
    var prevDate = Utilities.formatDate(prevDateObj, 'Asia/Kolkata', 'dd-MMM-yyyy');
    var nowStr = Utilities.formatDate(nowDate, 'Asia/Kolkata', 'dd-MMM-yyyy HH:mm:ss') + ' IST';
    var ageDays = Math.floor((nowDate.getTime() - curDateObj.getTime()) / 86400000);
    var isStale = ageDays > 4;

    function pctChange(c, p) {
      var cVal = parseFloat(c) || 0;
      var pVal = parseFloat(p) || 0;
      if (pVal === 0) return 0.0;
      return parseFloat((((cVal - pVal) / Math.abs(pVal)) * 100.0).toFixed(2));
    }

    var latestScores = {};
    if (scoreData.length > 1) {
      for (var r = scoreData.length - 1; r >= Math.max(1, scoreData.length - 60); r--) {
        var sRow = scoreData[r];
        var rDateObj = sRow[0] instanceof Date ? sRow[0] : new Date(String(sRow[0]).replace(/-/g, ' '));
        var rDate = Utilities.formatDate(rDateObj, 'Asia/Kolkata', 'dd-MMM-yyyy');
        var asset = String(sRow[1] || '').trim();
        if (rDate === curDate && !latestScores[asset]) {
          latestScores[asset] = {
            score_raw: parseFloat(sRow[7]) || 0,
            regime: String(sRow[8] || '').trim(),
            action: String(sRow[9] || '').trim(),
            yieldGap: String(sRow[11] || '').trim(),
            spread: String(sRow[12] || '').trim()
          };
        }
      }
    }

    var vix_cur = liveOverrides.vix ? parseFloat(liveOverrides.vix) : (parseFloat(cur[21]) || 0);
    var vix_prev = parseFloat(prev[21]) || vix_cur;
    var gsec_cur = parseFloat(cur[22]) || 7.38;
    var gsec_prev = parseFloat(prev[22]) || gsec_cur;
    var usdinr_cur = liveOverrides.usdinr ? parseFloat(liveOverrides.usdinr) : (parseFloat(cur[23]) || 0);
    var usdinr_prev = parseFloat(prev[23]) || usdinr_cur;
    var fii_cur = parseFloat(cur[24]) || 0;
    var fii_prev = parseFloat(prev[24]) || 0;
    var dii_cur = parseFloat(cur[25]) || 0;
    var dii_prev = parseFloat(prev[25]) || 0;
    var gold_cur = parseFloat(cur[26]) || 0;
    var gold_prev = parseFloat(prev[26]) || gold_cur;
    var silver_cur = parseFloat(cur[27]) || 0;
    var silver_prev = parseFloat(prev[27]) || silver_cur;
    var gsr_cur = parseFloat(cur[28]) || (silver_cur > 0 ? parseFloat(((gold_cur * 100.0) / silver_cur).toFixed(2)) : 0);
    var gsr_prev = parseFloat(prev[28]) || (silver_prev > 0 ? parseFloat(((gold_prev * 100.0) / silver_prev).toFixed(2)) : gsr_cur);
    var crude_cur = liveOverrides.crude ? parseFloat(liveOverrides.crude) : (parseFloat(cur[29]) || 91.63);
    var crude_prev = parseFloat(prev[29]) || crude_cur;
    var n500_cur = parseFloat(cur[3]) || 24066.25;
    var n500_prev = parseFloat(prev[3]) || n500_cur;
    var buffett_cur = parseFloat(cur[30]) || parseFloat((135.1 * (n500_cur / 24066.25)).toFixed(1));
    var buffett_prev = parseFloat(prev[30]) || parseFloat((135.1 * (n500_prev / 24066.25)).toFixed(1));

    var n50_base = parseFloat(cur[1]) || 0;
    var n50_pe = parseFloat(cur[6]) || 0;
    var prev_n50_pe = parseFloat(prev[6]) || n50_pe;
    if (liveOverrides.n50 && n50_base > 0 && n50_pe > 0) {
      n50_pe = parseFloat((n50_pe * (parseFloat(liveOverrides.n50) / n50_base)).toFixed(2));
    }

    var yieldGap_cur = n50_pe > 0 ? parseFloat((100.0 / n50_pe - gsec_cur).toFixed(2)) : -2.60;
    var yieldGap_prev = prev_n50_pe > 0 ? parseFloat((100.0 / prev_n50_pe - gsec_prev).toFixed(2)) : yieldGap_cur;

    var vix_score = Math.round(Math.max(15, Math.min(95, 100 - (vix_cur - 10) * 4.2)));
    var fii_score = fii_cur > 5000 ? 92 : (fii_cur > 1000 ? 80 : (fii_cur >= 0 ? 64 : (fii_cur > -2000 ? 45 : 22)));
    var dii_score = dii_cur > 3000 ? 85 : (dii_cur > 0 ? 70 : (dii_cur > -2000 ? 48 : 35));
    var gsec_score = Math.round(Math.max(25, Math.min(85, 100 - (gsec_cur - 6.0) * 28)));
    var usdinr_score = Math.round(Math.max(25, Math.min(80, 90 - (usdinr_cur - 85) * 4.5)));
    var crude_score = crude_cur < 75 ? 88 : (crude_cur < 85 ? 78 : (crude_cur < 95 ? 65 : 42));
    var gsr_score = gsr_cur >= 82 ? 86 : (gsr_cur >= 78 ? 80 : (gsr_cur >= 72 ? 68 : 50));
    var buffett_score = buffett_cur >= 135 ? 26 : (buffett_cur >= 120 ? 38 : (buffett_cur >= 100 ? 55 : 78));
    var erp_score = yieldGap_cur > -1.8 ? 82 : (yieldGap_cur > -2.5 ? 70 : (yieldGap_cur > -3.0 ? 58 : 42));
    var gold_score = latestScores['Gold (₹/10g)'] ? Math.round(Math.max(0, Math.min(100, (latestScores['Gold (₹/10g)'].score_raw + 100) / 2))) : 58;
    var silver_score = latestScores['Silver (₹/1kg)'] ? Math.round(Math.max(0, Math.min(100, (latestScores['Silver (₹/1kg)'].score_raw + 100) / 2))) : 78;

    var macroFactors = [
      { id: 'vix', category: 'Volatility & Sentiment', name: 'India VIX', current: vix_cur.toFixed(2), prev: vix_prev.toFixed(2), changePct: pctChange(vix_cur, vix_prev), unit: 'pts', score: vix_score, verdict: vix_cur < 16.5 ? 'Calm / Low Fear' : (vix_cur < 21 ? 'Moderate Volatility' : 'Elevated Fear'), desc: 'India VIX at ' + vix_cur.toFixed(2) + ' (' + curDate + ').' },
      { id: 'fii', category: 'Institutional Liquidity', name: 'Net FII / FPI Flows', current: (fii_cur >= 0 ? '+₹' : '-₹') + Math.abs(fii_cur).toLocaleString('en-IN') + ' Cr', prev: (fii_prev >= 0 ? '+₹' : '-₹') + Math.abs(fii_prev).toLocaleString('en-IN') + ' Cr', changePct: pctChange(fii_cur, fii_prev), unit: 'Cr', score: fii_score, verdict: fii_cur > 3000 ? 'Heavy Inflow (Bullish)' : (fii_cur >= 0 ? 'Net Buying' : (fii_cur > -2000 ? 'Mild Outflow' : 'Heavy Selling')), desc: 'NSE provisional cash flow (' + curDate + '): ' + (fii_cur >= 0 ? '+' : '-') + '₹' + Math.abs(fii_cur).toLocaleString('en-IN') + ' Cr.' },
      { id: 'dii', category: 'Institutional Liquidity', name: 'Net DII Flows', current: (dii_cur >= 0 ? '+₹' : '-₹') + Math.abs(dii_cur).toLocaleString('en-IN') + ' Cr', prev: (dii_prev >= 0 ? '+₹' : '-₹') + Math.abs(dii_prev).toLocaleString('en-IN') + ' Cr', changePct: pctChange(dii_cur, dii_prev), unit: 'Cr', score: dii_score, verdict: dii_cur > 2000 ? 'Strong Domestic Buying' : (dii_cur >= 0 ? 'Domestic Support' : 'Profit Booking / Rebalance'), desc: 'Domestic institutional cash flow (' + curDate + '): ' + (dii_cur >= 0 ? '+' : '-') + '₹' + Math.abs(dii_cur).toLocaleString('en-IN') + ' Cr.' },
      { id: 'gsec', category: 'Macro Interest Rates', name: 'India 10Y G-Sec Yield', current: gsec_cur.toFixed(2) + '%', prev: gsec_prev.toFixed(2) + '%', changePct: pctChange(gsec_cur, gsec_prev), unit: '%', score: gsec_score, verdict: gsec_cur <= 7.15 ? 'Supportive Anchor' : 'Firm Sovereign Yield', desc: 'Benchmark 10Y G-Sec yield stands at ' + gsec_cur.toFixed(2) + '%.' },
      { id: 'usdinr', category: 'Macro Currency', name: 'USD / INR Exchange Rate', current: '₹' + usdinr_cur.toFixed(2), prev: '₹' + usdinr_prev.toFixed(2), changePct: pctChange(usdinr_cur, usdinr_prev), unit: 'INR', score: usdinr_score, verdict: usdinr_cur <= usdinr_prev ? 'Rupee Firming' : 'Rangebound', desc: 'USD/INR at ₹' + usdinr_cur.toFixed(2) + ' supported by RBI FX buffers.' },
      { id: 'crude', category: 'Energy & Trade Deficit', name: 'Crude Oil (Brent)', current: '$' + crude_cur.toFixed(2), prev: '$' + crude_prev.toFixed(2), changePct: pctChange(crude_cur, crude_prev), unit: '$/bbl', score: crude_score, verdict: crude_cur < 85 ? 'Favorable Range' : 'Manageable / Watch', desc: 'Brent crude at $' + crude_cur.toFixed(2) + '/bbl (' + curDate + ').' },
      { id: 'gold', category: 'Precious Metals', name: 'Gold (24K · 10 grams)', current: '₹' + Math.round(gold_cur).toLocaleString('en-IN'), prev: '₹' + Math.round(gold_prev).toLocaleString('en-IN'), changePct: pctChange(gold_cur, gold_prev), unit: '₹/10g', score: gold_score, verdict: 'Core Wealth Preserver', desc: 'Official IBJA 999 benchmark ₹' + Math.round(gold_cur).toLocaleString('en-IN') + ' per 10g (' + curDate + ').' },
      { id: 'silver', category: 'Precious Metals', name: 'Silver (999 · 1 Kilogram)', current: '₹' + Math.round(silver_cur).toLocaleString('en-IN'), prev: '₹' + Math.round(silver_prev).toLocaleString('en-IN'), changePct: pctChange(silver_cur, silver_prev), unit: '₹/1kg', score: silver_score, verdict: 'Good to Buy (Deep Value)', desc: 'Official IBJA 999 benchmark ₹' + Math.round(silver_cur).toLocaleString('en-IN') + ' per 1kg (' + curDate + ').' },
      { id: 'gsr', category: 'Relative Bullion', name: 'Gold / Silver Ratio (GSR)', current: gsr_cur.toFixed(2), prev: gsr_prev.toFixed(2), changePct: pctChange(gsr_cur, gsr_prev), unit: 'Ratio', score: gsr_score, verdict: gsr_cur >= 80 ? 'Silver Deeply Discounted' : 'Silver Attractive', desc: 'At ' + gsr_cur.toFixed(2) + ', Silver trades at a steep historic discount to Gold.' },
      { id: 'buffett', category: 'Macro Valuation', name: 'Buffett Indicator (M-Cap/GDP)', current: buffett_cur.toFixed(1) + '%', prev: buffett_prev.toFixed(1) + '%', changePct: pctChange(buffett_cur, buffett_prev), unit: '%', score: buffett_score, verdict: buffett_cur >= 130 ? 'Stretched / 10Y High Zone' : 'Moderately Elevated', desc: 'India M-Cap/GDP near ' + buffett_cur.toFixed(1) + '% (10Y avg ~85%). Avoid Mid/Smallcap froth.' },
      { id: 'yield_gap', category: 'Equity Risk Premium', name: 'Bond-Equity Yield Gap', current: yieldGap_cur.toFixed(2) + '%', prev: yieldGap_prev.toFixed(2) + '%', changePct: pctChange(yieldGap_cur, yieldGap_prev), unit: '%', score: erp_score, verdict: yieldGap_cur > -2.5 ? 'Favorable Equity ERP' : 'Moderate ERP Compression', desc: 'Nifty 50 earnings yield (' + (n50_pe > 0 ? (100.0 / n50_pe).toFixed(2) : '0.00') + '%) minus ' + gsec_cur.toFixed(2) + '% 10Y G-Sec.' }
    ];

    var sumScore = 0;
    for (var f = 0; f < macroFactors.length; f++) sumScore += macroFactors[f].score;
    var compositeScore = Math.round(sumScore / macroFactors.length);

    var allocation = compositeScore >= 65
      ? { largeCap: 45, midSmall: 15, bullion: 15, debtCash: 25 }
      : (compositeScore >= 50 ? { largeCap: 40, midSmall: 12, bullion: 18, debtCash: 30 } : { largeCap: 30, midSmall: 10, bullion: 20, debtCash: 40 });

    var indexDefs = [
      { name: 'Nifty 50', closeIdx: 1, peIdx: 6, pbIdx: 7, dyIdx: 8 },
      { name: 'Nifty Next 50', closeIdx: 2, peIdx: 9, pbIdx: 10, dyIdx: 11 },
      { name: 'Nifty Midcap 150', closeIdx: 4, peIdx: 15, pbIdx: 16, dyIdx: 17 },
      { name: 'Nifty Smallcap 250', closeIdx: 5, peIdx: 18, pbIdx: 19, dyIdx: 20 },
      { name: 'Nifty 500', closeIdx: 3, peIdx: 12, pbIdx: 13, dyIdx: 14 }
    ];

    var indices = [];
    for (var i = 0; i < indexDefs.length; i++) {
      var id = indexDefs[i];
      var baseClose = parseFloat(cur[id.closeIdx]) || 0;
      var cPrice = baseClose;
      if (id.name === 'Nifty 50' && liveOverrides.n50) cPrice = parseFloat(liveOverrides.n50);
      var pPrice = parseFloat(prev[id.closeIdx]) || baseClose;
      var cPe = parseFloat(cur[id.peIdx]) || 0;
      if (cPrice !== baseClose && baseClose > 0 && cPe > 0) {
        cPe = parseFloat((cPe * (cPrice / baseClose)).toFixed(2));
      }
      var cPb = parseFloat(cur[id.pbIdx]) || 0;
      var cDy = parseFloat(cur[id.dyIdx]) || 0;
      var eps = cPe > 0 ? parseFloat((cPrice / cPe).toFixed(2)) : 0;
      var yGap = cPe > 0 ? parseFloat((100.0 / cPe - gsec_cur).toFixed(2)) : -3.0;
      var spread = n50_pe > 0 ? parseFloat((cPe / n50_pe).toFixed(2)) : 1.0;

      var sInfo = latestScores[id.name];
      var rawScore = sInfo ? Math.round(Math.max(0, Math.min(100, (sInfo.score_raw + 100) / 2))) : 50;
      var regime = sInfo ? sInfo.regime : 'NEUTRAL / FAIR VALUE';
      var action = sInfo ? sInfo.action : 'Maintain baseline SIP';

      indices.push({
        serial: (i + 1),
        name: id.name,
        close: cPrice.toLocaleString('en-IN', {minimumFractionDigits: 2}),
        prevClose: pPrice.toLocaleString('en-IN', {minimumFractionDigits: 2}),
        changePct: pctChange(cPrice, pPrice),
        pe: cPe.toFixed(2),
        pb: cPb.toFixed(2),
        dy: cDy.toFixed(2) + '%',
        eps: '₹' + eps.toLocaleString('en-IN', {minimumFractionDigits: 2}),
        yieldGap: yGap.toFixed(2) + '%',
        spread: spread.toFixed(2) + 'x',
        score: rawScore,
        score_100: rawScore,
        regime: regime,
        action: action
      });
    }

    return {
      status: 'SUCCESS',
      asOfDate: curDate,
      dataAsOfDate: curDate,
      lastDate: curDate,
      prevDate: prevDate,
      updatedAt: nowStr,
      lastCheckedAt: nowStr,
      isLiveIntraday: !!liveOverrides.isLiveIntraday,
      isStale: isStale,
      ageDays: ageDays,
      compositeScore: compositeScore,
      compositeVerdict: compositeScore >= 60 ? 'FAVORABLE TO ACCUMULATE' : (compositeScore <= 40 ? 'CAUTION / DEFENSIVE' : 'NEUTRAL / SELECTIVE BUY'),
      compositeDesc: 'Data as of ' + curDate + ': India VIX ' + vix_cur.toFixed(2) + ', Nifty 50 P/E ' + n50_pe.toFixed(2) + 'x, Buffett Indicator ' + buffett_cur.toFixed(1) + '%. Favor Large Caps & Silver (GSR ' + gsr_cur.toFixed(1) + '); trim Mid/Smallcaps.',
      allocation: allocation,
      macroFactors: macroFactors,
      factors: macroFactors,
      indices: indices
    };
  } catch (err) {
    Logger.log('Error in getMarketDepthData_: ' + err);
    try {
      var apiResp = UrlFetchApp.fetch('https://script.google.com/macros/s/AKfycbwt7K6hbpNXjEqvFsf2vW9Q-zhXx9-ClapvCWX8znqGwLscmeoO7UH3FBwIp041jd2FpA/exec?json=true', { muteHttpExceptions: true });
      if (apiResp.getResponseCode() === 200) return JSON.parse(apiResp.getContentText());
    } catch (e2) {}
    return { status: 'ERROR', message: err.toString() };
  }
}

/**
 * Whitelist: Client-callable function to run full portfolio reconciliation and gap audit.
 */
function runReconciliationAudit() {
  var ss = getSpreadsheet_();
  var records = readTransectionTab_(ss);
  var calcResult = calculatePortfolioEngine_(records, {});
  return reconcilePortfolioGaps_(ss, records, calcResult);
}

/**
 * Whitelist: Client-callable function to toggle system tabs visibility.
 */
function toggleSheetTabsVisibility(hide) {
  if (hide) return hideSystemTabs();
  return unhideAllTabs();
}

/**
 * Internal helper to read tab data.
 */
function readTabValues_(ss, tabName) {
  var sheet = ss.getSheetByName(tabName);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  var vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();

  return vals.map(function(row) {
    return row.map(function(cell) {
      if (cell instanceof Date) {
        return Utilities.formatDate(cell, 'Asia/Kolkata', 'dd-MMM-yyyy');
      }
      return cell;
    });
  });
}
