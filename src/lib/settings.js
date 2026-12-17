import { z } from 'zod'
import { deepMerge } from './util.js'

export const DASH_SECTIONS = ['balance', 'summary', 'trend', 'breakdown', 'cashflow', 'budget', 'savings', 'debts', 'heatmap', 'comparison', 'groups', 'kitab', 'recent']
export const DEFAULT_SETTINGS = {
  appearance: { theme: 'light', accent: 'green', customAccent: '#059669', fontSize: 'md', density: 'comfortable', reducedMotion: false, animations: true },
  region: { language: 'bn', currency: 'BDT', currencySymbol: '৳', numberFormat: 'bn', dateFormat: 'DD/MM/YYYY', timeFormat: '12h', firstDayOfWeek: 6, timeZone: 'Asia/Dhaka' },
  dashboard: { range: 'month', sections: DASH_SECTIONS.map((id) => ({ id, visible: true })) },
  financial: { defaultAccountId: '', defaultCategoryExpense: '', defaultCategoryIncome: '', defaultPaymentMethod: 'Cash', defaultRange: 'month', confirmExpense: false, showNote: true, showReceipt: true, decimals: 2, hideBalance: false },
  notifications: { enabled: true, personal: true, group: true, groupInvites: true, groupSettlement: true, budget: true, savings: true, debt: true, kitab: true, backup: true, browser: false },
  groupPrefs: { defaultTab: 'overview', showMemberBalances: true, activityVisible: true, settlementReminder: true },
  kitab: { sort: 'newest', range: 'all', groupByCategory: false, defaultNote: '', exportFormat: 'csv', entryReminder: false },
  reminders: [],
  sync: { auto: true, intervalSec: 60 },
  backup: { lastBackupAt: null, lastBackupBytes: 0 },
}

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const RANGES = ['today', 'yesterday', 'last7', 'last30', 'month', 'lastMonth', 'last90', 'year', 'all']
export const REMINDER_TYPES = ['debt', 'receivable', 'bill', 'dailyExpense', 'budget', 'groupSettlement', 'kitabEntry', 'backup']
const bool = z.boolean()
export const settingsPatchSchema = z.object({
  appearance: z.object({ theme: z.enum(['light', 'dark', 'system']), accent: z.enum(['green', 'blue', 'purple', 'orange', 'teal', 'custom']), customAccent: hex, fontSize: z.enum(['sm', 'md', 'lg', 'xl']), density: z.enum(['compact', 'comfortable']), reducedMotion: bool, animations: bool }).partial().strict(),
  region: z.object({ language: z.enum(['bn', 'en', 'ar']), currency: z.string().regex(/^[A-Za-z]{3}$/).transform((s) => s.toUpperCase()), currencySymbol: z.string().trim().min(1).max(6), numberFormat: z.enum(['bn', 'en']), dateFormat: z.enum(['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD']), timeFormat: z.enum(['12h', '24h']), firstDayOfWeek: z.number().int().min(0).max(6), timeZone: z.string().max(60) }).partial().strict(),
  dashboard: z.object({ range: z.enum(RANGES), sections: z.array(z.object({ id: z.enum(DASH_SECTIONS), visible: bool })).max(DASH_SECTIONS.length) }).partial().strict(),
  financial: z.object({ defaultAccountId: z.string().max(80), defaultCategoryExpense: z.string().max(80), defaultCategoryIncome: z.string().max(80), defaultPaymentMethod: z.string().max(30), defaultRange: z.enum(RANGES), confirmExpense: bool, showNote: bool, showReceipt: bool, decimals: z.number().int().min(0).max(3), hideBalance: bool }).partial().strict(),
  notifications: z.object({ enabled: bool, personal: bool, group: bool, groupInvites: bool, groupSettlement: bool, budget: bool, savings: bool, debt: bool, kitab: bool, backup: bool, browser: bool }).partial().strict(),
  groupPrefs: z.object({ defaultTab: z.enum(['overview', 'transactions', 'members', 'balances', 'reports', 'settings']), showMemberBalances: bool, activityVisible: bool, settlementReminder: bool }).partial().strict(),
  kitab: z.object({ sort: z.enum(['newest', 'oldest', 'highest']), range: z.enum(RANGES), groupByCategory: bool, defaultNote: z.string().max(200), exportFormat: z.enum(['csv', 'json']), entryReminder: bool }).partial().strict(),
  reminders: z.array(z.object({ id: z.string().min(1).max(40), type: z.enum(REMINDER_TYPES), time: hhmm, frequency: z.enum(['daily', 'weekly', 'monthly']), dayOfWeek: z.number().int().min(0).max(6).optional(), dayOfMonth: z.number().int().min(1).max(28).optional(), enabled: bool, label: z.string().max(80).optional() })).max(20),
  sync: z.object({ auto: bool, intervalSec: z.number().int().min(15).max(900) }).partial().strict(),
}).partial().strict()

export const mergeSettings = (stored) => deepMerge(DEFAULT_SETTINGS, stored || {})
