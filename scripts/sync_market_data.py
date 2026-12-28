#!/usr/bin/env python3
"""Daily Official Market Depth & Live Quotes Sync Engine.
Runs via GitHub Actions (Mon-Fri 7:00 AM, 6:30 PM, 9:30 PM IST) or manually.
Fetches official NSE NiftyIndices, NSE FII/DII, IBJA Gold/Silver, Yahoo Finance
(VIX, USD/INR, Brent Crude, Portfolio Shares/ETFs), and AMFI Mutual Fund NAVs.
Writes:
  - data/market_depth_latest.json
  - data/live_quotes_latest.json
"""

import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
import requests

IST = timezone(timedelta(hours=5, minutes=30))
DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
os.makedirs(DATA_DIR, exist_ok=True)

HEADERS_BROWSER = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.9",
}

INDEX_SYMBOLS = {
    "Nifty 50": "NIFTY 50",
    "Nifty Next 50": "NIFTY NEXT 50",
    "Nifty 500": "NIFTY 500",
    "Nifty Midcap 150": "NIFTY MIDCAP 150",
    "Nifty Smallcap 250": "NIFTY SMLCAP 250",
}

SECTOR_SYMBOLS = {
    "Nifty Bank": "NIFTY BANK",
    "Nifty IT": "NIFTY IT",
    "Nifty Pharma": "NIFTY PHARMA",
    "Nifty Auto": "NIFTY AUTO",
    "Nifty FMCG": "NIFTY FMCG",
    "Nifty Metal": "NIFTY METAL",
    "Nifty Energy": "NIFTY ENERGY",
    "Nifty Infra": "NIFTY INFRA",
}

PORTFOLIO_STOCKS = {
    "Reliance": "RELIANCE.NS",
    "HDFC Bank": "HDFCBANK.NS",
    "SBI": "SBIN.NS",
    "TCS": "TCS.NS",
    "Nifty50 ETF": "NIFTYBEES.NS",
    "Next 50 ETF": "JUNIORBEES.NS",
    "Gold ETF": "GOLDIETF.NS",
    "Liquid ETF": "LIQUID1.NS",
}

PORTFOLIO_MF_CODES = {
    "HDFC Aggressive Hybrid Fund - Direct Plan - Growth Option": "119062",
    "Kotak Multi Asset Allocation Fund": "152065",
    "SBI Nifty Next 50 Index Fund": "148945",
    "ICICI Prudential Nifty Next 50 Index Fund": "120684",
    "ICICI Prudential Arbitrage Fund": "120364",
    "ICICI Prudential Nifty Midcap 150 Index Fund": "149389",
    "ICICI Prudential Nifty Bank Index Fund": "149858",
    "ICICI Prudential Nifty IT Index Fund": "150468",
    "ICICI Prudential Mid Cap Fund": "102528",
    "Parag Parikh Flexi Cap Fund": "122639",
    "Axis Small Cap Fund": "125354",
    "Invesco India Small Cap Fund": "145137",
    "Mirae Asset Midcap Fund": "147479",
    "Mirae Asset Large and Midcap Fund": "112932",
    "quant Multi Asset Allocation Fund": "120821",
    "quant Small Cap Fund": "120828",
    "ICICI Prudential Nifty 50 Index Fund": "120620",
    "ICICI Prudential Gold ETF FOF": "120685",
    "ICICI Prudential Nifty Smallcap 250 Index Fund": "149283",
}


def fetch_yahoo_history(ticker, days=15):
    hosts = ["https://query2.finance.yahoo.com", "https://query1.finance.yahoo.com"]
    for host in hosts:
        url = f"{host}/v8/finance/chart/{ticker}?interval=1d&range={days}d"
        try:
            r = requests.get(url, headers=HEADERS_BROWSER, timeout=12)
            if r.status_code == 200:
                d = r.json()
                res = d.get("chart", {}).get("result", [{}])[0]
                ts_list = res.get("timestamp", [])
                closes = res.get("indicators", {}).get("quote", [{}])[0].get("close", [])
                meta = res.get("meta", {})
                hist = {}
                for ts, c in zip(ts_list, closes):
                    if c is not None:
                        dt = datetime.fromtimestamp(ts, tz=IST).strftime("%d-%b-%Y")
                        hist[dt] = round(float(c), 2)
                latest_price = meta.get("regularMarketPrice")
                latest_ts = meta.get("regularMarketTime")
                latest_dt = datetime.fromtimestamp(latest_ts, tz=IST).strftime("%d-%b-%Y") if latest_ts else None
                return {
                    "history": hist,
                    "latest_price": round(float(latest_price), 2) if latest_price else None,
                    "latest_date": latest_dt,
                }
        except Exception:
            continue
    return {"history": {}, "latest_price": None, "latest_date": None}


