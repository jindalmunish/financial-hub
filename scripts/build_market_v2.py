#!/usr/bin/env python3
"""
Incremental 5-Year Market Depth v2 Engine for GitHub Actions & GitHub Pages.
Reads data/md_history_cache.json, merges newly fetched NSE Core + 8 Sectoral +
Global Macro (US10Y, DXY, Brent) + FII/DII + IBJA sessions, persists the updated
cache, and generates data/market_depth_v2.json for the 5-tab live dashboard.
"""

import json
import math
import os
import statistics
from datetime import datetime
from typing import Any, Dict, List, Optional

SECTORS_META = [
    {"name": "Nifty Bank", "sym": "NIFTY BANK", "category": "Banking & Financials", "usePB": True},
    {"name": "Nifty IT", "sym": "NIFTY IT", "category": "Technology & Exports", "usePB": False},
    {"name": "Nifty Pharma", "sym": "NIFTY PHARMA", "category": "Healthcare & Pharma", "usePB": False},
    {"name": "Nifty Auto", "sym": "NIFTY AUTO", "category": "Automobiles & EV", "usePB": False},
    {"name": "Nifty FMCG", "sym": "NIFTY FMCG", "category": "Consumer Staples", "usePB": False},
    {"name": "Nifty Metal", "sym": "NIFTY METAL", "category": "Metals & Mining", "usePB": True},
    {"name": "Nifty Energy", "sym": "NIFTY ENERGY", "category": "Oil, Gas & Power", "usePB": True},
    {"name": "Nifty Infra", "sym": "NIFTY INFRA", "category": "Infrastructure & Capex", "usePB": False},
]

CORE_META = [
    {"name": "Nifty 50", "category": "Large Cap", "usePB": False},
    {"name": "Nifty Next 50", "category": "Large-Mid Cap", "usePB": False},
    {"name": "Nifty Midcap 150", "category": "Mid Cap", "usePB": False},
    {"name": "Nifty Smallcap 250", "category": "Small Cap", "usePB": False},
    {"name": "Nifty 500", "category": "Broad Market", "usePB": False},
]


