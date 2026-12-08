export function buildDefaultSettings() {
  return {
    appearance: {
      theme: 'system', // light | dark | system
      accentColor: 'green', // green | blue | purple | orange | teal
      fontSize: 'medium', // small | medium | large
      density: 'comfortable', // compact | comfortable
      reducedMotion: false,
    },
    regional: {
      language: 'bn', // bn | en | ar
      currency: 'BDT',
      currencySymbol: '৳',
      numberFormat: 'bn-BD',
      dateFormat: 'DD-MM-YYYY',
      timeFormat: '12h',
      firstDayOfWeek: 'saturday',
      timezone: 'Asia/Dhaka',
    },
    dashboard: {
      defaultRange: 'this_month',
      widgets: [
        { id: 'balance', label: 'ব্যালেন্স কার্ড', visible: true, order: 1 },
        { id: 'income_expense', label: 'আয়-ব্যয় সারসংক্ষেপ', visible: true, order: 2 },
        { id: 'trend_chart', label: 'আয় বনাম খরচ চার্ট', visible: true, order: 3 },
        { id: 'expense_donut', label: 'খরচের খাতসমূহ', visible: true, order: 4 },
        { id: 'cashflow', label: 'ক্যাশ ফ্লো', visible: true, order: 5 },
        { id: 'budget_savings', label: 'বাজেট ও সঞ্চয়', visible: true, order: 6 },
        { id: 'heatmap', label: 'দৈনিক কার্যকলাপ', visible: true, order: 7 },
        { id: 'group_overview', label: 'গ্রুপ হিসাব', visible: true, order: 8 },
        { id: 'kitab_overview', label: 'হিসাব কিতাব', visible: true, order: 9 },
        { id: 'debts_summary', label: 'পাওনা-দেনা', visible: true, order: 10 },
      ],
    },
    financial: {
      defaultAccountId: '',
      defaultPaymentMethod: 'Cash',
      defaultDateRange: 'this_month',
      confirmBeforeExpense: false,
      decimalPrecision: 2,
      hideBalancesByDefault: false,
    },
    notifications: {
      enabled: true,
      personalAlerts: true,
      groupActivity: true,
      groupInvitations: true,
      settlementReminders: true,
      budgetWarnings: true,
      savingsReminders: true,
      debtReminders: true,
      kitabReminders: true,
      backupReminders: true,
    },
    groupPrefs: {
      defaultSplitMethod: 'equal',
      showActivityFeed: true,
    },
    kitabPrefs: {
      defaultSort: 'newest',
      defaultDateRange: 'all',
    },
    security: {
      appLockEnabled: false,
      pinHash: '',
      biometricEnabled: false,
      autoLockMinutes: 5,
      securityAlerts: true,
    },
    sync: {
      autoSync: true,
      lastSyncAt: null,
    },
    reminders: [],
  };
}

export function mergeSettings(current = {}, patch = {}) {
  const base = buildDefaultSettings();
  const merged = {
    ...base,
    ...current,
  };

  for (const section of Object.keys(base)) {
    if (Array.isArray(base[section])) {
      merged[section] = Array.isArray(patch[section])
        ? patch[section]
        : Array.isArray(current[section])
          ? current[section]
          : base[section];
    } else if (typeof base[section] === 'object' && base[section] !== null) {
      merged[section] = {
        ...base[section],
        ...(current[section] || {}),
        ...(patch[section] || {}),
      };
    }
  }
  return merged;
}
