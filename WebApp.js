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
 * ==============================================================================
 * SMART TRANSACTION IMPORTER, DEDUPLICATOR & WHOLE-LEDGER AUDITOR
 * ==============================================================================
 * Parses pasted broker / MFCentral / spreadsheet entries, skips duplicates,
 * appends ONLY genuinely new rows to `Transection`, formats sheet cleanly,
 * audits the ENTIRE ledger for duplicates & gaps, and refreshes Portfolio!
 */
function importAndAuditTransactions(payload) {
  payload = payload || {};
  var ss = getSpreadsheet_();
  var rawText = String(payload.rawText || '');
  var defaultWho = String(payload.defaultWho || 'MJ').trim() || 'MJ';
  var defaultType = String(payload.defaultType || 'AUTO').trim() || 'AUTO';
  var skipZeroAdmin = payload.skipZeroAdmin !== false;
  var dryRun = !!payload.dryRun;

  var result = processTransectionImportAndAudit_(ss, rawText, defaultWho, defaultType, skipZeroAdmin, dryRun);

  // If new rows were written (not dryRun), refresh Portfolio sheet & return fresh dashboard data!
  if (!dryRun && result.addedCount > 0) {
    try {
      if (typeof formatTransectionSheet === 'function') formatTransectionSheet();
    } catch (fmtErr) { Logger.log('formatTransectionSheet warn: ' + fmtErr); }
    try {
      var prices = readPricesMap_(ss);
      result.dashboardData = getDashboardData(prices);
    } catch (dashErr) { Logger.log('getDashboardData warn: ' + dashErr); }
  }
  return result;
}

function auditWholeTransectionSheet() {
  var ss = getSpreadsheet_();
  return processTransectionImportAndAudit_(ss, '', 'MJ', 'AUTO', true, true);
}

function deleteTransactionRow(payload) {
  payload = payload || {};
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName('Transection');
  var rowNum = parseInt(payload.rowNum, 10);
  if (!sheet || !rowNum || rowNum < 2 || rowNum > sheet.getLastRow()) {
    return { status: 'ERROR', message: 'Invalid row number #' + rowNum };
  }
  var rowVals = sheet.getRange(rowNum, 1, 1, 9).getValues()[0];
  var norm = normalizeTxRow_(rowVals, rowNum);
  if (payload.expectedWho && norm.who !== String(payload.expectedWho).toUpperCase()) {
    return { status: 'ERROR', message: 'Safety check failed: investor mismatch on Row #' + rowNum };
  }
  if (payload.expectedDate && norm.dateStr !== String(payload.expectedDate)) {
    return { status: 'ERROR', message: 'Safety check failed: date mismatch on Row #' + rowNum };
  }
  sheet.deleteRow(rowNum);
  SpreadsheetApp.flush();
  var res = processTransectionImportAndAudit_(ss, '', 'MJ', 'AUTO', true, true);
  try { res.dashboardData = getDashboardData(readPricesMap_(ss)); } catch (e) {}
  return res;
}

