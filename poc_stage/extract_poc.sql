-- source: raw
SELECT F2100 AS trade_date, F2000 AS code, MKT_CL AS market,
       F2102 AS [open], F2103 AS high, F2104 AS low, F2105 AS [close], F2106 AS volume
FROM Howgow.dbo.QuoteFact
WHERE F2100 BETWEEN '{first_day}' AND '{last_day}'
  AND VAR_CL = 'A' AND MKT_CL IN ('S', 'Z') AND IS_VLD = 1 AND F2106 > 0

-- source: adjusted
SELECT F2400 AS trade_date, F2000 AS code, MKT_CL AS market,
       F2402 AS adj_open, F2403 AS adj_high, F2404 AS adj_low, F2405 AS adj_close
FROM Howgow.dbo.Quote
WHERE F2400 BETWEEN '{first_day}' AND '{last_day}'
  AND VAR_CL = 'A' AND MKT_CL IN ('S', 'Z') AND IS_VLD = 1

-- source: limits
SELECT trade_date, stock_code AS code, market_code AS market,
       limit_up AS up_limit, limit_down AS down_limit
FROM Howgow.dbo.stock_limit_price_d
WHERE trade_date BETWEEN '{first_day}' AND '{last_day}'
  AND market_code IN ('S', 'Z') AND IS_VLD = 1

-- source: breaks
SELECT trade_date, stock_code AS code, market_code AS market,
       limit_type, limit_open_count
FROM Howgow.dbo.stock_limit_list_d
WHERE trade_date BETWEEN '{first_day}' AND '{last_day}'
  AND market_code IN ('S', 'Z') AND IS_VLD = 1 AND limit_type IN ('1', '5')

-- source: master
SELECT F2000 AS code, F2002 AS market, F1000 AS company, F2016 AS board,
       F2009 AS listed, F2019 AS delisted,
       CONVERT(varbinary(200), CONVERT(nvarchar(100), F2004)) AS name_utf16
FROM Howgow.dbo.Stock
WHERE F2001 = 'A' AND F2002 IN ('S', 'Z') AND IS_VLD = 1
  AND F2009 <= '{last_day}' AND (F2019 IS NULL OR F2019 >= '{first_day}')

-- source: boards
SELECT F2000 AS code, F1000 AS company, F2016 AS board,
       CHG_DT AS starts, END_DT AS ends
FROM Howgow.dbo.StockCodeHist
WHERE IS_VLD = 1 AND F2016 IS NOT NULL
  AND CHG_DT <= '{last_day}' AND (END_DT IS NULL OR END_DT > '{first_day}')
ORDER BY CHG_DT DESC, SEQ DESC

-- source: risk
SELECT F2000 AS code, F2002 AS market, CHG_DT AS starts, END_DT AS ends, F2040 AS cancelled
FROM Howgow.dbo.StockStatusHist
WHERE IS_VLD = 1 AND F2001 = 'A' AND F2002 IN ('S', 'Z')
  AND CHG_DT <= '{last_day}' AND (END_DT IS NULL OR END_DT > '{first_day}')
  AND (F2040 IS NULL OR F2040 > '{first_day}')
  AND (F2010 IN (4, 5, 6, 8) OR F2020 IN (2, 3, 4, 6))