def fetch_nifty_indices(days_back=14, symbols_map=None):
    headers = {
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "Content-Type": "application/json; charset=UTF-8",
        "Origin": "https://www.niftyindices.com",
        "Referer": "https://www.niftyindices.com/reports/historical-data",
        "User-Agent": HEADERS_BROWSER["User-Agent"],
        "X-Requested-With": "XMLHttpRequest",
    }
    now_ist = datetime.now(tz=IST)
    start_str = (now_ist - timedelta(days=days_back)).strftime("%d-%b-%Y")
    end_str = now_ist.strftime("%d-%b-%Y")

    s = requests.Session()
    try:
        s.get("https://www.niftyindices.com/reports/historical-data", headers=headers, timeout=12)
    except Exception:
        pass

    sessions = {}
    target_map = symbols_map or INDEX_SYMBOLS
    for name, sym in target_map.items():
        cinfo = f"{{'name':'{sym}','startDate':'{start_str}','endDate':'{end_str}','indexName':'{sym}'}}"
        try:
            rp = s.post(
                "https://www.niftyindices.com/BackPage/getHistoricaldatatabletoString",
                headers=headers,
                json={"cinfo": cinfo},
                timeout=15,
            )
            if rp.status_code == 200 and not rp.text.strip().startswith("<"):
                rows = rp.json()
                if isinstance(rows, dict) and "d" in rows:
                    rows = json.loads(rows["d"])
                for r in rows or []:
                    dt = r.get("HistoricalDate", "").strip().replace(" ", "-")
                    if dt and r.get("CLOSE"):
                        sessions.setdefault(dt, {"prices": {}, "val": {}})
                        sessions[dt]["prices"][name] = float(r["CLOSE"])
        except Exception as e:
            print(f"WARN NSE Price {name}: {e}")

        try:
            rv = s.post(
                "https://www.niftyindices.com/BackPage/getpepbHistoricaldataDBtoString",
                headers=headers,
                json={"cinfo": cinfo},
                timeout=15,
            )
            if rv.status_code == 200 and not rv.text.strip().startswith("<"):
                vrows = rv.json()
                if isinstance(vrows, dict) and "d" in vrows:
                    vrows = json.loads(vrows["d"])
                for vr in vrows or []:
                    dt = (vr.get("DATE") or vr.get("HistoricalDate") or "").strip().replace(" ", "-")
                    if dt and vr.get("pe"):
                        sessions.setdefault(dt, {"prices": {}, "val": {}})
                        sessions[dt]["val"][name] = {
                            "pe": float(vr["pe"]),
                            "pb": float(vr["pb"]),
                            "dy": float(vr["divYield"]),
                        }
        except Exception as e:
            print(f"WARN NSE PE {name}: {e}")

    return sessions


def fetch_nse_fii_dii():
    for attempt in range(2):
        try:
            s = requests.Session()
            s.headers.update(HEADERS_BROWSER)
            s.get("https://www.nseindia.com", timeout=10)
            r = s.get("https://www.nseindia.com/api/fiidiiTradeReact", timeout=10)
            if r.status_code == 200:
                arr = r.json()
                out = {"date": "", "fii": None, "dii": None}
                for item in arr:
                    cat = str(item.get("category", "")).upper()
                    out["date"] = str(item.get("date", "")).strip()
                    if "FII" in cat or "FPI" in cat:
                        out["fii"] = float(item["netValue"])
                    elif "DII" in cat:
                        out["dii"] = float(item["netValue"])
                if out["date"] and (out["fii"] is not None or out["dii"] is not None):
                    return out
        except Exception as e:
            print(f"WARN NSE FII/DII (try {attempt+1}): {e}")
        time.sleep(1)
    return None