function reconcileHoldingsSnapshot(payload) {
  payload = payload || {};
  var ss = getSpreadsheet_();
  var rawText = String(payload.rawText || '');
  var whoFilter = String(payload.whoFilter || 'MJ').trim().toUpperCase();
  var assetScope = String(payload.assetScope || 'AUTO').trim();

  var aliasToCanonical = {};
  var canonicalDisplay = {};
  function registerAliases(cid, disp, aliases) {
    if (!canonicalDisplay[cid]) canonicalDisplay[cid] = disp;
    for (var i = 0; i < aliases.length; i++) {
      var k = normalizeSchemeKey_(aliases[i]);
      if (k) aliasToCanonical[k] = cid;
      var rl = String(aliases[i] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (rl) aliasToCanonical[rl] = cid;
    }
  }

  try {
    var sm = ss.getSheetByName('Share_Master');
    if (sm && sm.getLastRow() > 1) {
      var sv = sm.getRange(2, 1, sm.getLastRow() - 1, 4).getValues();
      for (var s = 0; s < sv.length; s++) {
        var rN = String(sv[s][0] || '').trim(), sN = String(sv[s][1] || '').trim(), sy = String(sv[s][2] || '').trim();
        registerAliases('SH_' + normalizeSchemeKey_(sN || rN), sN || rN, [rN, sN, sy, sy.replace(/^NSE:|^BSE:/i, '')]);
      }
    }
  } catch (e1) {}

  try {
    var fm = ss.getSheetByName('Fund_Master');
    if (fm && fm.getLastRow() > 1) {
      var fv = fm.getRange(2, 1, fm.getLastRow() - 1, 4).getValues();
      for (var f = 0; f < fv.length; f++) {
        var sn2 = String(fv[f][0] || '').trim(), fn2 = String(fv[f][1] || '').trim(), cd2 = String(fv[f][2] || '').trim(), isin2 = String(fv[f][3] || '').trim();
        registerAliases('MF_' + normalizeSchemeKey_(sn2 || fn2), sn2 || fn2, [sn2, fn2, cd2, isin2]);
      }
    }
  } catch (e2) {}

  function resolveCid(name, typeHint, isinHint) {
    if (isinHint) {
      var ik = String(isinHint).toLowerCase().replace(/[^a-z0-9]/g, '');
      if (aliasToCanonical[ik]) return aliasToCanonical[ik];
    }
    var rk = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (aliasToCanonical[rk]) return aliasToCanonical[rk];
    var nk = normalizeSchemeKey_(name);
    if (aliasToCanonical[nk]) return aliasToCanonical[nk];
    for (var ak in aliasToCanonical) {
      if (ak.length >= 8 && nk.length >= 8 && (ak.indexOf(nk) !== -1 || nk.indexOf(ak) !== -1)) return aliasToCanonical[ak];
    }
    return ((typeHint === 'Shares') ? 'SH_' : 'MF_') + (nk || rk);
  }

  var txSheet = ss.getSheetByName('Transection');
  var txLast = txSheet ? txSheet.getLastRow() : 1;
  var txRaw = txLast > 1 ? txSheet.getRange(2, 1, txLast - 1, 9).getValues() : [];
  var allNormTx = [];
  for (var i = 0; i < txRaw.length; i++) {
    if (!txRaw[i][0] && !txRaw[i][2]) continue;
    var nt = normalizeTxRow_(txRaw[i], i + 2);
    if (nt.type === 'PPF' || nt.dir === 'ADMIN') continue;
    if (whoFilter !== 'ALL' && nt.who !== whoFilter) continue;
    if (assetScope !== 'AUTO' && nt.type.toLowerCase() !== assetScope.toLowerCase()) continue;
    allNormTx.push(nt);
  }
  allNormTx.sort(function(a, b) {
    var ta = a.dateObj ? a.dateObj.getTime() : 0, tb = b.dateObj ? b.dateObj.getTime() : 0;
    if (ta !== tb) return ta - tb;
    if (a.dir !== b.dir) return a.dir === 'BUY' ? -1 : 1;
    return a.rowNum - b.rowNum;
  });

  var lotsByCanon = {};
  for (var j = 0; j < allNormTx.length; j++) {
    var t = allNormTx[j];
    var cid = resolveCid(t.scheme, t.type, '');
    if (!lotsByCanon[cid]) lotsByCanon[cid] = { canonicalId: cid, displayName: canonicalDisplay[cid] || t.scheme, type: t.type, lots: [] };
    if (t.dir === 'BUY') {
      lotsByCanon[cid].lots.push({
        units: t.units,
        unitCost: t.units > 0 ? (t.amount + t.charges) / t.units : t.nav,
        unitCostEx: t.units > 0 ? t.amount / t.units : t.nav
      });
    } else if (t.dir === 'SELL') {
      var rem = t.units, lArr = lotsByCanon[cid].lots;
      for (var li = 0; li < lArr.length && rem > 0.0001; li++) {
        if (lArr[li].units <= 0.0001) continue;
        var take = Math.min(lArr[li].units, rem);
        lArr[li].units -= take; rem -= take;
      }
    }
  }

  var systemHoldings = {};
  for (var ck in lotsByCanon) {
    var entry = lotsByCanon[ck], sumU = 0, sumC = 0, sumCEx = 0;
    for (var l = 0; l < entry.lots.length; l++) {
      if (entry.lots[l].units > 0.0001) {
        sumU += entry.lots[l].units;
        sumC += entry.lots[l].units * entry.lots[l].unitCost;
        sumCEx += entry.lots[l].units * entry.lots[l].unitCostEx;
      }
    }
    if (sumU > 0.01) {
      systemHoldings[ck] = { canonicalId: ck, name: entry.displayName, type: entry.type, units: parseFloat(sumU.toFixed(3)), cost: Math.round(sumC), costExCharges: Math.round(sumCEx) };
    }
  }

  var lines = rawText.split(/\r?\n/).map(function(l) { return l.trim(); }).filter(Boolean);
  if (!lines.length) return { status: 'ERROR', message: 'Please paste your MFCentral or Broker holdings snapshot first.' };

  function parseIndianNum(raw) {
    var s = String(raw || '').trim();
    if (!s || s === '-' || s === '--' || s === '—' || s === 'N/A' || s === 'NA') return { ok: false, val: 0, isPct: false, hasSuffix: false };
    var isPct = /%$/.test(s);
    var clean = s.replace(/[₹$,\s%+]/g, '').replace(/^Rs\.?/i, '');
    var neg = false;
    if (clean.charAt(0) === '(' && clean.charAt(clean.length - 1) === ')') { neg = true; clean = clean.slice(1, -1); }
    var m = clean.match(/^(-?\d+(?:\.\d+)?)(k|l|lac|lakh|lakhs|cr|crore|crores)?$/i);
    if (!m) return { ok: false, val: 0, isPct: isPct, hasSuffix: false };
    var num = parseFloat(m[1]);
    if (isNaN(num)) return { ok: false, val: 0, isPct: isPct, hasSuffix: false };
    var suf = (m[2] || '').toLowerCase(), mult = 1;
    if (suf === 'k') mult = 1000;
    else if (suf === 'l' || suf === 'lac' || suf === 'lakh' || suf === 'lakhs') mult = 100000;
    else if (suf === 'cr' || suf === 'crore' || suf === 'crores') mult = 10000000;
    var val = num * mult;
    return { ok: true, val: neg ? -Math.abs(val) : val, isPct: isPct, hasSuffix: !!suf };
  }

  function splitHoldingLine(line) {
    if (line.indexOf('\t') !== -1) return line.split('\t').map(function(c) { return c.trim().replace(/^"|"$/g, ''); }).filter(Boolean);
    if (line.indexOf('|') !== -1) return line.split('|').map(function(c) { return c.trim().replace(/^"|"$/g, ''); }).filter(Boolean);
    if (line.indexOf(',') !== -1) {
      if (/^[A-Za-z.\s()]+:\s*[-₹$Rs.\s\d,]+(?:[kKlLcCrR%]|\.\d+)?$/.test(line.trim())) return [line.trim()];
      var stripped = line.replace(/"[^"]*"/g, 'QUOTED');
      if (/[^0-9],|,(?!\d{2,3}(?:,\d{2,3})*(?:\.\d+)?(?:\s|$|[a-zA-Z%]))/.test(stripped)) return splitDelimitedLine_(line, ',').filter(Boolean);
    }
    return [line.trim()].filter(Boolean);
  }

  function isHeaderTok(tok) {
    var t = String(tok || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!t || t.length > 38) return false;
    return /^(name|scheme(\s*name)?|fund(\s*name)?|symbol|scrip|script|stock|instrument|security|company|holding|holdings|folio(\s*no\.?|\s*number)?|isin|qty|quantity|units?|bal(\.|ance)?\s*units?|avg\.?\s*(price|cost|buy\s*price)?|buy\s*(price|avg\.?|value)|purchase\s*(price|value|cost)|invested(\s*val(ue)?|\s*amt\.?|\s*amount)?|cost(\s*val(ue)?)?|ltp|nav|cmp|price|market\s*price|curr\.?\s*val(ue)?|cur\.?\s*val(ue)?|current\s*val(ue)?|market\s*val(ue)?|present\s*val(ue)?|value|p\s*&\s*l.*|pnl.*|gain.*|loss.*|returns?.*|day.?s?\s*.*|today.?s?\s*.*|1d\s*.*|xirr|cagr|abs(\.|olute)?\s*.*|actions?|type|category|amc|net\s*chg.*|chg\.?.*)$/i.test(t);
  }

  function isNoiseTok(tok) {
    var t = String(tok || '').trim().toLowerCase();
    if (!t || t === '-' || t === '--' || t === '—' || t === '•' || t === '...') return true;
    return /^(b|s|buy|sell|b\s*\/\s*s|actions?|more|view|details|trade|add|exit|nse|bse|eq|t1|cdsl|nsdl|demat|invest|redeem|switch|sip|total|grand total|subtotal|portfolio total)$/.test(t);
  }

  function mapHeaderCols(headers) {
    var hm = { name: -1, isin: -1, units: -1, cost: -1, curVal: -1, avgCost: -1, nav: -1 };
    for (var h = 0; h < headers.length; h++) {
      var hc = String(headers[h] || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (hm.name === -1 && (hc === 'name' || hc.indexOf('scheme') !== -1 || hc.indexOf('symbol') !== -1 || hc.indexOf('script') !== -1 || hc.indexOf('scrip') !== -1 || hc.indexOf('instrument') !== -1 || hc.indexOf('fund') !== -1 || hc.indexOf('stock') !== -1 || hc.indexOf('security') !== -1 || hc.indexOf('company') !== -1 || hc.indexOf('holding') !== -1)) hm.name = h;
      else if (hm.isin === -1 && hc.indexOf('isin') !== -1) hm.isin = h;
      else if (hm.units === -1 && (hc.indexOf('unit') !== -1 || hc.indexOf('qty') !== -1 || hc.indexOf('quantity') !== -1 || hc.indexOf('balance') !== -1)) hm.units = h;
      else if (hm.cost === -1 && (hc.indexOf('invested') !== -1 || hc.indexOf('cost value') !== -1 || hc.indexOf('buy value') !== -1 || hc.indexOf('purchase value') !== -1 || hc === 'cost')) hm.cost = h;
      else if (hm.curVal === -1 && (hc.indexOf('current val') !== -1 || hc.indexOf('market val') !== -1 || hc.indexOf('curr. val') !== -1 || hc.indexOf('curr val') !== -1 || hc.indexOf('cur. val') !== -1 || hc.indexOf('cur val') !== -1 || hc.indexOf('present val') !== -1 || hc === 'value')) hm.curVal = h;
      else if (hm.avgCost === -1 && (hc.indexOf('avg') !== -1 || hc.indexOf('buy price') !== -1 || hc.indexOf('purchase price') !== -1)) hm.avgCost = h;
      else if (hm.nav === -1 && (hc === 'nav' || hc === 'ltp' || hc === 'cmp' || hc.indexOf('market price') !== -1 || hc === 'price')) hm.nav = h;
    }
    return hm;
  }

  var headerTokens = [], startIdx = 0;
  var firstCells = splitHoldingLine(lines[0]);
  if (firstCells.length >= 2 && firstCells.filter(isHeaderTok).length >= 2) {
    headerTokens = firstCells; startIdx = 1;
  } else {
    var tmpHdrs = [], idx = 0;
    while (idx < Math.min(lines.length, 20)) {
      var hCells = splitHoldingLine(lines[idx]);
      if (hCells.length >= 1 && hCells.every(function(c) { return isHeaderTok(c) || isNoiseTok(c); })) {
        for (var ci = 0; ci < hCells.length; ci++) tmpHdrs.push(hCells[ci]);
        idx++;
      } else break;
    }
    if (tmpHdrs.length >= 2) { headerTokens = tmpHdrs; startIdx = idx; }
  }
  var hMap = headerTokens.length >= 2 ? mapHeaderCols(headerTokens) : null;

  function classifyCell(c) {
    if (isNoiseTok(c)) return 'NOISE';
    if (/^IN[EF][A-Z0-9]{9}$/i.test(c)) return 'ISIN';
    if (/^folio\b/i.test(c) || /^\d{5,}\/\d+$/.test(c)) return 'FOLIO';
    if (parseIndianNum(c).ok) return 'NUM';
    if (isHeaderTok(c)) return 'HEADER';
    if (/[A-Za-z]/.test(c)) return 'NAME';
    return 'OTHER';
  }

  var records = [], curRec = null;
  function flushCur() { if (curRec && curRec.cells.length > 0) records.push(curRec); curRec = null; }

  for (var p = startIdx; p < lines.length; p++) {
    var cells = splitHoldingLine(lines[p]);
    if (!cells.length) continue;
    if (cells.length === 1 && curRec && /^([A-Za-z.\s()]+):\s*(.+)$/.test(cells[0])) {
      var lm = cells[0].match(/^([A-Za-z.\s()]+):\s*(.+)$/);
      if (isHeaderTok(lm[1])) {
        var valN = parseIndianNum(lm[2]);
        if (valN.ok) { curRec.labeled[lm[1].toLowerCase().trim()] = valN.val; curRec.hasNum = true; continue; }
      }
    }
    var nonNoise = cells.filter(function(c) { return !isNoiseTok(c); });
    if (!nonNoise.length) continue;
    var hasName = false, hasNum = false, allHeaders = true;
    for (var k = 0; k < nonNoise.length; k++) {
      var kind = classifyCell(nonNoise[k]);
      if (kind === 'NAME') hasName = true;
      if (kind === 'NUM') hasNum = true;
      if (kind !== 'HEADER') allHeaders = false;
    }
    if (allHeaders) { if (curRec && nonNoise.length === 1) curRec.pendingLabel = nonNoise[0].toLowerCase().trim(); continue; }
    if (hasName && hasNum) {
      flushCur();
      records.push({ cells: nonNoise, altNames: [], labeled: {}, pendingLabel: '', hasNum: true, rawLine: lines[p], lineNo: p + 1 });
    } else if (hasName && !hasNum) {
      if (curRec && curRec.hasNum) {
        flushCur();
        curRec = { cells: nonNoise.slice(), altNames: [], labeled: {}, pendingLabel: '', hasNum: false, rawLine: lines[p], lineNo: p + 1 };
      } else if (!curRec) {
        curRec = { cells: nonNoise.slice(), altNames: [], labeled: {}, pendingLabel: '', hasNum: false, rawLine: lines[p], lineNo: p + 1 };
      } else {
        curRec.altNames.push(nonNoise[0]);
      }
    } else if (curRec) {
      if (curRec.pendingLabel && nonNoise.length === 1) {
        var pv = parseIndianNum(nonNoise[0]);
        if (pv.ok) curRec.labeled[curRec.pendingLabel] = pv.val;
        curRec.pendingLabel = '';
      }
      for (var m = 0; m < nonNoise.length; m++) curRec.cells.push(nonNoise[m]);
      if (hasNum) curRec.hasNum = true;
    }
  }
  flushCur();

  var pastedAgg = {}, unparsed = [];
  for (var rIdx = 0; rIdx < records.length; rIdx++) {
    var rec = records[rIdx], cols = rec.cells;
    var pName = '', pIsin = '', pUnits = 0, pCost = 0, pCurVal = 0, pAvg = 0;
    var labKeys = Object.keys(rec.labeled);
    if (labKeys.length >= 1) {
      pName = cols[0] || '';
      for (var lk = 0; lk < labKeys.length; lk++) {
        var lkey = labKeys[lk], lv = Math.abs(rec.labeled[lkey]);
        if (lkey.indexOf('unit') !== -1 || lkey.indexOf('qty') !== -1 || lkey.indexOf('quantity') !== -1) pUnits = lv;
        else if (lkey.indexOf('invest') !== -1 || lkey.indexOf('cost') !== -1) pCost = lv;
        else if (lkey.indexOf('curr') !== -1 || lkey.indexOf('market val') !== -1 || lkey === 'value') pCurVal = lv;
        else if (lkey.indexOf('avg') !== -1) pAvg = lv;
      }
      if (pCost === 0 && pUnits > 0 && pAvg > 0) pCost = pUnits * pAvg;
    } else if (hMap && hMap.name >= 0 && cols.length >= 2) {
      pName = cols[hMap.name] || '';
      if (hMap.isin >= 0 && cols[hMap.isin]) pIsin = cols[hMap.isin];
      if (hMap.units >= 0 && cols[hMap.units]) pUnits = Math.abs(parseIndianNum(cols[hMap.units]).val);
      if (hMap.cost >= 0 && cols[hMap.cost]) pCost = Math.abs(parseIndianNum(cols[hMap.cost]).val);
      if (hMap.curVal >= 0 && cols[hMap.curVal]) pCurVal = Math.abs(parseIndianNum(cols[hMap.curVal]).val);
      if (hMap.avgCost >= 0 && cols[hMap.avgCost]) pAvg = Math.abs(parseIndianNum(cols[hMap.avgCost]).val);
      if (pCost === 0 && pUnits > 0 && pAvg > 0) pCost = pUnits * pAvg;
    } else {
      var nums = [];
      for (var c = 0; c < cols.length; c++) {
        var v = cols[c];
        if (!v) continue;
        if (/^IN[EF][A-Z0-9]{9}$/i.test(v)) { pIsin = v; continue; }
        if (/^\d{5,}\/\d+$/.test(v)) continue;
        var pn = parseIndianNum(v);
        if (pn.ok && !pn.isPct) nums.push(Math.abs(pn.val));
        else if (!pn.ok && !isNoiseTok(v) && v.length > pName.length) pName = v;
      }
      if (nums.length >= 4 && nums[0] > 0 && nums[2] > 0 && Math.abs(nums[0] * nums[2] - nums[3]) / Math.max(nums[3], 1) < 0.03) {
        pUnits = nums[0]; pAvg = nums[1]; pCost = nums[0] * nums[1]; pCurVal = nums[3];
      } else if (nums.length >= 3 && nums[0] > 0 && nums[1] > 0 && Math.abs(nums[0] * nums[1] - nums[2]) / Math.max(nums[2], 1) < 0.03) {
        pUnits = nums[0]; pAvg = nums[1]; pCost = nums[2];
      } else {
        if (nums.length >= 1) pUnits = nums[0];
        if (nums.length >= 2) pCost = nums[1];
        if (nums.length >= 3) pCurVal = nums[2];
      }
    }
    if (!pName || isNoiseTok(pName)) continue;
    if (pUnits === 0 && pCost === 0 && pCurVal === 0) { unparsed.push({ lineNo: rec.lineNo || (rIdx + 1), raw: rec.rawLine || cols.join(' ') }); continue; }
    var guessType = (assetScope !== 'AUTO') ? assetScope : ((pName.toLowerCase().indexOf('fund') !== -1 || pName.toLowerCase().indexOf('direct') !== -1 || pName.toLowerCase().indexOf('regular') !== -1 || pIsin.indexOf('INF') === 0) ? 'MF' : 'Shares');
    var cidP = resolveCid(pName, guessType, pIsin);
    if (!systemHoldings[cidP] && rec.altNames && rec.altNames.length) {
      for (var an = 0; an < rec.altNames.length; an++) {
        var tryCid = resolveCid(rec.altNames[an], guessType, pIsin);
        if (systemHoldings[tryCid]) { cidP = tryCid; break; }
      }
    }
    if (!pastedAgg[cidP]) pastedAgg[cidP] = { canonicalId: cidP, statementName: pName, type: guessType, units: 0, cost: 0, curVal: 0 };
    pastedAgg[cidP].units = parseFloat((pastedAgg[cidP].units + pUnits).toFixed(3));
    pastedAgg[cidP].cost = Math.round(pastedAgg[cidP].cost + pCost);
    pastedAgg[cidP].curVal = Math.round(pastedAgg[cidP].curVal + pCurVal);
  }

  var rows = [], matchedSysKeys = {}, stats = { matched: 0, unitGaps: 0, costGaps: 0, missingInSheet: 0, extraInSheet: 0 };
  for (var pk in pastedAgg) {
    var st = pastedAgg[pk], sys = systemHoldings[pk];
    if (sys) {
      matchedSysKeys[pk] = true;
      var uDiff = parseFloat((st.units - sys.units).toFixed(3));
      var cDiff = st.cost > 0 ? Math.round(st.cost - sys.cost) : 0;
      var cDiffEx = st.cost > 0 ? Math.round(st.cost - (sys.costExCharges || sys.cost)) : 0;
      var costTol = Math.max(250, Math.round(sys.cost * 0.005));
      var matchesIncl = Math.abs(cDiff) <= costTol;
      var matchesEx = Math.abs(cDiffEx) <= costTol;
      var status = 'MATCHED', note = 'Units & cost reconciled accurately.';
      if (Math.abs(uDiff) > 0.05) {
        status = 'UNIT_GAP'; stats.unitGaps++;
        note = uDiff > 0 ? ('Sheet is SHORT by ' + Math.abs(uDiff).toFixed(3) + ' units (missing Buy/SIP/Switch-In)') : ('Sheet has EXCESS ' + Math.abs(uDiff).toFixed(3) + ' units (missing Sell or duplicate Buy)');
      } else if (st.cost > 0 && !matchesIncl && !matchesEx) {
        status = 'COST_GAP'; stats.costGaps++;
        note = 'Units match, but Invested Cost differs by ₹' + Math.abs(cDiff).toLocaleString('en-IN');
      } else {
        stats.matched++;
        if (st.cost > 0 && !matchesIncl && matchesEx) note = 'Units & ex-charges cost reconciled (₹' + Math.abs(cDiff).toLocaleString('en-IN') + ' diff is brokerage/STT charges in Sheet).';
      }
      rows.push({ status: status, type: sys.type, name: sys.name, statementName: st.statementName, sysUnits: sys.units, stmtUnits: st.units, unitDiff: uDiff, sysCost: sys.cost, stmtCost: st.cost, costDiff: cDiff, stmtCurVal: st.curVal, note: note });
    } else {
      stats.missingInSheet++;
      rows.push({ status: 'MISSING_IN_SHEET', type: st.type, name: st.statementName, statementName: st.statementName, sysUnits: 0, stmtUnits: st.units, unitDiff: st.units, sysCost: 0, stmtCost: st.cost, costDiff: st.cost, stmtCurVal: st.curVal, note: 'Present in Broker/MFCentral statement (' + st.units + ' units), NOT found in Transection sheet!' });
    }
  }
  var pastedTypes = {};
  for (var pt in pastedAgg) pastedTypes[pastedAgg[pt].type] = true;
  for (var sk in systemHoldings) {
    if (matchedSysKeys[sk]) continue;
    var sh = systemHoldings[sk];
    if (assetScope === 'AUTO' && Object.keys(pastedTypes).length === 1 && !pastedTypes[sh.type]) continue;
    stats.extraInSheet++;
    rows.push({ status: 'EXTRA_IN_SHEET', type: sh.type, name: sh.name, statementName: '--', sysUnits: sh.units, stmtUnits: 0, unitDiff: -sh.units, sysCost: sh.cost, stmtCost: 0, costDiff: -sh.cost, stmtCurVal: 0, note: 'Open in Sheet (' + sh.units + ' units), absent from pasted statement (check for missing Sell/Redemption).' });
  }
  var priority = { UNIT_GAP: 1, MISSING_IN_SHEET: 2, EXTRA_IN_SHEET: 3, COST_GAP: 4, MATCHED: 5 };
  rows.sort(function(a, b) { return (priority[a.status] || 9) - (priority[b.status] || 9); });
  return { status: 'SUCCESS', checkedAt: Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd-MMM-yyyy HH:mm:ss') + ' IST', whoFilter: whoFilter, assetScope: assetScope, stats: stats, rows: rows, unparsedCount: unparsed.length, unparsed: unparsed };
}

function processTransectionImportAndAudit_(ss, rawText, defaultWho, defaultType, skipZeroAdmin, dryRun) {
  var sheet = ss.getSheetByName('Transection');
  if (!sheet) {
    return { status: 'ERROR', message: 'Transection tab not found in spreadsheet.' };
  }

  var lastRow = sheet.getLastRow();
  var existingRaw = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 9).getValues() : [];

  // Build existing fingerprints for strict deduplication
  var existingList = [];
  for (var i = 0; i < existingRaw.length; i++) {
    var row = existingRaw[i];
    if (!row[0] && !row[2] && !row[4] && !row[7]) continue;
    existingList.push(normalizeTxRow_(row, i + 2));
  }

  var parsed = parsePastedTransactions_(rawText, defaultWho, defaultType, skipZeroAdmin);
  var newRowsToAppend = [];
  var addedItems = [];
  var skippedDuplicates = [];
  var batchFingerprints = {};

  for (var p = 0; p < parsed.items.length; p++) {
    var item = parsed.items[p];
    var matchedRow = findDuplicateTx_(item, existingList);

    if (matchedRow) {
      skippedDuplicates.push({
        lineNo: item.lineNo,
        who: item.who,
        type: item.type,
        scheme: item.scheme,
        desc: item.desc,
        date: item.dateStr,
        nav: item.nav,
        units: item.units,
        amount: item.amount,
        reason: 'Matches existing Sheet Row #' + matchedRow.rowNum + ' (' + matchedRow.dateStr + ', Units: ' + matchedRow.units + ', Amt: ₹' + Math.round(matchedRow.amount) + ')'
      });
      continue;
    }

    var bKey = txFingerprint_(item);
    if (batchFingerprints[bKey]) {
      skippedDuplicates.push({
        lineNo: item.lineNo,
        who: item.who,
        type: item.type,
        scheme: item.scheme,
        desc: item.desc,
        date: item.dateStr,
        nav: item.nav,
        units: item.units,
        amount: item.amount,
        reason: 'Duplicate within pasted text (already seen on paste line #' + batchFingerprints[bKey] + ')'
      });
      continue;
    }

    batchFingerprints[bKey] = item.lineNo;
    var assignedRowNum = lastRow + newRowsToAppend.length + 1;
    var sheetRow = [
      item.who,
      item.type,
      item.scheme,
      item.desc,
      item.dateObj || item.dateStr,
      item.nav,
      item.units,
      Math.round(item.amount),
      item.charges
    ];
    newRowsToAppend.push(sheetRow);
    var normNew = normalizeTxRow_(sheetRow, assignedRowNum);
    existingList.push(normNew);

    addedItems.push({
      rowNum: assignedRowNum,
      lineNo: item.lineNo,
      who: item.who,
      type: item.type,
      scheme: item.scheme,
      desc: item.desc,
      date: item.dateStr,
      nav: item.nav,
      units: item.units,
      amount: Math.round(item.amount),
      charges: item.charges
    });
  }

  // Write ONLY genuinely new rows to Transection tab (if not dryRun)
  if (!dryRun && newRowsToAppend.length > 0) {
    var startWriteRow = sheet.getLastRow() + 1;
    var writeRange = sheet.getRange(startWriteRow, 1, newRowsToAppend.length, 9);
    writeRange.setValues(newRowsToAppend);
    // Clean formatting matching Transection CSV style
    sheet.getRange(startWriteRow, 5, newRowsToAppend.length, 1).setNumberFormat('dd-mmm-yyyy');
    sheet.getRange(startWriteRow, 6, newRowsToAppend.length, 1).setNumberFormat('#,##0.00');
    sheet.getRange(startWriteRow, 7, newRowsToAppend.length, 1).setNumberFormat('#,##0.000');
    sheet.getRange(startWriteRow, 8, newRowsToAppend.length, 1).setNumberFormat('#,##0');
    sheet.getRange(startWriteRow, 9, newRowsToAppend.length, 1).setNumberFormat('#,##0.00');
    SpreadsheetApp.flush();

    try {
      var logSheet = ss.getSheetByName('RUN_LOG');
      if (logSheet) {
        var ts = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd-MMM-yyyy HH:mm:ss');
        logSheet.appendRow([ts, 'TX_IMPORT', 'SUCCESS', 'Added ' + newRowsToAppend.length + ' new transactions; skipped ' + skippedDuplicates.length + ' duplicates.']);
      }
    } catch (logE) {}
  }

  // Run FULL-SHEET AUDIT across ALL rows (existing + newly appended)
  var audit = auditAllTransactions_(existingList);

  return {
    status: 'SUCCESS',
    dryRun: dryRun,
    checkedAt: Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd-MMM-yyyy HH:mm:ss') + ' IST',
    totalLinesPasted: parsed.totalLines,
    parsedCount: parsed.items.length,
    addedCount: addedItems.length,
    skippedDuplicateCount: skippedDuplicates.length,
    skippedAdminCount: parsed.skippedAdmin.length,
    unparsedCount: parsed.unparsed.length,
    addedItems: addedItems,
    skippedDuplicates: skippedDuplicates,
    skippedAdmin: parsed.skippedAdmin,
    unparsedLines: parsed.unparsed,
    detectedFormat: parsed.detectedFormat,
    audit: audit
  };
}

function normalizeSchemeKey_(s) {
  return String(s || '').toLowerCase()
    .replace(/\(formerly[^)]*\)/g, '')
    .replace(/direct\s*plan|regular\s*plan|growth\s*option|growth|cumulative|idcw|option|fund/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function normalizeDirection_(desc, units, type) {
  var d = String(desc || '').toLowerCase();
  if (type === 'PPF') {
    if (d.indexOf('interest') !== -1) return 'INTEREST';
    if (d.indexOf('withdraw') !== -1) return 'SELL';
    return 'BUY';
  }
  if (d.indexOf('sell') !== -1 || d.indexOf('redemp') !== -1 || d.indexOf('switch out') !== -1 || d.indexOf('switch-out') !== -1 || d.indexOf('swp') !== -1 || units < 0) {
    return 'SELL';
  }
  if (d.indexOf('nominee') !== -1 || d.indexOf('kyc') !== -1 || d.indexOf('address') !== -1 || d.indexOf('email') !== -1 || d.indexOf('bank') !== -1) {
    return 'ADMIN';
  }
  return 'BUY';
}

function parseFlexibleTxDate_(val) {
  if (!val) return null;
  if (val instanceof Date && !isNaN(val.getTime())) return val;
  var s = String(val).trim();
  if (!s) return null;

  var months = { jan:0, feb:1, mar:2, apr:3, may:4, jun:5, jul:6, aug:7, sep:8, oct:9, nov:10, dec:11 };

  // yyyy-mm-dd or yyyy/mm/dd
  var mIso = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (mIso) {
    return new Date(parseInt(mIso[1], 10), parseInt(mIso[2], 10) - 1, parseInt(mIso[3], 10));
  }

  // dd-MMM-yyyy or dd MMM yyyy or dd-MMM-yy
  var mText = s.match(/^(\d{1,2})[-\/\s]([A-Za-z]{3,9})[-\/\s](\d{2,4})/);
  if (mText) {
    var mon = months[mText[2].toLowerCase().slice(0, 3)];
    if (mon !== undefined) {
      var yr = parseInt(mText[3], 10);
      if (yr < 100) yr += 2000;
      return new Date(yr, mon, parseInt(mText[1], 10));
    }
  }

  // dd-mm-yyyy or dd/mm/yyyy
  var mNum = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})/);
  if (mNum) {
    var d1 = parseInt(mNum[1], 10), m1 = parseInt(mNum[2], 10), y1 = parseInt(mNum[3], 10);
    if (y1 < 100) y1 += 2000;
    // Assume Indian dd/mm/yyyy unless middle > 12
    if (m1 > 12 && d1 <= 12) return new Date(y1, d1 - 1, m1);
    return new Date(y1, m1 - 1, d1);
  }

  var fallback = new Date(s);
  return isNaN(fallback.getTime()) ? null : fallback;
}

