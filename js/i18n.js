/* ==========================================================================
   JOY STOCK MANAGER V4 — English & Hindi (EN/HI) Localization Engine
   ========================================================================== */
(function (global) {
  'use strict';

  const DICT = {
    en: {
      nav_home: 'Home',
      nav_inventory: 'Inventory',
      nav_scan: 'Scan',
      nav_sales: 'Sales POS',
      nav_more: 'More',
      dash_title: 'Dashboard',
      dash_today_sales: "Today's Sales",
      dash_today_profit: "Today's Net Profit",
      dash_month_rev: 'Monthly Revenue',
      dash_dead_stock: 'Dead Stock',
      qa_pos: 'New Bill (POS)',
      qa_scan: 'Scan Barcode',
      qa_cashbook: 'Cashbook',
      qa_credits: 'Credit Ledger',
      qa_warranty: 'Warranties',
      qa_ai: 'AI Assistant',
      inv_title: 'Inventory',
      sales_title: 'Sales & GST Billing',
      purchases_title: 'Purchases & PO/GRN',
      cashbook_title: 'Daily Cashbook',
      credits_title: 'Customer CRM & Udhar',
      warranty_title: 'Warranty & Service',
      analytics_title: 'Analytics & AI',
      reports_title: 'Accounting & Reports',
      backup_title: 'Encrypted Backup & Sync',
      settings_title: 'Settings & Security',
      diagnostics_title: 'System Diagnostics',
      lock_title: 'App Locked',
      unlock_btn: 'Unlock',
      biometric_btn: 'Use Fingerprint / Face'
    },
    hi: {
      nav_home: 'होम',
      nav_inventory: 'स्टॉक',
      nav_scan: 'स्कैन',
      nav_sales: 'बिलिंग POS',
      nav_more: 'अधिक',
      dash_title: 'डैशबोर्ड',
      dash_today_sales: 'आज की बिक्री',
      dash_today_profit: 'आज का शुद्ध लाभ',
      dash_month_rev: 'मासिक बिक्री',
      dash_dead_stock: 'डेड स्टॉक',
      qa_pos: 'नया बिल (POS)',
      qa_scan: 'बारकोड स्कैन',
      qa_cashbook: 'दैनिक कैशबुक',
      qa_credits: 'उधार खाता',
      qa_warranty: 'वारंटी व सर्विस',
      qa_ai: 'AI सहायक',
      inv_title: 'इन्वेंटरी (स्टॉक)',
      sales_title: 'बिक्री व GST बिलिंग',
      purchases_title: 'खरीद व PO/GRN',
      cashbook_title: 'दैनिक कैशबुक',
      credits_title: 'ग्राहक CRM व उधार',
      warranty_title: 'वारंटी व सर्विस',
      analytics_title: 'एनालिटिक्स व AI',
      reports_title: 'अकाउंटिंग व रिपोर्ट्स',
      backup_title: 'सुरक्षित बैकअप व सिंक',
      settings_title: 'सेटिंग्स व सुरक्षा',
      diagnostics_title: 'सिस्टम डायग्नोस्टिक्स',
      lock_title: 'ऐप लॉक है',
      unlock_btn: 'अनलॉक करें',
      biometric_btn: 'फिंगरप्रिंट / फेस अनलॉक'
    }
  };

  function getLang() {
    return global.JoyState?.state?.settings?.language === 'hi' ? 'hi' : 'en';
  }

  function t(key) {
    const lang = getLang();
    return (DICT[lang] && DICT[lang][key]) || DICT.en[key] || key;
  }

  function applyTranslations() {
    if (typeof document === 'undefined') return;
    const lang = getLang();
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const k = el.dataset.i18n;
      const val = t(k);
      if (val) el.textContent = val;
    });
  }

  const api = { DICT, getLang, t, applyTranslations };
  global.JoyI18n = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