def parse_date(s: str) -> Optional[datetime]:
    s = (s or "").strip()
    for fmt in ("%d-%b-%Y", "%d %b %Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            pass
    return None


def fmt_mon_yr(date_str: str) -> str:
    dt = parse_date(date_str)
    return dt.strftime("%b '%y") if dt else date_str


def pct_chg(cur: Optional[float], prev: Optional[float]) -> float:
    if cur is None or prev is None or prev == 0:
        return 0.0
    return round(((cur - prev) / abs(prev)) * 100.0, 2)


def percentile_rank(vals: List[float], cur: float) -> int:
    clean = [v for v in vals if v is not None]
    if not clean:
        return 50
    return int(round((sum(1 for v in clean if v <= cur) / len(clean)) * 100))


def sample_spark(vals: List[float], max_pts: int = 30) -> List[float]:
    if len(vals) <= max_pts:
        return [round(v, 2) for v in vals]
    step = (len(vals) - 1) / (max_pts - 1)
    return [round(vals[int(round(i * step))], 2) for i in range(max_pts)]


def calc_range(vals: List[float], cur: float, span_label: str) -> Dict[str, Any]:
    clean = [v for v in vals if v is not None and v != 0]
    if not clean:
        return {"low": cur, "median": cur, "high": cur, "pct": 50, "pos": 50, "medPos": 50, "span": span_label}
    lo, hi = min(clean), max(clean)
    med = statistics.median(clean)
    pct = percentile_rank(clean, cur)
    pos = 50.0 if hi == lo else max(0.0, min(100.0, ((cur - lo) / (hi - lo)) * 100.0))
    med_pos = 50.0 if hi == lo else max(0.0, min(100.0, ((med - lo) / (hi - lo)) * 100.0))
    return {
        "low": round(lo, 2), "median": round(med, 2), "high": round(hi, 2),
        "pct": pct, "pos": round(pos, 1), "medPos": round(med_pos, 1), "span": span_label,
    }


def analyze_index_series(
    name: str,
    group: str,
    category: str,
    use_pb: bool,
    series: List[Dict[str, Any]],
    n50_pe_cur: float,
    gsec_cur: float,
) -> Dict[str, Any]:
    clean = [s for s in series if s["iso"] >= "2021-04-01" and s.get("c") and s.get("pe") and s["pe"] > 0]
    cur = clean[-1]
    prev = clean[-2] if len(clean) >= 2 else cur

    cur_close, prev_close = cur["c"], prev["c"]
    cur_pe = cur["pe"]
    cur_pb = cur.get("pb") or 0.0
    cur_dy = cur.get("dy") or 0.0
    cur_eps = cur_close / cur_pe

    s_1y = clean[-248:] if len(clean) >= 248 else clean
    s_3y = clean[-744:] if len(clean) >= 744 else clean
    s_5y = clean[-1240:] if len(clean) >= 1240 else clean

    pe_1y = [x["pe"] for x in s_1y if x.get("pe")]
    pe_3y = [x["pe"] for x in s_3y if x.get("pe")]
    pe_5y = [x["pe"] for x in s_5y if x.get("pe")]
    pb_5y = [x["pb"] for x in s_5y if x.get("pb") and x["pb"] > 0]

    pe_med_1y = round(statistics.median(pe_1y), 2)
    pe_med_3y = round(statistics.median(pe_3y), 2)
    pe_med_5y = round(statistics.median(pe_5y), 2)
    pb_med_5y = round(statistics.median(pb_5y), 2) if pb_5y else cur_pb

    pe_gap_1y = round(((cur_pe - pe_med_1y) / pe_med_1y) * 100.0, 1)
    pe_gap_3y = round(((cur_pe - pe_med_3y) / pe_med_3y) * 100.0, 1)
    pe_gap_5y = round(((cur_pe - pe_med_5y) / pe_med_5y) * 100.0, 1)
    pb_gap_5y = round(((cur_pb - pb_med_5y) / pb_med_5y) * 100.0, 1) if pb_med_5y > 0 else 0.0

    span_5y = f"{fmt_mon_yr(s_5y[0]['d'])}–{fmt_mon_yr(s_5y[-1]['d'])}"
    pe_range_5y = calc_range(pe_5y, cur_pe, span_5y)
    pb_range_5y = calc_range(pb_5y, cur_pb, span_5y) if pb_5y else None

    def get_back(n_days: int):
        return clean[-n_days] if len(clean) >= n_days else clean[0]

    p_1m, p_3m, p_1y, p_3y = get_back(22), get_back(63), get_back(248), get_back(744)
    ret_1m, ret_3m, ret_1y = pct_chg(cur_close, p_1m["c"]), pct_chg(cur_close, p_3m["c"]), pct_chg(cur_close, p_1y["c"])
    cagr_3y = round(((cur_close / p_3y["c"]) ** (1.0 / 3.0) - 1.0) * 100.0, 1) if p_3y["c"] > 0 else 0.0

    eps_1y_ago = p_1y["c"] / p_1y["pe"]
    eps_3m_ago = p_3m["c"] / p_3m["pe"]
    eps_growth_1y = round(((cur_eps - eps_1y_ago) / eps_1y_ago) * 100.0, 1)
    eps_growth_3m = round(((cur_eps - eps_3m_ago) / eps_3m_ago) * 100.0, 1)
    pe_change_1y = round(((cur_pe - p_1y["pe"]) / p_1y["pe"]) * 100.0, 1)

    closes_50 = [x["c"] for x in clean[-50:]]
    closes_200 = [x["c"] for x in clean[-200:]]
    closes_52w = [x["c"] for x in s_1y]
    dma50 = round(sum(closes_50) / len(closes_50), 2)
    dma200 = round(sum(closes_200) / len(closes_200), 2)
    vs_dma200 = round(((cur_close - dma200) / dma200) * 100.0, 1)
    high_52w = max(closes_52w)
    drawdown_52w = round(((cur_close - high_52w) / high_52w) * 100.0, 1)

    yield_gap = round((100.0 / cur_pe) - gsec_cur, 2)
    spread_n50 = round(cur_pe / n50_pe_cur, 2) if n50_pe_cur > 0 else 1.0

    # 5-Year Rolling Multi-Factor Score (0-100)
    pe_sc = 100 - pe_range_5y["pct"]
    pb_sc = 100 - (pb_range_5y["pct"] if pb_range_5y else 50)
    dy_vals = [x["dy"] for x in s_5y if x.get("dy") is not None]
    dy_sc = percentile_rank(dy_vals, cur_dy) if dy_vals else 50
    yg_clamped = max(-4.0, min(1.0, yield_gap))
    yg_sc = ((yg_clamped + 4.0) / 5.0) * 100.0

    if group == "core" and name in ("Nifty Midcap 150", "Nifty Smallcap 250"):
        ratio_c = max(0.9, min(1.7, spread_n50))
        sp_sc = (1.0 - (ratio_c - 0.9) / 0.8) * 100.0
        raw_sc = 0.28 * pe_sc + 0.22 * pb_sc + 0.20 * yg_sc + 0.18 * sp_sc + 0.12 * dy_sc
    elif use_pb:
        raw_sc = 0.45 * pb_sc + 0.35 * pe_sc + 0.20 * dy_sc
    else:
        raw_sc = 0.40 * pe_sc + 0.25 * pb_sc + 0.20 * yg_sc + 0.15 * dy_sc

    if eps_growth_1y >= 12:
        raw_sc += 5
    elif eps_growth_1y < -4:
        raw_sc -= 12
    score = int(round(max(5, min(98, raw_sc))))

    if score >= 75:
        regime, action = "DEEP VALUE / ACCUMULATE", "High-conviction buy / Lumpsum tranche"
    elif score >= 58:
        regime, action = "FAVORABLE / ACCUMULATE", "Accumulate via SIP + dips"
    elif score >= 42:
        regime, action = "NEUTRAL / FAIR VALUE", "Hold / Regular SIP only"
    elif score >= 28:
        regime, action = "OVERVALUED / CAUTION", "Avoid lumpsum; selective trim"
    else:
        regime, action = "STRETCHED / FROTH", "Trim profits / Rotate to value"

    anchor_gap = (pe_gap_5y + pb_gap_5y) / 2.0 if use_pb else pe_gap_5y

    if eps_growth_1y < -2.0:
        diag_code, diag_label, diag_icon = "VALUE_TRAP", "Earnings Erosion", "🔴"
        if anchor_gap <= -5:
            why_text = f"Trades {abs(pe_gap_5y):.1f}% below 5Y P/E median, BUT trailing EPS fell {eps_growth_1y:+.1f}% YoY. Wait for earnings recovery."
        else:
            why_text = f"EPS contracted {eps_growth_1y:+.1f}% YoY while P/E expanded {pe_change_1y:+.1f}%. Avoid chasing froth."
    elif anchor_gap <= -4.0 and eps_growth_1y >= 8.0:
        diag_code, diag_label, diag_icon = "EARNINGS_VALUE", "Earnings-Led Value", "🟢"
        why_text = f"Profits grew {eps_growth_1y:+.1f}% YoY while sentiment compressed P/E by {pe_change_1y:+.1f}% — now {abs(pe_gap_5y):.1f}% cheaper than its 5Y typical."
    elif anchor_gap <= -4.0:
        diag_code, diag_label, diag_icon = "SENTIMENT_DIP", "Sentiment Washout", "🟡"
        why_text = f"Trading {abs(pe_gap_5y):.1f}% below 5Y P/E median on muted sentiment (P/E {pe_change_1y:+.1f}%) while EPS stayed steady ({eps_growth_1y:+.1f}%)."
    elif anchor_gap >= 7.0 or (pe_gap_5y >= 5.0 and pe_change_1y > eps_growth_1y + 8.0):
        diag_code, diag_label, diag_icon = "SENTIMENT_FROTH", "Sentiment Froth", "🟠"
        why_text = f"Trading at a {pe_gap_5y:+.1f}% premium to 5Y P/E median (P/E {pe_change_1y:+.1f}% vs EPS {eps_growth_1y:+.1f}%). Pause lumpsum; trim froth."
    else:
        diag_code, diag_label, diag_icon = "FAIR_COMPOUNDER", "Fair Compounder", "🔵"
        why_text = f"Near 5Y typical P/E ({pe_gap_5y:+.1f}% gap) with {eps_growth_1y:+.1f}% YoY EPS growth. Healthy for steady SIP."

    if diag_code == "EARNINGS_VALUE" and score >= 65:
        sip_mult = "1.5x"
    elif score >= 65 or diag_code == "EARNINGS_VALUE":
        sip_mult = "1.3x"
    elif score >= 50:
        sip_mult = "1.0x"
    elif score >= 35:
        sip_mult = "0.6x"
    else:
        sip_mult = "0.3x"

    diag_bonus = {"EARNINGS_VALUE": 22, "SENTIMENT_DIP": 10, "FAIR_COMPOUNDER": 2, "SENTIMENT_FROTH": -14, "VALUE_TRAP": -22}[diag_code]
    rank_score = round(score + diag_bonus + max(-15, min(20, eps_growth_1y * 0.5)) - max(-25, min(25, anchor_gap * 0.6)), 1)

    spark3m = sample_spark([x["c"] for x in clean[-63:]], 30)
    pe_hist_5y = [
        {"my": fmt_mon_yr(x["d"]), "pe": round(x["pe"], 2), "c": round(x["c"], 1), "eps": round(x["c"] / x["pe"], 2)}
        for i, x in enumerate(s_5y)
        if i % 5 == 0 or i == len(s_5y) - 1
    ]

    return {
        "name": name, "group": group, "category": category, "usePB": use_pb,
        "close": f"{cur_close:,.2f}", "closeNum": round(cur_close, 2),
        "prevClose": f"{prev_close:,.2f}", "changePct": pct_chg(cur_close, prev_close),
        "pe": f"{cur_pe:.2f}", "peNum": round(cur_pe, 2),
        "pb": f"{cur_pb:.2f}", "pbNum": round(cur_pb, 2),
        "dy": f"{cur_dy:.2f}%", "eps": f"₹{cur_eps:,.2f}", "epsNum": round(cur_eps, 2),
        "yieldGap": f"{yield_gap:.2f}%", "spread": f"{spread_n50:.2f}x",
        "score": score, "regime": regime, "action": action, "sipMult": sip_mult,
        "peMed1y": pe_med_1y, "peGap1y": pe_gap_1y,
        "peMed3y": pe_med_3y, "peGap3y": pe_gap_3y,
        "peMed5y": pe_med_5y, "peGap5y": pe_gap_5y,
        "pbMed5y": pb_med_5y, "pbGap5y": pb_gap_5y,
        "peRange5y": pe_range_5y, "pbRange5y": pb_range_5y,
        "ret1m": ret_1m, "ret3m": ret_3m, "ret1y": ret_1y, "cagr3y": cagr_3y,
        "epsGrowth1y": eps_growth_1y, "epsGrowth3m": eps_growth_3m, "peChange1y": pe_change_1y,
        "diagCode": diag_code, "diagLabel": diag_label, "diagIcon": diag_icon,
        "whyText": why_text, "rankScore": rank_score,
        "dma50": dma50, "dma200": dma200, "vsDma200": vs_dma200,
        "high52w": round(high_52w, 2), "drawdown52w": drawdown_52w,
        "spark3m": spark3m, "sparkLabel": "3M Price",
        "peHist5y": pe_hist_5y,
    }


def _macro_comp(row: Dict[str, Any], us10y_val: float, dxy_val: float) -> int:
    vix = row.get("vix") or 15.0
    fii = row.get("fii") or 0.0
    dii = row.get("dii") or 0.0
    gsec = row.get("gsec") or 7.38
    usdinr = row.get("usdinr") or 90.0
    crude = row.get("crude") or 85.0
    gsr = row.get("gsr") or 80.0
    buffett = row.get("buffett") or 135.0
    n50_pe = row.get("n50_pe") or 21.0
    yg = round((100.0 / n50_pe) - gsec, 2) if n50_pe > 0 else -2.6
    ind_us = round(gsec - us10y_val, 2)
    scores = [
        round(max(15, min(95, 100 - (vix - 10) * 4.2))),
        92 if fii > 5000 else (80 if fii > 1000 else (64 if fii >= 0 else (45 if fii > -2000 else 22))),
        85 if dii > 3000 else (70 if dii > 0 else (48 if dii > -2000 else 35)),
        round(max(25, min(85, 100 - (gsec - 6.0) * 28))),
        round(max(25, min(80, 90 - (usdinr - 85) * 4.5))),
        88 if crude < 75 else (78 if crude < 85 else (65 if crude < 95 else 42)),
        58, 78,
        86 if gsr >= 82 else (80 if gsr >= 78 else (68 if gsr >= 72 else 50)),
        26 if buffett >= 135 else (38 if buffett >= 120 else (55 if buffett >= 100 else 78)),
        82 if yg > -1.8 else (70 if yg > -2.5 else (58 if yg > -3.0 else 42)),
        82 if us10y_val < 3.8 else (68 if us10y_val < 4.3 else (50 if us10y_val < 4.7 else 34)),
        82 if ind_us >= 3.2 else (68 if ind_us >= 2.5 else (52 if ind_us >= 2.0 else 36)),
        82 if dxy_val < 100 else (66 if dxy_val < 104 else (46 if dxy_val < 107 else 30)),
    ]
    return int(round(sum(scores) / len(scores)))


def generate_v2_from_cache(cache: Dict[str, Any], generated_at: str) -> Dict[str, Any]:
    macro_rows = sorted(cache["macro"], key=lambda x: x["iso"])
    d5y = [r for r in macro_rows if r["iso"] >= "2021-04-01"]
    d3m = d5y[-63:]
    cur, prev = d5y[-1], d5y[-2]
    cur_date, prev_date = cur["d"], prev["d"]

    us10y_s = sorted(cache["global"]["US10Y"], key=lambda x: x["iso"])
    dxy_s = sorted(cache["global"]["DXY"], key=lambda x: x["iso"])
    brent_s = sorted(cache["global"]["BRENT"], key=lambda x: x["iso"])

    us10y_cur, us10y_prev = us10y_s[-1]["v"], us10y_s[-2]["v"]
    dxy_cur, dxy_prev = dxy_s[-1]["v"], dxy_s[-2]["v"]
    gsec_cur = cur.get("gsec") or 7.38
    gsec_prev = prev.get("gsec") or gsec_cur
    ind_us_cur, ind_us_prev = round(gsec_cur - us10y_cur, 2), round(gsec_prev - us10y_prev, 2)

    valid_flows = [r for r in d5y[-40:] if r.get("fii") is not None and r.get("dii") is not None]
    f5, f20, f15 = valid_flows[-5:], valid_flows[-20:], valid_flows[-15:]
    fii_5d, dii_5d = round(sum(x["fii"] for x in f5), 1), round(sum(x["dii"] for x in f5), 1)
    fii_20d, dii_20d = round(sum(x["fii"] for x in f20), 1), round(sum(x["dii"] for x in f20), 1)
    flow_bars_15d = [{"d": x["d"][:6], "fii": round(x["fii"], 1), "dii": round(x["dii"], 1), "net": round(x["fii"] + x["dii"], 1)} for x in f15]

    def col_vals(rows, k):
        return [r[k] for r in rows if r.get(k) is not None]

    vix_cur, vix_prev = cur.get("vix") or 14.85, prev.get("vix") or 14.85
    usdinr_cur, usdinr_prev = cur.get("usdinr") or 92.32, prev.get("usdinr") or 92.32
    fii_cur, fii_prev = cur.get("fii") or 0.0, prev.get("fii") or 0.0
    dii_cur, dii_prev = cur.get("dii") or 0.0, prev.get("dii") or 0.0
    gold_cur, gold_prev = cur.get("gold") or 129157.0, prev.get("gold") or 128701.0
    silver_cur, silver_prev = cur.get("silver") or 157405.0, prev.get("silver") or 155650.0
    gsr_cur = cur.get("gsr") or round((gold_cur * 100.0) / silver_cur, 2)
    gsr_prev = prev.get("gsr") or gsr_cur
    crude_cur = cur.get("crude") or brent_s[-1]["v"]
    crude_prev = prev.get("crude") or brent_s[-2]["v"]
    buffett_cur, buffett_prev = cur.get("buffett") or 136.0, prev.get("buffett") or 135.4

    n50_series = sorted(cache["indices"]["Nifty 50"], key=lambda x: x["iso"])
    n50_pe_cur = n50_series[-1]["pe"]
    n50_pe_prev = n50_series[-2]["pe"]
    yg_cur, yg_prev = round((100.0 / n50_pe_cur) - gsec_cur, 2), round((100.0 / n50_pe_prev) - gsec_prev, 2)

    yg_5y_vals = [round((100.0 / r["n50_pe"]) - (r.get("gsec") or 7.05), 2) for r in d5y if r.get("n50_pe")]
    span_5y_lbl = f"5Y ({fmt_mon_yr(d5y[0]['d'])}–{fmt_mon_yr(d5y[-1]['d'])})"
    gold_rows = [r for r in d5y if r.get("gold") is not None]
    span_bullion_lbl = f"{max(1, round(len(gold_rows)/21))}M ({fmt_mon_yr(gold_rows[0]['d'])}–{fmt_mon_yr(gold_rows[-1]['d'])})" if gold_rows else "Recent"

    vix_sc = round(max(15, min(95, 100 - (vix_cur - 10) * 4.2)))
    fii_sc = 88 if fii_20d > 10000 else (74 if fii_20d > 0 else (50 if fii_20d > -10000 else 28))
    dii_sc = 86 if dii_20d > 15000 else (74 if dii_20d > 0 else 45)
    gsec_sc = round(max(25, min(85, 100 - (gsec_cur - 6.0) * 28)))
    usdinr_sc = round(max(25, min(80, 90 - (usdinr_cur - 85) * 4.5)))
    crude_sc = 88 if crude_cur < 75 else (78 if crude_cur < 85 else (65 if crude_cur < 95 else 42))
    gsr_sc = 86 if gsr_cur >= 82 else (80 if gsr_cur >= 78 else (68 if gsr_cur >= 72 else 50))
    buffett_sc = 26 if buffett_cur >= 135 else (38 if buffett_cur >= 120 else (55 if buffett_cur >= 100 else 78))
    erp_sc = 82 if yg_cur > -1.8 else (70 if yg_cur > -2.5 else (58 if yg_cur > -3.0 else 42))
    us10y_sc = 82 if us10y_cur < 3.8 else (68 if us10y_cur < 4.3 else (50 if us10y_cur < 4.7 else 34))
    spread_sc = 82 if ind_us_cur >= 3.2 else (68 if ind_us_cur >= 2.5 else (52 if ind_us_cur >= 2.0 else 36))
    dxy_sc = 82 if dxy_cur < 100 else (66 if dxy_cur < 104 else (46 if dxy_cur < 107 else 30))

    def fmt_cr(val: float) -> str:
        return ("+₹" if val >= 0 else "-₹") + f"{abs(val):,.0f} Cr"

    macro_factors = [
        {"id": "vix", "group": "sentiment", "category": "Volatility & Sentiment", "name": "India VIX",
         "current": f"{vix_cur:.2f}", "prev": f"{vix_prev:.2f}", "changePct": pct_chg(vix_cur, vix_prev),
         "score": vix_sc, "verdict": "Calm / Low Fear" if vix_cur < 16.5 else ("Moderate Volatility" if vix_cur < 21 else "Elevated Fear"),
         "desc": f"VIX at {vix_cur:.2f} reflects current options hedging demand vs its 5Y range.",
         "spark": sample_spark(col_vals(d3m, "vix")), "sparkLabel": "3M Trend",
         "range5y": calc_range(col_vals(d5y, "vix"), vix_cur, span_5y_lbl), "lowerBetter": True},
        {"id": "fii", "group": "flows", "category": "Institutional Liquidity", "name": "FII / FPI Flows (1D & 20D)",
         "current": fmt_cr(fii_cur), "prev": fmt_cr(fii_prev), "changePct": pct_chg(fii_cur, fii_prev),
         "subMetric": f"5D: {fmt_cr(fii_5d)} · 20D: {fmt_cr(fii_20d)}",
         "score": fii_sc, "verdict": "20D Net Buying" if fii_20d >= 0 else ("Mild 20D Outflow" if fii_20d > -10000 else "Heavy 20D Selling"),
         "desc": f"1D flow {fmt_cr(fii_cur)}. Rolling 20-session cumulative FII flow is {fmt_cr(fii_20d)}.",
         "spark": sample_spark(col_vals(d5y[-22:], "fii")), "sparkLabel": "1M Flows", "range5y": None, "lowerBetter": False},
        {"id": "dii", "group": "flows", "category": "Institutional Liquidity", "name": "DII Flows (1D & 20D)",
         "current": fmt_cr(dii_cur), "prev": fmt_cr(dii_prev), "changePct": pct_chg(dii_cur, dii_prev),
         "subMetric": f"5D: {fmt_cr(dii_5d)} · 20D: {fmt_cr(dii_20d)}",
         "score": dii_sc, "verdict": "Strong Domestic Support" if dii_20d > 10000 else ("Steady Buying" if dii_20d >= 0 else "Domestic Rebalance"),
         "desc": f"1D domestic flow {fmt_cr(dii_cur)}. 20-session DII total ({fmt_cr(dii_20d)}) cushions foreign outflows.",
         "spark": sample_spark(col_vals(d5y[-22:], "dii")), "sparkLabel": "1M Flows", "range5y": None, "lowerBetter": False},
        {"id": "gsec", "group": "rates", "category": "Macro Interest Rates", "name": "India 10Y G-Sec Yield",
         "current": f"{gsec_cur:.2f}%", "prev": f"{gsec_prev:.2f}%", "changePct": pct_chg(gsec_cur, gsec_prev),
         "score": gsec_sc, "verdict": "Supportive Anchor" if gsec_cur <= 7.15 else ("Firm Sovereign Yield" if gsec_cur <= 7.45 else "Tight Rates"),
         "desc": f"10Y G-Sec at {gsec_cur:.2f}% sets the risk-free bond hurdle rate for Indian equities.",
         "spark": sample_spark(col_vals(d3m, "gsec")), "sparkLabel": "3M Trend",
         "range5y": calc_range(col_vals(d5y, "gsec"), gsec_cur, span_5y_lbl), "lowerBetter": True},
        {"id": "us10y", "group": "rates", "category": "Global Rates", "name": "US 10Y Treasury Yield",
         "current": f"{us10y_cur:.2f}%", "prev": f"{us10y_prev:.2f}%", "changePct": pct_chg(us10y_cur, us10y_prev),
         "subMetric": f"India–US Spread: {ind_us_cur:+.2f}%",
         "score": us10y_sc, "verdict": "EM Friendly" if us10y_cur < 4.2 else ("Elevated Global Yield" if us10y_cur < 4.7 else "Tight US Yields"),
         "desc": f"US 10Y at {us10y_cur:.2f}% leaves India–US spread at {ind_us_cur:.2f}%. High US yields pressure EM flows.",
         "spark": sample_spark([x["v"] for x in us10y_s[-63:]]), "sparkLabel": "3M Trend",
         "range5y": calc_range([x["v"] for x in us10y_s], us10y_cur, span_5y_lbl), "lowerBetter": True, "isNew": True},
        {"id": "ind_us_spread", "group": "rates", "category": "Global Rates", "name": "India–US 10Y Yield Spread",
         "current": f"{ind_us_cur:.2f}%", "prev": f"{ind_us_prev:.2f}%", "changePct": pct_chg(ind_us_cur, ind_us_prev),
         "score": spread_sc, "verdict": "Healthy Carry" if ind_us_cur >= 2.8 else ("Compressed Spread" if ind_us_cur >= 2.0 else "Tight Carry Risk"),
         "desc": f"Spread ({gsec_cur:.2f}% minus {us10y_cur:.2f}% = {ind_us_cur:.2f}%) governs foreign carry & INR support.",
         "spark": sample_spark([round(gsec_cur - x["v"], 2) for x in us10y_s[-63:]]), "sparkLabel": "3M Trend",
         "range5y": calc_range([round(gsec_cur - x["v"], 2) for x in us10y_s], ind_us_cur, span_5y_lbl), "lowerBetter": False, "isNew": True},
        {"id": "dxy", "group": "rates", "category": "Global Currency", "name": "US Dollar Index (DXY)",
         "current": f"{dxy_cur:.2f}", "prev": f"{dxy_prev:.2f}", "changePct": pct_chg(dxy_cur, dxy_prev),
         "score": dxy_sc, "verdict": "EM Tailwind" if dxy_cur < 101 else ("Neutral Dollar" if dxy_cur < 105 else "Strong Dollar Headwind"),
         "desc": f"DXY at {dxy_cur:.2f}. A strong dollar (>105) historically creates FII selling pressure in emerging markets.",
         "spark": sample_spark([x["v"] for x in dxy_s[-63:]]), "sparkLabel": "3M Trend",
         "range5y": calc_range([x["v"] for x in dxy_s], dxy_cur, span_5y_lbl), "lowerBetter": True, "isNew": True},
        {"id": "usdinr", "group": "rates", "category": "Macro Currency", "name": "USD / INR Exchange Rate",
         "current": f"₹{usdinr_cur:.2f}", "prev": f"₹{usdinr_prev:.2f}", "changePct": pct_chg(usdinr_cur, usdinr_prev),
         "score": usdinr_sc, "verdict": "Rupee Firming" if usdinr_cur <= usdinr_prev else "Rangebound / Watch",
         "desc": f"USD/INR at ₹{usdinr_cur:.2f} vs 5Y typical ₹{statistics.median(col_vals(d5y, 'usdinr')):.2f}.",
         "spark": sample_spark(col_vals(d3m, "usdinr")), "sparkLabel": "3M Trend",
         "range5y": calc_range(col_vals(d5y, "usdinr"), usdinr_cur, span_5y_lbl), "lowerBetter": True},
        {"id": "crude", "group": "rates", "category": "Energy & Trade Deficit", "name": "Crude Oil (Brent)",
         "current": f"${crude_cur:.2f}", "prev": f"${crude_prev:.2f}", "changePct": pct_chg(crude_cur, crude_prev),
         "score": crude_sc, "verdict": "Favorable Range" if crude_cur < 85 else ("Manageable / Watch" if crude_cur < 95 else "Inflation Pressure"),
         "desc": f"Brent crude at ${crude_cur:.2f}/bbl — below $85 supports India's trade balance & margins.",
         "spark": sample_spark([x["v"] for x in brent_s[-63:]]), "sparkLabel": "3M Trend",
         "range5y": calc_range([x["v"] for x in brent_s], crude_cur, span_5y_lbl), "lowerBetter": True},
        {"id": "gold", "group": "bullion", "category": "Precious Metals", "name": "Gold (24K · 10g IBJA)",
         "current": f"₹{round(gold_cur):,}", "prev": f"₹{round(gold_prev):,}", "changePct": pct_chg(gold_cur, gold_prev),
         "score": 58, "verdict": "Core Wealth Preserver",
         "desc": f"IBJA 999 Gold at ₹{round(gold_cur):,}/10g — core hedge against rupee depreciation & shocks.",
         "spark": sample_spark(col_vals(d3m, "gold")), "sparkLabel": "3M Trend",
         "range5y": calc_range(col_vals(d5y, "gold"), gold_cur, span_bullion_lbl), "lowerBetter": False},
        {"id": "silver", "group": "bullion", "category": "Precious Metals", "name": "Silver (999 · 1kg IBJA)",
         "current": f"₹{round(silver_cur):,}", "prev": f"₹{round(silver_prev):,}", "changePct": pct_chg(silver_cur, silver_prev),
         "score": 78, "verdict": "Good to Buy (Relative Value)",
         "desc": f"IBJA 999 Silver at ₹{round(silver_cur):,}/kg — favored bullion tilt while GSR stays above 80.",
         "spark": sample_spark(col_vals(d3m, "silver")), "sparkLabel": "3M Trend",
         "range5y": calc_range(col_vals(d5y, "silver"), silver_cur, span_bullion_lbl), "lowerBetter": False},
        {"id": "gsr", "group": "bullion", "category": "Relative Bullion", "name": "Gold / Silver Ratio (GSR)",
         "current": f"{gsr_cur:.2f}", "prev": f"{gsr_prev:.2f}", "changePct": pct_chg(gsr_cur, gsr_prev),
         "score": gsr_sc, "verdict": "Silver Deeply Discounted" if gsr_cur >= 80 else "Silver Attractive",
         "desc": f"At {gsr_cur:.2f}, Silver trades at a historic discount vs Gold (GSR > 80 favors Silver).",
         "spark": sample_spark(col_vals(d3m, "gsr")), "sparkLabel": "3M Trend",
         "range5y": calc_range(col_vals(d5y, "gsr"), gsr_cur, span_bullion_lbl), "lowerBetter": False},
        {"id": "buffett", "group": "valuation", "category": "Macro Valuation", "name": "Buffett Indicator (M-Cap/GDP)",
         "current": f"{buffett_cur:.1f}%", "prev": f"{buffett_prev:.1f}%", "changePct": pct_chg(buffett_cur, buffett_prev),
         "score": buffett_sc, "verdict": "Stretched / 10Y High Zone" if buffett_cur >= 130 else "Moderately Elevated",
         "desc": f"India M-Cap/GDP near {buffett_cur:.1f}% (10Y typical ~85%). Stay selective; avoid Mid/Smallcap froth.",
         "spark": sample_spark(col_vals(d5y[-22:], "buffett")), "sparkLabel": "1M Trend",
         "range5y": {"low": 82.0, "median": 108.0, "high": max(142.0, buffett_cur), "pct": 92, "pos": min(100, round(((buffett_cur - 82) / (max(142.0, buffett_cur) - 82)) * 100, 1)), "medPos": 43.3, "span": "10Y Benchmark"},
         "lowerBetter": True},
        {"id": "yield_gap", "group": "valuation", "category": "Equity Risk Premium", "name": "Bond-Equity Yield Gap",
         "current": f"{yg_cur:.2f}%", "prev": f"{yg_prev:.2f}%", "changePct": pct_chg(yg_cur, yg_prev),
         "score": erp_sc, "verdict": "Favorable Equity ERP" if yg_cur > -2.5 else "Moderate ERP Compression",
         "desc": f"Nifty 50 earnings yield ({100.0/n50_pe_cur:.2f}%) minus {gsec_cur:.2f}% 10Y G-Sec = {yg_cur:.2f}%.",
         "spark": sample_spark(yg_5y_vals[-63:]), "sparkLabel": "3M Trend",
         "range5y": calc_range(yg_5y_vals, yg_cur, span_5y_lbl), "lowerBetter": False},
    ]

    composite_score = int(round(sum(m["score"] for m in macro_factors) / len(macro_factors)))
    comp_1w = _macro_comp(d5y[-6], us10y_s[-6]["v"], dxy_s[-6]["v"])
    comp_1m = _macro_comp(d5y[-22], us10y_s[-22]["v"], dxy_s[-22]["v"])
    allocation = (
        {"largeCap": 45, "midSmall": 15, "bullion": 15, "debtCash": 25}
        if composite_score >= 62
        else ({"largeCap": 40, "midSmall": 12, "bullion": 18, "debtCash": 30} if composite_score >= 50 else {"largeCap": 30, "midSmall": 10, "bullion": 20, "debtCash": 40})
    )

    core_indices = []
    for idx_i, cm in enumerate(CORE_META, start=1):
        s_rows = sorted(cache["indices"][cm["name"]], key=lambda x: x["iso"])
        info = analyze_index_series(cm["name"], "core", cm["category"], cm["usePB"], s_rows, n50_pe_cur, gsec_cur)
        info["serial"] = idx_i
        core_indices.append(info)

    sector_indices = []
    for sm in SECTORS_META:
        s_rows = sorted(cache["indices"].get(sm["name"], []), key=lambda x: x["iso"])
        if len(s_rows) < 100:
            continue
        sector_indices.append(analyze_index_series(sm["name"], "sector", sm["category"], sm["usePB"], s_rows, n50_pe_cur, gsec_cur))

    all_radar = sorted(core_indices + sector_indices, key=lambda x: x["rankScore"], reverse=True)
    for rank_i, item in enumerate(all_radar, start=1):
        item["overallRank"] = rank_i

    # Core caps 5Y weekly P/E comparison
    by_iso = {}
    for cname, key in [("Nifty 50", "n50"), ("Nifty Next 50", "nn50"), ("Nifty Midcap 150", "mc150"), ("Nifty Smallcap 250", "sc250")]:
        for row in cache["indices"][cname]:
            if row["iso"] >= "2021-04-01" and row.get("pe"):
                ent = by_iso.setdefault(row["iso"], {"my": fmt_mon_yr(row["d"])})
                ent[key] = round(row["pe"], 2)
    full_caps = [by_iso[k] for k in sorted(by_iso.keys()) if all(x in by_iso[k] for x in ("n50", "nn50", "mc150", "sc250"))]
    caps_5y = [x for i, x in enumerate(full_caps) if i % 5 == 0 or i == len(full_caps) - 1]

    verdict_str = "FAVORABLE TO ACCUMULATE" if composite_score >= 60 else ("CAUTION / DEFENSIVE" if composite_score <= 40 else "NEUTRAL / SELECTIVE BUY")
    top_picks = [x["name"] for x in all_radar[:3]]
    composite_desc = (
        f"As of {cur_date}: VIX {vix_cur:.2f}, Nifty 50 P/E {n50_pe_cur:.2f}x, US 10Y {us10y_cur:.2f}%, DXY {dxy_cur:.1f}. "
        f"Top Earnings-Value picks today: {', '.join(top_picks)}."
    )

    return {
        "status": "SUCCESS",
        "version": "2.1",
        "dataAsOfDate": cur_date,
        "prevDate": prev_date,
        "generatedAt": generated_at,
        "compositeScore": composite_score,
        "scoreDelta1w": composite_score - comp_1w,
        "scoreDelta1m": composite_score - comp_1m,
        "compositeVerdict": verdict_str,
        "compositeDesc": composite_desc,
        "allocation": allocation,
        "flowsSummary": {
            "fii1d": round(fii_cur, 1), "dii1d": round(dii_cur, 1), "net1d": round(fii_cur + dii_cur, 1),
            "fii5d": fii_5d, "dii5d": dii_5d, "net5d": round(fii_5d + dii_5d, 1),
            "fii20d": fii_20d, "dii20d": dii_20d, "net20d": round(fii_20d + dii_20d, 1),
            "bars15d": flow_bars_15d,
        },
        "macroFactors": macro_factors,
        "coreIndices": core_indices,
        "sectorIndices": sector_indices,
        "caps5y": caps_5y,
    }


def upsert_and_build_v2(
    data_dir: str,
    nse_all_sessions: Dict[str, Dict[str, Any]],
    macro_recent: List[Dict[str, Any]],
    global_recent: Dict[str, Dict[str, float]],
    generated_at: str,
) -> Optional[str]:
    """Merges newly synced sessions into data/md_history_cache.json and rebuilds data/market_depth_v2.json."""
    cache_path = os.path.join(data_dir, "md_history_cache.json")
    if not os.path.exists(cache_path):
        print("WARN md_history_cache.json missing; skipping v2 generation.")
        return None
    with open(cache_path, "r", encoding="utf-8") as f:
        cache = json.load(f)

    # 1. Upsert all 13 index series (5 Core + 8 Sectoral)
    for dt_str, s in nse_all_sessions.items():
        dt_obj = parse_date(dt_str)
        if not dt_obj:
            continue
        iso = dt_obj.strftime("%Y-%m-%d")
        d_fmt = dt_obj.strftime("%d-%b-%Y")
        for idx_name, close_val in (s.get("prices") or {}).items():
            val_obj = (s.get("val") or {}).get(idx_name)
            if not val_obj or not val_obj.get("pe"):
                continue
            arr = cache["indices"].setdefault(idx_name, [])
            by_iso = {x["iso"]: x for x in arr}
            by_iso[iso] = {
                "iso": iso, "d": d_fmt,
                "c": round(float(close_val), 2),
                "pe": round(float(val_obj["pe"]), 2),
                "pb": round(float(val_obj.get("pb") or 0), 2),
                "dy": round(float(val_obj.get("dy") or 0), 2),
            }
            cache["indices"][idx_name] = [by_iso[k] for k in sorted(by_iso.keys())][-1450:]

    # 2. Upsert macro daily rows
    m_by_iso = {x["iso"]: x for x in cache["macro"]}
    for rec in macro_recent:
        dt_obj = parse_date(rec.get("date", ""))
        if not dt_obj:
            continue
        iso = dt_obj.strftime("%Y-%m-%d")
        existing = m_by_iso.get(iso, {"iso": iso, "d": dt_obj.strftime("%d-%b-%Y")})
        for k in ("vix", "gsec", "usdinr", "crude", "buffett", "fii", "dii", "gold", "silver", "gsr"):
            if rec.get(k) is not None:
                existing[k] = rec[k]
        if rec.get("val", {}).get("Nifty 50", {}).get("pe"):
            existing["n50_pe"] = rec["val"]["Nifty 50"]["pe"]
        m_by_iso[iso] = existing
    cache["macro"] = [m_by_iso[k] for k in sorted(m_by_iso.keys())][-1450:]

    # 3. Upsert Yahoo global macro (US10Y, DXY, BRENT)
    for gkey, hist_map in global_recent.items():
        g_by_iso = {x["iso"]: x for x in cache["global"].get(gkey, [])}
        for dt_str, val in (hist_map or {}).items():
            dt_obj = parse_date(dt_str)
            if not dt_obj or val is None:
                continue
            iso = dt_obj.strftime("%Y-%m-%d")
            g_by_iso[iso] = {"iso": iso, "v": round(float(val), 3)}
        cache["global"][gkey] = [g_by_iso[k] for k in sorted(g_by_iso.keys())][-1450:]

    with open(cache_path, "w", encoding="utf-8") as f:
        json.dump(cache, f, separators=(",", ":"))

    v2 = generate_v2_from_cache(cache, generated_at)
    out_path = os.path.join(data_dir, "market_depth_v2.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(v2, f, separators=(",", ":"))
    print(f"Saved {out_path} ({os.path.getsize(out_path)/1024:.1f} KB, asOf={v2['dataAsOfDate']}, score={v2['compositeScore']})")
    return out_path