def fetch_ibja_bullion():
    try:
        r = requests.get("https://ibjarates.com/", headers=HEADERS_BROWSER, timeout=12)
        if r.status_code == 200:
            rows = re.findall(r"<tr[^>]*>(.*?)</tr>", r.text, re.S)
            parsed = []
            for row in rows:
                if 'data-label="Gold 999"' in row and 'data-label="Silver 999"' in row:
                    tds = dict(re.findall(r'data-label="([^"]+)"[^>]*>\s*([^<]+?)\s*<', row))
                    if "Gold 999" in tds and "Silver 999" in tds:
                        g = int(tds["Gold 999"].replace(",", "").strip())
                        s = int(tds["Silver 999"].replace(",", "").strip())
                        if g > 50000 and s > 50000:
                            parsed.append({"gold": g, "silver": s})
            # Second block (index 4..7) is PM closing rates; fallback to index 0
            if len(parsed) >= 5:
                return {"latest": parsed[4], "prev": parsed[5] if len(parsed) > 5 else parsed[4]}
            elif parsed:
                return {"latest": parsed[0], "prev": parsed[1] if len(parsed) > 1 else parsed[0]}
    except Exception as e:
        print(f"WARN IBJA: {e}")
    return None


def fetch_amfi_navs():
    target_codes = set(PORTFOLIO_MF_CODES.values())
    code_to_name = {v: k for k, v in PORTFOLIO_MF_CODES.items()}
    navs = {}
    latest_date = ""
    try:
        r = requests.get("https://www.amfiindia.com/spages/NAVAll.txt", headers=HEADERS_BROWSER, timeout=20)
        if r.status_code == 200:
            for line in r.text.splitlines():
                parts = [p.strip() for p in line.split(";")]
                if len(parts) >= 6 and parts[0] in target_codes:
                    code = parts[0]
                    try:
                        nav = float(parts[-2])
                        dt = parts[-1]
                        navs[code] = {"name": code_to_name[code], "nav": nav, "date": dt}
                        if dt:
                            latest_date = dt
                    except ValueError:
                        pass
    except Exception as e:
        print(f"WARN AMFI: {e}")
    return navs, latest_date


