// Public settings for the SDE sheet's Google Sheets sync (/sheets).
//
// The web app URL is not a secret: without the sync key the Apps Script
// rejects every request. NEVER put the sync key in this file - the site and
// the repo are public, and every visitor would then write into your sheet.
// Use the private link instead: https://mockpeer.me/sheets#k=<your 32-char key>
window.SHEET_SYNC_CONFIG = {
  url: 'https://script.google.com/macros/s/AKfycbwrEQ1axrGRuiv8ok0vEwbrI9emuIs41fYhHh1wzv-Y2EcvgAHz7Txr8cvzfB7KMxuh/exec',
};