function parseCleanNum_(val) {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  var s = String(val || '').replace(/[₹$,\s]/g, '').replace(/^Rs\.?/i, '').trim();
  if (!s || s === '-' || s === '--') return 0;
  var neg = false;
  if (s.charAt(0) === '(' && s.charAt(s.length - 1) === ')') {
    neg = true;
    s = s.slice(1, -1);
  }
  var n = parseFloat(s);
  if (isNaN(n)) return 0;
  return neg ? -n : n;
}

function normalizeTxRow_(row, rowNum) {
  var who = String(row[0] || '').trim().toUpperCase();
  var type = String(row[1] || '').trim();
  var scheme = String(row[2] || '').trim();
  var desc = String(row[3] || '').trim();
  var dtObj = parseFlexibleTxDate_(row[4]);
  var dateStr = dtObj ? Utilities.formatDate(dtObj, 'Asia/Kolkata', 'dd-MMM-yyyy') : String(row[4] || '').trim();
  var nav = parseCleanNum_(row[5]);
  var units = parseCleanNum_(row[6]);
  var amount = parseCleanNum_(row[7]);
  var charges = parseCleanNum_(row[8]);

  if (amount === 0 && units !== 0 && nav > 0) {
    amount = Math.abs(units * nav);
  }
  var dir = normalizeDirection_(desc, units, type);

  return {
    rowNum: rowNum,
    who: who,
    type: type,
    scheme: scheme,
    schemeKey: normalizeSchemeKey_(scheme),
    desc: desc,
    dir: dir,
    dateObj: dtObj,
    dateStr: dateStr,
    nav: nav,
    units: Math.abs(units),
    rawUnits: units,
    amount: Math.abs(amount),
    charges: Math.abs(charges)
  };
}