def main():
    now_ist = datetime.now(tz=IST)
    generated_at = now_ist.strftime("%d-%b-%Y %H:%M:%S IST")
    print(f"=== Sync started at {generated_at} ===")

    # Load previous market_depth_latest.json if present as fallback reference
    md_path = os.path.join(DATA_DIR, "market_depth_latest.json")
    prev_md = {}
    if os.path.exists(md_path):
        try:
            with open(md_path) as f:
                prev_md = json.load(f)
        except Exception:
            pass

    # 1. NSE Indices
    nse_sessions = fetch_nifty_indices(days_back=14)
    valid_dates = sorted(
        [dt for dt, s in nse_sessions.items() if "Nifty 50" in s["prices"] and "Nifty 50" in s["val"]],
        key=lambda d: datetime.strptime(d, "%d-%b-%Y"),
    )
    print(f"NSE valid sessions ({len(valid_dates)}): {valid_dates[-5:]}")

    # 2. Yahoo Macro
    vix_y = fetch_yahoo_history("^INDIAVIX", 15)
    fx_y = fetch_yahoo_history("USDINR=X", 15)
    crude_y = fetch_yahoo_history("BZ=F", 15)

    # 3. NSE FII/DII & IBJA Bullion
    fii_dii = fetch_nse_fii_dii()
    ibja = fetch_ibja_bullion()
    print("FII/DII:", fii_dii)
    print("IBJA:", ibja)

    # Build clean recentSessions array for Apps Script DAILY_DATA ingestion
    gsec_anchor = prev_md.get("gsecYield", 7.38)
    recent_sessions = []
    for dt in valid_dates[-7:]:
        s = nse_sessions[dt]
        p = s["prices"]
        v = s["val"]
        n500 = p.get("Nifty 500", 24066.25)
        vix_val = vix_y["history"].get(dt) or vix_y["latest_price"] or 15.06
        fx_val = fx_y["history"].get(dt) or fx_y["latest_price"] or 92.25
        crude_val = crude_y["history"].get(dt) or crude_y["latest_price"] or 91.63
        buffett_val = round(135.1 * (n500 / 24066.25), 1)

        rec = {
            "date": dt,
            "prices": p,
            "val": v,
            "vix": vix_val,
            "gsec": gsec_anchor,
            "usdinr": fx_val,
            "crude": crude_val,
            "buffett": buffett_val,
        }
        if fii_dii and fii_dii.get("date") == dt:
            rec["fii"] = fii_dii["fii"]
            rec["dii"] = fii_dii["dii"]
        if ibja and dt == valid_dates[-1]:
            rec["gold"] = ibja["latest"]["gold"]
            rec["silver"] = ibja["latest"]["silver"]
            rec["gsr"] = round((rec["gold"] * 100.0) / rec["silver"], 2)
        recent_sessions.append(rec)

    latest_dt = valid_dates[-1] if valid_dates else prev_md.get("dataAsOfDate", "04-Dec-2026")
    prev_dt = valid_dates[-2] if len(valid_dates) >= 2 else prev_md.get("prevDate", "03-Dec-2026")

    market_feed = {
        "status": "SUCCESS",
        "dataAsOfDate": latest_dt,
        "prevDate": prev_dt,
        "generatedAt": generated_at,
        "gsecYield": gsec_anchor,
        "fiiDii": fii_dii,
        "ibja": ibja,
        "recentSessions": recent_sessions,
    }
    with open(md_path, "w") as f:
        json.dump(market_feed, f, indent=2)
    print(f"Saved {md_path} (dataAsOfDate={latest_dt})")

    # 3b. Market Depth v2 incremental sync (8 Sectoral Indices + US10Y + DXY + Brent)
    try:
        import sys
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from build_market_v2 import upsert_and_build_v2

        sector_sessions = fetch_nifty_indices(days_back=35, symbols_map=SECTOR_SYMBOLS)
        merged_nse = {}
        for src in (nse_sessions, sector_sessions):
            for dt_k, obj in src.items():
                slot = merged_nse.setdefault(dt_k, {"prices": {}, "val": {}})
                slot["prices"].update(obj.get("prices", {}))
                slot["val"].update(obj.get("val", {}))

        us10y_y = fetch_yahoo_history("^TNX", 35)
        dxy_y = fetch_yahoo_history("DX-Y.NYB", 35)
        v2_path = upsert_and_build_v2(
            DATA_DIR,
            merged_nse,
            recent_sessions,
            {"US10Y": us10y_y["history"], "DXY": dxy_y["history"], "BRENT": crude_y["history"]},
            generated_at,
        )
        # Also embed v2 inside market_depth_latest.json so existing GitHub Actions workflow auto-publishes it daily!
        if v2_path and os.path.exists(v2_path):
            with open(v2_path, "r", encoding="utf-8") as vf:
                market_feed["v2"] = json.load(vf)
            with open(md_path, "w", encoding="utf-8") as mf:
                json.dump(market_feed, mf, separators=(",", ":"))
            print(f"Embedded v2 payload inside {md_path} ({os.path.getsize(md_path)/1024:.1f} KB)")
    except Exception as v2_err:
        print(f"WARN Market Depth v2 sync skipped: {v2_err}")

    # 4. Portfolio Live Quotes (8 NSE Shares/ETFs + 19 AMFI MFs)
    stock_prices = {}
    stock_as_of = latest_dt
    for name, tk in PORTFOLIO_STOCKS.items():
        q = fetch_yahoo_history(tk, 5)
        if q["latest_price"]:
            stock_prices[name] = q["latest_price"]
            if q["latest_date"]:
                stock_as_of = q["latest_date"]

    amfi_navs, mf_as_of = fetch_amfi_navs()
    mf_by_name = {v["name"]: v["nav"] for v in amfi_navs.values()}
    mf_by_code = {k: v["nav"] for k, v in amfi_navs.items()}

    quotes_path = os.path.join(DATA_DIR, "live_quotes_latest.json")
    quotes_payload = {
        "status": "SUCCESS",
        "generatedAt": generated_at,
        "shareAsOfDate": stock_as_of,
        "mfAsOfDate": mf_as_of or latest_dt,
        "stockPrices": stock_prices,
        "mfNavsByName": mf_by_name,
        "mfNavsByCode": mf_by_code,
    }
    with open(quotes_path, "w") as f:
        json.dump(quotes_payload, f, indent=2)
    print(f"Saved {quotes_path} (Shares={len(stock_prices)} as of {stock_as_of}, MFs={len(amfi_navs)} as of {mf_as_of})")


if __name__ == "__main__":
    main()
