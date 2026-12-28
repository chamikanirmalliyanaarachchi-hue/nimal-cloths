/**
 * Google Sheets backend for Stock & Orders (Zero GCP setup!)
 *
 * Setup:
 * 1. Create a Google Sheet with two tabs named EXACTLY:
 *    - Stock
 *    - Orders
 * 2. Row 1 headers for "Stock":
 *    SKU | Name | Color | Size | Price | Qty | Notes
 * 3. Row 1 headers for "Orders":
 *    Timestamp | CustomerPhone | CustomerName | Address | Item | Size | Color | Qty | TotalLKR | Status
 * 4. Extensions -> Apps Script -> paste this code -> Save
 * 5. Deploy -> New deployment -> Web app -> Execute as: Me -> Who has access: Anyone -> Deploy
 * 6. Copy the Web App URL into SHEETS_WEBAPP_URL in Vercel / .env.local
 */

function doGet() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Stock");
  if (!sheet) {
    return jsonResponse({ error: "Stock sheet not found", items: [] });
  }

  var rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) {
    return jsonResponse({ items: [] });
  }

  var headers = rows[0].map(function (h) {
    return String(h).trim();
  });

  var items = [];
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    if (!row[0] && !row[1]) continue;
    var obj = {};
    for (var j = 0; j < headers.length; j++) {
      obj[headers[j]] = row[j];
    }
    items.push(obj);
  }

  return jsonResponse({ items: items });
}

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Orders");
    if (!sheet) {
      return jsonResponse({ ok: false, error: "Orders sheet not found" });
    }

    sheet.appendRow([
      new Date().toISOString(),
      data.customerPhone || "",
      data.customerName || "",
      data.address || "",
      data.item || "",
      data.size || "",
      data.color || "",
      data.qty || 1,
      data.totalLkr || 0,
      "NEW"
    ]);

    return jsonResponse({ ok: true });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON
  );
}