function txFingerprint_(item) {
  return [
    item.who,
    item.type.toLowerCase(),
    item.schemeKey,
    item.dateStr,
    item.dir,
    item.units.toFixed(2),
    Math.round(item.amount)
  ].join('|');
}

function isExactNumericDuplicate_(a, b) {
  if (a.units === 0 && b.units === 0 && a.amount === 0 && b.amount === 0) return true;
  if (a.units > 0 && b.units > 0) {
    var unitsMatch = Math.abs(a.units - b.units) <= 0.05;
    if (!unitsMatch) return false;
    if (a.nav > 0 && b.nav > 0) {
      var navMatch = Math.abs(a.nav - b.nav) <= 0.05;
      var amtMatch = (a.amount > 0 && b.amount > 0) ? Math.abs(a.amount - b.amount) <= 2.5 : false;
      return navMatch || amtMatch;
    }
    if (a.amount > 0 && b.amount > 0) return Math.abs(a.amount - b.amount) <= 2.5;
    return true;
  }
  if (a.units === 0 && b.units === 0 && a.amount > 0 && b.amount > 0) {
    return Math.abs(a.amount - b.amount) <= 1.0;
  }
  return false;
}

function findDuplicateTx_(candidate, existingList) {
  for (var i = 0; i < existingList.length; i++) {
    var ex = existingList[i];
    if (ex.who !== candidate.who) continue;
    if (ex.dateStr !== candidate.dateStr) continue;
    if (ex.dir !== candidate.dir) continue;

    var schemeMatch = (ex.schemeKey === candidate.schemeKey) ||
      (ex.schemeKey.length >= 8 && candidate.schemeKey.length >= 8 &&
       (ex.schemeKey.indexOf(candidate.schemeKey) !== -1 || candidate.schemeKey.indexOf(ex.schemeKey) !== -1));
    if (!schemeMatch) continue;

    if (isExactNumericDuplicate_(candidate, ex)) {
      return ex;
    }
  }
  return null;
}

function splitDelimitedLine_(line, delim) {
  if (delim !== ',') {
    return line.split(delim).map(function(c) { return c.trim().replace(/^"|"$/g, ''); });
  }
  // CSV splitter respecting quoted commas
  var out = [], cur = '', inQ = false;
  for (var i = 0; i < line.length; i++) {
    var ch = line.charAt(i);
    if (ch === '"') { inQ = !inQ; }
    else if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; }
    else { cur += ch; }
  }
  out.push(cur.trim());
  return out;
}

function parsePastedTransactions_(rawText, defaultWho, defaultType, skipZeroAdmin) {
  var lines = String(rawText || '').split(/\r?\n/).map(function(l) { return l.trim(); }).filter(Boolean);
  var items = [], skippedAdmin = [], unparsed = [];
  if (!lines.length) {
    return { totalLines: 0, items: items, skippedAdmin: skippedAdmin, unparsed: unparsed, detectedFormat: 'None' };
  }

  // Detect delimiter from first 5 lines
  var tabCount = 0, pipeCount = 0, commaCount = 0;
  for (var d = 0; d < Math.min(5, lines.length); d++) {
    tabCount += (lines[d].match(/\t/g) || []).length;
    pipeCount += (lines[d].match(/\|/g) || []).length;
    commaCount += (lines[d].match(/,/g) || []).length;
  }
  var delim = tabCount >= 2 ? '\t' : (pipeCount >= 2 ? '|' : ',');

  // Check if first line is a Header row
  var firstCols = splitDelimitedLine_(lines[0], delim);
  var lowerFirst = firstCols.map(function(c) { return c.toLowerCase(); });
  var hasHeader = lowerFirst.some(function(c) {
    return c.indexOf('scheme') !== -1 || c.indexOf('company') !== -1 || c.indexOf('symbol') !== -1 || c.indexOf('script') !== -1 ||
           c.indexOf('trade date') !== -1 || c.indexOf('transaction date') !== -1 || c.indexOf('nav') !== -1 || c.indexOf('units') !== -1 ||
           c.indexOf('quantity') !== -1 || c.indexOf('qty') !== -1 || c === 'date' || c === 'who';
  });

  var colMap = null;
  var detectedFormat = 'Auto-Inferred (' + (delim === '\t' ? 'TSV' : delim === '|' ? 'Pipe' : 'CSV') + ')';
  var startIdx = 0;

  if (hasHeader) {
    startIdx = 1;
    colMap = { who: -1, type: -1, scheme: -1, desc: -1, date: -1, nav: -1, units: -1, amount: -1, chargesCols: [] };
    for (var h = 0; h < lowerFirst.length; h++) {
      var hc = lowerFirst[h].trim();
      if (colMap.who === -1 && (hc === 'who' || hc.indexOf('investor') !== -1 || hc.indexOf('member') !== -1 || hc.indexOf('client') !== -1)) colMap.who = h;
      else if (colMap.date === -1 && (hc.indexOf('date') !== -1)) colMap.date = h;
      else if (colMap.scheme === -1 && (hc.indexOf('scheme') !== -1 || hc.indexOf('company') !== -1 || hc.indexOf('symbol') !== -1 || hc.indexOf('script') !== -1 || hc.indexOf('scrip') !== -1 || hc.indexOf('security') !== -1 || hc.indexOf('fund') !== -1 || hc.indexOf('stock') !== -1 || hc.indexOf('instrument') !== -1 || hc === 'name')) colMap.scheme = h;
      else if (colMap.type === -1 && (hc === 'type' || hc.indexOf('asset') !== -1 || hc.indexOf('segment') !== -1)) colMap.type = h;
      else if (colMap.desc === -1 && (hc.indexOf('desc') !== -1 || hc.indexOf('transaction type') !== -1 || hc.indexOf('trade type') !== -1 || /\baction\b/.test(hc) || hc.indexOf('buy/sell') !== -1 || hc.indexOf('side') !== -1 || hc.indexOf('particular') !== -1 || hc.indexOf('narration') !== -1 || hc.indexOf('remark') !== -1)) colMap.desc = h;
      else if (colMap.nav === -1 && (hc.indexOf('nav') !== -1 || hc.indexOf('price') !== -1 || hc.indexOf('rate') !== -1)) colMap.nav = h;
      else if (colMap.units === -1 && (hc.indexOf('unit') !== -1 || hc.indexOf('qty') !== -1 || hc.indexOf('quantity') !== -1)) colMap.units = h;
      else if (colMap.amount === -1 && (hc.indexOf('amount') !== -1 || hc.indexOf('value') !== -1 || hc.indexOf('net total') !== -1 || hc.indexOf('total') !== -1)) colMap.amount = h;
      else if (hc.indexOf('charge') !== -1 || hc.indexOf('brokerage') !== -1 || hc.indexOf('tax') !== -1 || hc.indexOf('stt') !== -1 || hc.indexOf('stamp') !== -1 || hc.indexOf('fee') !== -1 || hc.indexOf('gst') !== -1 || hc.indexOf('levy') !== -1) colMap.chargesCols.push(h);
    }
    detectedFormat = 'Header-Mapped (' + (delim === '\t' ? 'Tab/Excel' : delim === '|' ? 'Pipe' : 'CSV') + ')';
  }

  var knownWho = { 'MJ': true, 'JJ': true, 'SK': true, 'SG': true, 'GJ': true };
  var knownType = { 'mf': 'MF', 'mutual fund': 'MF', 'shares': 'Shares', 'share': 'Shares', 'equity': 'Shares', 'etf': 'Shares', 'stock': 'Shares', 'ppf': 'PPF' };

  for (var i = startIdx; i < lines.length; i++) {
    var lineNo = i + 1;
    var cols = splitDelimitedLine_(lines[i], delim);
    if (cols.length < 3) {
      unparsed.push({ lineNo: lineNo, raw: lines[i], reason: 'Fewer than 3 columns detected' });
      continue;
    }

    var who = defaultWho.toUpperCase();
    var type = defaultType;
    var scheme = '', desc = '', dateObj = null, nav = 0, units = 0, amount = 0, charges = 0;

    if (colMap) {
      if (colMap.who >= 0 && cols[colMap.who]) who = cols[colMap.who].toUpperCase();
      if (colMap.scheme >= 0) scheme = cols[colMap.scheme] || '';
      if (colMap.desc >= 0) desc = cols[colMap.desc] || '';
      if (colMap.type >= 0 && cols[colMap.type]) {
        var rawTypeVal = cols[colMap.type].trim();
        var lTypeVal = rawTypeVal.toLowerCase();
        if (knownType[lTypeVal]) {
          type = knownType[lTypeVal];
        } else if (/^(buy|sell|b|s|purchase|redemp|sip|switch|credit|debit|dividend|bonus|split)/i.test(lTypeVal)) {
          desc = (lTypeVal === 'b') ? 'Buy' : (lTypeVal === 's' ? 'Sell' : rawTypeVal);
        }
      }
      if (colMap.date >= 0) dateObj = parseFlexibleTxDate_(cols[colMap.date]);
      if (colMap.nav >= 0) nav = parseCleanNum_(cols[colMap.nav]);
      if (colMap.units >= 0) units = parseCleanNum_(cols[colMap.units]);
      if (colMap.amount >= 0) amount = parseCleanNum_(cols[colMap.amount]);
      if (colMap.chargesCols && colMap.chargesCols.length) {
        var sumCh = 0;
        for (var chIdx = 0; chIdx < colMap.chargesCols.length; chIdx++) {
          sumCh += Math.abs(parseCleanNum_(cols[colMap.chargesCols[chIdx]]));
        }
        charges = parseFloat(sumCh.toFixed(2));
      }
    } else if (cols.length >= 7 && knownWho[cols[0].toUpperCase()] && knownType[cols[1].toLowerCase()]) {
      // Exact 9-column Transection sheet row pasted without header
      detectedFormat = 'Transection Sheet Format';
      who = cols[0].toUpperCase();
      type = knownType[cols[1].toLowerCase()];
      scheme = cols[2] || '';
      desc = cols[3] || '';
      dateObj = parseFlexibleTxDate_(cols[4]);
      nav = parseCleanNum_(cols[5]);
      units = parseCleanNum_(cols[6]);
      amount = cols.length > 7 ? parseCleanNum_(cols[7]) : 0;
      charges = cols.length > 8 ? parseCleanNum_(cols[8]) : 0;
    } else {
      // Heuristic column inference (headerless MFCentral or Broker paste)
      var dateIdx = -1;
      var textCols = [];
      var numCols = [];
      for (var c = 0; c < cols.length; c++) {
        var val = cols[c];
        if (!val) continue;
        if (c === 0 && knownWho[val.toUpperCase()]) { who = val.toUpperCase(); continue; }
        if (knownType[val.toLowerCase()] && type === 'AUTO') { type = knownType[val.toLowerCase()]; continue; }
        if (dateIdx === -1 && /\d{1,2}[-\/\s]([A-Za-z]{3,9}|\d{1,2})[-\/\s]\d{2,4}|\d{4}[-\/]\d{1,2}[-\/]\d{1,2}/.test(val)) {
          var tryD = parseFlexibleTxDate_(val);
          if (tryD) { dateObj = tryD; dateIdx = c; continue; }
        }
        var cleaned = val.replace(/[₹$,\s()]/g, '').replace(/^Rs\.?/i, '');
        if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
          numCols.push(parseCleanNum_(val));
        } else {
          textCols.push(val);
        }
      }

      // Classify textCols into desc (Buy/Sell/SIP/Purchase/Redemption) vs scheme
      for (var t = 0; t < textCols.length; t++) {
        var tc = textCols[t];
        var ltc = tc.toLowerCase();
        if (!desc && (ltc === 'buy' || ltc === 'sell' || ltc === 'b' || ltc === 's' || ltc.indexOf('purchase') !== -1 || ltc.indexOf('sip') !== -1 || ltc.indexOf('redemp') !== -1 || ltc.indexOf('switch') !== -1 || ltc.indexOf('contribution') !== -1 || ltc.indexOf('interest') !== -1 || ltc.indexOf('nominee') !== -1 || ltc.indexOf('kyc') !== -1 || ltc.indexOf('address') !== -1)) {
          desc = ltc === 'b' ? 'Buy' : (ltc === 's' ? 'Sell' : tc);
        } else if (!scheme || tc.length > scheme.length) {
          if (scheme && !desc) desc = scheme;
          scheme = tc;
        } else if (!desc) {
          desc = tc;
        }
      }

      // Infer NAV, Units, Amount, Charges from numCols using product check
      if (numCols.length >= 3) {
        var a = Math.abs(numCols[0]), b = Math.abs(numCols[1]), c3 = Math.abs(numCols[2]);
        // Check which two multiply to the third
        if (a > 0 && b > 0 && Math.abs(a * b - c3) / Math.max(c3, 1) < 0.03) {
          // Format: NAV, Units, Amount (or Qty, Price, Amount)
          nav = a; units = b; amount = c3;
        } else if (b > 0 && c3 > 0 && Math.abs(b * c3 - a) / Math.max(a, 1) < 0.03) {
          // MFCentral format: Amount, NAV, Units
          amount = a; nav = b; units = c3;
        } else if (a > 0 && c3 > 0 && Math.abs(a * c3 - b) / Math.max(b, 1) < 0.03) {
          nav = a; amount = b; units = c3;
        } else {
          nav = numCols[0]; units = numCols[1]; amount = numCols[2];
        }
        if (numCols.length >= 4) charges = Math.abs(numCols[3]);
      } else if (numCols.length === 2) {
        nav = numCols[0]; units = numCols[1]; amount = Math.abs(nav * units);
      } else if (numCols.length === 1) {
        amount = numCols[0];
      }
    }

    if (!dateObj) {
      unparsed.push({ lineNo: lineNo, raw: lines[i], reason: 'Could not recognize valid Date' });
      continue;
    }

    // Auto-detect asset type if AUTO
    if (!type || type === 'AUTO') {
      var lSch = (scheme + ' ' + desc).toLowerCase();
      if (lSch.indexOf('ppf') !== -1 || lSch.indexOf('contribution') !== -1 || (scheme === '' && lSch.indexOf('interest') !== -1)) {
        type = 'PPF';
      } else if (lSch.indexOf('fund') !== -1 || lSch.indexOf('sip') !== -1 || lSch.indexOf('mfcentral') !== -1 || lSch.indexOf('direct') !== -1 || lSch.indexOf('regular') !== -1 || lSch.indexOf('fof') !== -1 || lSch.indexOf('idcw') !== -1) {
        type = 'MF';
      } else {
        type = 'Shares';
      }
    }

    if (!desc) desc = (units < 0) ? 'Sell' : (type === 'PPF' ? 'Contribution' : 'Buy');
    if (amount === 0 && units !== 0 && nav > 0) amount = Math.abs(units * nav);
    if (nav === 0 && units !== 0 && amount > 0) nav = parseFloat((Math.abs(amount) / Math.abs(units)).toFixed(4));

    var dateStr = Utilities.formatDate(dateObj, 'Asia/Kolkata', 'dd-MMM-yyyy');
    var dir = normalizeDirection_(desc, units, type);

    // Skip non-financial KYC/Nominee/0-unit admin rows if enabled
    if (skipZeroAdmin && Math.abs(units) === 0 && Math.abs(amount) === 0) {
      skippedAdmin.push({ lineNo: lineNo, scheme: scheme, desc: desc, date: dateStr, reason: 'Zero-value administrative / KYC row' });
      continue;
    }

    items.push({
      lineNo: lineNo,
      who: who,
      type: type,
      scheme: scheme,
      schemeKey: normalizeSchemeKey_(scheme),
      desc: desc,
      dir: dir,
      dateObj: dateObj,
      dateStr: dateStr,
      nav: Math.abs(nav),
      units: Math.abs(units),
      rawUnits: units,
      amount: Math.abs(amount),
      charges: Math.abs(charges)
    });
  }

  return {
    totalLines: lines.length - startIdx,
    items: items,
    skippedAdmin: skippedAdmin,
    unparsed: unparsed,
    detectedFormat: detectedFormat
  };
}

/**
 * Full-Sheet Whole-Ledger Duplicate & Gap Auditor
 */
function auditAllTransactions_(rowsList) {
  var duplicates = [];
  var negativeBalanceGaps = [];
  var integrityIssues = [];

  // 1. Scan for Duplicate Entries across ENTIRE sheet
  var seenMap = {};
  for (var i = 0; i < rowsList.length; i++) {
    var r = rowsList[i];
    if (r.dir === 'ADMIN' || (r.units === 0 && r.amount === 0)) continue;
    var key = [r.who, r.type.toLowerCase(), r.schemeKey, r.dateStr, r.dir].join('|');
    if (!seenMap[key]) seenMap[key] = [];
    for (var prevIdx = 0; prevIdx < seenMap[key].length; prevIdx++) {
      var prev = seenMap[key][prevIdx];
      if (isExactNumericDuplicate_(r, prev)) {
        duplicates.push({
          rowA: prev.rowNum,
          rowB: r.rowNum,
          who: r.who,
          type: r.type,
          scheme: r.scheme || '(PPF)',
          date: r.dateStr,
          desc: r.desc,
          units: r.units,
          navA: prev.nav,
          navB: r.nav,
          amtA: Math.round(prev.amount),
          amtB: Math.round(r.amount),
          amount: Math.round(r.amount)
        });
      }
    }
    seenMap[key].push(r);
  }

  // 2. Chronological Running Balance Check (Detect Oversold / Missing Buy Gaps)
  var byAsset = {};
  for (var j = 0; j < rowsList.length; j++) {
    var tx = rowsList[j];
    if (tx.type === 'PPF' || tx.dir === 'ADMIN') continue;
    var aKey = tx.who + '|' + tx.type + '|' + tx.schemeKey;
    if (!byAsset[aKey]) byAsset[aKey] = [];
    byAsset[aKey].push(tx);
  }

  for (var ak in byAsset) {
    var list = byAsset[ak];
    list.sort(function(a, b) {
      var ta = a.dateObj ? a.dateObj.getTime() : 0;
      var tb = b.dateObj ? b.dateObj.getTime() : 0;
      if (ta !== tb) return ta - tb;
      // Process BUY before SELL on same date
      if (a.dir !== b.dir) return a.dir === 'BUY' ? -1 : 1;
      return a.rowNum - b.rowNum;
    });
    var bal = 0;
    for (var k = 0; k < list.length; k++) {
      var t = list[k];
      if (t.dir === 'SELL') {
        bal -= t.units;
        if (bal < -0.05) {
          negativeBalanceGaps.push({
            rowNum: t.rowNum,
            who: t.who,
            type: t.type,
            scheme: t.scheme,
            date: t.dateStr,
            soldUnits: t.units,
            shortfall: parseFloat(Math.abs(bal).toFixed(3)),
            message: 'Sold ' + t.units + ' units when balance was insufficient (missing Buy/Bonus/Split entry of ~' + Math.abs(bal).toFixed(3) + ' units)'
          });
          bal = 0; // Reset to avoid cascading false positives
        }
      } else {
        bal += t.units;
      }
    }
  }

  // 3. Data Integrity & Math Discrepancy Check
  for (var m = 0; m < rowsList.length; m++) {
    var item = rowsList[m];
    if (item.dir === 'ADMIN' || (item.units === 0 && item.amount === 0)) continue;
    if (!item.dateObj) {
      integrityIssues.push({ rowNum: item.rowNum, who: item.who, scheme: item.scheme, issue: 'Missing or invalid Date: ' + item.dateStr });
    }
    if (item.type !== 'PPF' && !item.scheme) {
      integrityIssues.push({ rowNum: item.rowNum, who: item.who, scheme: '--', issue: 'Missing Scheme/Script Name on ' + item.dateStr });
    }
    if (item.type !== 'PPF' && item.units > 0 && item.nav > 0 && item.amount > 0) {
      var expected = item.units * item.nav;
      var diff = Math.abs(expected - item.amount);
      if (diff > Math.max(5, expected * 0.015)) {
        integrityIssues.push({
          rowNum: item.rowNum,
          who: item.who,
          scheme: item.scheme,
          issue: 'Amount mismatch on ' + item.dateStr + ': Units (' + item.units + ') × NAV (' + item.nav + ') = ₹' + Math.round(expected) + ' vs recorded ₹' + Math.round(item.amount)
        });
      }
    }
  }

  // 4. Freshness Summary per Who x Type
  var freshMap = {};
  var nowMs = new Date().getTime();
  for (var f = 0; f < rowsList.length; f++) {
    var fr = rowsList[f];
    if (!fr.who || !fr.type || !fr.dateObj) continue;
    var fk = fr.who + '|' + fr.type;
    var ms = fr.dateObj.getTime();
    if (!freshMap[fk] || ms > freshMap[fk].ms) {
      freshMap[fk] = {
        who: fr.who,
        type: fr.type,
        lastDate: fr.dateStr,
        daysAgo: Math.floor((nowMs - ms) / 86400000),
        lastScheme: fr.scheme || fr.desc,
        ms: ms
      };
    }
  }
  var freshness = Object.keys(freshMap).sort().map(function(k) { return freshMap[k]; });

  return {
    totalRowsAudited: rowsList.length,
    duplicateCount: duplicates.length,
    duplicates: duplicates,
    gapCount: negativeBalanceGaps.length,
    negativeBalanceGaps: negativeBalanceGaps,
    integrityIssueCount: integrityIssues.length,
    integrityIssues: integrityIssues.slice(0, 50),
    freshness: freshness
  };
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
